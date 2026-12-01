import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationAgent, ConversationEntry } from "@hallpass/contracts";
import { memoryConversationIndex, pruneRetiredConversations } from "../src/broker/conversation-index.js";
import { fileConversationIndex } from "../src/broker/index-store.js";
import { deadPid, makeTempDir, poolHarness, removeDir } from "./conversation-harness.js";

/**
 * 044 T1237 (R-591, FR-641/642): at every broker start, before the first overview, the conversation
 * index loses every entry of a retired agent - Claude Code, Hermes, Codex, DeepSeek - and keeps Usher's.
 * The file is written only when something went: a second start writes nothing. The Usher conversation
 * that stays still continues.
 */

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await makeTempDir("hallpass-prune-");
  path = join(dir, "data", "conversations.json");
});

afterEach(async () => {
  await removeDir(dir);
});

function entry(agent: ConversationAgent, n: number): ConversationEntry {
  const at = new Date(Date.now() - n * 60_000).toISOString();
  return {
    conversationId: `conv-${agent}-${String(n).padStart(8, "0")}`,
    agent,
    agentSessionId: `session-${agent}-${n}`,
    title: `A ${agent} conversation`,
    folder: { kind: "scratch" },
    mode: "strict",
    createdAt: at,
    lastUsedAt: at,
    resumable: true,
  };
}

const onDisk = async () => JSON.parse(await readFile(path, "utf8")) as { version: number; entries: ConversationEntry[] };

describe("044 T1237: a broker start prunes retired agents' conversations", () => {
  it("keeps only usher entries, rewrites the file once, and a second start writes nothing", async () => {
    const usher = [entry("usher", 1), entry("usher", 2)];
    const retired = (["claude-code", "hermes", "codex", "deepseek"] as const).map((agent, at) => entry(agent, at + 3));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, entries: [...retired, ...usher] }));

    const first = fileConversationIndex({ path });
    expect(await pruneRetiredConversations(first)).toBe(4);
    expect((await onDisk()).entries.map((item) => item.conversationId).sort()).toEqual(usher.map((item) => item.conversationId).sort());
    const written = await stat(path, { bigint: true });

    const second = fileConversationIndex({ path });
    expect(await pruneRetiredConversations(second)).toBe(0);
    const again = await stat(path, { bigint: true });
    // Nothing was put in place: the same file, untouched.
    expect(again.ino).toBe(written.ino);
    expect(again.mtimeNs).toBe(written.mtimeNs);
  });

  it("the usher conversation that stays still continues", async () => {
    const index = fileConversationIndex({ path });
    const before = await poolHarness({ dir, index });
    const id = await before.start("usher");
    await before.turn(id, "hello");
    await before.cleanup();
    const kept = (await onDisk()).entries;
    await writeFile(path, JSON.stringify({ version: 1, entries: [...kept, entry("claude-code", 5), entry("hermes", 6)] }));

    expect(await pruneRetiredConversations(fileConversationIndex({ path }))).toBe(2);

    const after = await poolHarness({ dir, index: fileConversationIndex({ path }) });
    try {
      expect((await after.index.list()).map((item) => item.conversationId)).toEqual([id]);
      await after.turn(id, "again");
    } finally {
      await after.cleanup();
    }
  });

  // Review I3: another browser's 0.28.x broker may still run a Claude Code conversation - its entry
  // carries that broker's lease. The prune leaves it for a later start; a dead holder's, a missing
  // lease, or this broker's own lease does not hold it back.
  it("keeps a retired entry another live broker holds, and prunes it otherwise", async () => {
    const lease = (pid: number) => ({ browserRunId: "run-other", pid, at: new Date().toISOString() });
    const heldElsewhere = { ...entry("claude-code", 1), lease: lease(process.ppid) };
    const heldByDead = { ...entry("claude-code", 2), lease: lease(await deadPid()) };
    const free = entry("hermes", 3);
    const heldBySelf = { ...entry("claude-code", 4), lease: lease(process.pid) };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, entries: [heldElsewhere, heldByDead, free, heldBySelf] }));

    expect(await pruneRetiredConversations(fileConversationIndex({ path }))).toBe(3);
    expect((await onDisk()).entries.map((item) => item.conversationId)).toEqual([heldElsewhere.conversationId]);

    const index = memoryConversationIndex([heldElsewhere]);
    expect(await pruneRetiredConversations(index)).toBe(0);
    expect((await index.list()).map((item) => item.conversationId)).toEqual([heldElsewhere.conversationId]);
  });
});

/**
 * Review arch N1: the overview lists Usher's conversations alone, whatever the index holds - a prune
 * whose write failed, a 0.28.x broker of another browser writing to the shared file, a set-aside file
 * restored after start, or a retired entry the prune kept for its live holder (I3).
 */
describe("044 the listing never shows a retired agent's conversation", () => {
  it("views() omits a retired entry the index still holds", async () => {
    const index = memoryConversationIndex([entry("claude-code", 1), entry("usher", 2), entry("hermes", 3)]);
    const h = await poolHarness({ dir, index });
    try {
      expect((await h.pool.views()).map((view) => view.agent)).toEqual(["usher"]);
    } finally {
      await h.cleanup();
    }
  });
});
