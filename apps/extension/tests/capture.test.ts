import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CaptureNotInFront,
  CaptureNotOfTab,
  CaptureTimeout,
  captureTab,
  captureThroughProtocol,
  cropRect,
  decideCapturePath,
  FRESH_FRAME_CAP_MS,
  SCREENSHOT_MAX_AREA_PX,
  SCREENSHOT_MAX_BASE64_CHARS,
  SCREENSHOT_MAX_EDGE_PX,
  SURFACE_CAPTURE_TIMEOUT_MS,
  viewportPictureSize,
  type CropRequest,
} from "../src/chrome-adapters/capture.js";

/**
 * 012/T310 - what the picture is of, and in whose pixels (US2, FR-158, FR-162, FR-163, R-171).
 *
 * The numbers are R-166's measurement rather than round ones: a 1 200x800 window on a DPR 1.25
 * display reports a 1 187x707 viewport and photographs 1 484x884. That ratio is the whole point -
 * a region asked for in the CSS pixels the agent can see is cropped 25 % short if it is applied to
 * the image directly, which is what this worker did until now.
 *
 * The path table is the other half. Under an emulated viewport `captureVisibleTab` photographs the
 * *window* (R-166), so the picture has to come over the attachment the emulation already holds;
 * with no emulation nothing attaches a debugger, because a read never does.
 */

/** What the page reports, in CSS pixels: the frame every region is asked in. */
const FRAME = { width: 1187, height: 707 };
/** What `captureVisibleTab` hands back for that frame at DPR 1.25. */
const IMAGE = { width: 1484, height: 884 };
const REGION = { x: 100, y: 200, width: 300, height: 100 };

/**
 * Every picture here is of window 9, and the tests below this file's last block are about what the
 * picture is, not which tab the window shows: so the window shows whichever tab it is asked about
 * (042 review round 1 asks it on both sides of every visible-tab picture). The block that is about
 * that question injects its own answer.
 */
beforeEach(() => {
  (globalThis as { chrome?: unknown }).chrome = {
    tabs: { get: async (tabId: number) => ({ id: tabId, active: true, windowId: 9 }) },
  };
});

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

/**
 * The tab as it is when its turn starts (#95), for a test whose caller listed it in the background: the
 * stub above answers "in front" for every tab, which is what the showing-check wants, and the turn's own
 * reading of the tab would otherwise take that for the tab having come to the front.
 */
const IN_BACK = async () => ({ windowId: 9, active: false });

describe("T310 capture geometry", () => {
  it("crops a region at the picture's own density", () => {
    expect(cropRect(FRAME, IMAGE, REGION, 1)).toEqual({
      x: 125,
      y: 250,
      width: 375,
      height: 125,
      outWidth: 375,
      outHeight: 125,
    });
  });

  it("applies the scale in the same pass, and never below one pixel", () => {
    const rect = cropRect(FRAME, IMAGE, REGION, 0.5);

    expect({ outWidth: rect.outWidth, outHeight: rect.outHeight }).toEqual({ outWidth: 188, outHeight: 63 });
    // A region small enough that a tenth of it rounds to nothing is still a picture of something.
    expect(cropRect(FRAME, IMAGE, { x: 0, y: 0, width: 1, height: 1 }, 0.1).outWidth).toBe(1);
  });

  it("scales the whole picture when no region was asked for, from the frame's own pixels", () => {
    // 2026-10-17: a whole-viewport picture is drawn out at the frame's CSS size before the scale
    // applies, so half of it is half of 1 187x707 - not half of the display's 1 484x884.
    expect(cropRect(FRAME, IMAGE, undefined, 0.5)).toEqual({
      x: 0,
      y: 0,
      width: 1484,
      height: 884,
      outWidth: 593,
      outHeight: 353,
    });
  });

  it("takes the protocol path for an emulated tab and the visible tab for every other", () => {
    const record = { width: 2560, height: 1440 };

    expect(decideCapturePath(record, undefined, 1)).toEqual({
      kind: "protocol",
      clip: { x: 0, y: 0, width: 2560, height: 1440 },
      scale: 1,
    });
    expect(decideCapturePath(record, REGION, 0.5)).toEqual({ kind: "protocol", clip: REGION, scale: 0.5 });
    expect(decideCapturePath(undefined, REGION, 0.5)).toEqual({ kind: "visible-tab" });
  });

  it("sends one clipped capture over the attachment", async () => {
    const sent: Array<{ tabId: number; method: string; params?: Record<string, unknown> }> = [];

    const data = await captureThroughProtocol({
      send: async (tabId, method, params) => {
        sent.push({ tabId, method, ...(params === undefined ? {} : { params }) });
        return { data: "cHJvdG9jb2w=" };
      },
      tabId: 7,
      clip: REGION,
      scale: 0.5,
    });

    expect(sent).toEqual([
      // Where the viewport sits in the document has to be asked for first (R-174): a clip is in
      // document coordinates, and the page tells nobody it scrolled.
      { tabId: 7, method: "Page.getLayoutMetrics" },
      {
        tabId: 7,
        method: "Page.captureScreenshot",
        // `fromSurface` because the tab was only just brought to the front; the composited
        // surface is what the emulated viewport was laid out on.
        params: { format: "png", fromSurface: true, clip: { x: 100, y: 200, width: 300, height: 100, scale: 0.5 } },
      },
    ]);
    expect(data).toBe("cHJvdG9jb2w=");
  });

  /**
   * 012/S2c F3, measured as R-174: a CDP `clip` is in **document** coordinates, not viewport ones.
   *
   * On a page scrolled a thousand pixels down, a clip at y 0 photographs the top of the document -
   * blank, usually - and the agent is handed a picture of somewhere it is not looking. Every other
   * coordinate this product speaks is viewport-relative (a region, a click, a ref's box), so the
   * shift belongs here, once, where the clip is built.
   */
  it("shifts the clip by where the viewport sits in the document", async () => {
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];

    await captureThroughProtocol({
      send: async (_tabId, method, params) => {
        sent.push({ method, ...(params === undefined ? {} : { params }) });
        return method === "Page.getLayoutMetrics"
          ? { cssVisualViewport: { pageX: 0, pageY: 1000 } }
          : { data: "cHJvdG9jb2w=" };
      },
      tabId: 7,
      clip: REGION,
      scale: 1,
    });

    expect(sent.at(-1)).toEqual({
      method: "Page.captureScreenshot",
      params: { format: "png", fromSurface: true, clip: { x: 100, y: 1200, width: 300, height: 100, scale: 1 } },
    });
  });

  it("shifts the clip by the offset in the emulation's units, which are CSS pixels times the zoom (2026-10-18)", async () => {
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const send: Parameters<typeof captureThroughProtocol>[0]["send"] = async (_tabId, method, params) => {
      sent.push({ method, ...(params === undefined ? {} : { params }) });
      return method === "Page.getLayoutMetrics"
        ? { cssVisualViewport: { pageX: 80, pageY: 400 } }
        : { data: "cHJvdG9jb2w=" };
    };
    const clip = { x: 0, y: 0, width: 500, height: 800 };

    // Measured on Chromium 151, 500x800 override at 125 %, scrolled to 400: y 500 matches the
    // picture with no clip, y 400 shows 100 px of blank above it.
    await captureThroughProtocol({ send, tabId: 7, clip, scale: 1, pageScale: 1.25 });
    expect(sent.at(-1)?.params).toEqual({
      format: "png",
      fromSurface: true,
      clip: { x: 100, y: 500, width: 500, height: 800, scale: 1 },
    });

    // At zoom 1 nothing moves.
    await captureThroughProtocol({ send, tabId: 7, clip, scale: 1 });
    expect(sent.at(-1)?.params).toEqual({
      format: "png",
      fromSurface: true,
      clip: { x: 80, y: 400, width: 500, height: 800, scale: 1 },
    });
  });

  it("carries the zoom on the protocol path only when it is not 1", () => {
    const record = { width: 500, height: 800 };
    expect(decideCapturePath(record, undefined, 1, 1.25)).toMatchObject({ kind: "protocol", pageScale: 1.25 });
    expect(decideCapturePath(record, undefined, 1, 1)).not.toHaveProperty("pageScale");
  });

  it("photographs the viewport's own top-left when the page cannot be measured", async () => {
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];

    await captureThroughProtocol({
      send: async (_tabId, method, params) => {
        if (method === "Page.getLayoutMetrics") throw new Error("the page went away mid-shot");
        sent.push({ method, ...(params === undefined ? {} : { params }) });
        return { data: "cHJvdG9jb2w=" };
      },
      tabId: 7,
      clip: REGION,
      scale: 1,
    });

    // A failed measurement is not a failed picture: an unshifted clip is right for every page that
    // has not been scrolled, which is most of them, and it is the honest thing to send.
    expect(sent).toEqual([
      {
        method: "Page.captureScreenshot",
        params: { format: "png", fromSurface: true, clip: { x: 100, y: 200, width: 300, height: 100, scale: 1 } },
      },
    ]);
  });

  it("photographs an emulated tab over the attachment, and still puts the owner's tab back", async () => {
    const activated: number[] = [];

    const image = await captureTab(
      {
        tabId: 7,
        windowId: 9,
        isActive: false,
        restoreTabId: 1,
        region: REGION,
        frame: { width: 2560, height: 1440 },
        scale: 0.5,
        path: decideCapturePath({ width: 2560, height: 1440 }, REGION, 0.5),
      },
      {
        captureVisibleTab: async () => {
          throw new Error("under emulation this photographs the window, not the viewport");
        },
        tabOf: IN_BACK,
        activateTab: async (tabId) => void activated.push(tabId),
        send: async () => ({ data: "cHJvdG9jb2w=" }),
        measure: async () => ({ width: 150, height: 50 }),
      },
    );

    expect(image).toEqual({ data: "cHJvdG9jb2w=", mimeType: "image/png", cropped: true, scale: 0.5, width: 150, height: 50 });
    expect(activated).toEqual([7, 1]);
  });

  it("hands back the whole picture, unscaled and saying so, when the worker cannot crop", async () => {
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, region: REGION, frame: FRAME, scale: 0.5 },
      {
        captureVisibleTab: async () => "data:image/png;base64,aVZCT1J3MEtHZ28=",
        activateTab: async () => undefined,
        // What a worker without `OffscreenCanvas` answers: a picture of the whole viewport, at the
        // size it was taken, rather than a picture of the wrong rectangle.
        crop: async () => undefined,
      },
    );

    expect(image).toEqual({ data: "aVZCT1J3MEtHZ28=", mimeType: "image/png", cropped: false, scale: 1 });
  });
});

/**
 * A background tab brought forward is photographed after one fresh frame (2026-10-11). Right after
 * activation the surface may still be the one the tab was last painted with, so the capture waits -
 * at most `FRESH_FRAME_CAP_MS` - for the page to paint; a tab already in front does not wait.
 */
describe("a background tab's picture waits for a paint", () => {
  it("waits for a frame between bringing the tab forward and taking the picture", async () => {
    const steps: string[] = [];
    await captureTab(
      { tabId: 7, windowId: 9, isActive: false, restoreTabId: 1 },
      {
        tabOf: IN_BACK,
        activateTab: async (tabId) => void steps.push(`activate ${tabId}`),
        awaitFrame: async (tabId) => void steps.push(`frame ${tabId}`),
        captureVisibleTab: async () => (steps.push("capture"), "data:image/png;base64,QUJD"),
        measure: async () => undefined,
      },
    );
    expect(steps).toEqual(["activate 7", "frame 7", "capture", "activate 1"]);
  });

  it("does not wait for a tab already in front", async () => {
    const steps: string[] = [];
    await captureTab(
      { tabId: 7, windowId: 9, isActive: true },
      {
        activateTab: async (tabId) => void steps.push(`activate ${tabId}`),
        awaitFrame: async (tabId) => void steps.push(`frame ${tabId}`),
        captureVisibleTab: async () => (steps.push("capture"), "data:image/png;base64,QUJD"),
        measure: async () => undefined,
      },
    );
    expect(steps).toEqual(["capture"]);
  });

  it("takes the picture anyway when no frame comes, or the wait fails", async () => {
    for (const awaitFrame of [() => new Promise<void>(() => undefined), async () => Promise.reject(new Error("no page"))]) {
      const started = Date.now();
      const image = await captureTab(
        { tabId: 7, windowId: 9, isActive: false },
        {
          tabOf: IN_BACK,
          activateTab: async () => undefined,
          awaitFrame,
          captureVisibleTab: async () => "data:image/png;base64,QUJD",
          measure: async () => undefined,
        },
      );
      expect(image.data).toBe("QUJD");
      expect(Date.now() - started).toBeLessThan(FRESH_FRAME_CAP_MS + 500);
    }
  });

  it("asks the page for its frame over the attachment on the protocol path", async () => {
    const sent: string[] = [];
    await captureTab(
      { tabId: 7, windowId: 9, isActive: false, path: decideCapturePath(FRAME, undefined, 1) },
      {
        tabOf: IN_BACK,
        activateTab: async () => void sent.push("activate"),
        send: async (_tabId, method, params) => {
          sent.push(method);
          if (method === "Runtime.evaluate") {
            expect(params).toMatchObject({ awaitPromise: true });
            expect(String(params?.["expression"])).toContain("requestAnimationFrame");
          }
          return method === "Page.captureScreenshot" ? { data: "QUJD" } : {};
        },
        measure: async () => undefined,
      },
    );
    expect(sent).toEqual(["activate", "Runtime.evaluate", "Page.getLayoutMetrics", "Page.captureScreenshot"]);
  });
});

/**
 * A whole-viewport picture is in the page's own pixels (012 change log 2026-10-17, R-280).
 *
 * Every coordinate an agent sends back is read off a picture, and the page resolves it in CSS
 * pixels. A picture at the display's density (1 484 wide for an 1 187-wide page at DPR 1.25) put
 * every click 25 % right of and below where it was aimed. So the whole viewport comes back at the
 * frame's CSS size, fitted under the size a model is shown without being shrunk again, and the
 * agent's coordinates are mapped back from whatever size it ended up at.
 */
describe("a whole-viewport picture comes back in the frame's pixels", () => {
  /** A crop that does the arithmetic the real canvas pass does, for a picture of `source`'s size. */
  function cropOf(source: { width: number; height: number }) {
    return async (_dataUrl: string, request: CropRequest) => {
      const rect = cropRect(request.frame, source, request.region, request.scale);
      return { data: "UkVTSVpFRA==", width: rect.outWidth, height: rect.outHeight };
    };
  }

  it("returns a DPR 1.25 capture of an 1 187x707 frame at 1 187x707", async () => {
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => IMAGE, crop: cropOf(IMAGE) },
    );

    expect(image).toEqual({ data: "UkVTSVpFRA==", mimeType: "image/png", cropped: false, scale: 1, width: 1187, height: 707 });
    // The whole picture is the source, drawn out at the frame's size.
    expect(cropRect(FRAME, IMAGE, undefined, 1)).toEqual({
      x: 0,
      y: 0,
      width: 1484,
      height: 884,
      outWidth: 1187,
      outHeight: 707,
    });
  });

  it("keeps a picture that is already the frame's size exactly as it was taken", async () => {
    let cropped = false;
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      {
        captureVisibleTab: async () => "data:image/png;base64,QUJD",
        measure: async () => FRAME,
        crop: async () => ((cropped = true), undefined),
      },
    );

    expect(image).toEqual({ data: "QUJD", mimeType: "image/png", cropped: false, scale: 1, width: 1187, height: 707 });
    expect(cropped).toBe(false);
  });

  it("fits a 2 560x1 440 frame under the long-edge and area budget, keeping its shape", () => {
    const size = viewportPictureSize({ width: 2560, height: 1440 }, 1);

    expect(size).toEqual({ width: 1429, height: 804 });
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(SCREENSHOT_MAX_EDGE_PX);
    expect(size.width * size.height).toBeLessThanOrEqual(SCREENSHOT_MAX_AREA_PX);
    expect(Math.abs(size.width / size.height - 2560 / 1440)).toBeLessThan(0.01);
    // A frame that already fits is left at its own size; the scale still applies on top.
    expect(viewportPictureSize(FRAME, 1)).toEqual(FRAME);
    expect(viewportPictureSize(FRAME, 0.5)).toEqual({ width: 593, height: 353 });
  });

  it("fits a large DPR 1 capture the same way", async () => {
    const large = { width: 2560, height: 1440 };
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: large },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => large, crop: cropOf(large) },
    );

    expect(image).toMatchObject({ cropped: false, scale: 1, width: 1429, height: 804 });
  });

  it("caps the image's own pixels when nobody could say what frame it is of", () => {
    const rect = cropRect(undefined, { width: 3000, height: 2000 }, undefined, 1);

    expect({ outWidth: rect.outWidth, outHeight: rect.outHeight }).toEqual({ outWidth: 1313, outHeight: 875 });
    // A small picture with no frame is the old behaviour: its own pixels, untouched.
    expect(cropRect(undefined, FRAME, undefined, 1)).toMatchObject({ outWidth: 1187, outHeight: 707 });
  });

  it("asks the protocol for a fitted picture of a large emulated viewport", async () => {
    const sent: Array<Record<string, unknown> | undefined> = [];
    const image = await captureTab(
      {
        tabId: 7,
        windowId: 9,
        isActive: true,
        frame: { width: 2560, height: 1440 },
        path: decideCapturePath({ width: 2560, height: 1440 }, undefined, 1),
      },
      {
        send: async (_tabId, method, params) => {
          if (method === "Page.captureScreenshot") sent.push(params);
          return method === "Page.captureScreenshot" ? { data: "QUJD" } : {};
        },
        measure: async () => ({ width: 1430, height: 804 }),
      },
    );

    const clip = (sent[0]?.["clip"] ?? {}) as { width: number; height: number; scale: number };
    expect({ width: clip.width, height: clip.height }).toEqual({ width: 2560, height: 1440 });
    expect(Math.round(clip.width * clip.scale)).toBeLessThanOrEqual(1430);
    expect(Math.round(clip.height * clip.scale)).toBeLessThanOrEqual(805);
    // The answer says the scale the agent asked for, and the size the picture actually is.
    expect(image).toEqual({ data: "QUJD", mimeType: "image/png", cropped: false, scale: 1, width: 1430, height: 804 });
  });

  /** Review minors: the two other branches of a fitted protocol picture. */
  const EMULATED_LARGE = { width: 2560, height: 1440 };

  function protocolCapture(deps: Pick<NonNullable<Parameters<typeof captureTab>[1]>, "measure" | "crop">) {
    return captureTab(
      {
        tabId: 7,
        windowId: 9,
        isActive: true,
        frame: EMULATED_LARGE,
        path: decideCapturePath(EMULATED_LARGE, undefined, 1),
      },
      { send: async (_tabId, method) => (method === "Page.captureScreenshot" ? { data: "QUJD" } : {}), ...deps },
    );
  }

  it("answers the size it asked the browser for when the picture cannot be measured", async () => {
    // A fitted clip was asked for; an unmeasured answer is still that picture, and leaving the size
    // out would leave the agent's later points unmapped against a picture that was shrunk.
    const image = await protocolCapture({ measure: async () => undefined });

    expect(image).toEqual({ data: "QUJD", mimeType: "image/png", cropped: false, scale: 1, width: 1429, height: 804 });
  });

  it("brings a surface that came back larger than asked down to the fitted size", async () => {
    const requests: CropRequest[] = [];
    const image = await protocolCapture({
      measure: async () => ({ width: 2560, height: 1440 }),
      crop: async (dataUrl, request) => {
        expect(dataUrl).toBe("data:image/png;base64,QUJD");
        requests.push(request);
        return { data: "Zml0dGVk", width: 1429, height: 804 };
      },
    });

    expect(requests).toEqual([{ frame: EMULATED_LARGE, scale: 1 }]);
    expect(image).toEqual({ data: "Zml0dGVk", mimeType: "image/png", cropped: false, scale: 1, width: 1429, height: 804 });
  });
});

/**
 * A whole-viewport picture leaves as a JPEG (012 change log 2026-10-17, R-281).
 *
 * Quality 0.75 first; while the base64 is over the frame budget it is encoded again, from the same
 * lossless picture, 0.05 lower each time down to 0.10. The pixel size never moves, so the space the
 * agent's points are mapped through is the same one a PNG would have set. A region stays a PNG.
 */
describe("a whole-viewport picture is a JPEG, stepped down under the frame budget", () => {
  function encoder(overUntil: number) {
    const qualities: number[] = [];
    const encodeJpeg = async (_png: string, quality: number) => {
      qualities.push(quality);
      return quality > overUntil ? "J".repeat(SCREENSHOT_MAX_BASE64_CHARS + 1) : `jpeg-${quality}`;
    };
    return { qualities, encodeJpeg };
  }

  it("encodes once at 0.75 when that fits", async () => {
    const { qualities, encodeJpeg } = encoder(1);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => FRAME, encodeJpeg },
    );

    expect(qualities).toEqual([0.75]);
    expect(image).toEqual({
      data: "jpeg-0.75",
      mimeType: "image/jpeg",
      cropped: false,
      scale: 1,
      width: 1187,
      height: 707,
    });
  });

  it("re-encodes 0.05 lower while over the budget, keeping the pixel size", async () => {
    const { qualities, encodeJpeg } = encoder(0.5);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => FRAME, encodeJpeg },
    );

    expect(qualities).toEqual([0.75, 0.7, 0.65, 0.6, 0.55, 0.5]);
    expect(image).toMatchObject({ data: "jpeg-0.5", mimeType: "image/jpeg", width: 1187, height: 707 });
  });

  it("stops at 0.10 and hands back that picture, still over, for the caller to refuse", async () => {
    const { qualities, encodeJpeg } = encoder(0);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => FRAME, encodeJpeg },
    );

    expect(qualities).toHaveLength(14);
    expect(qualities.at(-1)).toBe(0.1);
    expect(image.mimeType).toBe("image/jpeg");
    expect(image.data.length).toBeGreaterThan(SCREENSHOT_MAX_BASE64_CHARS);
  });

  it("encodes the fitted protocol picture too", async () => {
    const { qualities, encodeJpeg } = encoder(1);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME, path: decideCapturePath(FRAME, undefined, 1) },
      {
        send: async (_tabId, method) => (method === "Page.captureScreenshot" ? { data: "QUJD" } : {}),
        measure: async () => FRAME,
        encodeJpeg,
      },
    );

    expect(qualities).toEqual([0.75]);
    expect(image).toMatchObject({ data: "jpeg-0.75", mimeType: "image/jpeg", width: 1187, height: 707 });
  });

  it("keeps a region a PNG and never encodes it", async () => {
    const { qualities, encodeJpeg } = encoder(1);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, region: REGION, frame: FRAME },
      {
        captureVisibleTab: async () => "data:image/png;base64,QUJD",
        crop: async () => ({ data: "cmVnaW9u", width: 375, height: 125 }),
        encodeJpeg,
      },
    );

    expect(qualities).toEqual([]);
    expect(image).toMatchObject({ data: "cmVnaW9u", mimeType: "image/png", cropped: true });
  });

  it("says PNG when the worker has no canvas to encode with", async () => {
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
      {
        captureVisibleTab: async () => "data:image/png;base64,QUJD",
        measure: async () => FRAME,
        encodeJpeg: async () => undefined,
      },
    );

    expect(image).toMatchObject({ data: "QUJD", mimeType: "image/png" });
  });

  it("leaves a lossless picture as the PNG it is, for a caller that encodes it itself", async () => {
    const { qualities, encodeJpeg } = encoder(1);
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME, lossless: true },
      { captureVisibleTab: async () => "data:image/png;base64,QUJD", measure: async () => FRAME, encodeJpeg },
    );

    expect(qualities).toEqual([]);
    expect(image).toMatchObject({ data: "QUJD", mimeType: "image/png" });
  });
});

/**
 * 031/T939 - photographing without fronting (D-031-10, D-031-11, FR-478..480, R-462..R-464).
 *
 * T938 measured, on branded Chrome 156 and Playwright Chromium: the active tab of a covered window
 * and the active tab of a minimized window come back fresh over `Page.captureScreenshot` with no
 * activation (10/10, 4/4); a background tab's non-activated capture often never returns. So the
 * active tab - whatever state its window is in - is photographed off its own surface, and a
 * background tab keeps today's activate-and-restore, except in a minimized window, where the tab is
 * brought forward inside that window (the window itself is never restored) and its surface taken.
 * The surface picture is the same viewport `captureVisibleTab` hands back, so it goes through the
 * same frame-pixel fitting, density and JPEG ladder as the visible-tab picture.
 */
describe("031 the surface path photographs a tab without bringing it forward", () => {
  it("takes the surface for an active tab in any window state, and keeps the visible tab for a background one", () => {
    for (const windowState of ["normal", "maximized", "minimized", undefined]) {
      expect(decideCapturePath(undefined, REGION, 1, undefined, { active: true, windowState })).toEqual({ kind: "surface" });
    }
    // Background tabs: hung captures without activation (R-462), so today's path stays.
    expect(decideCapturePath(undefined, REGION, 1, undefined, { active: false, windowState: "normal" })).toEqual({
      kind: "visible-tab",
    });
    expect(decideCapturePath(undefined, undefined, 1, undefined, { active: false })).toEqual({ kind: "visible-tab" });
    // In a minimized window the tab is activated inside it and its surface taken: captureVisibleTab
    // has no window on screen to photograph.
    expect(decideCapturePath(undefined, undefined, 1, undefined, { active: false, windowState: "minimized" })).toEqual({
      kind: "surface",
    });
    // An emulated tab keeps its own clipped path, whatever the tab's state (012, R-166).
    expect(decideCapturePath({ width: 2560, height: 1440 }, undefined, 1, undefined, { active: true })).toMatchObject({
      kind: "protocol",
    });
  });

  it("is bounded by a few seconds, above every measured surface capture and below the call's own bound", () => {
    // Measured returns: 61-81 ms (active, covered), 210-606 ms branded / up to 4.1 s Chromium (minimized).
    expect(SURFACE_CAPTURE_TIMEOUT_MS).toBeGreaterThan(4_100);
    expect(SURFACE_CAPTURE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("photographs an active tab off its surface, activating nothing, at the frame's CSS size", async () => {
    const activated: number[] = [];
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const crops: CropRequest[] = [];
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, restoreTabId: 1, frame: FRAME, path: { kind: "surface" } },
      {
        captureVisibleTab: async () => {
          throw new Error("the surface path must not photograph the window");
        },
        activateTab: async (tabId) => void activated.push(tabId),
        send: async (_tabId, method, params) => {
          sent.push({ method, ...(params === undefined ? {} : { params }) });
          return { data: "U1VSRkFDRQ==" };
        },
        measure: async () => IMAGE,
        crop: async (dataUrl, request) => {
          expect(dataUrl).toBe("data:image/png;base64,U1VSRkFDRQ==");
          crops.push(request);
          const rect = cropRect(request.frame, IMAGE, request.region, request.scale);
          return { data: "UkVTSVpFRA==", width: rect.outWidth, height: rect.outHeight };
        },
        encodeJpeg: async () => "/9j/4AAQ",
      },
    );

    // One unclipped capture of the viewport, the same picture captureVisibleTab would have taken.
    expect(sent).toEqual([{ method: "Page.captureScreenshot", params: { format: "png", fromSurface: true } }]);
    expect(activated).toEqual([]);
    // DPR 1.25: fitted to the frame's CSS size exactly as the visible-tab path fits it (R-280), then JPEG.
    expect(crops).toEqual([{ frame: FRAME, scale: 1 }]);
    expect(image).toEqual({ data: "/9j/4AAQ", mimeType: "image/jpeg", cropped: false, scale: 1, width: 1187, height: 707 });
  });

  it("crops a region off the surface at the picture's own density", async () => {
    const crops: CropRequest[] = [];
    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, region: REGION, frame: FRAME, scale: 1, path: { kind: "surface" } },
      {
        send: async () => ({ data: "U1VSRkFDRQ==" }),
        crop: async (_dataUrl, request) => {
          crops.push(request);
          return { data: "cmVnaW9u", width: 375, height: 125 };
        },
      },
    );

    expect(crops).toEqual([{ frame: FRAME, region: REGION, scale: 1 }]);
    expect(image).toEqual({ data: "cmVnaW9u", mimeType: "image/png", cropped: true, scale: 1, width: 375, height: 125 });
  });

  it("brings a background tab of a minimized window forward inside it, waits for a frame over the attachment, and puts the owner's tab back", async () => {
    const steps: string[] = [];
    await captureTab(
      { tabId: 7, windowId: 9, isActive: false, restoreTabId: 1, path: { kind: "surface" } },
      {
        tabOf: IN_BACK,
        activateTab: async (tabId) => void steps.push(`activate ${tabId}`),
        send: async (_tabId, method) => {
          steps.push(method);
          return method === "Page.captureScreenshot" ? { data: "QUJD" } : {};
        },
        measure: async () => undefined,
        crop: async () => undefined,
      },
    );
    expect(steps).toEqual(["activate 7", "Runtime.evaluate", "Page.captureScreenshot", "activate 1"]);
  });

  it("gives up on a surface capture that does not return, and still puts the owner's tab back", async () => {
    vi.useFakeTimers();
    try {
      const activated: number[] = [];
      const capturing = captureTab(
        { tabId: 7, windowId: 9, isActive: false, restoreTabId: 1, path: { kind: "surface" } },
        {
          tabOf: IN_BACK,
          activateTab: async (tabId) => void activated.push(tabId),
          awaitFrame: async () => undefined,
          // R-462's failure mode: the command is sent and never answered.
          send: () => new Promise(() => undefined),
          measure: async () => undefined,
        },
      );
      const settled = capturing.then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS - 1);
      expect(activated).toEqual([7]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe("surface-capture-timed-out");
      expect(activated).toEqual([7, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an answer with no image rather than handing back an empty picture", async () => {
    await expect(
      captureTab({ tabId: 7, windowId: 9, isActive: true, path: { kind: "surface" } }, { send: async () => ({}) }),
    ).rejects.toThrow();
  });
});

/**
 * 042 review round 1, CR-I1 - a visible-tab picture is of the tab the call named, or it is not kept.
 *
 * `captureVisibleTab(windowId)` photographs whatever the window shows. A tab another capture brought
 * forward, or the neighbour Chrome shows once the named tab closed, would otherwise come back as the
 * named tab's picture. So the window is asked on both sides of the shot, and the pictures of one
 * window take turns.
 */
describe("a visible-tab picture is only ever of the named tab", () => {
  /** A window that shows one tab at a time, which `activateTab` changes. */
  function windowOf(showing: number) {
    const steps: string[] = [];
    const window = { showing };
    const deps = {
      activateTab: async (tabId: number) => {
        steps.push(`activate ${tabId}`);
        window.showing = tabId;
      },
      isShowing: async (tabId: number, windowId: number) => windowId === 9 && window.showing === tabId,
      // The tab as it is when its turn starts (#95): in window 9, in front when the window shows it.
      tabOf: async (tabId: number) => ({ windowId: 9, active: window.showing === tabId }),
      captureVisibleTab: async () => {
        steps.push(`shoot ${window.showing}`);
        // A picture takes a moment, in which another capture could move the window.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return `data:image/png;base64,${btoa(`tab-${window.showing}`)}`;
      },
      awaitFrame: async () => undefined,
      measure: async () => FRAME,
      encodeJpeg: async (base64: string) => base64,
    };
    return { steps, window, deps };
  }

  it("takes no picture when the window is not showing the tab that was named", async () => {
    const { steps, deps } = windowOf(3);

    // The tab says it is in front, yet the window shows another (the owner switched in between): the
    // showing-check is what refuses it, whatever the tab's own state said.
    await expect(
      captureTab(
        { tabId: 7, windowId: 9, isActive: true, frame: FRAME },
        { ...deps, tabOf: async () => ({ windowId: 9, active: true }) },
      ),
    ).rejects.toBeInstanceOf(CaptureNotOfTab);
    expect(steps).toEqual([]);
  });

  it("throws the picture away when the window stopped showing the tab while it was taken", async () => {
    const { window, deps } = windowOf(7);
    const shoot = deps.captureVisibleTab;
    deps.captureVisibleTab = async () => {
      const picture = await shoot();
      window.showing = 3;
      return picture;
    };

    await expect(captureTab({ tabId: 7, windowId: 9, isActive: true, frame: FRAME }, deps)).rejects.toBeInstanceOf(CaptureNotOfTab);
  });

  it("takes two background tabs' pictures in one window in turn, each of its own tab", async () => {
    const { steps, window, deps } = windowOf(1);

    const [first, second] = await Promise.all([
      captureTab({ tabId: 7, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps),
      captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps),
    ]);

    expect(atob(first.data)).toBe("tab-7");
    expect(atob(second.data)).toBe("tab-8");
    expect(steps).toEqual(["activate 7", "shoot 7", "activate 1", "activate 8", "shoot 8", "activate 1"]);
    expect(window.showing).toBe(1);
  });

  it("asks nothing of the window for a surface picture of a tab already in front", async () => {
    const isShowing = vi.fn(async () => false);
    const send = async () => ({ data: "QUJD" });

    const image = await captureTab(
      { tabId: 7, windowId: 9, isActive: true, frame: FRAME, path: { kind: "surface" } },
      { send, isShowing, measure: async () => FRAME, encodeJpeg: async (base64: string) => base64 },
    );

    expect(image.data).toBe("QUJD");
    expect(isShowing).not.toHaveBeenCalled();
  });

  /**
   * 042 review round 2: a shot that never settles would hold the window's turn - and every later
   * picture in that window - until the worker restarted. The shot is bounded like the surface one,
   * so the hung capture fails (its caller's page-not-responding / capture-failed, #93) and the turn moves on.
   */
  it("lets the next picture in the window go once a shot that never answers has run out its bound", async () => {
    vi.useFakeTimers();
    try {
      for (const hung of ["visible-tab", "protocol"] as const) {
        const { steps, window, deps } = windowOf(1);
        const shoot = deps.captureVisibleTab;
        let first = true;
        deps.captureVisibleTab = () => {
          if (hung === "visible-tab" && first) {
            first = false;
            return new Promise<string>(() => undefined);
          }
          return shoot();
        };
        const send = async (_tabId: number, method: string) =>
          method === "Page.captureScreenshot" ? new Promise<Record<string, unknown>>(() => undefined) : {};
        const path = hung === "protocol" ? { kind: "protocol" as const, clip: { x: 0, y: 0, ...FRAME }, scale: 1 } : undefined;

        const stuck = captureTab(
          { tabId: 7, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME, ...(path ? { path } : {}) },
          { ...deps, send },
        ).then(
          () => "resolved",
          (error: unknown) => (error instanceof Error ? error.name : String(error)),
        );
        const next = captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps);

        await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS - 1);
        expect(steps, hung).not.toContain("activate 8");
        await vi.advanceTimersByTimeAsync(1);
        expect(await stuck, hung).toBe("CaptureTimeout");
        await vi.advanceTimersByTimeAsync(10);
        expect(atob((await next).data), hung).toBe("tab-8");
        expect(window.showing, hung).toBe(1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #93 (042 FR-610 review round 2): the scroll measurement before a protocol shot is taken inside the
   * window's turn too, so one that never answers would hold the turn as a hung shot did. It is bounded
   * like the shot, and running out the bound fails the picture (review round 1, I1): no shot is taken
   * at a clip the page's scroll may not match.
   */
  it("lets the next picture in the window go once a scroll measurement that never answers has run out its bound", async () => {
    vi.useFakeTimers();
    try {
      const { steps, window, deps } = windowOf(1);
      const clips: unknown[] = [];
      const send = async (_tabId: number, method: string, params?: Record<string, unknown>) => {
        if (method === "Page.getLayoutMetrics") return new Promise<Record<string, unknown>>(() => undefined);
        if (method === "Page.captureScreenshot") clips.push(params?.["clip"]);
        return method === "Page.captureScreenshot" ? { data: "UFJPVE9DT0w=" } : {};
      };
      let first: string | undefined;
      void captureTab(
        {
          tabId: 7,
          windowId: 9,
          isActive: false,
          restoreTabId: 1,
          frame: FRAME,
          path: { kind: "protocol", clip: { x: 0, y: 0, ...FRAME }, scale: 1 },
        },
        { ...deps, send },
      ).then(
        (image) => void (first = image.data),
        (error: unknown) => void (first = error instanceof Error ? error.name : String(error)),
      );
      const next = captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps);

      await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS - 1);
      expect(steps).not.toContain("activate 8");
      await vi.advanceTimersByTimeAsync(1);
      expect(first).toBe("CaptureTimeout");
      expect(clips).toEqual([]);
      await vi.advanceTimersByTimeAsync(10);
      expect(atob((await next).data)).toBe("tab-8");
      expect(window.showing).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #93 review round 1, I1: a measurement that answers after the bound would have shifted the clip.
   * An unshifted clip of a scrolled page is an `ok` picture of somewhere the agent is not looking,
   * so the timeout keeps its mark and the picture fails rather than being taken at offset zero.
   */
  it("fails the picture when the scroll measurement runs out its bound, rather than clipping unshifted", async () => {
    vi.useFakeTimers();
    try {
      const clips: Array<Record<string, unknown> | undefined> = [];
      const send = async (_tabId: number, method: string, params?: Record<string, unknown>) => {
        if (method === "Page.getLayoutMetrics") {
          return new Promise<Record<string, unknown>>((resolve) =>
            setTimeout(() => resolve({ cssVisualViewport: { pageX: 0, pageY: 400 } }), SURFACE_CAPTURE_TIMEOUT_MS + 1000),
          );
        }
        clips.push(params?.["clip"] as Record<string, unknown> | undefined);
        return { data: "QUJD" };
      };
      const region = { x: 0, y: 100, width: 50, height: 50 };
      let settled: unknown;
      void captureTab(
        { tabId: 7, windowId: 9, isActive: true, frame: FRAME, region, path: { kind: "protocol", clip: region, scale: 1 } },
        { send, measure: async () => undefined },
      ).then(
        (image) => void (settled = image),
        (error: unknown) => void (settled = error),
      );

      await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS);

      expect(settled).toBeInstanceOf(CaptureTimeout);
      expect(clips).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #93: the tab to put back is the one the window shows when this picture's turn starts. A caller's
   * listing is older than that - another picture in the window may have held the turn meanwhile, and
   * the owner may have moved - so putting that tab back would move the owner's window again.
   */
  it("puts back the tab the window shows when the turn starts, not the one the caller listed", async () => {
    const { steps, window, deps } = windowOf(3);

    const image = await captureTab(
      { tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME },
      { ...deps, activeTabOf: async () => window.showing },
    );

    expect(atob(image.data)).toBe("tab-8");
    expect(steps).toEqual(["activate 8", "shoot 8", "activate 3"]);
    expect(window.showing).toBe(3);
  });

  it("brings nothing forward and puts nothing back for a tab already in front when the turn starts", async () => {
    const { steps, window, deps } = windowOf(8);

    const image = await captureTab(
      { tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME },
      { ...deps, activeTabOf: async () => window.showing },
    );

    expect(atob(image.data)).toBe("tab-8");
    expect(steps).toEqual(["shoot 8"]);
    expect(window.showing).toBe(8);
  });

  /**
   * #95: pins what is done when Chrome answers "which tab does the window show" with no tab - a window
   * that is closing. Nothing is known to put back, so nothing is put back (the caller's older
   * `restoreTabId` is not trusted for it), and the picture is still taken and answered.
   */
  it("puts nothing back, and still answers, when the window shows no tab as the turn starts (#95)", async () => {
    const { steps, window, deps } = windowOf(1);

    const image = await captureTab(
      { tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME },
      { ...deps, activeTabOf: async () => undefined },
    );

    expect(atob(image.data)).toBe("tab-8");
    expect(steps).toEqual(["activate 8", "shoot 8"]);
    expect(window.showing).toBe(8);
  });

  /**
   * #95 (N1): whether the tab is in front is read from the tab when the turn starts, and a caller's
   * listing of it in front does not override that. The tab is brought forward, shot, and the tab the
   * window showed when the turn started is put back.
   */
  it("brings a tab listed in front forward when it no longer is as the turn starts, and puts the window's tab back (#95)", async () => {
    const { steps, window, deps } = windowOf(3);

    const image = await captureTab(
      { tabId: 8, windowId: 9, isActive: true, frame: FRAME },
      { ...deps, activeTabOf: async () => window.showing },
    );

    expect(atob(image.data)).toBe("tab-8");
    expect(steps).toEqual(["activate 8", "shoot 8", "activate 3"]);
    expect(window.showing).toBe(3);
  });

  /**
   * #101: a caller that must not move the window (the owner's "Screenshot of this tab") asks for the
   * tab only when it is still in front as its turn starts; one found elsewhere is refused before
   * anything is activated, and the window's next picture still runs.
   */
  it("refuses, with no step, a tab found not in front as the turn starts when only in front was asked (#101)", async () => {
    const { steps, window, deps } = windowOf(3);

    await expect(
      captureTab(
        { tabId: 8, windowId: 9, isActive: true, onlyInFront: true, frame: FRAME },
        { ...deps, activeTabOf: async () => window.showing },
      ),
    ).rejects.toBeInstanceOf(CaptureNotInFront);
    expect(steps).toEqual([]);
    expect(window.showing).toBe(3);

    const next = await captureTab(
      { tabId: 3, windowId: 9, isActive: true, onlyInFront: true, frame: FRAME },
      { ...deps, activeTabOf: async () => window.showing },
    );
    expect(atob(next.data)).toBe("tab-3");
    expect(steps).toEqual(["shoot 3"]);
  });

  /**
   * #95 (review I1): a capture that waited for its window's turn can find its tab in another window.
   * The caller measured the frame and chose the path for the window it listed, so the picture is
   * refused as one of a tab the window was not showing, and nothing is brought forward or put back in
   * either window.
   */
  describe("a tab moved to another window while it waited for its turn (#95)", () => {
    function twoWindows() {
      const steps: string[] = [];
      // Window 9 shows 1 (the tab used to be there); window 10 shows 20, and tab 8 is now in it.
      const shows: Record<number, number> = { 9: 1, 10: 20 };
      const windowOfTab = (tabId: number) => (tabId === 8 || tabId === 20 ? 10 : 9);
      const deps = {
        tabOf: async (tabId: number) => ({ windowId: windowOfTab(tabId), active: shows[windowOfTab(tabId)] === tabId }),
        activeTabOf: async (windowId: number) => shows[windowId],
        activateTab: async (tabId: number) => {
          const windowId = windowOfTab(tabId);
          steps.push(`activate ${tabId}`);
          shows[windowId] = tabId;
        },
        isShowing: async (tabId: number, windowId: number) => shows[windowId] === tabId,
        captureVisibleTab: async (windowId: number) => {
          steps.push(`shoot window ${windowId}`);
          return `data:image/png;base64,${btoa(`tab-${shows[windowId]}`)}`;
        },
        awaitFrame: async () => undefined,
        measure: async () => FRAME,
        encodeJpeg: async (base64: string) => base64,
      };
      return { steps, shows, deps };
    }

    it("is refused, with nothing brought forward or put back in either window", async () => {
      const { steps, shows, deps } = twoWindows();

      await expect(
        captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps),
      ).rejects.toBeInstanceOf(CaptureNotOfTab);
      expect(steps).toEqual([]);
      expect(shows).toEqual({ 9: 1, 10: 20 });
    });

    it("is refused too when it is in front in the window it moved to", async () => {
      const { steps, shows, deps } = twoWindows();
      shows[10] = 8;

      await expect(
        captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps),
      ).rejects.toBeInstanceOf(CaptureNotOfTab);
      expect(steps).toEqual([]);
    });

    it("lets the next picture in the window go after refusing it", async () => {
      const { steps, deps } = twoWindows();
      const settled = captureTab({ tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps).catch(
        () => "refused",
      );
      const next = captureTab({ tabId: 5, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME }, deps);

      expect(await settled).toBe("refused");
      expect(atob((await next).data)).toBe("tab-5");
      expect(steps).toEqual(["activate 5", "shoot window 9", "activate 1"]);
    });

    it("answers as it does for a closed tab when the tab cannot be read at the turn's start", async () => {
      const { steps, deps } = twoWindows();

      await expect(
        captureTab(
          { tabId: 8, windowId: 9, isActive: false, restoreTabId: 1, frame: FRAME },
          {
            ...deps,
            tabOf: async () => {
              throw new Error("No tab with id: 8");
            },
            activateTab: async () => {
              throw new Error("No tab with id: 8");
            },
          },
        ),
      ).rejects.toThrow("No tab with id: 8");
      expect(steps).toEqual([]);
    });
  });
});
