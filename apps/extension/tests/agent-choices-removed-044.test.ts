import { afterEach, describe, expect, it, vi } from "vitest";
import { agentPanelStateSchema } from "@hallpass/contracts";
import { composeAgentRuntime } from "../src/service-worker/agent-runtime.js";
import type { AgentPortLike } from "../src/service-worker/agent-bridge.js";

/**
 * 044 US4, R-592 (T1241) - the stored agent choices (the default agent and the per-agent switches)
 * and their legacy key are removed from `chrome.storage.local` when the worker starts, and nothing
 * writes them afterwards: with one panel agent there is nothing to choose.
 */

const BROKER = "broker-aaaaaaaaaaaaaaaaaaaaaaaa";

function memoryStorage(seed: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...seed };
  const writes: Array<Record<string, unknown>> = [];
  const removed: string[][] = [];
  return {
    store,
    writes,
    removed,
    area: {
      async get(keys: string[] | string | null) {
        if (keys === null) return { ...store };
        const out: Record<string, unknown> = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) if (key in store) out[key] = store[key];
        return out;
      },
      async set(values: Record<string, unknown>) {
        writes.push(values);
        Object.assign(store, values);
      },
      async remove(keys: string[] | string) {
        const list = Array.isArray(keys) ? keys : [keys];
        removed.push(list);
        for (const key of list) delete store[key];
      },
    },
  };
}

function fakeNativePort(): AgentPortLike & { sent: unknown[]; emit(message: unknown): void } {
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

const OLD_CHOICES = {
  enabled: { "claude-code": true, usher: true, codex: false, hermes: true, deepseek: false },
  default: "hermes",
};

describe("044 T1241 the stored agent choices are removed at worker start", () => {
  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  function boot(seed: Record<string, unknown>) {
    const local = memoryStorage(seed);
    (globalThis as { chrome?: unknown }).chrome = {
      storage: { local: local.area, session: memoryStorage().area },
      alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
      tabs: { async query() { return []; } },
    };
    const port = fakeNativePort();
    const runtime = composeAgentRuntime({ connectNative: () => port });
    return { local, port, runtime };
  }

  it("removes agentChoices and conversationLastAgent and leaves every other key alone", async () => {
    const { local, runtime } = boot({
      agentChoices: OLD_CHOICES,
      conversationLastAgent: "hermes",
      agentAppearance: { theme: "dark" },
    });

    runtime.start();

    await vi.waitFor(() => {
      expect("agentChoices" in local.store).toBe(false);
      expect("conversationLastAgent" in local.store).toBe(false);
    });
    expect(local.store["agentAppearance"]).toEqual({ theme: "dark" });
  });

  it("a start with neither key stored is a no-op, and a second start finds nothing to remove", async () => {
    const { local, runtime } = boot({ agentAppearance: { theme: "dark" } });

    runtime.start();
    await Promise.resolve();

    expect(local.writes).toEqual([]);
    expect(local.store).toEqual({ agentAppearance: { theme: "dark" } });
  });

  it("nothing writes agentChoices afterwards: not the projection, not a start the panel sends", async () => {
    const { local, port, runtime } = boot({ agentChoices: OLD_CHOICES });
    runtime.start();
    port.emit({ type: "relay-started", relayPid: 4242 });
    await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ type: "relay-ack" })));
    port.emit({ type: "hello", sessionId: BROKER, agentId: "hallpass-broker", displayName: "Hallpass conversations", role: "broker" });
    port.emit({
      type: "conversation-overview",
      sessionId: BROKER,
      conversations: [],
      agents: [{ agent: "usher", availability: "ready" }],
      folders: [],
    });

    await vi.waitFor(async () => expect((await runtime.projection()).conversation?.agents).toEqual([{ agent: "usher", availability: "ready" }]));
    runtime.conversation.command({
      type: "ui.conversation.start",
      payload: { agent: "usher", folder: { kind: "scratch" } },
      commandId: "p-1",
    });
    const state = await runtime.projection();

    expect(agentPanelStateSchema.safeParse(state).success).toBe(true);
    expect(state.conversation).not.toHaveProperty("choices");
    await vi.waitFor(() => expect("agentChoices" in local.store).toBe(false));
    expect(local.writes.some((write) => "agentChoices" in write)).toBe(false);
  });
});
