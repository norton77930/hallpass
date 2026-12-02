/**
 * Photographing a tab (003/T036, FR-039; 012/T311, FR-158, FR-162, FR-163).
 *
 * `chrome.tabs.captureVisibleTab` photographs *the active tab of a window* and nothing else - there
 * is no per-tab capture in MV3 without the debugger. The agent's tabs are usually not active, so a
 * capture of an agent tab means: bring it to the front, take the picture, and put the owner's tab
 * back. That visible flicker is a real cost, so it is stated in the tool's own description rather
 * than hidden here.
 *
 * Cropping happens in the worker with `OffscreenCanvas`, which MV3 service workers have. When it is
 * not there the whole viewport is returned and the caller is told it was not cropped: a picture of
 * the wrong rectangle, silently, is the one answer that would mislead.
 *
 * **Two frames, one of them not the picture's** (012, R-166). A region is asked for in the CSS
 * pixels the page and every other tool speak, and `captureVisibleTab` answers at the *display's*
 * density - 1 484 pixels for an 1 187-pixel viewport on a DPR 1.25 screen. Cropping the region
 * straight into the image, which this adapter did until now, cuts a rectangle 25 % short of the one
 * that was asked for. So the caller hands in the frame, the density is read off it
 * (`image.width / frame.width`), and the crop happens at `region x density`.
 *
 * **And a second path.** Under an emulated viewport `captureVisibleTab` photographs the window
 * rather than the viewport (R-166 measured a 2 560-wide emulated page coming back as a 1 484-wide
 * picture of the window), so an emulated tab is photographed over the debugger attachment the
 * emulation already holds. The choice is `decideCapturePath`, which is pure so the table is a
 * test rather than a branch nobody can see.
 *
 * **And the whole viewport is in the frame's pixels** (012 change log 2026-10-17, R-280). The agent
 * reads its points off this picture and the page resolves them in CSS pixels, so a whole-viewport
 * picture is drawn at the frame's CSS size, fitted under `viewportPictureSize`'s budget, on both
 * paths. Regions keep their native density.
 *
 * **And it leaves as a JPEG** (012 change log 2026-10-17, R-281). The fitted whole-viewport picture
 * is encoded once more, as a JPEG at quality 0.75, from the lossless picture the paths above made;
 * while its base64 is over the frame budget it is encoded again from that same picture, 0.05 lower
 * each time, down to 0.10. Only the quality moves - never the pixel size - so the space the agent's
 * points are mapped through is the one a PNG would have set. A region stays a PNG: it is a close-up
 * the agent reads detail off, and it is small.
 */

export type CaptureRegion = { x: number; y: number; width: number; height: number };

/** A CSS size: what a page believes it is laid out at, emulated or real. */
export type CaptureFrame = { width: number; height: number };

/** What the bytes are; the answer names the type the bytes actually have (R-281). */
export type CaptureMimeType = "image/png" | "image/jpeg";

/**
 * The largest base64 payload one native-messaging frame may carry back.
 *
 * The relay re-frames every message with the 1 MiB native-messaging limit (`native-frame.ts`), so a
 * screenshot larger than that would not fail politely - it would break the link for every later
 * call. It is also the budget a whole-viewport JPEG steps its quality down under (R-281).
 */
export const SCREENSHOT_MAX_BASE64_CHARS = 700_000;

/** The JPEG qualities a whole-viewport picture is tried at, in hundredths: 0.75 down to 0.10. */
const JPEG_FIRST_QUALITY = 75;
const JPEG_QUALITY_STEP = 5;
const JPEG_LAST_QUALITY = 10;

/** A base64 image, without the data-url prefix, and what it turned out to be a picture of. */
export type CapturedImage = {
  data: string;
  mimeType: CaptureMimeType;
  cropped: boolean;
  /**
   * The scale that was actually applied - 1 when the worker had no canvas to apply the asked-for
   * one with. The answer says what the picture is, never what was hoped for.
   */
  scale: number;
  /** The image's own pixels, when they could be read; absent rather than guessed at. */
  width?: number;
  height?: number;
};

/**
 * Where a picture comes from: the visible tab, the tab's own surface over its attachment (031), or
 * the clipped protocol picture of an emulated viewport.
 *
 * `surface` (031/T940, D-031-10, R-462) is the viewport `captureVisibleTab` would have handed back -
 * one unclipped `Page.captureScreenshot` - so everything after it (the frame-pixel fitting, the
 * density a region is cropped at, the JPEG ladder) is the visible-tab path's, unchanged. It needs no
 * activation for the active tab of a window, covered or minimized, which T938 measured fresh.
 */
export type CapturePath =
  | { kind: "visible-tab" }
  | { kind: "surface" }
  | {
      kind: "protocol";
      clip: CaptureRegion;
      scale: number;
      /**
       * Clip units per CSS pixel of page offset: the page zoom (2026-10-18). Absent is 1. The clip
       * is in the emulation's own units, the scroll offset is in CSS pixels, and the two differ by
       * the zoom.
       */
      pageScale?: number;
    };

/** One protocol command over a tab's existing attachment; the caller owns the attaching. */
export type CaptureSend = (
  tabId: number,
  method: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/** What one canvas pass is asked for: a region in `frame`'s CSS pixels, and how much to keep. */
export type CropRequest = { frame?: CaptureFrame; region?: CaptureRegion; scale: number };

/** What it answers with: the base64 PNG and the size it came out at, for the agent's answer. */
export type CroppedImage = { data: string; width: number; height: number };

/** What `captureVisibleTab` answers with, so a test can hand back a picture without a browser. */
export type CaptureDeps = {
  captureVisibleTab?: (windowId: number) => Promise<string>;
  activateTab?: (tabId: number) => Promise<void>;
  /**
   * Whether the window is showing the tab right now (042 review round 1, CR-I1): asked on both sides
   * of every `captureVisibleTab`, which photographs the window rather than the tab. A tab Chrome no
   * longer has is not showing.
   */
  isShowing?: (tabId: number, windowId: number) => Promise<boolean>;
  /**
   * The tab the window shows, asked when a picture's window turn starts (#93): that, not a listing
   * taken before the turn, is the tab to put back. Absent is a window with no active tab; a throw is
   * a window that could not be asked, and the caller's `restoreTabId` is used instead.
   */
  activeTabOf?: (windowId: number) => Promise<number | undefined>;
  /**
   * The tab as it is when its window's turn starts (#95): which window it is in and whether it is in
   * front there. A caller's listing is older than the turn. A tab in another window is refused; a throw
   * (a tab Chrome closed) is a tab that could not be asked, and the caller's `isActive` is used, so the
   * picture fails as it does for a closed tab.
   */
  tabOf?: (tabId: number) => Promise<{ windowId: number; active: boolean }>;
  crop?: (dataUrl: string, request: CropRequest) => Promise<CroppedImage | undefined>;
  /** The picture's own pixel size when nothing had to be cropped, for the answer's `width`/`height`. */
  measure?: (dataUrl: string) => Promise<CaptureFrame | undefined>;
  /** Only the protocol path uses it; a visible-tab capture attaches no debugger (012/FR-158). */
  send?: CaptureSend;
  /**
   * Resolves once the page has painted a frame since it was brought forward. Bounded and allowed to
   * fail by `captureTab`; absent, the page is asked through the path's own channel.
   */
  awaitFrame?: (tabId: number) => Promise<void>;
  /**
   * The picture (base64, any decodable type) encoded as a JPEG at `quality` (0-1), at its own pixel
   * size; `undefined` when the worker has no canvas, and the picture then stays what it was.
   */
  encodeJpeg?: (base64: string, quality: number) => Promise<string | undefined>;
};

/** The longest a background tab's picture waits for its first fresh frame (2026-10-11). */
export const FRESH_FRAME_CAP_MS = 300;

/**
 * The longest a surface capture is waited for (031/T940, R-462, R-463).
 *
 * T938's returned captures took 61-81 ms for an active tab in a covered window and 210-606 ms in a
 * minimized one on branded Chrome (1.3-4.1 s on Playwright Chromium); the ones that failed never
 * returned at all. Five seconds is above every capture that came back, with room, and leaves the
 * fallback picture time inside the host's per-call bound - a capture that has not answered by then
 * is the hung kind, not a slow one.
 */
export const SURFACE_CAPTURE_TIMEOUT_MS = 5_000;

/** What the tab and its window are, for the path choice (031/T940); absent is "no attachment to use". */
export type CaptureTabState = {
  /** Whether the tab is the active one of its window. */
  active: boolean;
  /** Chrome's `windows.Window["state"]`; unknown is not minimized. */
  windowState?: string | undefined;
};

/** Two animation frames: the first is scheduled before the next paint, the second after it. */
const TWO_FRAMES_SOURCE =
  "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

function twoFramesInPage(): Promise<boolean> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
}

/** The visible-tab path attaches no debugger (012/FR-158), so the page is asked by script. */
async function awaitFrameWithScripting(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: twoFramesInPage });
}

/**
 * Waits - at most `FRESH_FRAME_CAP_MS` - for the brought-forward tab to paint. Never refuses: no
 * frame in time, or no way to ask, is the picture this adapter took before the wait existed.
 */
async function waitForFreshFrame(wait: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(wait),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FRESH_FRAME_CAP_MS);
      }),
    ]);
  } catch {
    // Proceeds with the capture.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function base64Of(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

async function captureWithChrome(windowId: number): Promise<string> {
  return chrome.tabs.captureVisibleTab(windowId, { format: "png" });
}

async function activateWithChrome(tabId: number): Promise<void> {
  await chrome.tabs.update(tabId, { active: true });
}

async function activeTabWithChrome(windowId: number): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  return tab?.id;
}

async function tabWithChrome(tabId: number): Promise<{ windowId: number; active: boolean }> {
  const tab = await chrome.tabs.get(tabId);
  return { windowId: tab.windowId, active: tab.active === true };
}

async function isShowingWithChrome(tabId: number, windowId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId);
  return tab.active === true && tab.windowId === windowId;
}

/**
 * A visible-tab picture taken while its window was not showing the tab it was asked for (042 review
 * round 1, CR-I1). Thrown, so every caller answers it the way it answers a capture Chrome refused.
 */
export class CaptureNotOfTab extends Error {
  constructor() {
    super("the window was not showing the tab at the picture");
    this.name = "CaptureNotOfTab";
  }
}

/**
 * A picture asked for only while its tab was in front (`CaptureInput.onlyInFront`, #101) found the tab
 * no longer in front as the window's turn started. Thrown before anything is activated or restored.
 */
export class CaptureNotInFront extends Error {
  constructor() {
    super("the tab is no longer the one its window shows");
    this.name = "CaptureNotInFront";
  }
}

/**
 * A visible-tab or protocol shot that did not answer within `SURFACE_CAPTURE_TIMEOUT_MS` (042 review
 * round 2). Thrown, and told apart from a refusal (#93): the agent-facing callers answer it as the
 * page not responding, never as a page that cannot be read.
 */
export class CaptureTimeout extends Error {
  constructor() {
    super("capture-timed-out");
    this.name = "CaptureTimeout";
  }
}

/**
 * The shot, bounded like the surface one (042 review round 2). It is taken inside its window's turn,
 * so a shot that never settled would hold every later picture in that window until the worker
 * restarted; on the bound the call fails, the owner's tab is put back, and the turn moves on. The
 * late answer settles a promise nobody reads, and a picture the window took meanwhile is still
 * checked against the tab the next call named. The protocol path's scroll measurement is bounded
 * the same way (#93), for the same reason.
 */
async function boundedShot<T>(shot: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      shot,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new CaptureTimeout()), SURFACE_CAPTURE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * One capture at a time per window (042 review round 1, CR-I1).
 *
 * A window shows one tab, and bringing a tab forward to photograph it changes which. Two pictures
 * in one window that overlap - two sessions, or one session's two tabs, which the host's per-tab
 * queue lets run together - would each activate its own tab and shoot whichever the other left in
 * front. So activate, shoot and restore are one turn per window; other windows are not held up.
 */
const windowTurns = new Map<number, Promise<unknown>>();

async function inWindowTurn<T>(windowId: number, run: () => Promise<T>): Promise<T> {
  const previous = windowTurns.get(windowId) ?? Promise.resolve();
  const mine = previous.then(run, run);
  const settled = mine.then(
    () => undefined,
    () => undefined,
  );
  windowTurns.set(windowId, settled);
  try {
    return await mine;
  } finally {
    if (windowTurns.get(windowId) === settled) windowTurns.delete(windowId);
  }
}

/**
 * Which capture answers the question honestly, given what the tab is laid out at (012, R-171).
 *
 * Pure, and over the record rather than over a tab id, because the fact that decides it is one
 * fact: a session gave this tab a viewport of its own, so the only picture of *that* viewport is
 * the protocol's. A whole-viewport shot is a `clip` of the frame rather than no clip at all, so
 * that the scale travels the same way in both cases and the picture is exactly the emulated size.
 *
 * 031 (T940, R-462, R-463): with `tab` - handed in only by a caller that can hold the tab's
 * attachment - a tab nothing emulates is photographed off its own surface when it is the active
 * tab of its window, whatever the window's state, because that is what T938 measured fresh with no
 * activation. A background tab keeps the visible-tab path and its activate-and-restore: without
 * activation its capture often never returned. In a minimized window there is no visible tab to
 * photograph at all, so a background tab there is brought forward inside the minimized window and
 * its surface taken - the measured-good case - and the window itself is never restored.
 */
export function decideCapturePath(
  record: CaptureFrame | undefined,
  region: CaptureRegion | undefined,
  scale: number,
  pageScale?: number,
  tab?: CaptureTabState,
): CapturePath {
  if (!record) {
    if (tab !== undefined && (tab.active || tab.windowState === "minimized")) return { kind: "surface" };
    return { kind: "visible-tab" };
  }
  return {
    kind: "protocol",
    clip: region ?? { x: 0, y: 0, width: record.width, height: record.height },
    scale,
    ...(pageScale === undefined || pageScale === 1 ? {} : { pageScale }),
  };
}

/**
 * The longest edge, and the most pixels, a whole-viewport picture is handed back at (012 change
 * log 2026-10-17, R-280).
 *
 * A model client shrinks any image past roughly these sizes before the model sees it, and a picture
 * shrunk somewhere the worker cannot see is a picture whose pixels no longer say where anything is.
 * Fitting it here means the size in the answer is the size the agent looked at, which is the size
 * its coordinates come back in.
 */
export const SCREENSHOT_MAX_EDGE_PX = 1568;
export const SCREENSHOT_MAX_AREA_PX = 1_150_000;

/**
 * The size a whole-viewport picture of `base` is handed back at (012 change log 2026-10-17, R-280).
 *
 * `base` is the frame's CSS size - the pixels every coordinate is resolved in - or, when nobody
 * could say what the frame is, the image's own. It is fitted under the edge and area budget with its
 * shape kept, and the agent's `scale` (FR-162) applies on top. Rounded down whenever it shrinks, so
 * the budget is a ceiling rather than a target that rounding can step over.
 */
export function viewportPictureSize(base: CaptureFrame, scale: number): CaptureFrame {
  const fit = Math.min(
    1,
    SCREENSHOT_MAX_EDGE_PX / Math.max(base.width, base.height, 1),
    Math.sqrt(SCREENSHOT_MAX_AREA_PX / Math.max(base.width * base.height, 1)),
  );
  const factor = fit * scale;
  if (factor >= 1) return { width: base.width, height: base.height };
  return {
    width: Math.max(Math.floor(base.width * factor), 1),
    height: Math.max(Math.floor(base.height * factor), 1),
  };
}

/** Within a rounded pixel: a picture that close to its size is not worth re-encoding. */
function sameSize(a: CaptureFrame, b: CaptureFrame): boolean {
  return Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

/** The source rectangle of one crop, in image pixels, and the size it is drawn out at. */
export type CropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
};

/**
 * The rectangle to cut, in the picture's own pixels (012/FR-163).
 *
 * `frame` is the CSS size the region was asked in; the density is what the picture has more of.
 * Absent, the density is 1 - the honest reading of "nobody could tell me what this is a picture of"
 * is the old behaviour, not a guess at 2.
 *
 * The rectangle is clamped into the picture because a region the frame contains can still run past
 * the image by a rounded pixel; a region the *frame* does not contain is refused a layer up, where
 * the agent can be told the frame it should have aimed at.
 *
 * With no region the whole picture is the source and it is drawn out at `viewportPictureSize`: the
 * frame's CSS size (the image's own when the frame is unknown), fitted and scaled (2026-10-17). A
 * region keeps 012's native density.
 */
export function cropRect(
  frame: CaptureFrame | undefined,
  image: CaptureFrame,
  region: CaptureRegion | undefined,
  scale: number,
): CropRect {
  const density = frame && frame.width > 0 ? image.width / frame.width : 1;
  const asked = region
    ? {
        x: Math.round(region.x * density),
        y: Math.round(region.y * density),
        width: Math.round(region.width * density),
        height: Math.round(region.height * density),
      }
    : { x: 0, y: 0, width: image.width, height: image.height };
  const x = Math.min(Math.max(asked.x, 0), image.width);
  const y = Math.min(Math.max(asked.y, 0), image.height);
  const width = Math.max(Math.min(asked.width, image.width - x), 0);
  const height = Math.max(Math.min(asked.height, image.height - y), 0);
  if (!region) {
    const out = viewportPictureSize(frame && frame.width > 0 && frame.height > 0 ? frame : image, scale);
    return { x, y, width, height, outWidth: out.width, outHeight: out.height };
  }
  return {
    x,
    y,
    width,
    height,
    // At the smallest scale a thin strip rounds to nothing; one pixel of it is still a picture,
    // and a zero-sized canvas is not something to hand back.
    outWidth: width <= 0 ? 0 : Math.max(Math.round(width * scale), 1),
    outHeight: height <= 0 ? 0 : Math.max(Math.round(height * scale), 1),
  };
}

/**
 * The picture's bytes as a bitmap.
 *
 * Decoded here rather than through `fetch(dataUrl)`: an extension service worker's content security
 * policy does not list `data:` in `connect-src`, so fetching the capture's own data url fails
 * silently and every crop would quietly come back as the whole viewport. `atob` is not subject to
 * that, and the bytes are the same bytes.
 */
async function decodeImage(dataUrl: string): Promise<ImageBitmap | undefined> {
  const globals = globalThis as { createImageBitmap?: typeof createImageBitmap };
  if (!globals.createImageBitmap) return undefined;
  const binaryText = atob(base64Of(dataUrl));
  const encoded = new Uint8Array(binaryText.length);
  for (let index = 0; index < binaryText.length; index += 1) {
    encoded[index] = binaryText.charCodeAt(index);
  }
  return globals.createImageBitmap(new Blob([encoded], { type: "image/png" }));
}

/** How big the picture is, when that can be read without re-encoding it. */
async function measureWithCanvas(dataUrl: string): Promise<CaptureFrame | undefined> {
  try {
    const source = await decodeImage(dataUrl);
    if (!source) return undefined;
    const size = { width: source.width, height: source.height };
    source.close();
    return size;
  } catch {
    return undefined;
  }
}

/**
 * Crops and scales a PNG data url in one canvas pass, in the worker.
 *
 * `createImageBitmap` + `OffscreenCanvas` are both available to an MV3 service worker; when either
 * is missing the answer is `undefined`, which the caller turns into "the whole viewport, not
 * cropped" rather than into a failure. A picture is still a true picture of the tab.
 */
async function cropWithCanvas(dataUrl: string, request: CropRequest): Promise<CroppedImage | undefined> {
  const globals = globalThis as { OffscreenCanvas?: typeof OffscreenCanvas };
  if (!globals.OffscreenCanvas) {
    return undefined;
  }
  try {
    const source = await decodeImage(dataUrl);
    if (!source) return undefined;
    const rect = cropRect(
      request.frame,
      { width: source.width, height: source.height },
      request.region,
      request.scale,
    );
    if (rect.width <= 0 || rect.height <= 0) {
      return undefined;
    }
    const canvas = new globals.OffscreenCanvas(rect.outWidth, rect.outHeight);
    const context = canvas.getContext("2d");
    if (!context) {
      return undefined;
    }
    (context as OffscreenCanvasRenderingContext2D).drawImage(
      source,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      0,
      rect.outWidth,
      rect.outHeight,
    );
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return { data: await base64OfBlob(blob), width: rect.outWidth, height: rect.outHeight };
  } catch {
    return undefined;
  }
}

async function base64OfBlob(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** One JPEG encode of a picture at its own size, in the worker; no canvas is `undefined` (R-281). */
async function encodeJpegWithCanvas(base64: string, quality: number): Promise<string | undefined> {
  const globals = globalThis as { OffscreenCanvas?: typeof OffscreenCanvas };
  if (!globals.OffscreenCanvas) return undefined;
  try {
    const source = await decodeImage(`data:image/png;base64,${base64}`);
    if (!source) return undefined;
    const canvas = new globals.OffscreenCanvas(source.width, source.height);
    const context = canvas.getContext("2d");
    if (!context) {
      source.close();
      return undefined;
    }
    (context as OffscreenCanvasRenderingContext2D).drawImage(source, 0, 0);
    source.close();
    return await base64OfBlob(await canvas.convertToBlob({ type: "image/jpeg", quality }));
  } catch {
    return undefined;
  }
}

/**
 * A whole-viewport picture as the JPEG it leaves as (012 change log 2026-10-17, R-281).
 *
 * Each step encodes the same lossless source again rather than the previous JPEG, so a low quality
 * is one loss and not fourteen. The last step is handed back even when it is still over the budget:
 * whether that is refused is the caller's decision, made in one place for both tools that take a
 * whole picture. No canvas leaves the picture as it was, and says so.
 */
async function asViewportJpeg(
  image: CapturedImage,
  encode: (base64: string, quality: number) => Promise<string | undefined>,
): Promise<CapturedImage> {
  let encoded: string | undefined;
  for (let hundredths = JPEG_FIRST_QUALITY; hundredths >= JPEG_LAST_QUALITY; hundredths -= JPEG_QUALITY_STEP) {
    const attempt = await encode(image.data, hundredths / 100).catch(() => undefined);
    if (attempt === undefined) break;
    encoded = attempt;
    if (attempt.length <= SCREENSHOT_MAX_BASE64_CHARS) break;
  }
  return encoded === undefined ? image : { ...image, data: encoded, mimeType: "image/jpeg" };
}

/**
 * Where the viewport sits in the document, in CSS pixels (012/S2c F3, measured as R-174).
 *
 * Zero for a page that has not been scrolled, which is why the defect this fixes was invisible for
 * a whole slice. A measurement that fails is answered as zero rather than refused: an unshifted
 * clip is the right clip for most pages, and no picture at all is worse than the picture the agent
 * would have got anyway.
 *
 * One that does not answer within the shot's bound is not that (#93, review round 1 I1): it is taken
 * inside the window's turn, so it is bounded, and the page may still be scrolled - an unshifted clip
 * would be an `ok` picture of somewhere else, which the agent then aims by. So the `CaptureTimeout`
 * keeps its mark and fails the picture, and its caller answers the page as not responding.
 */
async function viewportOffset(send: CaptureSend, tabId: number): Promise<{ x: number; y: number }> {
  let metrics: Record<string, unknown>;
  try {
    metrics = await boundedShot(send(tabId, "Page.getLayoutMetrics"));
  } catch (error) {
    if (error instanceof CaptureTimeout) throw error;
    return { x: 0, y: 0 };
  }
  const visual = (metrics as { cssVisualViewport?: { pageX?: unknown; pageY?: unknown } } | undefined)?.cssVisualViewport;
  return {
    x: typeof visual?.pageX === "number" ? visual.pageX : 0,
    y: typeof visual?.pageY === "number" ? visual.pageY : 0,
  };
}

/**
 * One picture of an emulated viewport, over the attachment that emulation holds (012, R-171).
 *
 * `fromSurface` because the tab has only just been brought to the front and the composited surface
 * is what the emulated viewport was laid out on. The clip carries the scale, so the browser does
 * the shrinking and the worker never decodes a 2 560x1 440 PNG to throw most of it away.
 *
 * The clip is shifted by the scroll position (R-174): CDP measures a clip from the top-left of the
 * *document*, while every coordinate this product speaks - a region, a click, a ref's box - is
 * measured from the top-left of the viewport. Without the shift a screenshot of a scrolled page is
 * a picture of somewhere the agent is not looking, and usually of nothing at all.
 *
 * An answer with no data throws rather than falling back to the visible tab: under emulation that
 * fallback is a picture of the window, which is not what was asked about.
 */
export async function captureThroughProtocol(input: {
  send: CaptureSend;
  tabId: number;
  clip: CaptureRegion;
  scale: number;
  /** Clip units per CSS pixel of scroll offset: the page zoom under emulation; 1 when absent. */
  pageScale?: number;
}): Promise<string> {
  const measured = await viewportOffset(input.send, input.tabId);
  // The offset is the page's own, in CSS pixels, and the clip is in the emulation's units (measured
  // 2026-10-18: scrolled to 400 at 125 %, a clip at y 500 matches the picture with no clip, y 400
  // shows 100 px of blank above it). At zoom 1 the two are the same.
  const factor = input.pageScale ?? 1;
  const offset = { x: Math.round(measured.x * factor), y: Math.round(measured.y * factor) };
  const shot = await boundedShot(
    input.send(input.tabId, "Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      clip: {
        x: input.clip.x + offset.x,
        y: input.clip.y + offset.y,
        width: input.clip.width,
        height: input.clip.height,
        scale: input.scale,
      },
    }),
  );
  const data = shot["data"];
  if (typeof data !== "string" || data.length === 0) {
    throw new Error("the protocol capture answered no image");
  }
  return data;
}

/** A surface capture that did not answer within `SURFACE_CAPTURE_TIMEOUT_MS` (031/T940). */
export class SurfaceCaptureTimeout extends Error {
  constructor() {
    super("surface-capture-timed-out");
    this.name = "SurfaceCaptureTimeout";
  }
}

/**
 * The tab's viewport off its own surface, as a PNG data url (031/T940, D-031-10).
 *
 * Unclipped, so it is the picture `captureVisibleTab` takes - the viewport at the display's density -
 * and the caller's fitting and cropping apply to it unchanged. Bounded: R-462's failure is a
 * command that never answers, and its late answer settles a promise nobody reads any more.
 */
async function captureSurface(send: CaptureSend, tabId: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const shot = await Promise.race([
      send(tabId, "Page.captureScreenshot", { format: "png", fromSurface: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new SurfaceCaptureTimeout()), SURFACE_CAPTURE_TIMEOUT_MS);
      }),
    ]);
    const data = shot["data"];
    if (typeof data !== "string" || data.length === 0) throw new Error("the surface capture answered no image");
    return `data:image/png;base64,${data}`;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Captures one tab, activating it first when it is not the one its window is showing.
 *
 * Which tab gets the front back afterwards is read here, when the picture's window turn starts
 * (#93): the tab the window shows at that moment. A caller's listing is older - another picture in
 * the window may have held the turn meanwhile - so `restoreTabId` is only used when the window
 * could not be asked. The same reading settles whether anything is brought forward: a tab the
 * caller listed as background that is in front by then is photographed where it is.
 *
 * The tab itself is read again then too (#95), and whether it is in front comes from that, not from
 * the listing: a tab listed in front that is no longer is brought forward and the window's tab put
 * back. A tab found in another window is refused (`CaptureNotOfTab`) with nothing moved in either
 * window - the caller's frame and path were chosen for the window it listed. A tab that cannot be
 * read is taken as the caller listed it. A picture that takes no window's turn (a surface picture of
 * a tab already in front) reads nothing again. The displacement happens on both paths: a
 * background tab's surface may be stale, and a picture of a stale surface is a picture of what the
 * page used to say.
 *
 * A whole viewport is then encoded as the JPEG it leaves as (R-281) - after the owner's tab is
 * back, since the encode needs nothing of the window. A region is handed back as the PNG it is.
 */
export async function captureTab(input: CaptureInput, deps: CaptureDeps = {}): Promise<CapturedImage> {
  const image = await capturePicture(input, deps);
  return input.region || input.lossless ? image : asViewportJpeg(image, deps.encodeJpeg ?? encodeJpegWithCanvas);
}

export type CaptureInput = {
  tabId: number;
  windowId: number;
  /**
   * Whether the caller found the tab already the active one of its window. For a picture that waits
   * for its window's turn this is read again when the turn starts (#93, #95) and that answer wins;
   * the listing is used when the tab cannot be asked.
   */
  isActive: boolean;
  /**
   * Refuse the picture (`CaptureNotInFront`) when the tab is found not in front as the window's turn
   * starts, instead of bringing it forward and putting the window's tab back (#101). For a caller that
   * must never move the owner's window - the side panel's "Screenshot of this tab"; an agent's picture
   * leaves it off.
   */
  onlyInFront?: boolean;
  /**
   * The tab the caller saw in front: put back only when the window cannot be asked at turn start
   * (#93); otherwise the window's own answer is.
   */
  restoreTabId?: number;
  region?: CaptureRegion;
  /** The CSS size the region is asked in, and that the picture is of (012/FR-163). */
  frame?: CaptureFrame;
  /** How much of the picture's own pixels to keep, 0.1 to 1 (012/FR-162). */
  scale?: number;
  /** Which capture to take; the default is the one that needs no debugger. */
  path?: CapturePath;
  /**
   * Hand a whole viewport back as the PNG it was taken as (R-281): for a caller that encodes the
   * picture itself and is not bound by the agent's frame budget - the recorder's fallback frame.
   */
  lossless?: boolean;
};

/** The lossless picture, at the size the answer will have; every branch here is a PNG. */
async function capturePicture(input: CaptureInput, deps: CaptureDeps): Promise<CapturedImage> {
  const capture = deps.captureVisibleTab ?? captureWithChrome;
  // Without a `send` there is nothing to take a protocol picture over, so the tab is photographed
  // the way every other tab is: honest about the path, rather than failing the call.
  const path: CapturePath =
    (input.path?.kind === "protocol" || input.path?.kind === "surface") && deps.send
      ? input.path
      : { kind: "visible-tab" };
  /**
   * 042 review round 1, CR-I1: the visible-tab picture is of whatever the window shows, so it is only
   * kept when the window showed the named tab on both sides of it. Everything else - a tab another
   * capture brought forward, a tab Chrome closed under the call and replaced with its neighbour - is
   * a picture of a tab nobody asked for, and is thrown away as a capture that failed.
   */
  const isShowing = deps.isShowing ?? isShowingWithChrome;
  const showing = () => isShowing(input.tabId, input.windowId).catch(() => false);
  const captureShowing = async (): Promise<string> => {
    if (!(await showing())) throw new CaptureNotOfTab();
    const dataUrl = await boundedShot(capture(input.windowId));
    if (!(await showing())) throw new CaptureNotOfTab();
    return dataUrl;
  };
  // A picture that changes or reads which tab the window shows takes the window's turn; one taken
  // off the tab's own surface, of a tab already in front, changes nothing and waits for nothing.
  const takesWindowTurn = !input.isActive || path.kind === "visible-tab";
  const take = () => capturePictureInWindow(input, deps, path, captureShowing, takesWindowTurn);
  return takesWindowTurn ? inWindowTurn(input.windowId, take) : take();
}

/**
 * `readTab` is for a picture that takes its window's turn: the tab is read again as the turn starts
 * (#95). A picture that takes no turn changes nothing and reads nothing again.
 */
async function capturePictureInWindow(
  input: CaptureInput,
  deps: CaptureDeps,
  path: CapturePath,
  captureShowing: () => Promise<string>,
  readTab: boolean,
): Promise<CapturedImage> {
  const mimeType = "image/png" as const;
  const activate = deps.activateTab ?? activateWithChrome;
  const crop = deps.crop ?? cropWithCanvas;
  const measure = deps.measure ?? measureWithCanvas;
  const scale = input.scale ?? 1;

  // #95: the tab as it is now, inside the turn - whether it is in front comes from this, not from the
  // caller's earlier listing. A tab that cannot be read is taken as the caller listed it, and fails
  // below the way a closed tab does. One found in another window is refused: the caller measured the
  // frame, and chose the path, for the window it listed the tab in, and a picture fitted or cropped to
  // that frame would be of another window's viewport. Nothing is moved in either window.
  const now = readTab
    ? await (deps.tabOf ?? tabWithChrome)(input.tabId).then(
        (tab) => tab,
        () => undefined,
      )
    : undefined;
  if (now !== undefined && now.windowId !== input.windowId) throw new CaptureNotOfTab();
  const isActive = now === undefined ? input.isActive : now.active;
  if (input.onlyInFront && !isActive) throw new CaptureNotInFront();

  // #93: what the window shows now, inside the turn - not the caller's earlier listing. Asked only
  // for a tab that is not in front; one found in front is never moved here.
  const front = isActive
    ? undefined
    : await (deps.activeTabOf ?? activeTabWithChrome)(input.windowId).then(
        (tabId) => ({ tabId }),
        () => undefined,
      );
  const bringForward = !isActive && front?.tabId !== input.tabId;
  const restoreTabId = front === undefined ? input.restoreTabId : front.tabId;

  if (bringForward) {
    await activate(input.tabId);
  }
  try {
    if (bringForward) {
      // Right after activation the surface may still be the one the tab was last painted with
      // (2026-10-11): one fresh frame first, through the channel the path already uses.
      const send = path.kind === "visible-tab" ? undefined : deps.send;
      const awaitFrame =
        deps.awaitFrame ??
        (send
          ? async (tabId: number) => {
              await send(tabId, "Runtime.evaluate", { expression: TWO_FRAMES_SOURCE, awaitPromise: true });
            }
          : awaitFrameWithScripting);
      await waitForFreshFrame(() => awaitFrame(input.tabId));
    }
    if (path.kind === "protocol" && deps.send) {
      // A whole viewport is asked for at its fitted size, so the browser does the shrinking
      // (2026-10-17); a region keeps the scale it was asked at (012 native density).
      const clipFrame = { width: path.clip.width, height: path.clip.height };
      const target = input.region ? undefined : viewportPictureSize(clipFrame, path.scale);
      const data = await captureThroughProtocol({
        send: deps.send,
        tabId: input.tabId,
        clip: path.clip,
        ...(path.pageScale === undefined ? {} : { pageScale: path.pageScale }),
        scale: target ? target.width / Math.max(clipFrame.width, 1) : path.scale,
      });
      const size = await measure(data);
      if (target && size && !sameSize(size, target)) {
        // A surface at a density the emulation did not state: brought to the fitted size here.
        const resized = await crop(`data:image/png;base64,${data}`, { frame: clipFrame, scale: path.scale });
        if (resized) {
          return { data: resized.data, mimeType, cropped: false, scale: path.scale, width: resized.width, height: resized.height };
        }
      }
      // A whole viewport that could not be measured is the size the clip asked for (review minor,
      // R-280): the browser draws a clip at exactly that, and an absent size would leave the
      // agent's points unmapped against a picture that was shrunk. A region keeps saying nothing.
      const answered = size ?? target;
      return {
        data,
        mimeType,
        // The clip *is* the region, applied by the browser: there is no partial answer here.
        cropped: input.region !== undefined,
        scale: path.scale,
        ...(answered === undefined ? {} : { width: answered.width, height: answered.height }),
      };
    }
    // 031: the surface is the same viewport picture, so from here on the two paths are one.
    const dataUrl =
      path.kind === "surface" && deps.send ? await captureSurface(deps.send, input.tabId) : await captureShowing();
    let measured: CaptureFrame | undefined;
    if (!input.region) {
      // The whole viewport, in the frame's CSS pixels and under the size budget (2026-10-17). A
      // picture that already is that size - a DPR 1 display, an ordinary window - goes back as it
      // was taken rather than through a canvas that would only re-encode it.
      measured = await measure(dataUrl);
      const base = input.frame ?? measured;
      const target = base === undefined ? undefined : viewportPictureSize(base, scale);
      if (measured && target && sameSize(measured, target)) {
        return {
          data: base64Of(dataUrl),
          mimeType,
          cropped: false,
          scale,
          width: measured.width,
          height: measured.height,
        };
      }
    }
    const cropped = await crop(dataUrl, {
      ...(input.frame === undefined ? {} : { frame: input.frame }),
      ...(input.region === undefined ? {} : { region: input.region }),
      scale,
    });
    return cropped === undefined
      ? // No canvas: the whole viewport, at the size it was taken, and both facts said out loud.
        {
          data: base64Of(dataUrl),
          mimeType,
          cropped: false,
          scale: 1,
          ...(measured === undefined ? {} : { width: measured.width, height: measured.height }),
        }
      : {
          data: cropped.data,
          mimeType,
          cropped: input.region !== undefined,
          scale,
          width: cropped.width,
          height: cropped.height,
        };
  } finally {
    // Always, including after a capture that threw: the owner's window is not the agent's to leave
    // showing a tab they did not choose.
    if (bringForward && restoreTabId !== undefined && restoreTabId !== input.tabId) {
      await activate(restoreTabId).catch(() => undefined);
    }
  }
}
