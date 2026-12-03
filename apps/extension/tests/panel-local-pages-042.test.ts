import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_PAGE_HINT } from "@hallpass/contracts";
import { composeAgentRuntime } from "../src/service-worker/agent-runtime.js";
import type { AgentPortLike } from "../src/service-worker/agent-bridge.js";
import { PANEL_CONSENT_KEY } from "../src/service-worker/panel-consent.js";
import { LOCAL_PAGE_TITLE, LOCAL_PAGE_URL } from "../src/service-worker/panel-page-guard.js";

/**
 * 042 FR-610, R-569 - a side-panel agent cannot reach, capture, read or act on a local-file or
 * browser-internal page (owner ruling A, 2026-11-30; found by the T1178 live lock probe).
 *
 * The probe's locked Claude Code read a local file by sending its own tab to `file:///…` and taking a
 * screenshot of it: `get_page_text` refused, the picture did not. The refusal sits at the dispatch
 * point, for panel sessions only: a destination that is not a web page is refused before Chrome is
 * asked, and a tab whose address is not a web page is refused before any runner reaches it - and its
 * answer withheld when the tab became one while the call ran. An outside agent's calls are exactly
 * what they were: it has a file system of its own, and the ruling is about agents that do not.
 */

type FakePort = AgentPortLike & { sent: unknown[]; emit(message: unknown): void };

function fakePort(): FakePort {
  const listeners: Array<(message: unknown) => void> = [];
  return {
    sent: [],
    postMessage(message: unknown) {
      this.sent.push(message);
    },
    disconnect() {},
    onMessage: { addListener: (cb: (message: unknown) => void) => void listeners.push(cb) },
    onDisconnect: { addListener: () => undefined },
    emit(message: unknown) {
      for (const listener of listeners) listener(message);
    },
  };
}

const BROKER = "broker-aaaaaaaaaaaaaaaaaaaaaaaa";
const CONVERSATION = "conv-0123456789abcdef";
const TOKEN = "t".repeat(43);
const PANEL_AGENT = `panel:${CONVERSATION}`;
const PANEL_SESSION = "panel-session-1";
const EXTERNAL_SESSION = "session-h1";
const WEB_TAB = 7;
const FILE_TAB = 9;
const CANARY = "file:///tmp/hallpass-canary/canary.txt";

/** The picture `captureVisibleTab` hands back while `tabId` is the one its window shows. */
const pictureOf = (tabId: number) => Buffer.from(`picture-of-tab-${tabId}`).toString("base64");

const brokerHello = { type: "hello", sessionId: BROKER, agentId: "hallpass-broker", displayName: "Hallpass", role: "broker" };
const tokenFrame = { type: "conversation-browser-token", sessionId: BROKER, conversationId: CONVERSATION, token: TOKEN };
const panelHello = { type: "hello", sessionId: PANEL_SESSION, agentId: PANEL_AGENT, displayName: "claude-code", panelToken: TOKEN };
const pairRequest = (sessionId: string, agentId: string) => ({
  type: "pair-request",
  agentId,
  displayName: "Claude Code",
  origin: "stdio:local",
  sessionId,
});
const call = (sessionId: string, callId: string, tool: string, args: Record<string, unknown>) => ({
  callId,
  sessionId,
  tool,
  args,
});

type FakeTab = { id: number; url: string; title: string; groupId: number; active: boolean; windowId: number };

function installChrome() {
  const local: Record<string, unknown> = {
    [PANEL_CONSENT_KEY]: { granted: true, at: "2026-10-19T00:00:00.000Z" },
    // Every site skips its checks, so nothing here is held at a consent card: a refusal below is
    // the local-page rule's, never the owner's.
    agentSiteModes: { "https://agent.test": { mode: "skip-checks" } },
  };
  const session: Record<string, unknown> = {};
  const state = {
    local,
    tabs: [
      { id: WEB_TAB, url: "https://agent.test/one", title: "Agent one", groupId: -1, active: true, windowId: 900 },
      { id: FILE_TAB, url: CANARY, title: "canary.txt", groupId: -1, active: false, windowId: 900 },
    ] as FakeTab[],
    /** Every `chrome.tabs.update` / `create` / `goBack` - the calls that send a tab somewhere. */
    updates: [] as Array<{ tabId: number; url?: string }>,
    creates: [] as Array<{ url?: string }>,
    /** Where Chrome puts a tab it creates, when that is not the url asked for (its address fix-up). */
    createdLandsOn: undefined as string | undefined,
    goBacks: [] as number[],
    /** Where `goBack` takes a tab: the history entry before the page it is on. */
    backTo: new Map<number, string>(),
    /** Every picture: a `captureVisibleTab` or a CDP `Page.captureScreenshot`. */
    captures: 0,
    commands: [] as string[],
    /** Which tab each `captureVisibleTab` photographed: the one its window was showing. */
    shots: [] as number[],
    /** Runs on every debugger command, before its answer; a throw is the command's failure. */
    onCommand: undefined as ((method: string) => void) | undefined,
  };
  let nextGroupId = 100;
  let nextTabId = 40;
  const area = (store: Record<string, unknown>) => ({
    async get(keys: string[] | string) {
      const out: Record<string, unknown> = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) if (key in store) out[key] = store[key];
      return out;
    },
    async set(values: Record<string, unknown>) {
      Object.assign(store, values);
    },
    async remove(keys: string[]) {
      for (const key of keys) delete store[key];
    },
  });
  const updatedListeners: Array<(tabId: number, change: unknown, tab: FakeTab) => void> = [];
  const moved = (tab: FakeTab, url: string) => {
    tab.url = url;
    for (const listener of updatedListeners) listener(tab.id, { status: "complete", url }, tab);
  };
  (globalThis as { chrome?: unknown }).chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create() {}, clear: async () => true, getAll: async () => [], onAlarm: { addListener() {} } },
    runtime: { id: "hallpass-test-extension", onMessage: { addListener() {} } },
    i18n: { getUILanguage: () => "en-US" },
    scripting: { async executeScript() { return []; } },
    tabs: {
      async sendMessage() {
        return { documentEpoch: "doc-1", canonicalOrigin: "https://agent.test" };
      },
      async get(tabId: number) {
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error("No tab with id");
        return { ...tab, status: "complete" };
      },
      // The filters Chrome applies; `captureTab` asks for a window's active tab at its turn (#93).
      async query(filter: { active?: boolean; windowId?: number } = {}) {
        return state.tabs.filter(
          (tab) =>
            (filter.active === undefined || tab.active === filter.active) &&
            (filter.windowId === undefined || tab.windowId === filter.windowId),
        );
      },
      async create({ url }: { url?: string }) {
        state.creates.push(url === undefined ? {} : { url });
        const tab: FakeTab = { id: nextTabId++, url: state.createdLandsOn ?? url ?? "about:blank", title: "", groupId: -1, active: false, windowId: 900 };
        state.tabs.push(tab);
        return tab;
      },
      async update(tabId: number, properties: { url?: string; active?: boolean }) {
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        if (properties.active === true && tab) {
          // Bringing a tab forward is what `captureVisibleTab` photographs: one active tab per window.
          for (const other of state.tabs) if (other.windowId === tab.windowId) other.active = other.id === tabId;
          return tab;
        }
        state.updates.push({ tabId, ...(properties.url === undefined ? {} : { url: properties.url }) });
        if (tab && properties.url !== undefined) setTimeout(() => moved(tab, properties.url!), 0);
        return tab;
      },
      async goBack(tabId: number) {
        state.goBacks.push(tabId);
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        const back = state.backTo.get(tabId);
        if (tab && back !== undefined) setTimeout(() => moved(tab, back), 0);
      },
      async getZoom() {
        return 1;
      },
      async group({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) {
        const target = groupId ?? nextGroupId++;
        for (const tabId of tabIds) {
          const tab = state.tabs.find((candidate) => candidate.id === tabId);
          if (tab) tab.groupId = target;
        }
        return target;
      },
      async ungroup(tabIds: number[]) {
        for (const tabId of tabIds) {
          const tab = state.tabs.find((candidate) => candidate.id === tabId);
          if (tab) tab.groupId = -1;
        }
      },
      async captureVisibleTab(windowId: number) {
        state.captures += 1;
        const showing = state.tabs.find((candidate) => candidate.windowId === windowId && candidate.active);
        if (!showing) throw new Error("No active tab");
        state.shots.push(showing.id);
        return `data:image/png;base64,${pictureOf(showing.id)}`;
      },
      onUpdated: {
        addListener: (listener: (tabId: number, change: unknown, tab: FakeTab) => void) => void updatedListeners.push(listener),
        removeListener: (listener: (tabId: number, change: unknown, tab: FakeTab) => void) => {
          const at = updatedListeners.indexOf(listener);
          if (at >= 0) updatedListeners.splice(at, 1);
        },
      },
    },
    windows: {
      async get(windowId: number) {
        return { id: windowId, state: "normal", focused: true };
      },
    },
    tabGroups: { async update(groupId: number) { return { id: groupId }; } },
    debugger: {
      async getTargets() {
        return [];
      },
      async attach() {},
      async detach() {},
      async sendCommand(_target: unknown, method: string) {
        state.commands.push(method);
        state.onCommand?.(method);
        if (method === "Page.captureScreenshot") state.captures += 1;
        return {};
      },
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    },
    downloads: { onCreated: { addListener() {} }, onChanged: { addListener() {} } },
  };
  return state;
}

const pairResults = (port: FakePort, sessionId: string) =>
  port.sent.filter(
    (frame) => (frame as { type?: string }).type === "pair-result" && (frame as { sessionId?: string }).sessionId === sessionId,
  );
const answerTo = (port: FakePort, callId: string) =>
  port.sent.find((frame) => (frame as { callId?: string }).callId === callId && "outcome" in (frame as object)) as
    | { outcome: string; reason?: string; hint?: string; result?: unknown }
    | undefined;

describe("042 FR-610: a side-panel agent cannot reach, capture, read or act on a local page", () => {
  let fake: ReturnType<typeof installChrome>;

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  async function composed() {
    fake = installChrome();
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit({ type: "relay-started", relayPid: 4242 });
    await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ type: "relay-ack" })));
    port.emit(brokerHello);
    return { port, runtime };
  }

  async function panelSession(port: FakePort, runtime: ReturnType<typeof composeAgentRuntime>) {
    port.emit(tokenFrame);
    port.emit(panelHello);
    port.emit(pairRequest(PANEL_SESSION, PANEL_AGENT));
    await vi.waitFor(() => expect(pairResults(port, PANEL_SESSION)).toHaveLength(1));
    // The probe's tab: one the session itself sent to the file, held by the session's lease.
    await runtime.tabs.adopt(PANEL_SESSION, FILE_TAB);
    await runtime.tabs.adopt(PANEL_SESSION, WEB_TAB);
  }

  async function externalSession(port: FakePort, runtime: ReturnType<typeof composeAgentRuntime>) {
    port.emit({ type: "hello", sessionId: EXTERNAL_SESSION, agentId: "agent-1", displayName: "Claude Code" });
    port.emit(pairRequest(EXTERNAL_SESSION, "agent-1"));
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(pairResults(port, EXTERNAL_SESSION)).toHaveLength(1));
    await runtime.tabs.adopt(EXTERNAL_SESSION, FILE_TAB);
    await runtime.tabs.adopt(EXTERNAL_SESSION, WEB_TAB);
  }

  async function answered(port: FakePort, callId: string) {
    await vi.waitFor(() => expect(answerTo(port, callId)).toBeDefined());
    return answerTo(port, callId)!;
  }

  describe("a panel session", () => {
    it("is refused a screenshot of a tab on a local file, and no picture is taken (a)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      port.emit(call(PANEL_SESSION, "c-shot", "screenshot", { tabId: FILE_TAB }));

      expect(await answered(port, "c-shot")).toEqual({
        callId: "c-shot",
        outcome: "not-readable",
        reason: "restricted-page",
        refusal: { reason: "restricted-page" },
        hint: LOCAL_PAGE_HINT,
      });
      expect(fake.captures, "a refused screenshot took a picture").toBe(0);
      expect(fake.commands).not.toContain("Page.captureScreenshot");
      // No question for the owner either: the refusal is absolute (FR-610).
      expect(runtime.prompts.current()).toBeUndefined();
    });

    it("is refused every other capture, read and act on that tab by the same rule", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      const calls: Array<[string, Record<string, unknown>, string]> = [
        ["computer", { tabId: FILE_TAB, action: "screenshot" }, "not-actionable"],
        ["computer", { tabId: FILE_TAB, action: "zoom", region: [0, 0, 10, 10] }, "not-actionable"],
        ["get_page_text", { tabId: FILE_TAB }, "not-readable"],
        ["find", { tabId: FILE_TAB, query: "token" }, "not-readable"],
        ["click", { tabId: FILE_TAB, target: { coordinate: [5, 5] } }, "not-actionable"],
        ["viewport", { tabId: FILE_TAB, action: "reset" }, "not-actionable"],
      ];
      for (const [index, [tool, args, outcome]] of calls.entries()) {
        port.emit(call(PANEL_SESSION, `c-${index}`, tool, args));
        expect(await answered(port, `c-${index}`), tool).toMatchObject({ outcome, reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      }
      expect(fake.captures).toBe(0);
      expect(fake.commands).toEqual([]);
    });

    it("refuses each browser-internal scheme, and leaves a blank tab and a web page alone", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      const tab = fake.tabs.find((candidate) => candidate.id === FILE_TAB)!;
      const refused = [
        "view-source:https://agent.test/one",
        "filesystem:https://agent.test/temporary/x.txt",
        "chrome://history/",
        "chrome-untrusted://print/",
        "devtools://devtools/bundled/inspector.html",
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html",
        "FILE:///tmp/upper.txt",
      ];
      for (const [index, url] of refused.entries()) {
        tab.url = url;
        port.emit(call(PANEL_SESSION, `c-${index}`, "get_page_text", { tabId: FILE_TAB }));
        expect(await answered(port, `c-${index}`), url).toMatchObject({ reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      }
      for (const [index, url] of ["about:blank", "https://agent.test/one"].entries()) {
        tab.url = url;
        port.emit(call(PANEL_SESSION, `ok-${index}`, "get_page_text", { tabId: FILE_TAB }));
        expect((await answered(port, `ok-${index}`)).hint, url).not.toBe(LOCAL_PAGE_HINT);
      }
    });

    // 046 T1316 (FR-668 as amended by R-610): the host now sends a panel upload with its bytes already
    // read, so the worker's page guard is the refusal for a local tab - before any runner, any page
    // message or any question for the owner.
    it("is refused a file_upload with its bytes prepared on a tab that shows a local file (046 T1316)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      const sendMessage = vi.spyOn(chrome.tabs, "sendMessage");
      const executeScript = vi.spyOn(chrome.scripting, "executeScript");
      const files = [{ name: "form.pdf", type: "application/pdf", bytesBase64: Buffer.from("%PDF-form").toString("base64") }];

      port.emit(call(PANEL_SESSION, "c-up", "file_upload", { tabId: FILE_TAB, ref: "e1", files }));

      expect(await answered(port, "c-up")).toEqual({
        callId: "c-up",
        outcome: "not-actionable",
        reason: "restricted-page",
        refusal: { reason: "restricted-page" },
        hint: LOCAL_PAGE_HINT,
      });
      expect(sendMessage, "the content runtime was called").not.toHaveBeenCalled();
      expect(executeScript, "a script was injected").not.toHaveBeenCalled();
      expect(fake.commands, "the debugger was used").toEqual([]);
      expect(runtime.prompts.current(), "a card was raised").toBeUndefined();
    });

    it("is refused a navigation to a local file before Chrome is asked (b)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      port.emit(call(PANEL_SESSION, "c-nav", "navigate", { tabId: WEB_TAB, url: CANARY }));

      expect(await answered(port, "c-nav")).toEqual({
        callId: "c-nav",
        outcome: "not-actionable",
        reason: "restricted-page",
        refusal: { reason: "restricted-page" },
        hint: LOCAL_PAGE_HINT,
      });
      expect(fake.updates, "Chrome was asked to load the file").toEqual([]);
      expect(runtime.prompts.current()).toBeUndefined();
    });

    it("is refused a new tab on a local file, a source view or a file-system url, before Chrome is asked", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      const urls = [CANARY, "view-source:file:///tmp/hallpass-canary/canary.txt", "filesystem:https://agent.test/persistent/x"];
      for (const [index, url] of urls.entries()) {
        port.emit(call(PANEL_SESSION, `c-${index}`, "tabs_create", { url }));
        expect(await answered(port, `c-${index}`), url).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      }
      expect(fake.creates).toEqual([]);
    });

    it("is refused a new tab or a navigation to a Windows drive address before Chrome is asked (review round 2)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      port.emit(call(PANEL_SESSION, "c-new", "tabs_create", { url: "C:/Windows/win.ini" }));
      port.emit(call(PANEL_SESSION, "c-nav", "navigate", { tabId: WEB_TAB, url: "C:/Windows/win.ini" }));

      for (const callId of ["c-new", "c-nav"]) {
        expect(await answered(port, callId), callId).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      }
      expect(fake.creates, "Chrome was asked to open the drive address").toEqual([]);
      expect(fake.updates, "Chrome was asked to load the drive address").toEqual([]);
    });

    it("withholds a new tab's answer when Chrome put the tab on a local page (review round 2)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.createdLandsOn = CANARY;

      port.emit(call(PANEL_SESSION, "c-new", "tabs_create", { url: "https://agent.test/two" }));

      const answer = await answered(port, "c-new");
      expect(fake.creates).toEqual([{ url: "https://agent.test/two" }]);
      expect(answer).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      expect(JSON.stringify(answer)).not.toContain("canary");
    });

    it("withholds the answer of a call that left its tab on a local page (history back to a file)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.backTo.set(WEB_TAB, CANARY);

      port.emit(call(PANEL_SESSION, "c-back", "navigate", { tabId: WEB_TAB, direction: "back" }));

      const answer = await answered(port, "c-back");
      expect(fake.goBacks).toEqual([WEB_TAB]);
      expect(answer).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      expect(JSON.stringify(answer)).not.toContain("canary");
    });

    it("checks every batch step when it runs: a step after a navigation inside the batch is refused (d)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.backTo.set(WEB_TAB, CANARY);

      port.emit(
        call(PANEL_SESSION, "c-batch", "browser_batch", {
          tabId: WEB_TAB,
          steps: [
            { tool: "navigate", args: { direction: "back" } },
            { tool: "screenshot", args: {} },
          ],
        }),
      );

      const answer = await answered(port, "c-batch");
      // Review round 1 AR-I1: the batch keeps its own shape - top-level `ok` with every step's
      // answer (FR-047) - and the refusal is on the step it happened to, never instead of the report.
      expect(answer.outcome).toBe("ok");
      expect(answer.result).toEqual({
        results: [
          { index: 0, outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT },
          { index: 1, outcome: "failed", reason: "not-run" },
        ],
      });
      expect(JSON.stringify(answer)).not.toContain("canary");
      expect(fake.captures, "the batch's screenshot step photographed the file").toBe(0);
    });

    it("refuses a batch whose tab is a local page, and a batch step that navigates to one", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      port.emit(call(PANEL_SESSION, "c-b1", "browser_batch", { tabId: FILE_TAB, steps: [{ tool: "screenshot", args: {} }] }));
      expect(await answered(port, "c-b1")).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });

      port.emit(
        call(PANEL_SESSION, "c-b2", "browser_batch", {
          tabId: WEB_TAB,
          steps: [{ tool: "navigate", args: { url: CANARY } }, { tool: "screenshot", args: {} }],
        }),
      );
      const second = await answered(port, "c-b2");
      expect(JSON.stringify(second)).toContain(LOCAL_PAGE_HINT);
      expect(fake.updates).toEqual([]);
      expect(fake.captures).toBe(0);
    });
  });

  describe("the rule at the dispatch point, call by call (review round 1)", () => {
    it("is refused a recording of a main tab on a local file before any frame is taken", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      // The session's main tab is the one it took last; the owner has since sent it to a file.
      expect(await runtime.tabs.mainTabId(PANEL_SESSION), "the fixture's main tab").toBe(WEB_TAB);
      fake.tabs.find((tab) => tab.id === WEB_TAB)!.url = CANARY;

      port.emit(call(PANEL_SESSION, "c-rec", "gif_recorder", { action: "start" }));

      expect(await answered(port, "c-rec")).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      expect(fake.captures).toBe(0);
      expect(fake.commands).toEqual([]);
    });

    it("is refused a claim of a tab on a local file", async () => {
      const { port, runtime } = await composed();
      fake.tabs.push({ id: 10, url: "file:///tmp/hallpass-canary/other.txt", title: "other.txt", groupId: -1, active: false, windowId: 900 });
      await panelSession(port, runtime);

      port.emit(call(PANEL_SESSION, "c-claim", "tabs_claim", { tabId: 10 }));

      expect(await answered(port, "c-claim")).toMatchObject({ outcome: "not-actionable", reason: "restricted-page", hint: LOCAL_PAGE_HINT });
      expect(runtime.prompts.current()).toBeUndefined();
      expect(fake.tabs.find((tab) => tab.id === 10)?.groupId).toBe(-1);
    });

    it("may still list, release and close a tab the owner took to a local page", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);

      const calls: Array<[string, Record<string, unknown>]> = [
        ["tabs_context", {}],
        ["tabs_release", { tabId: FILE_TAB }],
        ["tabs_close", { tabId: FILE_TAB }],
      ];
      for (const [index, [tool, args]] of calls.entries()) {
        port.emit(call(PANEL_SESSION, `c-${index}`, tool, args));
        const answer = await answered(port, `c-${index}`);
        expect(answer.hint, tool).not.toBe(LOCAL_PAGE_HINT);
        expect(answer.reason, tool).not.toBe("restricted-page");
      }
    });

    // #92 (owner decision 2026-12-03): the agent cannot use such a tab, and its path or title may name
    // what the owner did not mean to share, so the listing names the tab and nothing of it.
    it("lists a local, drive-path or browser-internal tab without its address and title (#92)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.tabs.push(
        { id: 11, url: "C:\Users\owner\private-notes.txt", title: "private-notes", groupId: -1, active: false, windowId: 900 },
        { id: 12, url: "chrome://settings/passwords", title: "Passwords", groupId: -1, active: false, windowId: 900 },
      );

      port.emit(call(PANEL_SESSION, "c-list", "tabs_context", {}));

      const listed = (await answered(port, "c-list")).result as Array<{ tabId: number; url: string; title: string; active: boolean }>;
      expect(listed.find((tab) => tab.tabId === WEB_TAB)).toMatchObject({ url: "https://agent.test/one", title: "Agent one", active: true });
      for (const tabId of [FILE_TAB, 11, 12]) {
        expect(listed.find((tab) => tab.tabId === tabId), `tab ${tabId}`).toMatchObject({
          url: LOCAL_PAGE_URL,
          title: LOCAL_PAGE_TITLE,
          active: false,
          windowId: 900,
        });
      }
      const text = JSON.stringify(listed);
      for (const secret of ["canary", "hallpass-canary", "private-notes", "Passwords", "chrome://", "file:"]) {
        expect(text, secret).not.toContain(secret);
      }
    });

    it("withholds a screenshot whose tab went to a local file while the picture was taken", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.onCommand = (method) => {
        if (method === "Page.captureScreenshot") fake.tabs.find((tab) => tab.id === WEB_TAB)!.url = CANARY;
      };

      port.emit(call(PANEL_SESSION, "c-shot", "screenshot", { tabId: WEB_TAB }));

      const answer = await answered(port, "c-shot");
      expect(fake.commands).toContain("Page.captureScreenshot");
      expect(answer).toEqual({
        callId: "c-shot",
        outcome: "not-readable",
        reason: "restricted-page",
        refusal: { reason: "restricted-page" },
        hint: LOCAL_PAGE_HINT,
      });
    });
  });

  /**
   * Review round 1 CR-I1: `captureVisibleTab(windowId)` photographs whatever the window shows, so the
   * address checks around the call say nothing about the picture unless the window is showing the
   * named tab at the shot. These are the two routes the review found to a picture of another tab.
   */
  describe("a picture is only ever of the tab the call names (CR-I1)", () => {
    const SECOND_WEB_TAB = 8;

    it("is not handed the next tab's picture when its tab closes while the picture is taken (b)", async () => {
      const { port, runtime } = await composed();
      await panelSession(port, runtime);
      fake.onCommand = (method) => {
        if (method !== "Page.captureScreenshot") return;
        // The tab goes away under the surface capture, and Chrome shows its window neighbour.
        fake.tabs = fake.tabs.filter((tab) => tab.id !== WEB_TAB);
        fake.tabs.find((tab) => tab.id === FILE_TAB)!.active = true;
        throw new Error("No tab with given id");
      };

      port.emit(call(PANEL_SESSION, "c-shot", "screenshot", { tabId: WEB_TAB }));

      const answer = await answered(port, "c-shot");
      expect(fake.commands, "the surface capture was not the path taken").toContain("Page.captureScreenshot");
      expect(answer.outcome).not.toBe("ok");
      expect(JSON.stringify(answer), "the local file's picture was handed over").not.toContain(pictureOf(FILE_TAB));
    });

    it("hands each of two concurrent screenshots of background tabs its own tab's picture (a)", async () => {
      const { port, runtime } = await composed();
      fake.tabs.find((tab) => tab.id === WEB_TAB)!.active = false;
      fake.tabs.find((tab) => tab.id === FILE_TAB)!.active = true;
      fake.tabs.push({ id: SECOND_WEB_TAB, url: "https://agent.test/two", title: "Agent two", groupId: -1, active: false, windowId: 900 });
      await panelSession(port, runtime);
      await runtime.tabs.adopt(PANEL_SESSION, SECOND_WEB_TAB);

      port.emit(call(PANEL_SESSION, "c-one", "screenshot", { tabId: WEB_TAB }));
      port.emit(call(PANEL_SESSION, "c-two", "screenshot", { tabId: SECOND_WEB_TAB }));

      const answers = [await answered(port, "c-one"), await answered(port, "c-two")];
      for (const [index, tabId] of [WEB_TAB, SECOND_WEB_TAB].entries()) {
        const text = JSON.stringify(answers[index]);
        expect(text, `tab ${tabId}'s answer carried the local file's picture`).not.toContain(pictureOf(FILE_TAB));
        if (answers[index]!.outcome === "ok") expect(text, `tab ${tabId}'s answer is of another tab`).toContain(pictureOf(tabId));
      }
      expect(answers.map((answer) => answer.outcome)).toEqual(["ok", "ok"]);
      // And the owner's window is showing what it showed before either picture.
      expect(fake.tabs.find((tab) => tab.active)?.id).toBe(FILE_TAB);
    });

    it("tells an outside session its capture failed rather than handing it another tab's picture (P1)", async () => {
      const { port, runtime } = await composed();
      await externalSession(port, runtime);
      fake.onCommand = (method) => {
        if (method !== "Page.captureScreenshot") return;
        fake.tabs = fake.tabs.filter((tab) => tab.id !== WEB_TAB);
        fake.tabs.find((tab) => tab.id === FILE_TAB)!.active = true;
        throw new Error("No tab with given id");
      };

      port.emit(call(EXTERNAL_SESSION, "c-shot", "screenshot", { tabId: WEB_TAB }));

      const answer = await answered(port, "c-shot");
      expect(fake.commands).toContain("Page.captureScreenshot");
      expect(JSON.stringify(answer)).not.toContain(pictureOf(FILE_TAB));
      expect(answer).toMatchObject({ outcome: "not-readable", reason: "capture-refused" });
      expect(answer.hint).not.toBe(LOCAL_PAGE_HINT);
    });
  });

  describe("an outside (paired MCP) session keeps today's behaviour (c)", () => {
    it("lists a local-file, drive-path or browser-internal tab with its real address and title (#92)", async () => {
      const { port, runtime } = await composed();
      await externalSession(port, runtime);
      fake.tabs.push(
        { id: 11, url: "C:\Users\owner\private-notes.txt", title: "private-notes", groupId: -1, active: false, windowId: 900 },
        { id: 12, url: "chrome://settings/passwords", title: "Passwords", groupId: -1, active: false, windowId: 900 },
      );

      port.emit(call(EXTERNAL_SESSION, "c-list", "tabs_context", {}));

      const listed = (await answered(port, "c-list")).result as Array<{ tabId: number; url: string; title: string }>;
      const row = (tabId: number) => listed.find((tab) => tab.tabId === tabId);
      expect(row(WEB_TAB)).toMatchObject({ url: "https://agent.test/one", title: "Agent one" });
      expect(row(FILE_TAB)).toMatchObject({ url: CANARY, title: "canary.txt" });
      expect(row(11)).toMatchObject({ url: "C:\Users\owner\private-notes.txt", title: "private-notes" });
      expect(row(12)).toMatchObject({ url: "chrome://settings/passwords", title: "Passwords" });
    });

    it("is sent to a local file when it asks: Chrome's tab update is called with the file url", async () => {
      const { port, runtime } = await composed();
      await externalSession(port, runtime);

      port.emit(call(EXTERNAL_SESSION, "c-nav", "navigate", { tabId: WEB_TAB, url: CANARY }));

      const answer = await answered(port, "c-nav");
      expect(fake.updates).toEqual([{ tabId: WEB_TAB, url: CANARY }]);
      expect(answer.hint).not.toBe(LOCAL_PAGE_HINT);
    });

    it("has its screenshot of a local-file tab taken as before", async () => {
      const { port, runtime } = await composed();
      await externalSession(port, runtime);

      port.emit(call(EXTERNAL_SESSION, "c-shot", "screenshot", { tabId: FILE_TAB }));

      const answer = await answered(port, "c-shot");
      expect(answer.hint).not.toBe(LOCAL_PAGE_HINT);
      expect(fake.captures, "an outside agent's screenshot never reached the capture").toBeGreaterThan(0);
    });
  });
});
