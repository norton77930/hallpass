import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeAgentRuntime } from "../src/service-worker/agent-runtime.js";
import type { AgentPortLike } from "../src/service-worker/agent-bridge.js";
import { lookup } from "../src/locales/catalog.js";
import { createAgentIndicator, type IndicatorMessage } from "../src/service-worker/agent-tools/indicator.js";

/**
 * 004/T107b — who sends the indicator (FR-062, SC-032).
 *
 * T107 built the page half and T108 the return half, and nothing in between ever said "show it".
 * The claim here is the sender's, and it is about *which* tabs hear it: a tab joins a session and
 * that tab is told, it leaves and it is told again, and a tab no session holds is never told to
 * put an agent's badge on the owner's page.
 *
 * The navigation case is the reason the page asks rather than the worker tracking: the content
 * script is reloaded at `document_start` and the indicator is gone with the document, so the page
 * announces itself and the worker answers with that tab's state - which also heals a worker that
 * was evicted. An announcement from a tab nobody holds is answered "no indicator" rather than
 * ignored, so the page is never left waiting for an answer that is not coming.
 */

const EXTENSION_ID = "hallpass-test-extension";

type ContentSender = { id?: string; tab?: { id?: number } };
type ContentListener = (message: unknown, sender: ContentSender) => boolean | void;
type SentMessage = { tabId: number; message: unknown; options?: { frameId?: number } };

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

/**
 * The relay's announcement of an attached agent, and the pairing question that follows it: the
 * unpair path is the one indicator case that cannot be reached from the tab manager alone, because
 * the owner unpairs an *agent* and only the greeting says which session belongs to it.
 */
const HELLO = {
  type: "hello",
  sessionId: "session-a",
  agentId: "agent-1",
  displayName: "Claude Code",
};

const PAIR_REQUEST = {
  type: "pair-request",
  agentId: "agent-1",
  displayName: "Claude Code",
  origin: "stdio:local",
  sessionId: "session-a",
};

type InjectCall = { target: unknown; files?: string[] | undefined; world?: string | undefined };

function installChrome(): {
  sent: SentMessage[];
  injected: InjectCall[];
  /** Tabs whose page has no receiver: sendMessage rejects there, as after an extension reload. */
  deaf: Set<number>;
  emit: (message: unknown, sender: ContentSender) => void;
} {
  const injected: InjectCall[] = [];
  const deaf = new Set<number>();
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const sent: SentMessage[] = [];
  const listeners: ContentListener[] = [];
  const tabs = [
    { id: 3, url: "https://owner.test/unheld", title: "Owner", groupId: -1, active: true, windowId: 900 },
    { id: 5, url: "https://a.test/main", title: "A main", groupId: -1, active: false, windowId: 900 },
    { id: 7, url: "https://a.test/held", title: "A held", groupId: -1, active: false, windowId: 900 },
  ];
  let nextGroupId = 100;
  const area = (store: Record<string, unknown>) => ({
    async get(keys: string[]) {
      const out: Record<string, unknown> = {};
      for (const key of keys) if (key in store) out[key] = store[key];
      return out;
    },
    async set(values: Record<string, unknown>) {
      Object.assign(store, values);
    },
  });
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      id: EXTENSION_ID,
      onMessage: { addListener: (listener: ContentListener) => void listeners.push(listener) },
    },
    i18n: { getUILanguage: () => "zh-TW" },
    storage: { local: area(local), session: area(session) },
    alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
    scripting: {
      async executeScript(details: InjectCall) {
        injected.push({ target: details.target, files: details.files, world: details.world });
        return [];
      },
    },
    tabs: {
      async get(tabId: number) {
        const tab = tabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error("No tab with id");
        return tab;
      },
      async query() {
        return tabs;
      },
      async group({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) {
        const target = groupId ?? nextGroupId++;
        for (const tabId of tabIds) {
          const tab = tabs.find((candidate) => candidate.id === tabId);
          if (tab) tab.groupId = target;
        }
        return target;
      },
      async ungroup(tabIds: number[]) {
        for (const tabId of tabIds) {
          const tab = tabs.find((candidate) => candidate.id === tabId);
          if (tab) tab.groupId = -1;
        }
      },
      async update(tabId: number) {
        return tabs.find((candidate) => candidate.id === tabId);
      },
      async sendMessage(tabId: number, message: unknown, options?: { frameId?: number }) {
        sent.push({ tabId, message, ...(options === undefined ? {} : { options }) });
        if (deaf.has(tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
        return undefined;
      },
    },
    tabGroups: { async update(groupId: number) { return { id: groupId }; } },
    windows: { async update(windowId: number) { return { id: windowId }; } },
  };
  return {
    sent,
    injected,
    deaf,
    emit(message, sender) {
      for (const listener of listeners) listener(message, sender);
    },
  };
}

/**
 * 045 R-603 (contracts/pill-messages.md): every word the card can show travels with every show message,
 * in the owner's locale; the page chooses none. The keys are the worker's (agent.indicator.*).
 */
function pillWordsIn(locale: string) {
  const words = (key: Parameters<typeof lookup>[0]) => lookup(key, locale);
  return {
    actingLabel: words("agent.indicator.acting"),
    idleLabel: words("agent.indicator.idle"),
    heldLabel: words("agent.indicator.held"),
    stop: words("agent.indicator.stop"),
    resume: words("agent.indicator.resume"),
    menu: words("agent.indicator.menu"),
    backToTab: words("agent.indicator.focusMain"),
    openPanel: words("agent.indicator.openPanel"),
    panelUnopened: words("agent.indicator.panelUnopened"),
    moveTop: words("agent.indicator.moveToTop"),
    moveBottom: words("agent.indicator.moveToBottom"),
    stopAgent: words("agent.indicator.stopAgent"),
    nothingToStop: words("agent.indicator.nothingToStop"),
    stopUndelivered: words("agent.indicator.stopUndelivered"),
    resumeUndelivered: words("agent.indicator.resumeUndelivered"),
  };
}

const RAISED = {
  type: "indicator",
  show: true,
  // 045 R-599: a session that claimed a tab and has no call in flight is idle; an outside agent's.
  mode: "idle",
  kind: "outside",
  // 035 R-530: the owner's edge (top until a move press).
  edge: "top",
  // The owner's locale, chosen by the worker: a content script in a page has no business picking
  // what the owner is told, and the browser under test runs in zh-TW here.
  ...pillWordsIn("zh-TW"),
};
const LOWERED = { type: "indicator", show: false };

describe("T107b the indicator's sender", () => {
  let fake: ReturnType<typeof installChrome>;

  beforeEach(() => {
    fake = installChrome();
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  function startedRuntime(): ReturnType<typeof composeAgentRuntime> {
    const runtime = composeAgentRuntime({ connectNative: () => fakePort() });
    runtime.start();
    return runtime;
  }

  it("raises the indicator on the tab a session claims", async () => {
    const runtime = startedRuntime();

    await runtime.tabs.claim("session-a", 7);

    await expect.poll(() => fake.sent, { timeout: 1000 }).toEqual([
      { tabId: 7, message: RAISED, options: { frameId: 0 } },
    ]);
  });

  it("raises it on a tab the session adopted, and on no other tab", async () => {
    const runtime = startedRuntime();

    await runtime.tabs.adopt("session-a", 5);

    await expect.poll(() => fake.sent, { timeout: 1000 }).toEqual([
      { tabId: 5, message: RAISED, options: { frameId: 0 } },
    ]);
  });

  it("lowers it when the tab is released", async () => {
    const runtime = startedRuntime();
    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(1);

    await runtime.tabs.release("session-a", 7);

    await expect.poll(() => fake.sent.slice(1), { timeout: 1000 }).toEqual([
      { tabId: 7, message: LOWERED, options: { frameId: 0 } },
    ]);
  });

  it("lowers it on every tab of a session that ended", async () => {
    const runtime = startedRuntime();
    await runtime.tabs.claim("session-a", 7);
    await runtime.tabs.adopt("session-a", 5);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(2);

    await runtime.tabs.endSession("session-a");

    await expect.poll(() => fake.sent.slice(2), { timeout: 1000 }).toEqual([
      { tabId: 7, message: LOWERED, options: { frameId: 0 } },
      { tabId: 5, message: LOWERED, options: { frameId: 0 } },
    ]);
  });

  it("re-raises it when a reloaded page announces itself from a held tab", async () => {
    const runtime = startedRuntime();
    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(1);

    // What a navigation looks like from the worker: the document is new, the content script is new,
    // and the only thing that happened is that the page said hello.
    fake.emit({ type: "ui.agent.announce" }, { id: EXTENSION_ID, tab: { id: 7 } });

    await expect.poll(() => fake.sent.slice(1), { timeout: 1000 }).toEqual([
      { tabId: 7, message: RAISED, options: { frameId: 0 } },
    ]);
  });

  it("answers an announcement from a tab nobody holds with no indicator", async () => {
    startedRuntime();

    fake.emit({ type: "ui.agent.announce" }, { id: EXTENSION_ID, tab: { id: 3 } });

    await expect.poll(() => fake.sent, { timeout: 1000 }).toEqual([
      { tabId: 3, message: LOWERED, options: { frameId: 0 } },
    ]);
  });

  /**
   * B26 — the fourth way a tab leaves a session, and the only one the tab manager cannot see.
   *
   * Release, close and session-end all pass through a lease write, so the sender hears them. An
   * unpair does not touch a single lease: the session keeps its tabs until it ends, and what
   * changes is that its agent may no longer do anything in them. A page still saying "an agent is
   * working here" would then be telling the owner something that is no longer true (FR-062), so
   * the runtime lowers it itself - which is why this case needs the greeting that names the
   * session and the pairing the owner then revokes.
   */
  it("lowers it on a held tab when the owner unpairs that tab's agent", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent, { timeout: 1000 }).toEqual([
      { tabId: 7, message: RAISED, options: { frameId: 0 } },
    ]);

    await runtime.unpair("agent-1");

    await expect
      .poll(() => fake.sent.filter((entry) => entry.tabId === 7).slice(1), { timeout: 1000 })
      .toEqual([{ tabId: 7, message: LOWERED, options: { frameId: 0 } }]);
    // Nothing is raised on the way out: whatever else the unpair touches, no page is told an
    // unpaired agent is working in it.
    expect(fake.sent.slice(1).map((entry) => entry.message)).not.toContainEqual(RAISED);
  });

  /**
   * T111b — and only the tabs it holds.
   *
   * The lower is the same message an unheld tab's announcement is answered with, so sending it
   * wider than the session's leases changes nothing on any page. It changes what this file says:
   * the sender's rule is that only a tab the session holds is told anything, and a loop that reads
   * a wider list than the leases is one edit away from telling the owner's own tabs about an agent
   * that never touched them.
   */
  it("lowers it on no tab the unpaired session does not hold", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(1);
    // Held, then given back: the tab is the owner's again and its lease is gone.
    await runtime.tabs.release("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(2);

    await runtime.unpair("agent-1");

    await new Promise((resolve) => setTimeout(resolve, 50));
    // The release already lowered it; the unpair adds nothing, because the session holds nothing.
    expect(fake.sent).toHaveLength(2);
  });

  it("ignores an announcement that did not come from this extension's content script", async () => {
    startedRuntime();

    fake.emit({ type: "ui.agent.announce" }, { id: "some-other-extension", tab: { id: 7 } });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.sent).toEqual([]);
  });
});

/**
 * A tab that was open before the extension was reloaded has no declared content script: the browser
 * injects declared scripts into documents loaded after the extension, never into the ones already
 * there. A raise sent to such a tab has no receiver, and the owner would see no indicator until a
 * page reload. So a raise that finds nobody injects the declared script into the top frame, and the
 * script's own announcement is what brings the indicator up - no second send.
 */
describe("a raise to a tab with no content script", () => {
  let fake: ReturnType<typeof installChrome>;

  beforeEach(() => {
    fake = installChrome();
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("injects the declared content script into the top frame of that tab, once", async () => {
    fake.deaf.add(7);
    const runtime = composeAgentRuntime({ connectNative: () => fakePort() });
    runtime.start();

    await runtime.tabs.claim("session-a", 7);

    await expect.poll(() => fake.injected, { timeout: 1000 }).toEqual([
      { target: { tabId: 7, frameIds: [0] }, files: ["agent-content.js"], world: "ISOLATED" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.injected).toHaveLength(1);
  });

  it("injects nothing when the page received the raise", async () => {
    const runtime = composeAgentRuntime({ connectNative: () => fakePort() });
    runtime.start();

    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.injected).toEqual([]);
  });

  it("injects nothing when a lower finds nobody: there is no indicator to take down", async () => {
    const runtime = composeAgentRuntime({ connectNative: () => fakePort() });
    runtime.start();
    await runtime.tabs.claim("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(1);
    fake.deaf.add(7);

    await runtime.tabs.release("session-a", 7);
    await expect.poll(() => fake.sent.length, { timeout: 1000 }).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.injected).toEqual([]);
  });
});

describe("the sender's injection fallback, by its deps", () => {
  function withDeps(options: { sendFails: boolean; injectFails?: boolean }) {
    const calls = { sent: [] as IndicatorMessage[], injected: [] as number[], reported: [] as string[] };
    const indicator = createAgentIndicator({
      send: async (_tabId, message) => {
        calls.sent.push(message);
        if (options.sendFails) throw new Error("Receiving end does not exist.");
      },
      inject: async (tabId) => {
        calls.injected.push(tabId);
        if (options.injectFails) throw new Error("Cannot access a chrome:// URL");
      },
      reportDiagnostic: (code) => void calls.reported.push(code),
      holderOf: async () => "session-a",
      locale: () => "en-US",
    });
    return { indicator, calls };
  }

  it("swallows a failed injection and reports it, without retrying", async () => {
    const { indicator, calls } = withDeps({ sendFails: true, injectFails: true });

    indicator.raise(9);

    await expect.poll(() => calls.reported, { timeout: 1000 }).toEqual(["agent.indicator.inject-failed"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.injected).toEqual([9]);
    expect(calls.sent).toHaveLength(1);
  });

  it("does not inject when an announcement's answer finds nobody, so nothing can loop", async () => {
    const { indicator, calls } = withDeps({ sendFails: true });

    await indicator.answerAnnouncement(9);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.injected).toEqual([]);
    expect(calls.reported).toEqual([]);
  });
});

/**
 * 034/T1009, 045/T1274 - the indicator's state and words (R-599, R-603, contracts/pill-messages.md).
 *
 * One composer chooses every word the card shows, in the owner's locale, for the three modes a session
 * can be in - acting, idle and held - and says whose the session is (a side-panel conversation's or an
 * outside agent's), because the menu differs. Every show message carries every word, whatever the
 * mode: the page holds no text of its own, and refuses a show message missing any of them. A page that
 * reloads while its session is held is answered with the held card, from the same composer.
 */
describe("T1009/T1274 the indicator's state and words", () => {
  type Mode = "acting" | "idle" | "held";
  type Kind = "panel" | "outside";

  function composed(mode: Mode, locale: string, kind?: Kind) {
    const sent: Array<{ tabId: number; message: IndicatorMessage }> = [];
    const indicator = createAgentIndicator({
      send: async (tabId, message) => {
        sent.push({ tabId, message });
      },
      inject: async () => undefined,
      reportDiagnostic: () => undefined,
      holderOf: async (tabId) => (tabId === 3 ? undefined : "session-a"),
      modeOf: () => mode,
      ...(kind === undefined ? {} : { kindOf: () => kind }),
      tabsOf: async () => [5, 7],
      locale: () => locale,
    });
    return { indicator, sent };
  }

  function expected(mode: Mode, locale: string, kind: Kind = "outside"): IndicatorMessage {
    return { type: "indicator", show: true, mode, kind, edge: "top", ...pillWordsIn(locale) };
  }

  for (const locale of ["en-US", "zh-TW"]) {
    for (const mode of ["acting", "idle", "held"] as const) {
      for (const kind of ["panel", "outside"] as const) {
        it(`fills the ${mode} card of a ${kind} session with every word in ${locale}`, async () => {
          const { indicator, sent } = composed(mode, locale, kind);

          indicator.raise(7, "session-a");

          await expect.poll(() => sent, { timeout: 1000 }).toEqual([{ tabId: 7, message: expected(mode, locale, kind) }]);
        });
      }
    }
  }

  it("says an outside agent's session when nothing says whose it is", async () => {
    const { indicator, sent } = composed("acting", "en-US");

    indicator.raise(7, "session-a");

    await expect.poll(() => sent, { timeout: 1000 }).toEqual([{ tabId: 7, message: expected("acting", "en-US") }]);
  });

  it("speaks the prototype's words (045 T1274)", () => {
    expect(pillWordsIn("en-US")).toMatchObject({
      actingLabel: "Working in this tab",
      idleLabel: "Hallpass · idle",
      heldLabel: "Stopped",
      menu: "More options",
      backToTab: "Back to the agent's tab",
      openPanel: "Open side panel",
      stopAgent: "Stop this agent",
      nothingToStop: "Nothing to stop right now",
    });
    expect(pillWordsIn("zh-TW")).toMatchObject({
      actingLabel: "正在操作這個分頁",
      idleLabel: "Hallpass · 閒置",
      menu: "更多選項",
      stopAgent: "停止這個代理",
      nothingToStop: "目前沒有要停止的動作",
    });
  });

  it("words differ between the two locales, so the locale is really read", () => {
    expect(lookup("agent.indicator.stop", "zh-TW")).not.toBe(lookup("agent.indicator.stop", "en-US"));
    expect(lookup("agent.indicator.held", "zh-TW")).not.toBe(lookup("agent.indicator.held", "en-US"));
    expect(lookup("agent.indicator.acting", "zh-TW")).not.toBe(lookup("agent.indicator.acting", "en-US"));
  });

  it("answers a held session's reloaded page with the held card", async () => {
    const { indicator, sent } = composed("held", "en-US");

    await indicator.answerAnnouncement(7);

    await expect.poll(() => sent, { timeout: 1000 }).toEqual([{ tabId: 7, message: expected("held", "en-US") }]);
  });

  it("still answers a tab nobody holds with no card, whatever the mode", async () => {
    const { indicator, sent } = composed("held", "en-US");

    await indicator.answerAnnouncement(3);

    await expect.poll(() => sent, { timeout: 1000 }).toEqual([{ tabId: 3, message: { type: "indicator", show: false } }]);
  });

  it("raises every tab of a session at once", async () => {
    const { indicator, sent } = composed("held", "zh-TW");

    await indicator.raiseSession("session-a");

    await expect.poll(() => sent, { timeout: 1000 }).toEqual([
      { tabId: 5, message: expected("held", "zh-TW") },
      { tabId: 7, message: expected("held", "zh-TW") },
    ]);
  });
});
