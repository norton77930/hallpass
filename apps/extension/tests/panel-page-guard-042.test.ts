import { describe, expect, it } from "vitest";
import { LOCAL_PAGE_HINT } from "@hallpass/contracts";
import { createPanelPageGuard, isPanelReachableUrl } from "../src/service-worker/panel-page-guard.js";

/**
 * 042 FR-610, R-569 - the parts of the side-panel local-page rule that the dispatch point cannot
 * cover by itself: which addresses a panel agent may reach, and the frames a recording takes after
 * the call that earned them has already answered.
 *
 * A recording's frame is taken after the action's answer, past the settle wait (008 FR-101), so a
 * check at dispatch is not a check at the moment of the picture. The guard wraps the capture
 * instead: the tab's address is read before the picture and again after it, and a frame of a page
 * that is not a web page - before, or by the time the picture came back - is dropped as a skipped
 * frame, never handed to the recording.
 */

type Frame = { ok: true; jpegBase64?: string } | { ok: false; reason: "capture-failed" };
const SKIPPED: Frame = { ok: false, reason: "capture-failed" };

function guardOver(urls: Map<number, string | undefined>, panel = true) {
  return createPanelPageGuard({
    isPanelSession: () => panel,
    tabUrl: async (tabId) => urls.get(tabId),
    mainTabId: async () => 1,
  });
}

describe("042 FR-610 isPanelReachableUrl", () => {
  it("lets a panel agent reach web pages and a blank tab, and nothing else", () => {
    for (const url of ["https://agent.test/one", "http://localhost:8080/", "about:blank", "about:blank#top"]) {
      expect(isPanelReachableUrl(url), url).toBe(true);
    }
    for (const url of [
      "file:///tmp/canary.txt",
      "FILE:///tmp/canary.txt",
      "view-source:https://agent.test/",
      "filesystem:https://agent.test/temporary/a",
      "chrome://history/",
      "chrome-untrusted://print/",
      "devtools://devtools/bundled/inspector.html",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html",
      "about:settings",
      "blob:https://agent.test/0d6e",
      "not a url",
    ]) {
      expect(isPanelReachableUrl(url), url).toBe(false);
    }
  });
});

describe("042 FR-610 which sessions the rule covers (review round 1)", () => {
  it("keeps covering a session once it was a panel session, whatever its record says later", () => {
    let panel = true;
    const guard = createPanelPageGuard({
      isPanelSession: () => panel,
      tabUrl: async () => undefined,
      mainTabId: async () => undefined,
    });
    expect(guard.applies("panel-session-1")).toBe(true);

    // The record deleted, or re-greeted without its panel token: still a panel session's call.
    panel = false;
    expect(guard.applies("panel-session-1")).toBe(true);
    expect(guard.applies("session-h1")).toBe(false);
  });
});

describe("042 FR-610 destinations a panel agent is refused (review round 1)", () => {
  const request = (url: string) => ({ callId: "c-1", sessionId: "panel-session-1", tool: "navigate" as const, tabId: 7, args: { url } });

  it("refuses the local-file and browser schemes with the local-page hint", async () => {
    const guard = guardOver(new Map([[7, "https://agent.test/one"]]));
    for (const url of ["file:///tmp/canary.txt", "view-source:https://agent.test/", "chrome://history/", "about:settings"]) {
      expect((await guard.before(request(url)))?.hint, url).toBe(LOCAL_PAGE_HINT);
    }
  });

  it("leaves an address typed without a scheme to the navigation, as for an outside agent", async () => {
    const guard = guardOver(new Map([[7, "https://agent.test/one"]]));
    for (const url of [
      "localhost:3000",
      "LOCALHOST:3000/",
      "example.com:8080/x",
      "example.com:8080?q=1",
      "app.example.co.uk:443#top",
      "https://agent.test/two",
      "about:blank",
    ]) {
      expect(await guard.before(request(url)), url).toBeUndefined();
    }
  });

  it("refuses a Windows drive or share address, for navigate and tabs_create alike (review round 2)", async () => {
    // Chrome's address fix-up turns a drive spec into file:///C:/…; `new URL` reads it as scheme `c:`.
    const guard = guardOver(new Map([[7, "https://agent.test/one"]]));
    for (const tool of ["navigate", "tabs_create"] as const) {
      for (const url of [
        "C:/Windows/win.ini",
        "c:\\Windows\\win.ini",
        "C:",
        "C:3000",
        "\\\\server\\share\\x.txt",
        "//server/share/x.txt",
        "/etc/passwd",
        "not a url",
      ]) {
        const req = { callId: "c-1", sessionId: "panel-session-1", tool, tabId: tool === "navigate" ? 7 : undefined, args: { url } };
        expect((await guard.before(req as never))?.hint, `${tool} ${url}`).toBe(LOCAL_PAGE_HINT);
      }
    }
  });

  it("gives the host:port exemption only to a host name followed by a port (review round 2)", async () => {
    const guard = guardOver(new Map([[7, "https://agent.test/one"]]));
    for (const url of [
      // A scheme Chrome knows, followed by digits, is that scheme - not a host and a port.
      "file:3000",
      "chrome:80",
      "view-source:8080",
      // A single-label name other than localhost could be a scheme a handler is registered for.
      "intranet:8080",
      // Not a port: letters, too many digits, or something other than a path, query or fragment after it.
      "localhost:abc",
      "localhost:123456",
      "localhost:3000\\x",
      "example.com:8080@file",
      "ftp://agent.test/",
      "blob:https://agent.test/0d6e",
    ]) {
      expect((await guard.before(request(url)))?.hint, url).toBe(LOCAL_PAGE_HINT);
    }
  });
});

describe("042 FR-610 a new tab's address after it was created (review round 2)", () => {
  const request = { callId: "c-1", sessionId: "panel-session-1", tool: "tabs_create" as const, args: { url: "https://agent.test/two" } };
  const created = (tabId: number, url: string) => ({ callId: "c-1", outcome: "ok" as const, result: { tabId, url, title: "" } });

  it("withholds the answer when Chrome put the created tab on a local page", async () => {
    const guard = guardOver(new Map([[40, "file:///tmp/canary.txt"]]));
    expect(await guard.after(request, created(40, "about:blank"))).toMatchObject({ outcome: "not-actionable", hint: LOCAL_PAGE_HINT });
  });

  it("answers a created tab that is on a web page or still blank, or already gone", async () => {
    for (const [url, answer] of [
      ["https://agent.test/two", created(40, "https://agent.test/two")],
      ["about:blank", created(40, "about:blank")],
      [undefined, created(40, "about:blank")],
    ] as const) {
      const guard = guardOver(new Map([[40, url]]));
      expect(await guard.after(request, answer), String(url)).toEqual(answer);
    }
  });
});

describe("042 FR-610 a panel session's answer after the call (review round 1)", () => {
  const ok = { callId: "c-1", outcome: "ok" as const, result: { data: "picture" } };
  const request = (tool: "screenshot" | "computer" | "click", args: Record<string, unknown>) => ({
    callId: "c-1",
    sessionId: "panel-session-1",
    tool,
    tabId: 7,
    args,
  });

  it("withholds a picture of a tab that is gone by the time it came back", async () => {
    const guard = guardOver(new Map());
    for (const [tool, args] of [
      ["screenshot", {}],
      ["computer", { action: "screenshot" }],
      ["computer", { action: "zoom", region: [0, 0, 10, 10] }],
    ] as const) {
      expect(await guard.after(request(tool, args), ok), `${tool} ${JSON.stringify(args)}`).toEqual({
        callId: "c-1",
        outcome: "stale",
        reason: "tab-gone",
      });
    }
  });

  it("lets an action that closed its own tab answer what it did", async () => {
    const guard = guardOver(new Map());
    expect(await guard.after(request("click", { target: { coordinate: [1, 1] } }), ok)).toEqual(ok);
  });
});

describe("042 FR-610 recording frames of a panel session", () => {
  it("takes no frame of a tab on a local page", async () => {
    const guard = guardOver(new Map([[7, "file:///tmp/canary.txt"]]));
    let taken = 0;

    const frame = await guard.capture<Frame>(7, async () => {
      taken += 1;
      return { ok: true } as const;
    }, SKIPPED);

    expect(frame).toEqual(SKIPPED);
    expect(taken).toBe(0);
  });

  it("drops a frame whose tab went to a local page while it was being taken", async () => {
    const urls = new Map<number, string | undefined>([[7, "https://agent.test/one"]]);
    const guard = guardOver(urls);

    const frame = await guard.capture<Frame>(7, async () => {
      urls.set(7, "file:///tmp/canary.txt");
      return { ok: true, jpegBase64: "secret" } as const;
    }, SKIPPED);

    expect(frame).toEqual(SKIPPED);
  });

  it("keeps a frame of a web page, and takes none of a tab Chrome no longer has", async () => {
    const guard = guardOver(new Map([[7, "https://agent.test/one"]]));
    const kept = await guard.capture<Frame>(7, async () => ({ ok: true, jpegBase64: "page" }) as const, SKIPPED);
    expect(kept).toEqual({ ok: true, jpegBase64: "page" });

    let taken = 0;
    const gone = await guard.capture<Frame>(8, async () => {
      taken += 1;
      return { ok: true } as const;
    }, SKIPPED);
    expect(gone).toEqual(SKIPPED);
    expect(taken).toBe(0);
  });
});
