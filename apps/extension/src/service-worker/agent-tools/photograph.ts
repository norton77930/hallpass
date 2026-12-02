import { AGENT_015_REASON_OUTCOMES, WINDOW_MINIMIZED_HINT, type AgentNativeResponse } from "@hallpass/contracts";
import {
  CaptureNotOfTab,
  CaptureTimeout,
  captureTab,
  decideCapturePath,
  SurfaceCaptureTimeout,
  SCREENSHOT_MAX_BASE64_CHARS,
  type CaptureDeps,
  type CaptureFrame,
  type CapturePath,
  type CaptureRegion,
  type CaptureSend,
  type CapturedImage,
} from "../../chrome-adapters/capture.js";
import { queryTabSnapshots, tabContentSize, tabZoomFactor } from "../../chrome-adapters/tabs.js";
import { getWindowState } from "../../chrome-adapters/windows.js";
import type { AttachmentCallHold, AttachmentOutcome, InputUnavailableReason } from "./input.js";

/**
 * Photographing one tab by id (003/T036, 004/T139, 012/T311).
 *
 * `captureTab` is handed a window and whether the tab was in front; it reads the tab to put back
 * itself, when the window's turn starts (#93), and the tab listed in front here is only its
 * fallback. Somebody has to look the tab and its window up, and until now the only caller that did
 * was the `screenshot` tool. The position tool needs the same picture for two
 * reasons of its own (its `screenshot` action, and the crop the owner is shown around a point), so
 * the lookup lives here rather than in each of them: two copies of "which tab was the owner on"
 * is how a tool ends up leaving the owner's window showing the agent's page.
 *
 * The two refusals are the read path's own words, kept here so both callers give the same answer:
 * a tab Chrome no longer has is `tab-gone`, and the restricted pages `captureVisibleTab` refuses
 * are the ones FR-039 calls not readable.
 *
 * 012 adds the *frame*: the CSS size the picture is of, which is the emulated viewport when a
 * session gave the tab one and the tab's own content area otherwise. It is resolved here because
 * the same answer decides two things a caller cannot decide separately - which capture to take
 * (R-166: `captureVisibleTab` photographs the window, not an emulated viewport) and at what density
 * a region is cropped.
 */

export type PhotographDeps = {
  capture?: typeof captureTab;
  captureDeps?: CaptureDeps;
  listTabs?: typeof queryTabSnapshots;
  /**
   * The emulated size a session gave this tab, or nothing (012/FR-158).
   *
   * A record, never a measurement: reading it costs one `chrome.storage.session` get, while asking
   * the page would mean attaching a debugger to a tab nobody emulated - and a read attaches none.
   */
  currentViewport?: (tabId: number) => Promise<CaptureFrame | undefined>;
  /** One protocol command over the attachment the emulation already holds; the protocol path only. */
  send?: CaptureSend;
  /**
   * Makes sure there *is* an attachment to photograph an emulated tab over (012/S2c F2).
   *
   * The record outlives this worker (R-167), so a screenshot after an MV3 eviction knows the tab
   * is emulated while the attachment map is empty, and the protocol capture would be sent over
   * nothing. It is the viewport's own holder that is claimed - the emulation is entitled to the
   * attachment for as long as it lasts - and a tab Chrome refuses to attach says so in the
   * attachment's words rather than as a page that cannot be read.
   */
  ensureAttached?: (tabId: number) => Promise<AttachmentOutcome>;
  /** The tab's own content area; the frame of a tab nothing emulates, once divided by the zoom. */
  tabSize?: (tabId: number) => Promise<CaptureFrame | undefined>;
  /** The tab's page zoom (R-282); unknown is no frame, never 100 % (2026-10-18). */
  tabZoom?: (tabId: number) => Promise<number | undefined>;
  /**
   * This capture's hold on the tab's attachment (031/T940, T945, R-466): acquired before a picture
   * that goes over the attachment and done once it is taken, so no idle release lands inside it.
   *
   * It is also what turns on photographing without fronting (D-031-10): a caller that cannot hold
   * the attachment - the recorder's fallback frame - keeps the pre-031 paths exactly.
   */
  hold?: (tabId: number) => Promise<AttachmentCallHold>;
  /** The window's state (031/T942, R-463); `chrome.windows.get` by default. */
  windowState?: (windowId: number) => Promise<string | undefined>;
};

/** What the picture will be of, and therefore which capture takes it. */
export type CaptureFrameFacts = {
  /**
   * The CSS size, when it is knowable. Absent is a real answer - Chrome sizes no tab in a window it
   * is still creating - and the caller crops at density 1 and says the frame is unknown rather than
   * inventing one.
   */
  frame?: CaptureFrame;
  /**
   * Under emulation, the area the protocol capture takes: the emulation record, in the units a CDP
   * `clip` is measured in (2026-10-18, measured: a 400x640 clip at 125 % shows only the top-left
   * 80 % of a 500x800 override). The frame is that over the zoom, so the two differ by the zoom and
   * the picture's ratio to the frame is the real one. Absent when nothing is emulated.
   */
  capture?: CaptureFrame;
  /** Under emulation, the page zoom the frame was divided by: clip units per CSS pixel. */
  zoom?: number;
  /** True when a session's `viewport set` is what the frame is: the protocol path (R-166). */
  emulated: boolean;
};

export type PhotographOutcome =
  | { ok: true; image: CapturedImage; frame?: CaptureFrame }
  | { ok: false; reason: "tab-gone" | "capture-refused" }
  /** #93: the picture did not come back within its bound - the page did not respond, nothing refused it. */
  | { ok: false; reason: "page-not-responding" }
  /** The pre-capture check said the tab is no longer on the call's site; nothing was captured. */
  | { ok: false; reason: "site-moved" }
  | { ok: false; reason: "input-unavailable"; unavailableReason: InputUnavailableReason }
  /** 031 R-463, FR-480: the tab's window is minimized and its surface could not be photographed. */
  | { ok: false; reason: "window-minimized" };

/**
 * The answer both picture tools give a `window-minimized` outcome (031, contracts/capture.md): the
 * refusal and the sentence the agent relays, so the person - not Hallpass - restores the window.
 */
export function windowMinimizedAnswer(callId: string): AgentNativeResponse {
  return {
    callId,
    outcome: "failed",
    reason: "window-minimized",
    refusal: { reason: "window-minimized" },
    hint: WINDOW_MINIMIZED_HINT,
  };
}

/**
 * What the agent is told when a screenshot ran out of time (#93, #95). The capture's own bound is not
 * the page's 10 s, so unlike the binding's hint it names no number: the picture was not taken in time,
 * the page is still open, and the same call may work again.
 */
export const SCREENSHOT_NOT_TAKEN_HINT =
  "The screenshot was not taken in time; the page is still open. Retry the call, or read the page instead.";

/** The answer both picture tools give a `page-not-responding` outcome: the reason and the capture's hint. */
export function pageNotRespondingShotAnswer(callId: string): AgentNativeResponse {
  return {
    callId,
    outcome: AGENT_015_REASON_OUTCOMES["page-not-responding"],
    reason: "page-not-responding",
    hint: SCREENSHOT_NOT_TAKEN_HINT,
  };
}

/**
 * The scale that would have fitted, for the refusal to name (012/FR-162, R-171).
 *
 * A picture shrinks with the *area*, so the linear scale that fits is the square root of the ratio
 * the payload is over by; rounded **down** to a tenth, because a hint that lands a hair over the
 * ceiling is a second refusal. It is the whole reason the refusal is worth reading: an agent told
 * "too large" learns nothing, and an agent told "retry with scale 0.5" has its next call written.
 *
 * Relative to the scale the picture was taken at (2026-10-17, R-280): a picture still too large at
 * 0.5 needs less than 0.5, and a hint computed as if it had been 1 would name a scale that is no
 * smaller than the one that just failed.
 */
function fittingScale(length: number, usedScale: number): number {
  return Math.max(Math.floor(usedScale * Math.sqrt(SCREENSHOT_MAX_BASE64_CHARS / length) * 10) / 10, 0.1);
}

/**
 * Why a picture may not be sent, or nothing (012/FR-162; R-281).
 *
 * One function for both tools that hand back a picture - the `screenshot` tool and the `computer`
 * action - so a picture still over the frame budget at the lowest JPEG quality is refused with one
 * reason, whichever tool took it, rather than sent as a frame that breaks the link.
 */
export function screenshotTooLarge(image: Pick<CapturedImage, "data" | "scale">): string | undefined {
  if (image.data.length <= SCREENSHOT_MAX_BASE64_CHARS) return undefined;
  return `screenshot-too-large; retry with scale ≤ ${fittingScale(image.data.length, image.scale)}`;
}

/** The frame, asked for before anything is photographed so a region can be refused against it. */
export async function captureFrameFacts(tabId: number, deps: PhotographDeps = {}): Promise<CaptureFrameFacts> {
  const emulated = deps.currentViewport ? await deps.currentViewport(tabId).catch(() => undefined) : undefined;
  const size = emulated ?? (await (deps.tabSize ?? tabContentSize)(tabId).catch(() => undefined));
  if (size === undefined) return { emulated: false };
  // Neither size follows page zoom, the page's CSS width does (measured, R-282; under emulation
  // 2026-10-18: a 500x800 override at 125 % lays out 400x640): the frame is the page's, so a
  // picture, a crop density and a mapped point all agree under zoom. Only the size is taken from
  // the emulation record: it also names the session and the tab, and neither is the agent's
  // business in a picture's answer (012 gate run 1 leaked the whole record as `frame`).
  const zoom = await (deps.tabZoom ?? tabZoomFactor)(tabId).catch(() => undefined);
  // A zoom nobody could read is not 100 % (2026-10-18): that would refuse a space stored at 125 %
  // as "zoom changed", or map a picture taken blind about a quarter off. No frame is the honest
  // answer, as for a tab nobody could size.
  if (zoom === undefined) return { emulated: emulated !== undefined };
  const frame =
    zoom === 1
      ? { width: size.width, height: size.height }
      : { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) };
  return emulated === undefined
    ? { frame, emulated: false }
    : { frame, capture: { width: size.width, height: size.height }, zoom, emulated: true };
}

/** A region in the frame's CSS pixels as a clip in the capture's units; the far edge is rounded, as a point is. */
function scaleRegion(region: CaptureRegion, zoom: number): CaptureRegion {
  if (zoom === 1) return region;
  const x = Math.round(region.x * zoom);
  const y = Math.round(region.y * zoom);
  return {
    x,
    y,
    width: Math.max(Math.round((region.x + region.width) * zoom) - x, 1),
    height: Math.max(Math.round((region.y + region.height) * zoom) - y, 1),
  };
}

export async function photographTab(
  input: {
    tabId: number;
    region?: CaptureRegion;
    /** 0.1 to 1; absent is the whole picture, which is what every caller before 012 asked for. */
    scale?: number;
    /** Already resolved by the caller that had to refuse a region against it; resolved here if not. */
    facts?: CaptureFrameFacts;
    /**
     * Asked immediately before the capture (014 change log 2026-10-11): `false` takes no picture.
     * After the attachment is claimed and before the tab is brought forward, so a refused picture
     * costs the owner no flicker of their window either.
     */
    beforeCapture?: () => Promise<boolean>;
    /** The whole viewport as a PNG rather than the agent's JPEG (R-281); see `CaptureInput`. */
    lossless?: boolean;
  },
  deps: PhotographDeps = {},
): Promise<PhotographOutcome> {
  const listTabs = deps.listTabs ?? queryTabSnapshots;
  const capture = deps.capture ?? captureTab;
  const tabs = await listTabs();
  const tab = tabs.find((candidate) => candidate.id === input.tabId);
  if (!tab) {
    return { ok: false, reason: "tab-gone" };
  }
  const facts = input.facts ?? (await captureFrameFacts(input.tabId, deps));
  const scale = input.scale ?? 1;
  // An emulated tab whose frame could not be worked out has no picture the worker can vouch for:
  // the window's own capture would be of the owner's page, not of the viewport the session chose.
  if (facts.emulated && (facts.frame === undefined || facts.capture === undefined)) return { ok: false, reason: "capture-refused" };
  if (facts.emulated && deps.ensureAttached) {
    // Before the tab is brought forward: a picture that cannot be taken must not cost the owner a
    // flicker of their window first (012/S2c F2).
    const attached = await deps.ensureAttached(input.tabId);
    if (!attached.ok) {
      return { ok: false, reason: "input-unavailable", unavailableReason: attached.unavailableReason };
    }
  }
  // A region is asked in the frame's CSS pixels; a protocol clip is in the capture's units.
  const clipRegion =
    facts.emulated && facts.zoom !== undefined && input.region
      ? scaleRegion(input.region, facts.zoom)
      : input.region;
  /**
   * 031 (T940, T942, R-462..R-464): which picture, by what the tab and its window are. Only a caller
   * that can hold the attachment photographs without fronting, and the window's state is read for
   * it - never changed: a minimized window is photographed where it is, or reported.
   */
  const canHold = !facts.emulated && deps.hold !== undefined && deps.send !== undefined;
  const windowState = canHold
    ? await (deps.windowState ?? getWindowState)(tab.windowId).catch(() => undefined)
    : undefined;
  const minimized = windowState === "minimized";
  let path: CapturePath = decideCapturePath(
    facts.emulated ? facts.capture : undefined,
    clipRegion,
    scale,
    facts.zoom,
    canHold ? { active: tab.active, windowState } : undefined,
  );
  // R-466: a picture taken over the attachment holds it for exactly as long as it takes, so an
  // idle release cannot land inside it. The visible-tab picture attaches nothing and holds nothing.
  const held =
    path.kind !== "visible-tab" && deps.hold
      ? await deps.hold(input.tabId).catch(
          (): AttachmentCallHold => ({ outcome: { ok: false, unavailableReason: "detached" }, done: () => undefined }),
        )
      : undefined;
  try {
    if (held && !held.outcome.ok) {
      // An emulated viewport has no other honest picture: the attachment's refusal, in its words.
      if (path.kind === "protocol") {
        return { ok: false, reason: "input-unavailable", unavailableReason: held.outcome.unavailableReason };
      }
      // R-464: no attachment means the pre-031 picture - except of a window that is not on screen.
      if (minimized) return { ok: false, reason: "window-minimized" };
      path = { kind: "visible-tab" };
    }
    if (input.beforeCapture && !(await input.beforeCapture())) return { ok: false, reason: "site-moved" };
    // Whoever the window showed at the listing: `captureTab` asks the window again when its turn
    // starts (#93) and puts back that tab; this one only when the window cannot be asked.
    const displaced = tabs.find((candidate) => candidate.windowId === tab.windowId && candidate.active);
    const shoot = (chosen: CapturePath) =>
      capture(
        {
          tabId: input.tabId,
          windowId: tab.windowId,
          isActive: tab.active,
          ...(displaced && displaced.id !== input.tabId ? { restoreTabId: displaced.id } : {}),
          ...(input.region === undefined ? {} : { region: input.region }),
          ...(facts.frame === undefined ? {} : { frame: facts.frame }),
          scale,
          path: chosen,
          ...(input.lossless ? { lossless: true } : {}),
        },
        {
          ...(deps.captureDeps ?? {}),
          ...(deps.send ? { send: deps.send } : {}),
        },
      );
    const taken = (image: CapturedImage): PhotographOutcome => ({
      ok: true,
      image,
      ...(facts.frame === undefined ? {} : { frame: facts.frame }),
    });
    // #95: whether a shot ran out of time on the way. The fallback below can fail for another
    // reason, and that later error must not hide the timeout.
    let timedOut = false;
    try {
      return taken(await shoot(path));
    } catch (error) {
      // The protocol and visible-tab pictures have no second route: under emulation the window's
      // picture is not of the viewport (012), and the visible tab *is* the fallback.
      if (path.kind !== "surface") return failedShot(error);
      // #102: the tab is no longer in the window it was listed in (found at the turn's start), so the
      // window being minimized is not the cause and "restore the window" would point at the wrong one.
      if (error instanceof CaptureNotOfTab) return failedShot(error);
      timedOut = ranOutOfTime(error);
    }
    // D-031-11 as amended: a minimized window's surface failed or did not answer in time. The
    // owner restores the window; Hallpass does not.
    if (minimized) return { ok: false, reason: "window-minimized" };
    // R-464: the surface failed on a window that is on screen, so the pre-031 picture is tried. It is
    // free while the tab is still in front; if the owner has moved to another tab since (a surface
    // that ran out of time takes seconds), `captureTab` brings the tab forward for it and puts the
    // window's tab back, as it does for any background tab.
    try {
      return taken(await shoot({ kind: "visible-tab" }));
    } catch (error) {
      return failedShot(error, timedOut);
    }
  } finally {
    held?.done();
  }
}

function ranOutOfTime(error: unknown): boolean {
  return error instanceof CaptureTimeout || error instanceof SurfaceCaptureTimeout;
}

/**
 * A shot that threw, as the outcome that ends the call (#93): one that ran out its bound is the page
 * not responding; anything else - Chrome's refusal, a picture of another tab - is `capture-refused`.
 * `earlierTimeout` is a shot of this call that already ran out its bound (#95): the surface picture
 * timing out and the visible-tab fallback then failing for another reason is still a call a shot ran
 * out of time on.
 */
function failedShot(error: unknown, earlierTimeout = false): PhotographOutcome {
  return earlierTimeout || ranOutOfTime(error)
    ? { ok: false, reason: "page-not-responding" }
    : { ok: false, reason: "capture-refused" };
}
