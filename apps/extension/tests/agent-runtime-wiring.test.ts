import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeAgentRuntime } from "../src/service-worker/agent-runtime.js";
import { agentPanelMessageSchema, CONSENT_TIMEOUT_HINT } from "@hallpass/contracts";
import { CLOSED_PANEL_TIMEOUT_MS } from "../src/service-worker/agent-tools/prompts.js";
import type { AgentPortLike } from "../src/service-worker/agent-bridge.js";
import { oneDocumentAnswer } from "./helpers/point-site.js";

/**
 * 003/T018 — the agent path wired together: transport → pairing → tab manager.
 *
 * The claims here are the ones neither half can make alone: no tool runs before the owner accepts,
 * an accepted agent's `tabs_context` comes from the real group, and an unpair reaches an open
 * session at once (FR-032, SC-026).
 */

type FakePort = AgentPortLike & { sent: unknown[]; emit(message: unknown): void; drop(): void };

function fakePort(): FakePort {
  const listeners: Array<(message: unknown) => void> = [];
  const closers: Array<() => void> = [];
  return {
    sent: [],
    postMessage(message: unknown) {
      this.sent.push(message);
    },
    disconnect() {},
    onMessage: { addListener: (cb: (message: unknown) => void) => void listeners.push(cb) },
    onDisconnect: { addListener: (cb: () => void) => void closers.push(cb) },
    emit(message: unknown) {
      for (const listener of listeners) listener(message);
    },
    /** Chrome tearing the native port down, which is what the worker sees when the relay exits. */
    drop() {
      for (const closer of closers) closer();
    },
  };
}

/**
 * The relay's first frame, which is what makes the link `connected` (004/T099h): Chrome hands back a
 * Port even for a host it cannot spawn, so the open port claims nothing on its own.
 */
const RELAY_STARTED = { type: "relay-started", relayPid: 4242 };

/**
 * The announcement the relay forwards on every attach, token stripped (004/T099i). It is what
 * registers the session; the pairing request that follows only asks the owner about the agent.
 */
const HELLO = {
  type: "hello",
  sessionId: "session-h1",
  agentId: "agent-1",
  displayName: "Claude Code",
};

const PAIR_REQUEST = {
  type: "pair-request",
  agentId: "agent-1",
  displayName: "Claude Code",
  origin: "stdio:local",
  sessionId: "session-h1",
};

function installChrome(): {
  tabs: Array<{ id: number; url: string; groupId: number }>;
  /** Every frame the worker sent a page, so a test can read the binding it used (003/B6). */
  frames: Array<{ type: string; nonce: string; runtimeEpochId: string }>;
  /** The browser's own record of a download beginning / changing (005/T181), raised by a test. */
  downloadCreated: (item: Record<string, unknown>) => void;
  downloadChanged: (delta: Record<string, unknown>) => void;
  session: Record<string, unknown>;
} {
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const frames: Array<{ type: string; nonce: string; runtimeEpochId: string }> = [];
  const created: Array<(item: unknown) => void> = [];
  const changed: Array<(delta: unknown) => void> = [];
  const state = {
    tabs: [{ id: 7, url: "https://agent.test/one", title: "Agent one", groupId: -1, active: false, windowId: 900 }],
    frames,
    downloadCreated: (item: Record<string, unknown>) => created.forEach((listener) => listener(item)),
    downloadChanged: (delta: Record<string, unknown>) => changed.forEach((listener) => listener(delta)),
    session,
  };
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
    async remove(keys: string[]) {
      for (const key of keys) delete store[key];
    },
  });
  (globalThis as { chrome?: unknown }).chrome = {
    storage: { local: area(local), session: area(session) },
    alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
    scripting: { async executeScript() {} },
    tabs: {
      async sendMessage(_tabId: number, message: unknown) {
        const frame = message as { type: string; nonce: string; runtimeEpochId: string };
        frames.push({ type: frame.type, nonce: frame.nonce, runtimeEpochId: frame.runtimeEpochId });
        if (frame.type === "content.probe") {
          return { documentEpoch: "doc-1", canonicalOrigin: "https://agent.test" };
        }
        return {
          contextHandle: "snap-1",
          documentEpoch: "doc-1",
          canonicalOrigin: "https://agent.test",
          visibleText: "Agent page",
          formValueItems: [],
        };
      },
      async get(tabId: number) {
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error("No tab with id");
        return tab;
      },
      async query() {
        return state.tabs;
      },
      async group({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) {
        const target = groupId ?? nextGroupId++;
        for (const tabId of tabIds) {
          const tab = state.tabs.find((candidate) => candidate.id === tabId);
          if (tab) tab.groupId = target;
        }
        return target;
      },
    },
    tabGroups: { async update(groupId: number) { return { id: groupId }; } },
    downloads: {
      onCreated: { addListener: (listener: (item: unknown) => void) => void created.push(listener) },
      onChanged: { addListener: (listener: (delta: unknown) => void) => void changed.push(listener) },
    },
  };
  return state;
}

describe("T018 agent runtime wiring", () => {
  let fake: ReturnType<typeof installChrome>;

  beforeEach(() => {
    fake = installChrome();
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("raises the owner's prompt on a first connection and runs no tool until it is answered", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();

    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toEqual({
      agentId: "agent-1",
      displayName: "Claude Code",
      origin: "stdio:local",
    }));
    // Nothing has been answered yet: the host is holding the agent's first call on this.
    expect(port.sent).toEqual([]);

    port.emit({ callId: "call-1", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    expect(port.sent[0]).toEqual({ callId: "call-1", outcome: "denied", reason: "not-paired" });
  });

  it("answers tabs_context from the session's real tab group once the owner accepts", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());

    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    expect(port.sent[0]).toEqual({
      type: "pair-result",
      agentId: "agent-1",
      sessionId: "session-h1",
      accepted: true,
      // 013/R-184: the runtime puts this browser's run id on the answer, out of
      // `chrome.storage.session`. Opaque by design, so the test reads that it is there and no more.
      browserRunId: expect.any(String),
      // 014/R-187: and what this worker can be asked - the host asks about an upload directory
      // only where a card can actually be raised.
      // 015 FR-219: and that it takes a withdrawal, which is what lets the host name its exchange.
      features: ["upload-consent", "pair-withdraw", "site-plan", "terminal-consent"],
    });

    await runtime.tabs.adopt("session-h1", 7);
    port.emit({ callId: "call-1", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2));

    expect(port.sent[1]).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: [{ tabId: 7, url: "https://agent.test/one", title: "Agent one", active: false, windowId: 900, holder: "this" }],
    });
  });

  it("lists the browser's tabs as nobody's for a session that holds none (004/T104)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));

    port.emit({ callId: "call-1", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2));

    // The list is not the session's tabs any more, it is the browser's - and a session that has
    // claimed nothing is told exactly that about every tab, which is what a first claim is made
    // from. The old empty answer would have left an agent with nothing to ask for.
    expect(port.sent[1]).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: [{ tabId: 7, url: "https://agent.test/one", title: "Agent one", active: false, windowId: 900, holder: "none" }],
    });
  });

  it("refuses the open session's next call the moment the owner unpairs (SC-026)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));

    await runtime.unpair("agent-1");

    // The open session is told at once, rather than finding out on its next call.
    expect(port.sent[1]).toEqual({
      type: "pair-result",
      agentId: "agent-1",
      sessionId: "session-h1",
      accepted: false,
    });
    port.emit({ callId: "call-2", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(3));
    expect(port.sent[2]).toEqual({ callId: "call-2", outcome: "denied", reason: "not-paired" });
  });

  it("drops the unanswered prompt when the link goes away (A3)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(RELAY_STARTED);
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());

    port.drop();

    // The prompt belonged to a connection that no longer exists. Leaving it up would ask the owner
    // to accept an agent that is not there, and the answer would reach nobody.
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeUndefined());
    expect((await runtime.projection()).pending).toBeUndefined();
  });

  it("tells only the connected agent it was unpaired (A1)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));

    await runtime.unpair("agent-2");

    // The open session belongs to agent-1. A decline on this link would end *its* pairing for a
    // decision the owner made about somebody else.
    expect(port.sent).toHaveLength(1);
  });

  /**
   * 003/M4 Part A — the difference between the relay blinking and the agent going home.
   *
   * A `stop` naming a call is the host's backstop (D-M3-1). A `stop` naming only the session is the
   * MCP session itself ending, and that is the one event that releases the session's tabs: the
   * group stops reading as the agent's and the record stops holding the tabs against every later
   * session.
   */
  it("keeps the session's tabs when the relay drops and reconnects", async () => {
    const first = fakePort();
    const second = fakePort();
    let next = first;
    const runtime = composeAgentRuntime({ connectNative: () => next });
    runtime.start();
    first.emit(HELLO);
    first.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(first.sent).toHaveLength(1));
    await runtime.tabs.adopt("session-h1", 7);

    first.drop();
    next = second;
    runtime.connect();
    // The same agent session behind a new relay connection: the host repeats the id it minted.
    second.emit(HELLO);
    second.emit(PAIR_REQUEST);
    await vi.waitFor(() => expect(second.sent).toHaveLength(1));

    second.emit({ callId: "call-1", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(second.sent).toHaveLength(2));
    expect(second.sent[1]).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: [{ tabId: 7, url: "https://agent.test/one", title: "Agent one", active: false, windowId: 900, holder: "this" }],
    });
  });

  /**
   * 003/B3 — a question whose asker is gone.
   *
   * The pairing prompt was already dropped on a relay drop (A3); the *effect* prompt was not, so an
   * owner could still be looking at "allow this click?" for a call that has no link to answer on -
   * and pressing Allow would run the effect for nobody.
   */
  it("cancels the pending effect prompt when the link goes away (B3)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(RELAY_STARTED);
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);

    const asked = runtime.prompts.ask({
      callId: "call-1",
      sessionId: "session-h1",
      site: "https://agent.test",
      tool: "click",
      argsSummary: "click a page element",
    });
    await vi.waitFor(() => expect(runtime.prompts.current()).toBeDefined());
    const promptId = runtime.prompts.current()?.promptId ?? "";

    port.drop();

    await expect(asked).resolves.toEqual({ decision: "timed-out" });
    expect(runtime.prompts.current()).toBeUndefined();
    // A late Allow runs nothing: the prompt it names is dead, not merely off screen.
    expect(runtime.prompts.decide(promptId, true)).toBe(false);
  });

  /**
   * 003/B5 — the host's per-call backstop is about one call.
   *
   * `stop {callId}` means "I have given up on this call". Cancelling every pending prompt on it
   * would take down a question belonging to a different call that is still perfectly alive.
   */
  /**
   * 011/T293, T294 — the two things a question raised into a closed panel sets off.
   *
   * The badge is the browser's half and the tick is the agent's: Chrome will not let the worker
   * open the panel (R-160), so the person is told once by the icon in front of them and once by the
   * agent they are talking to. Both hang off the same fact - a question is up and no panel is
   * connected - which is why they are wired in one place and checked here together.
   */
  it("marks the icon and says it is still waiting while nobody can see the question", async () => {
    vi.useFakeTimers();
    try {
      const port = fakePort();
      const marks: boolean[] = [];
      const runtime = composeAgentRuntime({ connectNative: () => port, setAttention: (on) => marks.push(on) });
      let connected = false;
      const presenceListeners: Array<(value: boolean) => void> = [];
      runtime.bindPanelPresence({
        isVisible: () => connected,
        onPresenceChange: (listener) => presenceListeners.push(listener),
      });
      runtime.start();
      // On wake, before anything is waiting: a badge left by the worker Chrome evicted is cleared.
      expect(marks).toEqual([false]);

      port.emit(RELAY_STARTED);
      port.emit(HELLO);
      port.emit(PAIR_REQUEST);
      await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
      expect(marks, "the pairing card raised into a panel nobody has open").toEqual([false, true]);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(port.sent).toContainEqual({
        type: "prompt-waiting",
        sessionId: "session-h1",
        kind: "pairing",
        panelConnected: false,
        waitedMs: 5_000,
        boundMs: 120_000,
      });

      // The person clicks the icon: the panel connects. 031 D-031-6, FR-473: was `[false, true,
      // false]` - the mark now stays until the question is answered, whoever can see the panel.
      connected = true;
      for (const listener of presenceListeners) listener(true);
      expect(marks).toEqual([false, true]);

      await runtime.pairing.decide("agent-1", true);
      await vi.waitFor(() => expect(port.sent.at(-1)).toMatchObject({ type: "pair-result", accepted: true }));
      const heard = port.sent.length;
      await vi.advanceTimersByTimeAsync(15_000);
      // The card is answered: nothing is waiting, so nothing says it is.
      expect(port.sent).toHaveLength(heard);
      expect(marks).toEqual([false, true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * 011 review — what a runtime with no panel port bound assumes about the panel.
   *
   * `agent-entry.ts` binds the real presence before `start()`, so this is a fact about compositions
   * that say nothing about panels: a suite that composes the runtime to test something else. They
   * mean the bounds they were written under, so the assumption is "somebody is looking" - the same
   * one `prompts.ts` and `pairing-controller.ts` make when they are handed no presence at all.
   */
  // 031 R-454: was "raises a question on the open-panel bound until a panel presence is bound",
  // awaiting `ASK_TIMEOUT_MS` (25 s) with no hint. There is one bound now, whatever is known about
  // the panel, and every expiry carries the sentence that says where to answer.
  it("raises a question on the one 120 s bound even before a panel presence is bound", async () => {
    vi.useFakeTimers();
    try {
      const port = fakePort();
      const runtime = composeAgentRuntime({ connectNative: () => port });
      runtime.start();
      port.emit(HELLO);
      port.emit(PAIR_REQUEST);
      await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
      await runtime.pairing.decide("agent-1", true);

      const asked = runtime.prompts.ask({
        callId: "call-a",
        sessionId: "session-h1",
        site: "https://agent.test",
        tool: "click",
        argsSummary: "click a page element",
      });
      await vi.waitFor(() => expect(runtime.prompts.current()).toBeDefined());

      await vi.advanceTimersByTimeAsync(CLOSED_PANEL_TIMEOUT_MS - 1_000);
      expect(runtime.prompts.current(), "the old 25 s bound took it down").toBeDefined();
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(asked).resolves.toEqual({ decision: "timed-out", hint: CONSENT_TIMEOUT_HINT });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels only the prompt belonging to the call a stop names (B5)", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);

    const asked = runtime.prompts.ask({
      callId: "call-a",
      sessionId: "session-h1",
      site: "https://agent.test",
      tool: "click",
      argsSummary: "click a page element",
    });
    await vi.waitFor(() => expect(runtime.prompts.current()).toBeDefined());

    port.emit({ type: "stop", callId: "call-b" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runtime.prompts.current(), "another call's backstop took this question down").toBeDefined();

    port.emit({ type: "stop", callId: "call-a" });

    await expect(asked).resolves.toEqual({ decision: "timed-out" });
    expect(runtime.prompts.current()).toBeUndefined();
  });

  /**
   * 031 T921, T922 - terminal consent and session grants in the composed runtime.
   *
   * The bridge only carries frames, so what is left to show here is the runtime's own routing: a
   * client answer settles a question of the session the frame names and no other, the question and
   * its end both reach the client, and a session's grants are on its card and go with it.
   */
  async function pairedRuntime() {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    return { port, runtime };
  }

  it("settles a question from its own session's client answer, never from another session's (FR-468)", async () => {
    const { port, runtime } = await pairedRuntime();
    port.emit({ ...HELLO, sessionId: "session-h2" });

    const asked = runtime.prompts.ask({
      callId: "call-1",
      sessionId: "session-h1",
      site: "https://agent.test",
      tool: "click",
      argsSummary: "click a page element",
    });
    await vi.waitFor(() =>
      expect(port.sent).toContainEqual({
        type: "prompt-raised",
        sessionId: "session-h1",
        callId: "call-1",
        promptId: expect.any(String),
        kind: "effect",
        site: "https://agent.test",
        action: "click a page element",
        choices: ["once", "session", "deny"],
        boundMs: 120_000,
      }),
    );

    const promptId = runtime.prompts.current()?.promptId ?? "";
    port.emit({ type: "prompt-answer", sessionId: "session-h2", callId: "call-1", promptId, choice: "once" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runtime.prompts.current(), "another session's answer settled this question").toBeDefined();

    port.emit({ type: "prompt-answer", sessionId: "session-h1", callId: "call-1", promptId, choice: "once" });
    await expect(asked).resolves.toEqual({ decision: "allow", answeredFrom: "client" });
    expect(port.sent).toContainEqual({ type: "prompt-settled", sessionId: "session-h1", callId: "call-1", promptId, answeredFrom: "client" });
  });

  it("shows a session's grants on its card, with their source, and drops them when the session ends", async () => {
    fake.session.agentSessionGrants = {
      "session-h1": {
        agentId: "agent-1",
        grants: [{ site: "https://agent.test", kind: "page-actions", source: "client", grantedAt: 1 }],
      },
    };
    const { port, runtime } = await pairedRuntime();

    await vi.waitFor(async () =>
      expect((await runtime.projection()).sessions[0]).toMatchObject({
        sessionId: "session-h1",
        grants: [{ site: "https://agent.test", kind: "page-actions", source: "client" }],
      }),
    );
    expect(
      agentPanelMessageSchema.safeParse({ type: "worker.agent.state", payload: await runtime.projection() }).success,
    ).toBe(true);

    port.emit({ type: "session-ended", sessionId: "session-h1" });
    await vi.waitFor(() => expect(fake.session.agentSessionGrants).toEqual({}), { timeout: 3_000 });
  });

  /**
   * 031 T935 (R-460, D-031-9): a diagnostics call on an ungranted site puts a diagnostics question to
   * the agent's client, with the three short answers, and the client's This session becomes a
   * diagnostics grant of that session - never the site's checkbox.
   */
  it("asks the client a diagnostics question for read_console, and records its session answer as a diagnostics grant", async () => {
    const { port, runtime } = await pairedRuntime();
    await runtime.tabs.adopt("session-h1", 7);

    port.emit({ callId: "call-d", sessionId: "session-h1", tool: "read_console", args: { tabId: 7 } });
    await vi.waitFor(() =>
      expect(port.sent).toContainEqual({
        type: "prompt-raised",
        sessionId: "session-h1",
        callId: "call-d",
        promptId: expect.any(String),
        kind: "diagnostics",
        site: "https://agent.test",
        action: "turn on diagnostics to read the console",
        choices: ["once", "session", "deny"],
        boundMs: 120_000,
      }),
    );
    // The card the panel shows is the diagnostics card, for the same site.
    expect(runtime.prompts.current()).toMatchObject({ kind: "diagnostics", site: "https://agent.test", tool: "read_console" });

    const promptId = runtime.prompts.current()?.promptId ?? "";
    port.emit({ type: "prompt-answer", sessionId: "session-h1", callId: "call-d", promptId, choice: "session" });

    await vi.waitFor(() =>
      expect(fake.session.agentSessionGrants).toEqual({
        "session-h1": {
          agentId: "agent-1",
          grants: [{ site: "https://agent.test", kind: "diagnostics", source: "client", grantedAt: expect.any(Number) }],
        },
      }),
    );
    expect(port.sent).toContainEqual({ type: "prompt-settled", sessionId: "session-h1", callId: "call-d", promptId, answeredFrom: "client" });
    expect((await runtime.siteModes.get("https://agent.test")).diagnosticsGranted).toBe(false);
  });

  /**
   * 031 R-461 (US3 scenario 4): the card's Always on this site is the site's diagnostics checkbox,
   * ticked from the card - and the panel hears about it as it would about the checkbox itself.
   */
  it("ticks the site's diagnostics checkbox for the card's Always on this site, and tells the panel", async () => {
    const { port, runtime } = await pairedRuntime();
    await runtime.tabs.adopt("session-h1", 7);

    port.emit({ callId: "call-d", sessionId: "session-h1", tool: "read_console", args: { tabId: 7 } });
    await vi.waitFor(() => expect(runtime.prompts.current()).toMatchObject({ kind: "diagnostics", site: "https://agent.test" }));

    // Each notification before the call's answer, with what storage held at that very moment: the
    // fake's `get` copies synchronously, so a later write cannot leak into an earlier snapshot.
    const answered = (): boolean =>
      port.sent.some((message) => (message as { callId?: string; outcome?: string }).callId === "call-d" && "outcome" in (message as object));
    const local = (globalThis as { chrome: { storage: { local: { get(keys: string[]): Promise<Record<string, unknown>> } } } })
      .chrome.storage.local;
    const seen: Array<Promise<boolean>> = [];
    runtime.subscribe(() => {
      if (answered()) return;
      seen.push(local.get(["agentSiteModes"]).then((raw) =>
        (raw.agentSiteModes as Record<string, { diagnosticsGranted?: boolean }> | undefined)?.["https://agent.test"]
          ?.diagnosticsGranted === true,
      ));
    });
    runtime.prompts.decide(runtime.prompts.current()?.promptId ?? "", true, undefined, undefined, undefined, undefined, true);

    await vi.waitFor(() => expect(answered()).toBe(true));
    expect((await runtime.siteModes.get("https://agent.test")).diagnosticsGranted).toBe(true);
    expect(await Promise.all(seen), "a notification after the grant was written, before the call answered").toContain(true);
    // The site's grant, not a session one.
    expect(fake.session.agentSessionGrants ?? {}).toEqual({});
  });

  /**
   * 043 R-584, R-585 (#84): the runtime hands the scripts grant store to the diagnostics runner, so a
   * This session answer on a loopback evaluate question lets the same session's next evaluate run
   * without a question. The runner's own tests inject the store; this is the one that fails when the
   * composition stops passing it.
   */
  it("runs a session's next evaluate on a loopback site unasked after its This session answer (#84)", async () => {
    const LOCAL = "http://localhost:3001";
    fake.tabs[0]!.url = `${LOCAL}/app`;
    const sent: Array<{ command: { method: string }; tabId: number }> = [];
    const chromeWithDebugger = (globalThis as { chrome: Record<string, unknown> }).chrome;
    (chromeWithDebugger.tabs as Record<string, unknown>).onUpdated = { addListener() {}, removeListener() {} };
    chromeWithDebugger.debugger = {
      async getTargets() {
        return [];
      },
      async attach() {},
      async detach() {},
      async sendCommand(target: { tabId: number }, method: string) {
        sent.push({ tabId: target.tabId, command: { method } });
        return method === "Runtime.evaluate" ? { result: { type: "string", value: "Local page" } } : {};
      },
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    };
    const { port, runtime } = await pairedRuntime();
    await runtime.tabs.adopt("session-h1", 7);
    await runtime.siteModes.set(LOCAL, { diagnosticsGranted: true });
    const ranScripts = (): number => sent.filter((entry) => entry.command.method === "Runtime.evaluate").length;
    const answers = (callId: string) =>
      port.sent.filter((message) => (message as { callId?: string; outcome?: string }).callId === callId && "outcome" in (message as object));
    const raisedFor = (callId: string) =>
      port.sent.filter((message) => (message as { type?: string; callId?: string }).type === "prompt-raised" && (message as { callId?: string }).callId === callId);

    port.emit({ callId: "call-e1", sessionId: "session-h1", tool: "evaluate", args: { tabId: 7, expression: "document.title" } });
    await vi.waitFor(() => expect(runtime.prompts.current()).toMatchObject({ tool: "evaluate", site: LOCAL }));
    expect(raisedFor("call-e1")).toHaveLength(1);
    const promptId = runtime.prompts.current()?.promptId ?? "";
    port.emit({ type: "prompt-answer", sessionId: "session-h1", callId: "call-e1", promptId, choice: "session" });
    await vi.waitFor(() => expect(answers("call-e1")).toEqual([expect.objectContaining({ outcome: "ok" })]));

    await vi.waitFor(() =>
      expect(fake.session.agentSessionGrants).toEqual({
        "session-h1": { agentId: "agent-1", grants: [{ site: LOCAL, kind: "scripts", source: "client", grantedAt: expect.any(Number) }] },
      }),
    );

    port.emit({ callId: "call-e2", sessionId: "session-h1", tool: "evaluate", args: { tabId: 7, expression: "document.title" } });
    await vi.waitFor(() => expect(answers("call-e2")).toEqual([expect.objectContaining({ outcome: "ok" })]));
    expect(raisedFor("call-e2"), "the second evaluate asked again").toEqual([]);
    expect(runtime.prompts.current()).toBeUndefined();
    expect(ranScripts()).toBe(2);
  });

  /**
   * #85: a session-grant read that never settles covers nothing, so the call asks the owner instead of
   * waiting for storage for ever - for each of the three kinds the worker reads (scripts on the
   * `evaluate` loopback path, diagnostics, page actions).
   */
  it.each([
    { kind: "scripts", tool: "evaluate", args: { tabId: 7, expression: "document.title" }, url: "http://localhost:3001/app" },
    { kind: "diagnostics", tool: "read_console", args: { tabId: 7 }, url: "https://agent.test/one" },
    { kind: "page-actions", tool: "click", args: { tabId: 7, target: { ref: "r1" } }, url: "https://agent.test/one" },
  ])("asks the owner when the $kind session-grant read never settles (#85)", async ({ tool, args, url }) => {
    const site = new URL(url).origin;
    fake.tabs[0]!.url = url;
    (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__ = "test";
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const port = fakePort();
      const runtime = composeAgentRuntime({ connectNative: () => port, sessionGrantReadBoundMs: 20 });
      runtime.start();
      port.emit(HELLO);
      port.emit(PAIR_REQUEST);
      await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
      await runtime.pairing.decide("agent-1", true);
      await runtime.tabs.adopt("session-h1", 7);
      if (tool === "evaluate") await runtime.siteModes.set(site, { diagnosticsGranted: true });

      // Storage that never answers a read of the grants; everything else is as it was.
      const area = (globalThis as { chrome: { storage: { session: { get(keys: string[]): Promise<Record<string, unknown>> } } } })
        .chrome.storage.session;
      const get = area.get.bind(area);
      area.get = (keys: string[]) => (keys.includes("agentSessionGrants") ? new Promise(() => {}) : get(keys));

      port.emit({ callId: "call-g", sessionId: "session-h1", tool, args });
      await vi.waitFor(() => expect(runtime.prompts.current()).toMatchObject({ tool, site }));
      expect(warned.mock.calls.map(([line]) => line)).toContain("[hallpass] agent.session-grant.read-failed");
    } finally {
      warned.mockRestore();
      delete (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__;
    }
  });

  /**
   * #85: a page action reads the session's site plan before its grant; a plan read that never settles
   * covers nothing too, so the click asks the owner and says so.
   */
  it("asks the owner when the site-plan read never settles on a page action (#85)", async () => {
    (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__ = "test";
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const port = fakePort();
      const runtime = composeAgentRuntime({ connectNative: () => port, sessionGrantReadBoundMs: 20 });
      runtime.start();
      port.emit(HELLO);
      port.emit(PAIR_REQUEST);
      await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
      await runtime.pairing.decide("agent-1", true);
      await runtime.tabs.adopt("session-h1", 7);

      // Only the plan's key never answers: the grant read behind it is not what is under test.
      const area = (globalThis as { chrome: { storage: { session: { get(keys: string[]): Promise<Record<string, unknown>> } } } })
        .chrome.storage.session;
      const get = area.get.bind(area);
      area.get = (keys: string[]) => (keys.includes("agentSessionSitePlans") ? new Promise(() => {}) : get(keys));

      port.emit({ callId: "call-p", sessionId: "session-h1", tool: "click", args: { tabId: 7, target: { ref: "r1" } } });
      await vi.waitFor(() => expect(runtime.prompts.current()).toMatchObject({ tool: "click", site: "https://agent.test" }));
      expect(warned.mock.calls.map(([line]) => line)).toContain("[hallpass] agent.site-plan.read-failed");
    } finally {
      warned.mockRestore();
      delete (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__;
    }
  });

  /**
   * #103: `propose_sites` reads the session's earlier plan before it asks; a plan read that never
   * settles is no plan, so the owner is asked about the proposal instead of the call waiting for
   * storage for ever.
   */
  it("asks the owner about a proposal when the site-plan read never settles (#103)", async () => {
    (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__ = "test";
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const port = fakePort();
      const runtime = composeAgentRuntime({ connectNative: () => port, sessionGrantReadBoundMs: 20 });
      runtime.start();
      port.emit(HELLO);
      port.emit(PAIR_REQUEST);
      await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
      await runtime.pairing.decide("agent-1", true);
      await runtime.tabs.adopt("session-h1", 7);

      const area = (globalThis as { chrome: { storage: { session: { get(keys: string[]): Promise<Record<string, unknown>> } } } })
        .chrome.storage.session;
      const get = area.get.bind(area);
      area.get = (keys: string[]) => (keys.includes("agentSessionSitePlans") ? new Promise(() => {}) : get(keys));

      port.emit({
        callId: "call-s",
        sessionId: "session-h1",
        tool: "propose_sites",
        args: { origins: ["https://agent.test", "https://other.test"], purpose: "Compare two sites" },
      });
      await vi.waitFor(() =>
        expect(runtime.prompts.currentSitePlan()).toMatchObject({ sessionId: "session-h1", origins: ["https://agent.test", "https://other.test"] }),
      );
      expect(runtime.prompts.currentSitePlan()?.alreadyApproved).toBeUndefined();
      expect(warned.mock.calls.map(([line]) => line)).toContain("[hallpass] agent.site-plan.read-failed");
    } finally {
      warned.mockRestore();
      delete (globalThis as { __HALLPASS_BUILD_MODE__?: string }).__HALLPASS_BUILD_MODE__;
    }
  });

  it("shows none of another agent's grants on the card of a session greeted under the same id after a restart", async () => {
    // What a restarted worker finds: a grant recorded for this session id, under another agent.
    fake.session.agentSessionGrants = {
      "session-h1": {
        agentId: "agent-2",
        grants: [{ site: "https://agent.test", kind: "page-actions", source: "client", grantedAt: 1 }],
      },
    };
    const { runtime } = await pairedRuntime();

    await vi.waitFor(async () => expect((await runtime.projection()).sessions[0]).toMatchObject({ sessionId: "session-h1" }));
    expect((await runtime.projection()).sessions[0]?.grants).toBeUndefined();
  });

  it("drops every grant of an agent the owner unpairs", async () => {
    fake.session.agentSessionGrants = {
      "session-h1": { agentId: "agent-1", grants: [{ site: "https://agent.test", kind: "page-actions", source: "browser", grantedAt: 1 }] },
      // A session this worker does not know (it restarted): cleared by the agent id it recorded.
      "session-old": { agentId: "agent-1", grants: [{ site: "https://agent.test", kind: "page-actions", source: "browser", grantedAt: 1 }] },
    };
    const { runtime } = await pairedRuntime();

    await runtime.unpair("agent-1");

    expect(fake.session.agentSessionGrants).toEqual({});
  });

  /**
   * 003/B6 — a relay reconnect is not a new session.
   *
   * The channel nonce and the runtime epoch are what bind this worker's conversation with a
   * document; minting new ones on a reconnect makes every ref the agent holds unusable, for an
   * event the agent never saw. The host repeats the session id it minted, and that is the identity.
   */
  it("keeps the session's page binding across a relay reconnect (B6)", async () => {
    const first = fakePort();
    const second = fakePort();
    let next = first;
    const runtime = composeAgentRuntime({ connectNative: () => next });
    runtime.start();
    first.emit(HELLO);
    first.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await runtime.tabs.adopt("session-h1", 7);

    first.emit({ callId: "call-1", sessionId: "session-h1", tool: "get_page_text", args: { tabId: 7 } });
    await vi.waitFor(() => expect(first.sent).toHaveLength(2));
    const before = fake.frames.at(-1);

    first.drop();
    next = second;
    runtime.connect();
    second.emit(HELLO);
    second.emit(PAIR_REQUEST);
    await vi.waitFor(() => expect(second.sent).toHaveLength(1));

    second.emit({ callId: "call-2", sessionId: "session-h1", tool: "get_page_text", args: { tabId: 7 } });
    await vi.waitFor(() => expect(second.sent).toHaveLength(2));
    const after = fake.frames.at(-1);

    expect(after?.nonce).toBe(before?.nonce);
    expect(after?.runtimeEpochId).toBe(before?.runtimeEpochId);
  });

  it("releases the session's tabs when the MCP session ends", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    await runtime.tabs.adopt("session-h1", 7);

    port.emit({ type: "stop", sessionId: "session-h1" });

    await vi.waitFor(async () =>
      expect(await runtime.tabs.ownership("session-h1", 7)).toEqual({ state: "not-yours" }),
    );
  });

  /**
   * 016/T443 — the group presenter wired to the two things it follows (FR-238, FR-239, R-207): the
   * calls the stop registry counts, and the question the prompt controller holds. And to the end of
   * the session, after which the group reads as released and nothing writes to it again.
   */
  it("titles the session's group from its questions and its calls, and not after it ends", async () => {
    // A group id of this test's own: the runtimes of the tests above are still alive in this file,
    // and each fake numbers its groups from 100.
    const groupId = 4160;
    const writes: Array<[number, unknown]> = [];
    const chrome = (globalThis as { chrome: { tabGroups: unknown; tabs: { group: unknown } } }).chrome;
    chrome.tabGroups = {
      async update(target: number, properties: unknown) {
        if (target === groupId) writes.push([target, properties]);
        return { id: target };
      },
    };
    chrome.tabs.group = async ({ tabIds }: { tabIds: number[] }) => {
      for (const tab of fake.tabs) if (tabIds.includes(tab.id)) tab.groupId = groupId;
      return groupId;
    };
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    await runtime.tabs.adopt("session-h1", 7);
    expect(fake.tabs[0]?.groupId).toBe(groupId);
    expect(writes.at(-1)).toEqual([groupId, { title: "Hallpass", color: "cyan" }]);

    const asked = runtime.prompts.ask({
      callId: "call-1",
      sessionId: "session-h1",
      site: "https://agent.test",
      tool: "click",
      argsSummary: "click a page element",
    });
    await vi.waitFor(() => expect(writes.at(-1)).toEqual([groupId, { title: "🔔 Hallpass" }]));
    runtime.prompts.decide(runtime.prompts.current()?.promptId ?? "", false);
    await asked;
    expect(writes.at(-1)).toEqual([groupId, { title: "Hallpass" }]);
    // 031 R-452: the question also went to the agent's client, and its end with it - after the
    // tick the question sends the moment it is armed (032 R-486).
    expect(port.sent.slice(1).map((frame) => (frame as { type: string }).type)).toEqual([
      "prompt-waiting",
      "prompt-raised",
      "prompt-settled",
    ]);

    port.emit({ callId: "call-2", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(5));
    expect(writes.at(-1)).toEqual([groupId, { title: "⌛ Hallpass" }]);
    // The second after the call ends: the hourglass comes off.
    await vi.waitFor(() => expect(writes.at(-1)).toEqual([groupId, { title: "Hallpass" }]), { timeout: 3000 });

    port.emit({ callId: "call-3", sessionId: "session-h1", tool: "tabs_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(6));
    port.emit({ type: "stop", sessionId: "session-h1" });
    // The ending path is not instant (recording, windows, attachments), hence the longer bound.
    await vi.waitFor(() => expect(writes.at(-1)).toEqual([groupId, { title: "", color: "grey" }]), {
      timeout: 3000,
    });
    const released = writes.length;
    // Whatever second call-3 left pending has passed, and nothing was written over the marking.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(writes).toHaveLength(released);
  });

  /**
   * 005/T181 — the browser's downloads reach the session that held a tab when they began, through
   * the runtime's own listeners, and go with the session when it ends (FR-077, FR-079, FR-080).
   */
  it("lists a download that began while the session held a tab, and forgets it with the session", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));

    // Nobody holds a tab yet: the owner's own download, attributed to nobody.
    fake.downloadCreated({ id: 1, url: "https://owner.test/a.zip", filename: "", state: "in_progress", danger: "safe", startTime: "2026-09-13T10:00:00.000Z", bytesReceived: 0, totalBytes: -1, fileSize: -1 });
    await runtime.tabs.adopt("session-h1", 7);
    // A scan still pending is "not yet known", not a flag (review 2026-09-13).
    fake.downloadCreated({ id: 2, url: "https://agent.test/report.csv", filename: "", state: "in_progress", danger: "asyncScanning", startTime: "2026-09-13T10:00:05.000Z", bytesReceived: 0, totalBytes: -1, fileSize: -1 });
    fake.downloadChanged({ id: 2, filename: { current: "C:\\dl\\report.csv" }, state: { current: "complete" }, endTime: { current: "2026-09-13T10:00:06.000Z" }, fileSize: { current: 512 } });
    // #36: the owner's own download from a site the session's tab is not on, while the session holds a tab.
    fake.downloadCreated({ id: 3, url: "https://owner.test/b.zip", referrer: "https://owner.test/files", filename: "", state: "in_progress", danger: "safe", startTime: "2026-09-13T10:00:07.000Z", bytesReceived: 0, totalBytes: -1, fileSize: -1 });

    port.emit({ callId: "call-1", sessionId: "session-h1", tool: "downloads_context", args: {} });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2));
    expect(port.sent[1]).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: {
        downloads: [
          {
            id: 2,
            // #36: the file's name, not the folder the browser saved it in.
            filename: "report.csv",
            url: "https://agent.test/report.csv",
            state: "complete",
            startedAt: "2026-09-13T10:00:05.000Z",
            endedAt: "2026-09-13T10:00:06.000Z",
            bytesReceived: 512,
            totalBytes: -1,
            danger: false,
            attribution: "session",
          },
        ],
      },
    });

    port.emit({ type: "stop", sessionId: "session-h1" });
    await vi.waitFor(async () =>
      expect(await runtime.tabs.ownership("session-h1", 7)).toEqual({ state: "not-yours" }),
    );
    // The ring went with the session (FR-080): nothing of it is left in session storage.
    await vi.waitFor(() => expect(JSON.stringify(fake.session)).not.toContain("report.csv"));
  });

  /**
   * 015/T405, T406 (FR-200) - the download observer reaches the press path. Without it a press
   * reports no downloads and, honestly, no `observedForMs` either; a press after which nothing
   * happened answering with its window is what shows the runtime handed the observer over.
   */
  it("answers a press that caused nothing with the window it observed", async () => {
    (globalThis as { chrome: Record<string, unknown> }).chrome.debugger = {
      async getTargets() {
        return [];
      },
      async attach() {},
      async detach() {},
      async sendCommand(_target: unknown, method: string) {
        if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720, pageX: 0, pageY: 0 } };
        return oneDocumentAnswer(method) ?? {};
      },
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    };
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    await runtime.tabs.adopt("session-h1", 7);
    await runtime.siteModes.set("https://agent.test", { mode: "skip-checks" });

    port.emit({
      callId: "call-1",
      sessionId: "session-h1",
      tool: "computer",
      tabId: 7,
      args: { tabId: 7, action: "left_click", x: 400, y: 300 },
    });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2), { timeout: 3_000 });

    const answer = port.sent[1] as { outcome?: string; result?: { observed?: Record<string, unknown> } };
    expect(answer.outcome).toBe("ok");
    expect(answer.result?.observed?.observedForMs).toEqual(expect.any(Number));
  });

  /**
   * 003/T051 — a batch is dispatched through the same table a single call is.
   *
   * The claim is the wiring one: `browser_batch` reaches a runner at all, and each of its steps
   * comes back through the runtime's own dispatch rather than through a second path of its own. What
   * each step then answers is the runner's business and is asserted where the runners are.
   */
  it("runs a batch's steps through the same dispatch a single call takes", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    await runtime.tabs.adopt("session-h1", 7);

    port.emit({
      callId: "call-1",
      sessionId: "session-h1",
      tool: "browser_batch",
      tabId: 7,
      args: { tabId: 7, steps: [{ tool: "tabs_context", args: {} }, { tool: "tabs_context", args: {} }] },
    });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2));

    expect(port.sent[1]).toEqual({
      callId: "call-1",
      outcome: "ok",
      result: {
        results: [
          { index: 0, outcome: "ok", result: [{ tabId: 7, url: "https://agent.test/one", title: "Agent one", active: false, windowId: 900, holder: "this" }] },
          { index: 1, outcome: "ok", result: [{ tabId: 7, url: "https://agent.test/one", title: "Agent one", active: false, windowId: 900, holder: "this" }] },
        ],
      },
    });
  });

  /**
   * 003/M6 — every name in the closed tool list now reaches a runner.
   *
   * The dispatch's `tool-not-implemented` answer was the honest reply while stories were still
   * being built; with US6 and US7 shipped nothing produces it any more, and the way to keep that
   * true is to assert that the last two arrivals answer in their own words. A tool the session does
   * not own the tab for is refused by the *runner's* rule, not by the table's fallback.
   */
  it("answers the diagnostics and upload tools from their own runners", async () => {
    const port = fakePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    runtime.start();
    port.emit(HELLO);
    port.emit(PAIR_REQUEST);
    await vi.waitFor(async () => expect((await runtime.pairing.state()).pending).toBeDefined());
    await runtime.pairing.decide("agent-1", true);
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));

    port.emit({ callId: "call-1", sessionId: "session-h1", tool: "read_console", tabId: 7, args: { tabId: 7 } });
    await vi.waitFor(() => expect(port.sent).toHaveLength(2));
    expect(port.sent[1]).toEqual({
      callId: "call-1",
      outcome: "denied",
      // 004/T104: the runner's own rule still refuses it, now in the word that says
      // *which* fact it is - nobody holds tab 7, so a claim would get it.
      reason: "not-yours",
      refusal: { reason: "not-yours" },
    });

    port.emit({
      callId: "call-2",
      sessionId: "session-h1",
      tool: "file_upload",
      tabId: 7,
      args: { tabId: 7, ref: "t_1", files: [{ name: "a.txt", type: "text/plain", bytesBase64: "aGk=" }] },
    });
    await vi.waitFor(() => expect(port.sent).toHaveLength(3));
    expect(port.sent[2]).toEqual({
      callId: "call-2",
      outcome: "denied",
      // 004/T104: the runner's own rule still refuses it, now in the word that says
      // *which* fact it is - nobody holds tab 7, so a claim would get it.
      reason: "not-yours",
      refusal: { reason: "not-yours" },
    });
  });
});
