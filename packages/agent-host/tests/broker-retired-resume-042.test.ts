import { join } from "node:path";
import { conversationResultFrameSchema, type ConversationAgent, type ConversationEntry, type ConversationLinkCommand } from "@hallpass/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isRetired, type AgentPorts } from "../src/broker/agents.js";
import { createAgentLauncher, createCommandHandler, fileConsentStore } from "../src/broker/commands.js";
import { memoryConversationIndex } from "../src/broker/conversation-index.js";
import { createFolderActions } from "../src/broker/folders.js";
import { poolHarness } from "./conversation-harness.js";

/**
 * 042 T1148 (R-554): Codex and DeepSeek are retired. Their stored conversations stay in the index, and
 * continuing one - an open that would resume it, a message, a model change, a fresh start of that agent,
 * an install - answers `agent-retired` before any description is read or anything is launched. Hallpass
 * keeps no transcript (owner ruling A, 2026-11-22): an open answers with only the pages this broker still
 * holds - for a conversation it did not run in this process, none - and the panel explains the rest.
 */

vi.setConfig({ testTimeout: 60_000 });

const RETIRED: readonly ConversationAgent[] = ["codex", "deepseek"];
const entry = (agent: ConversationAgent, conversationId: string): ConversationEntry => ({
  conversationId,
  agent,
  agentSessionId: `session-${agent}`,
  title: `An old ${agent} conversation`,
  folder: { kind: "scratch" },
  mode: "agent-review",
  createdAt: "2026-10-18T00:00:00.000Z",
  lastUsedAt: "2026-10-18T00:00:00.000Z",
  resumable: true,
});

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** A pool whose launches and spawns are counted. */
async function countingHarness(entries: ConversationEntry[]) {
  const spawned: string[] = [];
  const harness = await poolHarness({
    index: memoryConversationIndex(entries),
    spawnAgent: () => {
      spawned.push("spawn");
      throw new Error("a retired agent was spawned");
    },
  });
  return { harness, spawned };
}

describe("retired agents (R-554)", () => {
  it("Codex and DeepSeek are retired; Claude Code and Hermes are not", () => {
    expect(RETIRED.every(isRetired)).toBe(true);
    expect(isRetired("claude-code")).toBe(false);
    expect(isRetired("hermes")).toBe(false);
  });

  for (const agent of RETIRED) {
    it(`a stored ${agent} conversation: open and send answer agent-retired and nothing is launched`, async () => {
      const id = `conv-${agent}-000000000001`;
      const { harness, spawned } = await countingHarness([entry(agent, id)]);
      h = harness;
      const opened = await h.pool.open(id);
      expect(opened).toMatchObject({ ok: false, error: { code: "agent-retired" } });
      const sent = await h.pool.send(id, "hello");
      expect(sent).toMatchObject({ ok: false, error: { code: "agent-retired" } });
      expect(spawned).toEqual([]);
      expect(await h.log()).toEqual([]);
      // The conversation stays in the list, unchanged.
      expect(await h.index.get(id)).toEqual(entry(agent, id));
    });

    it(`set-model on a stored ${agent} conversation answers agent-retired and leaves the entry unchanged`, async () => {
      const id = `conv-${agent}-000000000003`;
      const { harness, spawned } = await countingHarness([entry(agent, id)]);
      h = harness;
      expect(await h.pool.setModel(id, { model: "some-model" })).toMatchObject({ ok: false, error: { code: "agent-retired" } });
      expect(await h.index.get(id)).toEqual(entry(agent, id));
      expect(spawned).toEqual([]);
    });

    it(`a new ${agent} conversation is refused agent-retired`, async () => {
      const { harness, spawned } = await countingHarness([]);
      h = harness;
      expect(await h.pool.start(agent, { kind: "scratch" })).toMatchObject({ ok: false, error: { code: "agent-retired" } });
      expect(spawned).toEqual([]);
    });

    it(`resolveLaunch refuses ${agent} before looking anything up`, async () => {
      const looked: string[] = [];
      const ports = new Proxy({} as AgentPorts, {
        get(_target, name) {
          looked.push(String(name));
          throw new Error(`looked up ${String(name)}`);
        },
      });
      const launch = await createAgentLauncher({ ports }).resolveLaunch(agent);
      expect(launch).toMatchObject({ ok: false, error: { code: "agent-retired" } });
      expect(looked).toEqual([]);
    });
  }

  it("through the command handler, open answers with an empty page (no stored messages), and install is refused", async () => {
    const id = "conv-codex-000000000002";
    const { harness, spawned } = await countingHarness([entry("codex", id)]);
    h = harness;
    const frames: Record<string, unknown>[] = [];
    const consent = fileConsentStore(join(h.dir, "consent"), "chrome-a1");
    await consent.write(true, "2026-10-19T00:00:00.000Z");
    const installs: string[] = [];
    const handler = createCommandHandler({
      sessionId: "retired-test",
      send: (frame) => {
        frames.push(frame as Record<string, unknown>);
        return true;
      },
      pool: h.pool,
      index: h.index,
      folders: h.folders,
      consent,
      folderActions: createFolderActions({ folders: h.folders, runDialog: async () => ({ code: 0, stdout: "CANCEL", stderr: "", timedOut: false }), launch: () => undefined }),
      availability: async (agent) => ({ agent, availability: "ready" }),
      install: async (agent) => {
        installs.push(agent);
        return { ok: true, directory: "x" };
      },
    });
    let counter = 0;
    const run = async (command: ConversationLinkCommand) => {
      const commandId = `c-${++counter}`;
      await handler.handle({ type: "conversation-command", sessionId: "retired-test", commandId, command });
      const result = frames.find((frame) => frame.type === "conversation-result" && frame.commandId === commandId);
      expect(conversationResultFrameSchema.safeParse(result).success).toBe(true);
      return result as { ok: boolean; error?: { code: string } };
    };

    expect(await run({ type: "ui.conversation.open", payload: { conversationId: id } })).toMatchObject({ ok: false, error: { code: "agent-retired" } });
    // Hallpass keeps no transcript (owner ruling A): the page that follows carries nothing to show.
    await vi.waitFor(() => expect(frames.some((frame) => frame.type === "conversation-page" && frame.conversationId === id)).toBe(true));
    const page = frames.find((frame) => frame.type === "conversation-page" && frame.conversationId === id) as { events: unknown[] };
    expect(page.events).toEqual([]);
    expect(await run({ type: "ui.conversation.install", payload: { agent: "codex" } })).toMatchObject({ ok: false, error: { code: "agent-retired" } });
    expect(installs).toEqual([]);
    expect(spawned).toEqual([]);
  });
});
