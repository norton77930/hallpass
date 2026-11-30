import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentNativeRequest } from "@hallpass/contracts";
import { testSessionContexts } from "./helpers/agent-session-contexts.js";
import { createAgentTabTools } from "../src/service-worker/agent-tools/tabs.js";
import { createAgentTabManager } from "../src/service-worker/agent-tab-manager.js";

/**
 * 042 R-563 (FR-608) - `tabs_create` names the tab it opened.
 *
 * Until 042 it answered `{ tabId }` alone, and an agent that wanted to know where its new tab was
 * had to spend a `tabs_context` on it. The tool already holds Chrome's record of the created tab,
 * so the answer carries its url and title from that record: `about:blank` and an empty title when
 * Chrome has not committed the page yet, which is the fact rather than a gap.
 */

type FakeTab = { id: number; url: string; title: string; groupId: number; windowId: number; active: boolean };

const SESSION = "session-a";

function call(tool: string, args: Record<string, unknown>): AgentNativeRequest {
  return { callId: "call-1", sessionId: SESSION, tool: tool as AgentNativeRequest["tool"], args };
}

function installChrome(created: (url: string | undefined) => Omit<FakeTab, "id" | "groupId" | "windowId" | "active">) {
  const tabs: FakeTab[] = [];
  let nextTabId = 40;
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      session: {
        async get() {
          return {};
        },
        async set() {},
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
      async create({ url }: { url?: string }) {
        const tab: FakeTab = { id: nextTabId++, groupId: -1, windowId: 900, active: false, ...created(url) };
        tabs.push(tab);
        return tab;
      },
      async group({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) {
        for (const tab of tabs) if (tabIds.includes(tab.id)) tab.groupId = groupId ?? 100;
        return groupId ?? 100;
      },
      onUpdated: { addListener() {}, removeListener() {} },
    },
    tabGroups: {
      async update(groupId: number, properties: unknown) {
        return { id: groupId, ...(properties as object) };
      },
    },
  };
}

function build(): ReturnType<typeof createAgentTabTools> {
  return createAgentTabTools({
    context: testSessionContexts(),
    tabs: createAgentTabManager(),
    bindings: { invalidate() {} },
    navigationTimeoutMs: 20,
    // Not reached by `tabs_create`; present because every tab-tool runner carries it.
    viewport: { set: async () => ({ ok: true }), reset: async () => ({ ok: true }) },
  });
}

describe("042 tabs_create names the tab it opened (R-563)", () => {
  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  describe("when Chrome has the page already", () => {
    beforeEach(() => installChrome((url) => ({ url: url ?? "about:blank", title: "Example One" })));

    it("answers the tab's id, url and title", async () => {
      const created = await build().run(call("tabs_create", { url: "https://example.test/one" }));

      expect(created.outcome).toBe("ok");
      expect(created.result).toEqual({ tabId: 40, url: "https://example.test/one", title: "Example One" });
    });
  });

  describe("before the page commits", () => {
    // Chrome's shape for `tabs.create({ url })`: the record says nothing yet (004/T167).
    beforeEach(() => installChrome(() => ({ url: "", title: "" })));

    it("answers about:blank and an empty title rather than leaving them out", async () => {
      const created = await build().run(call("tabs_create", { url: "https://example.test/one" }));

      expect(created.outcome).toBe("ok");
      expect(created.result).toEqual({ tabId: 40, url: "about:blank", title: "" });
    });
  });
});
