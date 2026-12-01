import type { ConversationMode } from "@hallpass/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as conversationModule from "../src/broker/conversation.js";
import { CONVERSATION_IDLE_MS } from "../src/broker/conversation.js";
import { MODED, injectModedAgent, poolHarness, waitFor } from "./conversation-harness.js";

/**
 * 042 T1139 / T1140 (R-556): one conversation mode. A stored strict or agent-review conversation
 * opens in the agent's one launch shape; an older panel's mode change is refused `mode-fixed` and
 * nothing reaches the agent; the 021 mode tables are gone.
 */

vi.setConfig({ testTimeout: 60_000 });

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
// 044: no shipped entry has ACP modes any more; an injected one shows the mode is set after each opening.
let undo: (() => void) | undefined;
afterEach(async () => {
  await h?.cleanup();
  undo?.();
  h = undefined;
  undo = undefined;
});

async function idleStop(harness: Harness, id: string): Promise<void> {
  harness.clock.advance(CONVERSATION_IDLE_MS);
  await waitFor(() => harness.pool.state(id) === "stopped", "the idle stop");
  await waitFor(async () => (await harness.index.get(id))?.lease === undefined, "the lease cleared");
}

describe("one launch shape (R-556)", () => {
  for (const mode of ["strict", "agent-review"] as const satisfies readonly ConversationMode[]) {
    it(`a stored ${mode} conversation starts and resumes in the one shape`, async () => {
      undo = injectModedAgent();
      h = await poolHarness();
      const started = await h.pool.start(MODED, { kind: "scratch" }, undefined, mode);
      if (!started.ok) throw new Error(started.error.detail);
      const id = started.value!.conversationId;
      await h.turn(id, "hello");
      await idleStop(h, id);
      await h.turn(id, "again");

      const log = await h.log();
      const openings = log.filter((line) => line.method === "session/new" || line.method === "session/load");
      expect(openings.map((line) => line.method)).toEqual(["session/new", "session/load"]);
      // 044: no session option rides along any more (Claude Code's tool-list lock went with it).
      for (const opening of openings) expect(opening.params?.meta ?? null).toBeNull();
      const modes = (await h.requests()).filter((line) => line.method === "session/set_mode").map((line) => line.params?.modeId);
      expect(modes).toEqual(["default", "default"]);
      // The conversation keeps its stored label.
      expect((await h.index.get(id))?.mode).toBe(mode);
    });
  }

  it("the 021 mode tables are gone", () => {
    for (const name of ["MODE_ALLOW_LIST", "CLAUDE_STRICT_ASK_RULES", "restartsForMode", "modeFixedOnceStarted", "permissionRuleKey"]) {
      expect(name in conversationModule, name).toBe(false);
    }
  });
});

describe("an older panel's set-mode (R-556)", () => {
  it("is refused mode-fixed for a live, a stopped and a same-mode request, and nothing reaches the agent", async () => {
    h = await poolHarness();
    const id = await h.start("usher");
    await h.turn(id, "hello");
    const before = (await h.requests()).length;

    for (const mode of ["agent-review", "strict"] as const) {
      const live = await h.pool.setMode(id, mode);
      expect(live.ok).toBe(false);
      if (!live.ok) expect(live.error.code).toBe("mode-fixed");
    }
    expect((await h.requests()).length).toBe(before);
    expect(h.pool.state(id)).toBe("idle");

    await idleStop(h, id);
    const stopped = await h.pool.setMode(id, "agent-review");
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) expect(stopped.error.code).toBe("mode-fixed");
    expect(h.pool.state(id)).toBe("stopped");
    expect((await h.index.get(id))?.mode).toBe("strict");
  });

  it("an unknown conversation is not-found", async () => {
    h = await poolHarness();
    const unknown = await h.pool.setMode("no-such-conversation", "strict");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe("not-found");
  });
});
