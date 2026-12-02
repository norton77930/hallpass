import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WINDOW_MINIMIZED_HINT, type AgentNativeRequest } from "@hallpass/contracts";
import { captureTab, SURFACE_CAPTURE_TIMEOUT_MS } from "../src/chrome-adapters/capture.js";
import { testSessionContexts } from "./helpers/agent-session-contexts.js";
import { scriptedDebugger } from "./helpers/scripted-debugger.js";
import { createInputAttachments, IDLE_DETACH_MS } from "../src/service-worker/agent-tools/input.js";
import { withMarksHidden } from "../src/service-worker/agent-tools/capture-marks.js";
import { createAgentPageBindings } from "../src/service-worker/agent-tools/page-binding.js";
import { createAgentReads, SCREENSHOT_MAX_BASE64_CHARS } from "../src/service-worker/agent-tools/reads.js";
import { toViewportPoint, toViewportRegion } from "../src/service-worker/agent-tools/coordinate-space.js";

/**
 * 003/T035 — `screenshot` (US2, FR-039).
 *
 * The browser can only photograph the tab a window is currently showing, and an agent's tab usually
 * is not it. So the claims here are about the *displacement*: the agent's tab is brought forward
 * only when it has to be, and the owner's tab is put back afterwards even when the capture failed -
 * a window left showing a tab the owner did not choose is the agent taking something from them.
 *
 * The other two are about honesty. A region the worker could not crop comes back as the whole
 * viewport with `cropped: false`, never as a picture of the wrong rectangle. And an image too large
 * for one native-messaging frame is refused for that one call, rather than breaking the link for
 * every call after it.
 */

const AGENT_TAB = 7;
/** A tab of its own for the direct `withMarksHidden` test: the holds are module state shared by the whole file. */
const TAB_FOR_HOLDS = 4242;
const OWNER_TAB = 1;
const WINDOW = 900;

type FakeTab = { id: number; url: string; groupId: number; active: boolean; windowId: number };

function tabs(agentActive: boolean): FakeTab[] {
  return [
    { id: OWNER_TAB, url: "https://owner.test/", groupId: -1, active: !agentActive, windowId: WINDOW },
    { id: AGENT_TAB, url: "https://fixtures.test/ordinary", groupId: 100, active: agentActive, windowId: WINDOW },
  ];
}

/**
 * The frame every answer here is in (012/T310, R-166): a 1 200x800 window on a DPR 1.25 display
 * reports this viewport, and a region is asked for in these pixels rather than the picture's.
 */
const FRAME = { width: 1187, height: 707 };

function harness(input: {
  agentActive?: boolean;
  captureDeps?: Parameters<typeof createAgentReads>[0]["captureDeps"];
  /** 012: what `viewport set` recorded for this tab, when a session set one. */
  currentViewport?: Parameters<typeof createAgentReads>[0]["currentViewport"];
  sendOverAttachment?: Parameters<typeof createAgentReads>[0]["sendOverAttachment"];
  tabSize?: Parameters<typeof createAgentReads>[0]["tabSize"];
  ensureAttached?: Parameters<typeof createAgentReads>[0]["ensureAttached"];
  screenshotSpaces?: Parameters<typeof createAgentReads>[0]["screenshotSpaces"];
  /** 031: the per-call hold on the tab's attachment, and the window's state. */
  holdAttachment?: Parameters<typeof createAgentReads>[0]["holdAttachment"];
  windowState?: Parameters<typeof createAgentReads>[0]["windowState"];
  /** 033/T997: where the page is told to hide its marks around the capture. */
  marks?: Parameters<typeof createAgentReads>[0]["marks"];
}) {
  const listTabs = vi.fn(async () => tabs(input.agentActive ?? false));
  const diagnostics: string[] = [];
  const runner = createAgentReads({
    context: testSessionContexts(),
    bindings: createAgentPageBindings(),
    tabOwnership: async (_sessionId, tabId) =>
      tabId === AGENT_TAB ? { state: "this" } : { state: "not-yours" },
    listTabs: listTabs as unknown as typeof import("../src/chrome-adapters/tabs.js").queryTabSnapshots,
    capture: captureTab,
    tabSize: input.tabSize ?? (async () => FRAME),
    reportDiagnostic: (code) => void diagnostics.push(code),
    // 042 review round 1: the window shows the tab it is asked about - these tests are about the
    // picture, and `capture.test.ts` is about which tab the window shows.
    ...(input.captureDeps ? { captureDeps: { isShowing: async () => true, ...input.captureDeps } } : {}),
    ...(input.currentViewport ? { currentViewport: input.currentViewport } : {}),
    ...(input.sendOverAttachment ? { sendOverAttachment: input.sendOverAttachment } : {}),
    ...(input.ensureAttached ? { ensureAttached: input.ensureAttached } : {}),
    ...(input.screenshotSpaces ? { screenshotSpaces: input.screenshotSpaces } : {}),
    ...(input.holdAttachment ? { holdAttachment: input.holdAttachment } : {}),
    ...(input.windowState ? { windowState: input.windowState } : {}),
    ...(input.marks ? { marks: input.marks } : {}),
  });
  return { runner, diagnostics };
}

function request(args: Record<string, unknown>): AgentNativeRequest {
  return { callId: "call-1", sessionId: "session-h1", tool: "screenshot", tabId: AGENT_TAB, args };
}

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("T035 agent screenshot", () => {
  beforeEach(() => {
    (globalThis as { chrome?: unknown }).chrome = { tabs: { getZoom: async () => 1 } };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("brings the agent's tab forward, captures, and puts the owner's tab back", async () => {
    const activated: number[] = [];
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async (tabId) => void activated.push(tabId),
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: {
        mimeType: "image/png",
        data: "iVBORw0KGgo=",
        cropped: false,
        // 012/FR-158: the CSS size the picture is of, and which of it the picture covers. Without
        // the pair an agent measuring the image has no way to know which pixels its numbers are in.
        scale: 1,
        frame: FRAME,
        coverage: "viewport",
      },
    });
    // Forward, then back. The owner's window is not the agent's to leave rearranged.
    expect(activated).toEqual([AGENT_TAB, OWNER_TAB]);
  });

  it("names the type the bytes are: a whole viewport as a JPEG, a region as a PNG (R-281)", async () => {
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async () => undefined,
        measure: async () => FRAME,
        crop: async () => ({ data: "cmVnaW9u", width: 125, height: 63 }),
        encodeJpeg: async () => "/9j/4AAQ",
      },
    });

    const whole = await runner.run(request({ tabId: AGENT_TAB }));
    const region = await runner.run(request({ tabId: AGENT_TAB, region: { x: 4, y: 8, width: 100, height: 50 } }));

    expect(whole.result).toMatchObject({ mimeType: "image/jpeg", data: "/9j/4AAQ" });
    expect(region.result).toMatchObject({ mimeType: "image/png", data: "cmVnaW9u" });
  });

  it("leaves the window alone when the agent's tab is already the one on screen", async () => {
    const activated: number[] = [];
    const { runner } = harness({
      agentActive: true,
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async (tabId) => void activated.push(tabId),
      },
    });

    await runner.run(request({ tabId: AGENT_TAB }));

    expect(activated).toEqual([]);
  });

  it("puts the owner's tab back even when the capture failed", async () => {
    const activated: number[] = [];
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => {
          throw new Error("Cannot access contents of the page");
        },
        activateTab: async (tabId) => void activated.push(tabId),
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    // FR-039: the pages Chrome refuses to photograph are exactly the ones a read calls not-readable.
    expect(response).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
    expect(activated).toEqual([AGENT_TAB, OWNER_TAB]);
  });

  it("crops in the worker when a region is asked for", async () => {
    const requests: unknown[] = [];
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async () => undefined,
        crop: async (_dataUrl, cropRequest) => {
          requests.push(cropRequest);
          return { data: "Y3JvcHBlZA==", width: 125, height: 63 };
        },
      },
    });

    const response = await runner.run(
      request({ tabId: AGENT_TAB, region: { x: 4, y: 8, width: 100, height: 50 }, scale: 0.5 }),
    );

    expect(response.result).toEqual({
      mimeType: "image/png",
      data: "Y3JvcHBlZA==",
      cropped: true,
      width: 125,
      height: 63,
      scale: 0.5,
      frame: FRAME,
      coverage: "region",
      region: { x: 4, y: 8, width: 100, height: 50 },
    });
    // The canvas pass is handed the frame as well as the region (012/FR-163): the density it crops
    // at is the picture's own, `image.width / frame.width`, and only the frame says what that is.
    expect(requests).toEqual([{ frame: FRAME, region: { x: 4, y: 8, width: 100, height: 50 }, scale: 0.5 }]);
  });

  it("refuses a region that is not inside the frame, before it photographs anything", async () => {
    const captured: number[] = [];
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async (windowId) => {
          captured.push(windowId);
          return PNG;
        },
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB, region: { x: 1100, y: 0, width: 200, height: 100 } }));

    // 012/FR-164: the silent clamp is gone. A rectangle the viewport does not contain is a question
    // about somewhere the agent cannot see, and the frame is what the next attempt is aimed with.
    expect(response).toEqual({
      callId: "call-1",
      outcome: "failed",
      reason: "region-outside-viewport (frame 1187x707)",
    });
    expect(captured).toEqual([]);
  });

  it("returns the whole viewport, and says so, when it could not crop", async () => {
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async () => undefined,
        // What a worker without `OffscreenCanvas` answers. A picture of the wrong rectangle,
        // silently, is the one answer that would mislead.
        crop: async () => undefined,
      },
    });

    const response = await runner.run(
      request({ tabId: AGENT_TAB, region: { x: 0, y: 0, width: 10, height: 10 }, scale: 0.5 }),
    );

    // And the scale it could not apply is reported as the 1 it actually is, rather than as the 0.5
    // that was asked for: the picture is the size it is.
    expect(response.result).toEqual({
      mimeType: "image/png",
      data: "iVBORw0KGgo=",
      cropped: false,
      scale: 1,
      frame: FRAME,
      coverage: "viewport",
      region: { x: 0, y: 0, width: 10, height: 10 },
    });
  });

  it("refuses one image too large for a native-messaging frame, and names the scale that fits", async () => {
    const huge = "A".repeat(SCREENSHOT_MAX_BASE64_CHARS * 2);
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => `data:image/png;base64,${huge}`,
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    // 012/FR-162: still refused for this one call, but the refusal now says what would fit. The
    // hint is what makes `scale` discoverable at all.
    expect(response).toEqual({
      callId: "call-1",
      outcome: "failed",
      reason: "screenshot-too-large; retry with scale ≤ 0.7",
    });
  });

  /**
   * 012 change log 2026-10-17 (R-280): the scale multiplies the size the picture already came out
   * at, so a picture still too large at 0.5 needs less than 0.5 - the hint is relative to the
   * scale that was used, not to 1.
   */
  it("names a scale below the one that was already too large", async () => {
    const huge = "A".repeat(SCREENSHOT_MAX_BASE64_CHARS * 2);
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async () => `data:image/png;base64,${huge}`,
        activateTab: async () => undefined,
        crop: async () => ({ data: huge, width: 593, height: 353 }),
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB, scale: 0.5 }));

    expect(response.reason).toBe("screenshot-too-large; retry with scale ≤ 0.3");
  });

  it("photographs an emulated tab over its attachment and answers in the emulated frame", async () => {
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const { runner } = harness({
      // The record as storage hands it back - session, tab and time included. Only the size may
      // reach the answer (012 gate run 1 leaked the whole record as `frame`).
      currentViewport: async () =>
        ({ width: 2560, height: 1440, sessionId: "session-a", tabId: AGENT_TAB, setAt: 1 }) as never,
      sendOverAttachment: async (_tabId, method, params) => {
        sent.push({ method, ...(params === undefined ? {} : { params }) });
        return { data: "cHJvdG9jb2w=" };
      },
      captureDeps: {
        // R-166: under emulation this photographs the *window*, so the visible-tab path would hand
        // back a picture of something other than what the agent asked to see.
        captureVisibleTab: async () => {
          throw new Error("captureVisibleTab must not be used under emulation");
        },
        activateTab: async () => undefined,
        measure: async () => ({ width: 150, height: 50 }),
      },
    });

    const response = await runner.run(
      request({ tabId: AGENT_TAB, region: { x: 100, y: 200, width: 300, height: 100 }, scale: 0.5 }),
    );

    expect(response.result).toEqual({
      mimeType: "image/png",
      data: "cHJvdG9jb2w=",
      cropped: true,
      width: 150,
      height: 50,
      scale: 0.5,
      frame: { width: 2560, height: 1440 },
      coverage: "region",
      region: { x: 100, y: 200, width: 300, height: 100 },
    });
    expect(sent).toEqual([
      // The tab was brought forward, so one fresh frame is waited for first (2026-10-11).
      { method: "Runtime.evaluate", params: expect.objectContaining({ awaitPromise: true }) },
      // R-174: the clip is in document coordinates, so where the viewport sits is asked for first.
      { method: "Page.getLayoutMetrics" },
      {
        method: "Page.captureScreenshot",
        params: {
          format: "png",
          fromSurface: true,
          clip: { x: 100, y: 200, width: 300, height: 100, scale: 0.5 },
        },
      },
    ]);
  });

  /**
   * 012/S2c F2 - the eviction case again, from the picture's side.
   *
   * The record outlives the worker, so a screenshot taken after an eviction knows the tab is
   * emulated and this worker holds no attachment to photograph it over. The attachment is made for
   * the picture - as the viewport's own holder, which is the one the emulation is entitled to -
   * rather than the call failing with a word about the *page* not being readable.
   */
  it("attaches for the picture when the emulated tab's attachment was lost", async () => {
    const attachedFor: number[] = [];
    const sent: string[] = [];
    const { runner } = harness({
      currentViewport: async () => ({ width: 2560, height: 1440 }),
      ensureAttached: async (tabId) => {
        attachedFor.push(tabId);
        return { ok: true as const };
      },
      sendOverAttachment: async (_tabId, method) => {
        sent.push(method);
        return { data: "cHJvdG9jb2w=" };
      },
      captureDeps: {
        captureVisibleTab: async () => {
          throw new Error("captureVisibleTab must not be used under emulation");
        },
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(attachedFor).toEqual([AGENT_TAB]);
    expect(sent).toContain("Page.captureScreenshot");
    expect(response.outcome).toBe("ok");
  });

  it("says why when Chrome will not attach for an emulated tab's picture", async () => {
    const sent: string[] = [];
    const { runner } = harness({
      currentViewport: async () => ({ width: 2560, height: 1440 }),
      ensureAttached: async () => ({ ok: false as const, unavailableReason: "devtools-open" as const }),
      sendOverAttachment: async (_tabId, method) => {
        sent.push(method);
        return { data: "cHJvdG9jb2w=" };
      },
      captureDeps: {
        captureVisibleTab: async () => {
          throw new Error("captureVisibleTab must not be used under emulation");
        },
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    // The attachment's own refusal, in the attachment's own words: `not-readable` would say the
    // page cannot be photographed, when what happened is that the owner has devtools open on it.
    expect(response).toEqual({
      callId: "call-1",
      outcome: "failed",
      reason: "input-unavailable",
      refusal: { reason: "input-unavailable", unavailableReason: "devtools-open" },
    });
    expect(sent).toEqual([]);
  });

  it("refuses a tab the session does not own", async () => {
    const captured: number[] = [];
    const { runner } = harness({
      captureDeps: {
        captureVisibleTab: async (windowId) => {
          captured.push(windowId);
          return PNG;
        },
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run({
      callId: "call-1",
      sessionId: "session-h1",
      tool: "screenshot",
      tabId: OWNER_TAB,
      args: { tabId: OWNER_TAB },
    });

    expect(response).toEqual({ callId: "call-1", outcome: "denied", reason: "not-yours", refusal: { reason: "not-yours" } });
    expect(captured).toEqual([]);
  });
});

/**
 * The whole-viewport picture is the one the agent aims by (012 change log 2026-10-17, R-280).
 *
 * At DPR 1.25 the display hands back 1 484x884 for this 1 187x707 page; the answer is 1 187x707,
 * and the tab remembers that size against the frame so a point read off it is mapped back. A region
 * is a close-up and changes nothing; a picture the agent never received changes nothing either.
 */
describe("a whole-viewport picture sets the tab's coordinate space", () => {
  const DEVICE = { width: 1484, height: 884 };

  beforeEach(() => {
    (globalThis as { chrome?: unknown }).chrome = { tabs: { getZoom: async () => 1 } };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  function spaces() {
    const remembered: Array<{ tabId: number; space: unknown }> = [];
    return {
      remembered,
      store: {
        get: async () => undefined,
        remember: async (tabId: number, space: unknown) => void remembered.push({ tabId, space }),
      } as NonNullable<Parameters<typeof createAgentReads>[0]["screenshotSpaces"]>,
    };
  }

  it("answers a DPR 1.25 capture at the frame's size and remembers it", async () => {
    const { remembered, store } = spaces();
    const { runner } = harness({
      screenshotSpaces: store,
      captureDeps: {
        captureVisibleTab: async () => PNG,
        activateTab: async () => undefined,
        measure: async () => DEVICE,
        crop: async (_url, cropRequest) => {
          expect(cropRequest).toEqual({ frame: FRAME, scale: 1 });
          return { data: "Y3NzLXNpemVk", width: 1187, height: 707 };
        },
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.result).toMatchObject({ width: 1187, height: 707, frame: FRAME, coverage: "viewport" });
    expect(remembered).toEqual([{ tabId: AGENT_TAB, space: { frame: FRAME, image: { width: 1187, height: 707 } } }]);
  });

  it("takes a picture with no frame, and keeps no space, when the page's zoom cannot be read (2026-10-18)", async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        getZoom: async () => {
          throw new Error("No tab with id");
        },
      },
    };
    const { remembered, store } = spaces();
    const { runner, diagnostics } = harness({
      screenshotSpaces: store,
      captureDeps: { captureVisibleTab: async () => PNG, activateTab: async () => undefined, measure: async () => DEVICE },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.outcome).toBe("ok");
    expect(response.result).not.toHaveProperty("frame");
    // Nothing new is stored, and what was stored is forgotten: a ratio from another moment is not kept.
    expect(remembered).toEqual([{ tabId: AGENT_TAB, space: undefined }]);
    expect(diagnostics).toContain("agent.screenshot.frame-unknown");
  });

  it("aims an emulated tab's clip in CSS pixels under page zoom, and refuses when the zoom is unreadable", async () => {
    const clips: unknown[] = [];
    const { remembered, store } = spaces();
    const build = () =>
      harness({
        screenshotSpaces: store,
        currentViewport: async () => ({ width: 500, height: 800 }) as never,
        sendOverAttachment: async (_tabId, method, params) => {
          // Scrolled to 400 CSS pixels, which is 500 in the override's units at 125 %.
          if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 400 } };
          if (method === "Page.captureScreenshot") clips.push((params as { clip: unknown }).clip);
          return { data: "cHJvdG9jb2w=" };
        },
        captureDeps: {
          captureVisibleTab: async () => {
            throw new Error("captureVisibleTab must not be used under emulation");
          },
          activateTab: async () => undefined,
          measure: async () => ({ width: 500, height: 800 }),
        },
      });
    (globalThis as { chrome?: unknown }).chrome = { tabs: { getZoom: async () => 1.25 } };

    const zoomed = await build().runner.run(request({ tabId: AGENT_TAB }));

    // Measured 2026-10-18: a 500x800 override at 125 % lays out 400x640 CSS pixels, and a CDP clip
    // is in the override's own units - a 400x640 clip shows only the top-left 80 % of the page.
    expect(zoomed.result).toMatchObject({ frame: { width: 400, height: 640 }, width: 500, height: 800 });
    expect(clips).toEqual([expect.objectContaining({ y: 500, width: 500, height: 800 })]);
    // The stored ratio is the real one: the picture's centre (250, 400) is CSS (200, 320).
    expect(remembered).toEqual([
      { tabId: AGENT_TAB, space: { frame: { width: 400, height: 640 }, image: { width: 500, height: 800 } } },
    ]);
    const space = remembered[0]!.space as Parameters<typeof toViewportPoint>[1];
    expect(toViewportPoint({ x: 250, y: 400 }, space)).toEqual({ x: 200, y: 320 });

    // A region is asked in CSS pixels and clipped in the override's units: 80 px at 125 % is 100.
    await build().runner.run(request({ tabId: AGENT_TAB, region: { x: 80, y: 40, width: 80, height: 160 } }));
    expect(clips.at(-1)).toEqual(expect.objectContaining({ x: 100, y: 550, width: 100, height: 200 }));

    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        getZoom: async () => {
          throw new Error("No tab with id");
        },
      },
    };
    const refused = await build().runner.run(request({ tabId: AGENT_TAB }));
    expect(refused).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
  });

  it("refuses a region once the page is no longer as wide as the picture's, before photographing (R-282)", async () => {
    const space = { frame: { width: 2560, height: 1440 }, image: { width: 1429, height: 804 } };
    const captured: number[] = [];
    const { runner } = harness({
      tabSize: async () => ({ width: 2048, height: 1440 }),
      screenshotSpaces: { get: async () => space, remember: async () => undefined },
      captureDeps: {
        captureVisibleTab: async (windowId) => (captured.push(windowId), PNG),
        activateTab: async () => undefined,
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB, region: { x: 10, y: 10, width: 100, height: 100 } }));

    expect(response).toEqual({
      callId: "call-1",
      outcome: "failed",
      reason:
        "viewport-changed (screenshot of a 2560 px wide page, now 2048); the window width or page zoom " +
        "changed since the last screenshot - take a new screenshot first",
    });
    expect(captured).toEqual([]);
    // A whole screenshot is how the agent gets a new space: never refused for the old one.
    expect((await runner.run(request({ tabId: AGENT_TAB }))).outcome).toBe("ok");
  });

  /**
   * 2026-10-17 follow-up: a region is read off the same picture a point is, so it is mapped into
   * the frame before it is checked and cropped; a region off the picture is refused naming the
   * picture's size. The answer echoes the region as the agent asked it.
   */
  it("crops a region read off a fitted picture at the matching place in the frame", async () => {
    const large = { width: 2560, height: 1440 };
    const space = { frame: large, image: { width: 1429, height: 804 } };
    const requests: unknown[] = [];
    const captured: number[] = [];
    const { runner } = harness({
      tabSize: async () => large,
      screenshotSpaces: { get: async () => space, remember: async () => undefined },
      captureDeps: {
        captureVisibleTab: async (windowId) => (captured.push(windowId), PNG),
        activateTab: async () => undefined,
        crop: async (_url, cropRequest) => {
          requests.push(cropRequest);
          return { data: "cmVnaW9u", width: 358, height: 179 };
        },
      },
    });
    const asked = { x: 100, y: 50, width: 200, height: 100 };

    const response = await runner.run(request({ tabId: AGENT_TAB, region: asked }));

    expect(requests).toEqual([{ frame: large, region: toViewportRegion(asked, space), scale: 1 }]);
    expect(response.result).toMatchObject({ coverage: "region", region: asked });

    const outside = await runner.run(request({ tabId: AGENT_TAB, region: { x: 1400, y: 0, width: 100, height: 100 } }));
    expect(outside).toEqual({
      callId: "call-1",
      outcome: "failed",
      reason: "region-outside-viewport (screenshot 1429x804)",
    });
    expect(captured).toHaveLength(1);
  });

  it("leaves the space alone for a region, and for a picture too large to send", async () => {
    const { remembered, store } = spaces();
    const huge = "A".repeat(SCREENSHOT_MAX_BASE64_CHARS * 2);
    const { runner } = harness({
      screenshotSpaces: store,
      captureDeps: {
        captureVisibleTab: async () => `data:image/png;base64,${huge}`,
        activateTab: async () => undefined,
        measure: async () => FRAME,
        crop: async () => ({ data: "cmVnaW9u", width: 125, height: 63 }),
      },
    });

    expect(
      (await runner.run(request({ tabId: AGENT_TAB, region: { x: 4, y: 8, width: 100, height: 50 } }))).outcome,
    ).toBe("ok");
    expect((await runner.run(request({ tabId: AGENT_TAB }))).reason).toMatch(/^screenshot-too-large/);
    expect(remembered).toEqual([]);
  });
});

/**
 * 031/T939, T941 - the screenshot tool photographs without fronting where T938 measured it fresh
 * (D-031-10, D-031-11 as amended, FR-478..480, R-462..R-464).
 *
 * The capture holds the tab's attachment for its own duration (R-466), and only a capture that
 * goes over the attachment does: a background tab in a visible window keeps today's
 * activate-and-restore with `captureVisibleTab`, which attaches nothing.
 */
describe("031 a screenshot that does not bring the tab forward", () => {
  beforeEach(() => {
    (globalThis as { chrome?: unknown }).chrome = { tabs: { getZoom: async () => 1 } };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  function callHolds(outcome: { ok: true } | { ok: false; unavailableReason: "devtools-open" } = { ok: true }) {
    const log: string[] = [];
    return {
      log,
      hold: async (tabId: number) => {
        log.push(`hold ${tabId}`);
        return { outcome, done: () => void log.push(`done ${tabId}`) };
      },
    };
  }

  const SURFACE = "U1VSRkFDRQ==";
  const MINIMIZED = {
    callId: "call-1",
    outcome: "failed",
    reason: "window-minimized",
    refusal: { reason: "window-minimized" },
    hint: WINDOW_MINIMIZED_HINT,
  };

  function recorder() {
    const activated: number[] = [];
    const visible: number[] = [];
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    return {
      activated,
      visible,
      sent,
      captureDeps: {
        captureVisibleTab: async (windowId: number) => (visible.push(windowId), PNG),
        activateTab: async (tabId: number) => void activated.push(tabId),
        measure: async () => FRAME,
      },
      send:
        (answer: () => Promise<Record<string, unknown>>) =>
        async (_tabId: number, method: string, params?: Record<string, unknown>) => {
          sent.push({ method, ...(params === undefined ? {} : { params }) });
          return method === "Page.captureScreenshot" ? answer() : {};
        },
    };
  }

  it("photographs the active tab of a covered window off its surface, holding the attachment and activating nothing", async () => {
    const seen = recorder();
    const held = callHolds();
    const { runner } = harness({
      agentActive: true,
      holdAttachment: held.hold,
      windowState: async () => "normal",
      sendOverAttachment: seen.send(async () => ({ data: SURFACE })),
      captureDeps: seen.captureDeps,
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toMatchObject({ outcome: "ok", result: { data: SURFACE, frame: FRAME, coverage: "viewport" } });
    expect(seen.sent).toEqual([{ method: "Page.captureScreenshot", params: { format: "png", fromSurface: true } }]);
    expect(seen.activated).toEqual([]);
    expect(seen.visible).toEqual([]);
    // Held for the capture, and let go once it is taken (R-466).
    expect(held.log).toEqual([`hold ${AGENT_TAB}`, `done ${AGENT_TAB}`]);
  });

  it("keeps activate-and-restore for a background tab in a visible window, and attaches nothing for it", async () => {
    const seen = recorder();
    const held = callHolds();
    const { runner } = harness({
      agentActive: false,
      holdAttachment: held.hold,
      windowState: async () => "normal",
      sendOverAttachment: seen.send(async () => ({ data: SURFACE })),
      captureDeps: seen.captureDeps,
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.outcome).toBe("ok");
    expect(seen.activated).toEqual([AGENT_TAB, OWNER_TAB]);
    expect(seen.visible).toEqual([WINDOW]);
    expect(seen.sent).toEqual([]);
    expect(held.log).toEqual([]);
  });

  it("falls back to the visible tab when the attachment is refused, or the surface capture fails (R-464)", async () => {
    for (const setup of [
      { held: callHolds({ ok: false, unavailableReason: "devtools-open" }), answer: async () => ({ data: SURFACE }) },
      {
        held: callHolds(),
        answer: async (): Promise<Record<string, unknown>> => {
          throw new Error("Unable to capture screenshot");
        },
      },
    ]) {
      const seen = recorder();
      const { runner } = harness({
        agentActive: true,
        holdAttachment: setup.held.hold,
        windowState: async () => "normal",
        sendOverAttachment: seen.send(setup.answer),
        captureDeps: seen.captureDeps,
      });

      const response = await runner.run(request({ tabId: AGENT_TAB }));

      expect(response).toMatchObject({ outcome: "ok", result: { data: "iVBORw0KGgo=" } });
      expect(seen.visible).toEqual([WINDOW]);
      // The tab was already in front: the fallback costs the owner nothing either.
      expect(seen.activated).toEqual([]);
      expect(setup.held.log).toEqual([`hold ${AGENT_TAB}`, `done ${AGENT_TAB}`]);
    }
  });

  it("keeps no fallback for an emulated tab: a failed protocol picture is refused, never taken off the window", async () => {
    const seen = recorder();
    const held = callHolds();
    const { runner } = harness({
      agentActive: true,
      holdAttachment: held.hold,
      windowState: async () => "normal",
      currentViewport: async () => ({ width: 2560, height: 1440 }),
      sendOverAttachment: seen.send(async () => {
        throw new Error("Unable to capture screenshot");
      }),
      captureDeps: seen.captureDeps,
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
    expect(seen.visible).toEqual([]);
    expect(held.log).toEqual([`hold ${AGENT_TAB}`, `done ${AGENT_TAB}`]);
  });

  it("photographs the active tab of a minimized window without restoring it", async () => {
    const seen = recorder();
    const held = callHolds();
    const { runner } = harness({
      agentActive: true,
      holdAttachment: held.hold,
      windowState: async () => "minimized",
      sendOverAttachment: seen.send(async () => ({ data: SURFACE })),
      captureDeps: seen.captureDeps,
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toMatchObject({ outcome: "ok", result: { data: SURFACE } });
    expect(seen.activated).toEqual([]);
    expect(seen.visible).toEqual([]);
  });

  it("answers window-minimized with the hint when the minimized window's capture fails or cannot attach, restoring nothing", async () => {
    for (const setup of [
      {
        held: callHolds(),
        answer: async (): Promise<Record<string, unknown>> => {
          throw new Error("surface-capture-timed-out");
        },
      },
      { held: callHolds({ ok: false, unavailableReason: "devtools-open" }), answer: async () => ({ data: SURFACE }) },
    ]) {
      const seen = recorder();
      const { runner } = harness({
        agentActive: true,
        holdAttachment: setup.held.hold,
        windowState: async () => "minimized",
        sendOverAttachment: seen.send(setup.answer),
        captureDeps: seen.captureDeps,
      });

      const response = await runner.run(request({ tabId: AGENT_TAB }));

      expect(response).toEqual(MINIMIZED);
      // Nothing activated, and no window-sized picture of a window that is not on screen.
      expect(seen.activated).toEqual([]);
      expect(seen.visible).toEqual([]);
      expect(setup.held.log).toEqual([`hold ${AGENT_TAB}`, `done ${AGENT_TAB}`]);
    }
  });

  it("brings a background tab forward inside a minimized window, puts the owner's tab back, and says so when that fails too", async () => {
    const ok = recorder();
    const okRun = harness({
      agentActive: false,
      holdAttachment: callHolds().hold,
      windowState: async () => "minimized",
      sendOverAttachment: ok.send(async () => ({ data: SURFACE })),
      captureDeps: ok.captureDeps,
    });
    expect(await okRun.runner.run(request({ tabId: AGENT_TAB }))).toMatchObject({ outcome: "ok", result: { data: SURFACE } });
    expect(ok.activated).toEqual([AGENT_TAB, OWNER_TAB]);
    expect(ok.visible).toEqual([]);

    const failed = recorder();
    const failedRun = harness({
      agentActive: false,
      holdAttachment: callHolds().hold,
      windowState: async () => "minimized",
      sendOverAttachment: failed.send(async () => {
        throw new Error("Unable to capture screenshot");
      }),
      captureDeps: failed.captureDeps,
    });
    expect(await failedRun.runner.run(request({ tabId: AGENT_TAB }))).toEqual(MINIMIZED);
    expect(failed.activated).toEqual([AGENT_TAB, OWNER_TAB]);
    expect(failed.visible).toEqual([]);
  });

  /**
   * 032/T975 (R-490, FR-498): the hung kind of surface capture - the command never answers - ends the
   * call's hold at its bound exactly as a capture that came back does. The browser-side command
   * cannot be cancelled; what matters is that the tab is not kept for it, so the idle release that
   * eventually ends it still comes.
   */
  it("ends the call's hold when the surface capture misses its bound, so the idle countdown arms (032/T975)", async () => {
    vi.useFakeTimers();
    try {
      const debug = scriptedDebugger();
      const attachments = createInputAttachments({ debug: debug.adapter });
      const seen = recorder();
      const { runner } = harness({
        agentActive: true,
        holdAttachment: (tabId) => attachments.hold(tabId),
        windowState: async () => "minimized",
        sendOverAttachment: seen.send(() => new Promise<never>(() => {})),
        captureDeps: seen.captureDeps,
      });

      const running = runner.run(request({ tabId: AGENT_TAB }));
      await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS - 1);
      // The capture is still out: the call is in progress and the tab is held under it.
      expect(attachments.holders(AGENT_TAB)).toEqual(["input"]);
      await vi.advanceTimersByTimeAsync(1);

      expect(await running).toEqual(MINIMIZED);
      // The hold ended with the bound: from here the tab is idle and counts down as after any call.
      await vi.advanceTimersByTimeAsync(IDLE_DETACH_MS - 1);
      expect(debug.state.detached).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(debug.state.detached).toEqual([AGENT_TAB]);
      expect(attachments.holders(AGENT_TAB)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #93: a shot that never answered is a page that did not respond, not a page Chrome refused to
   * photograph - `not-readable` would tell the agent never to try this page again. A minimized
   * window keeps its own answer (above), and a failed surface still falls back first (R-464).
   */
  it("answers a picture that never came back as the page not responding, not as a refusal (#93)", async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      for (const setup of [
        { name: "visible tab", agentActive: false, visible: never, answer: async () => ({ data: SURFACE }) },
        {
          name: "emulated",
          agentActive: true,
          emulated: true,
          visible: async () => PNG,
          answer: never,
        },
        {
          name: "surface failed, then the visible tab hung",
          agentActive: true,
          visible: never,
          answer: async (): Promise<Record<string, unknown>> => {
            throw new Error("Unable to capture screenshot");
          },
        },
      ]) {
        const seen = recorder();
        const { runner } = harness({
          agentActive: setup.agentActive,
          holdAttachment: callHolds().hold,
          windowState: async () => "normal",
          ...(setup.emulated ? { currentViewport: async () => ({ width: 2560, height: 1440 }) } : {}),
          sendOverAttachment: seen.send(setup.answer),
          captureDeps: { ...seen.captureDeps, captureVisibleTab: setup.visible },
        });

        let response: unknown;
        void runner.run(request({ tabId: AGENT_TAB })).then((answered) => void (response = answered));
        // One bound: each case has exactly one step that never answers.
        await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS);

        // #95: with a sentence in the capture's own words - the bound is 5 s, so it names no number.
        expect(response, setup.name).toMatchObject({ callId: "call-1", outcome: "failed", reason: "page-not-responding" });
        const hint = (response as { hint?: string }).hint;
        expect(hint, setup.name).toMatch(/screenshot/i);
        expect(hint, setup.name).not.toMatch(/\d/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #95: the surface picture ran out of time and the visible-tab picture was tried next. That one then
   * failing for another reason (the owner switched tabs meanwhile) does not undo that a shot ran out
   * of time: the answer is still the page not responding, never a page Chrome refused.
   */
  it("keeps page-not-responding when the visible-tab fallback fails for another reason after a surface timeout (#95)", async () => {
    vi.useFakeTimers();
    try {
      const seen = recorder();
      const { runner } = harness({
        agentActive: true,
        holdAttachment: callHolds().hold,
        windowState: async () => "normal",
        sendOverAttachment: seen.send(() => new Promise<never>(() => {})),
        captureDeps: {
          ...seen.captureDeps,
          captureVisibleTab: async () => {
            throw new Error("Tabs cannot be edited right now");
          },
        },
      });

      let response: unknown;
      void runner.run(request({ tabId: AGENT_TAB })).then((answered) => void (response = answered));
      await vi.advanceTimersByTimeAsync(SURFACE_CAPTURE_TIMEOUT_MS);

      expect(response).toMatchObject({ callId: "call-1", outcome: "failed", reason: "page-not-responding" });
      // The surface command went out once and hung; the visible tab's failure is the later one.
      expect(seen.sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * #95 review I1: the frame is measured, and the picture fitted or cropped to it, for the window the
   * caller listed the tab in. A tab found in another window when its turn starts is therefore refused,
   * not followed: that window's viewport may be another size, and a picture cropped at the old one
   * would be the wrong rectangle with `cropped: true`. Nothing is brought forward or put back in
   * either window.
   */
  it("refuses a tab found in another window when its turn starts, touching neither window (#95)", async () => {
    const seen = recorder();
    const { runner } = harness({
      agentActive: false,
      captureDeps: {
        ...seen.captureDeps,
        tabOf: async () => ({ windowId: WINDOW + 1, active: true }),
        isShowing: async () => true,
        // The other window's viewport is not the measured frame; an `ok` would be fitted to the wrong one.
        measure: async () => ({ width: 1187, height: 900 }),
        crop: async (_dataUrl, request) => ({
          data: "Y3JvcHBlZA==",
          width: request.region?.width ?? FRAME.width,
          height: request.region?.height ?? FRAME.height,
        }),
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
    expect(seen.activated).toEqual([]);
    expect(seen.visible).toEqual([]);
  });

  /**
   * #102: a background tab of a minimized window takes the surface path. If the owner moved it to
   * another window during the wait, the refusal is about the tab not being where it was listed, not a
   * window to restore - `window-minimized` would send the owner to the wrong window. A minimized
   * window whose surface failed for another reason keeps its own answer (above).
   */
  it("refuses a minimized window's tab found in another window as capture-refused, not window-minimized (#102)", async () => {
    const seen = recorder();
    const { runner } = harness({
      agentActive: false,
      holdAttachment: callHolds().hold,
      windowState: async () => "minimized",
      sendOverAttachment: seen.send(async () => ({ data: SURFACE })),
      captureDeps: {
        ...seen.captureDeps,
        tabOf: async () => ({ windowId: WINDOW + 1, active: true }),
      },
    });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
    expect(seen.activated).toEqual([]);
    expect(seen.visible).toEqual([]);
  });
});

/**
 * 033/T997, FR-509, R-499, D-033-5 - a picture returned to the agent has none of the Hallpass marks
 * (pointer, caption, ring, pill, glow) in it. The page is told to hide them, the capture waits for the
 * page to say it has painted that (bounded: a page that never answers costs 250 ms), and the page is told to
 * show them again whatever became of the capture. Only these two agent paths do this - the GIF frames
 * keep the marks (`frame-capture.test.ts`).
 */
describe("033/T997 the marks are hidden around an agent screenshot", () => {
  type Marks = NonNullable<Parameters<typeof createAgentReads>[0]["marks"]>;

  beforeEach(() => {
    (globalThis as { chrome?: unknown }).chrome = { tabs: { getZoom: async () => 1 } };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  /** What happened, in order: the page was told to hide, the browser was asked for a picture, the page was told to show. */
  function watched(options: { hide?: () => unknown; show?: () => unknown; capture?: () => Promise<string> } = {}) {
    const log: string[] = [];
    const sent: Array<{ tabId: number; message: unknown }> = [];
    const marks: Marks = async (tabId, message) => {
      sent.push({ tabId, message });
      const hidden = message.hidden;
      log.push(hidden ? "hide" : "show");
      if (hidden && options.hide) return options.hide();
      if (!hidden && options.show) return options.show();
      return { painted: true };
    };
    const captureDeps = {
      captureVisibleTab: async () => {
        log.push("capture");
        return options.capture ? options.capture() : PNG;
      },
      activateTab: async () => undefined,
      measure: async () => FRAME,
      crop: async () => ({ data: "cmVnaW9u", width: 125, height: 63 }),
      encodeJpeg: async () => "/9j/4AAQ",
    };
    return { log, sent, marks, captureDeps };
  }

  it("hides, then captures, then shows - for a whole-viewport screenshot", async () => {
    const seen = watched();
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
    expect(seen.sent).toEqual([
      { tabId: AGENT_TAB, message: { type: "marks", hidden: true } },
      { tabId: AGENT_TAB, message: { type: "marks", hidden: false } },
    ]);
  });

  it("hides, then captures, then shows - for a region", async () => {
    const seen = watched();
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB, region: { x: 4, y: 8, width: 100, height: 50 } }));

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
  });

  it("does not capture until the page has answered that the marks are painted away", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const seen = watched({ hide: () => new Promise((resolve) => void (answer = resolve)) });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const running = runner.run(request({ tabId: AGENT_TAB }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seen.log, "the picture waits for the page").toEqual(["hide"]);

    answer({ painted: true });
    await running;
    expect(seen.log).toEqual(["hide", "capture", "show"]);
  });

  it("a page that never answers costs at most 250 ms, then the picture is taken and the marks come back", async () => {
    const seen = watched({ hide: () => new Promise(() => {}) });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const started = Date.now();
    const running = runner.run(request({ tabId: AGENT_TAB }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen.log, "still inside the wait").toEqual(["hide"]);
    const response = await running;
    const waited = Date.now() - started;

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
    expect(waited).toBeGreaterThanOrEqual(240);
    expect(waited).toBeLessThan(1500);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("Could not establish connection. Receiving end does not exist."))],
    ["throws", () => { throw new Error("no such tab"); }],
  ])("a hide message that %s does not fail the screenshot", async (_name, hide) => {
    const seen = watched({ hide });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
  });

  // 033 review I2: the recorder takes its frame as soon as the screenshot returns, so the marks must be
  // painted back by then - the call does not finish until the page has answered the show.
  it("does not return until the page has answered the show", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const seen = watched({ show: () => new Promise((resolve) => void (answer = resolve)) });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    let done = false;
    const running = runner.run(request({ tabId: AGENT_TAB })).then((response) => {
      done = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seen.log).toEqual(["hide", "capture", "show"]);
    expect(done, "the screenshot waits for the marks to be painted back").toBe(false);

    answer({ painted: true });
    expect((await running).outcome).toBe("ok");
  });

  it("a page that never answers the show costs at most 250 ms more, and the screenshot still succeeds", async () => {
    const seen = watched({ show: () => new Promise(() => {}) });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const started = Date.now();
    const response = await runner.run(request({ tabId: AGENT_TAB }));
    const waited = Date.now() - started;

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
    expect(waited).toBeGreaterThanOrEqual(240);
    expect(waited).toBeLessThan(1500);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("Could not establish connection. Receiving end does not exist."))],
    ["throws", () => { throw new Error("no such tab"); }],
  ])("a show message that %s does not fail the screenshot", async (_name, show) => {
    const seen = watched({ show });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response.outcome).toBe("ok");
    expect(seen.log).toEqual(["hide", "capture", "show"]);
  });

  it("shows the marks again when the capture throws", async () => {
    const seen = watched({
      capture: async () => {
        throw new Error("Cannot access contents of the page");
      },
    });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB }));

    expect(response).toEqual({ callId: "call-1", outcome: "not-readable", reason: "capture-refused" });
    expect(seen.log).toEqual(["hide", "capture", "show"]);
  });

  it("leaves the marks alone when the call is refused before any picture (region outside the viewport)", async () => {
    const seen = watched();
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const response = await runner.run(request({ tabId: AGENT_TAB, region: { x: 5000, y: 8, width: 100, height: 50 } }));

    expect(response.outcome).toBe("failed");
    // Nothing was photographed, so the page was never asked to hide anything.
    expect(seen.log).toEqual([]);
  });

  it("two screenshots of one tab at once hide once and show once, after both pictures", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => void (release = resolve));
    let first = true;
    const seen = watched({
      capture: async () => {
        if (first) {
          first = false;
          await gate;
        }
        return PNG;
      },
    });
    const { runner } = harness({ marks: seen.marks, captureDeps: seen.captureDeps });

    const one = runner.run(request({ tabId: AGENT_TAB }));
    const two = runner.run(request({ tabId: AGENT_TAB }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seen.log.filter((entry) => entry === "show"), "the marks stay hidden while a picture is out").toEqual([]);
    release();
    await Promise.all([one, two]);

    expect(seen.log.filter((entry) => entry === "hide")).toHaveLength(1);
    expect(seen.log.filter((entry) => entry === "show")).toHaveLength(1);
    expect(seen.log.at(-1)).toBe("show");
  });

  // #68: the hold is released (and deleted) before the show is awaited, so a capture that starts while
  // the first one's show is still out hides again, rather than finding the old hold and skipping its hide.
  it("a capture that starts during another's show sends its own hide and waits for it before capturing", async () => {
    const log: string[] = [];
    const answers: Array<() => void> = [];
    const send = (_tabId: number, message: { type: "marks"; hidden: boolean }) => {
      log.push(message.hidden ? "hide" : "show");
      // The first hide is answered at once; the first show and the second hide stay pending.
      if (log.length === 1) return { painted: true };
      return new Promise<void>((resolve) => void answers.push(resolve));
    };
    const capturedA = vi.fn(async () => "a");
    const capturedB = vi.fn(async () => {
      log.push("capture-b");
      return "b";
    });

    const one = withMarksHidden(TAB_FOR_HOLDS, capturedA, send);
    await vi.waitFor(() => expect(log, "A's show is out and unanswered").toEqual(["hide", "show"]));
    expect(capturedA).toHaveBeenCalledTimes(1);

    const two = withMarksHidden(TAB_FOR_HOLDS, capturedB, send);
    await vi.waitFor(() => expect(log, "B hides again instead of being skipped").toEqual(["hide", "show", "hide"]));
    expect(capturedB, "B's picture waits for B's own hide to be answered").not.toHaveBeenCalled();

    answers[0]!(); // A's show is answered
    await expect(one).resolves.toBe("a");
    expect(capturedB, "A finishing does not release B's hide").not.toHaveBeenCalled();

    answers[1]!(); // B's hide is answered
    await vi.waitFor(() => expect(log).toEqual(["hide", "show", "hide", "capture-b", "show"]));
    answers[2]!(); // B's show is answered
    await expect(two).resolves.toBe("b");
    expect(log.filter((entry) => entry !== "capture-b")).toEqual(["hide", "show", "hide", "show"]);
  });
});
