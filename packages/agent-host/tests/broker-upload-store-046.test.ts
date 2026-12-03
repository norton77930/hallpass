import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationEntry } from "@hallpass/contracts";
import { memoryConversationIndex, memoryFolderList, type ConversationIndex } from "../src/broker/conversation-index.js";
import { ConversationPool } from "../src/broker/conversation.js";
import { conversationIndexPath, fileConversationIndex } from "../src/broker/index-store.js";
import { sweepUploadStores, type SweepOptions } from "../src/broker/upload-store-sweep.js";
import { uploadStorePath } from "../src/upload-store.js";
import { makeTempDir, removeDir } from "./conversation-harness.js";

/**
 * 046 T1309 (R-608, FR-671): a conversation's upload store lives as long as its index entry. `remove`
 * takes the store with it - after the staged attachments are dropped, before the index is written - and a
 * removal that fails is logged and does not fail `remove`. At broker start a sweep removes every
 * `uploads/<id>` whose id is not in the index (another broker's entries are in the shared index and
 * stay). A link or junction is removed as a link and never followed. Everything is read back from disk.
 */

let dir: string;
let dataDir: string;
/** A folder outside the data folder a link inside a store points at; it must keep its file. */
let outside: string;

beforeEach(async () => {
  dir = await makeTempDir("hallpass-upload-store-");
  dataDir = join(dir, "data");
  outside = join(dir, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "owner.txt"), "the owner's own file");
});

afterEach(async () => {
  await removeDir(dir);
});

function entry(conversationId: string, extra: Partial<ConversationEntry> = {}): ConversationEntry {
  const at = new Date().toISOString();
  return {
    conversationId,
    agent: "usher",
    agentSessionId: `session-${conversationId}`,
    title: "A conversation",
    folder: { kind: "scratch" },
    mode: "strict",
    createdAt: at,
    lastUsedAt: at,
    resumable: true,
    ...extra,
  };
}

/** A store holding one file, and a junction (a directory link elsewhere) to the outside folder. */
async function storeWithLink(conversationId: string): Promise<string> {
  const store = uploadStorePath(dataDir, conversationId);
  await mkdir(store, { recursive: true });
  await writeFile(join(store, "a.txt"), "kept");
  await symlink(outside, join(store, "link"), "junction");
  return store;
}

const exists = (path: string) => stat(path).then(
  () => true,
  () => false,
);

const outsideIntact = async () => {
  expect(await readdir(outside)).toEqual(["owner.txt"]);
  expect(await readFile(join(outside, "owner.txt"), "utf8")).toBe("the owner's own file");
};

function poolFor(index: ConversationIndex, extra: Partial<ConstructorParameters<typeof ConversationPool>[0]> = {}) {
  const logs: { code: string; detail?: string }[] = [];
  const pool = new ConversationPool({
    dataDir,
    browserRunId: "run-test",
    index,
    folders: memoryFolderList(),
    onEvent: () => undefined,
    resolveLaunch: async () => ({ ok: false, error: { code: "agent-missing", detail: "no agent in this test" } }),
    log: (code, detail) => logs.push(detail === undefined ? { code } : { code, detail }),
    ...extra,
  });
  return { pool, logs };
}

describe("046 T1309 remove takes the conversation's upload store with it (R-608)", () => {
  it("removes the store, its link as a link (the folder it led to keeps its file), and the entry", async () => {
    const index = memoryConversationIndex([entry("conv-a"), entry("conv-b")]);
    const storeA = await storeWithLink("conv-a");
    const storeB = await storeWithLink("conv-b");
    const { pool } = poolFor(index);

    expect(await pool.remove("conv-a")).toEqual({ ok: true });

    expect(await exists(storeA)).toBe(false);
    await outsideIntact();
    expect(await readFile(join(storeB, "a.txt"), "utf8")).toBe("kept");
    expect((await index.list()).map((item) => item.conversationId)).toEqual(["conv-b"]);
  });

  it("removes the store before the index is written", async () => {
    const inner = memoryConversationIndex([entry("conv-a")]);
    const store = await storeWithLink("conv-a");
    let storeAtWrite: boolean | undefined;
    const index: ConversationIndex = {
      ...inner,
      remove: async (conversationId) => {
        storeAtWrite = await exists(store);
        await inner.remove(conversationId);
      },
    };
    const { pool } = poolFor(index);
    expect(await pool.remove("conv-a")).toEqual({ ok: true });
    expect(storeAtWrite).toBe(false);
  });

  it("a removal that fails is logged and the conversation is removed all the same", async () => {
    const index = memoryConversationIndex([entry("conv-a")]);
    const store = await storeWithLink("conv-a");
    const { pool, logs } = poolFor(index, {
      removeUploadStore: async () => {
        throw Object.assign(new Error("in use"), { code: "EBUSY" });
      },
    });
    expect(await pool.remove("conv-a")).toEqual({ ok: true });
    expect(logs).toContainEqual({ code: "broker.upload-store.remove-failed", detail: "EBUSY" });
    expect(await index.list()).toEqual([]);
    expect(await exists(store)).toBe(true);
  });

  it("a conversation that never kept anything has no store, and is removed quietly", async () => {
    const index = memoryConversationIndex([entry("conv-a")]);
    const { pool, logs } = poolFor(index);
    expect(await pool.remove("conv-a")).toEqual({ ok: true });
    expect(logs.filter((line) => line.code.startsWith("broker.upload-store"))).toEqual([]);
  });
});

describe("046 review N2: the start sweep runs only on an index it can trust", () => {
  const indexPath = () => conversationIndexPath(dataDir);
  const fileIndex = () => fileConversationIndex({ path: indexPath() });

  it("removes nothing when the index file does not exist", async () => {
    const store = await storeWithLink("conv-a");
    expect(await sweepUploadStores(dataDir, fileIndex(), { indexPath: indexPath() })).toEqual({ removed: 0, failed: 0, skipped: "index-absent" });
    expect(await readFile(join(store, "a.txt"), "utf8")).toBe("kept");
  });

  it("removes nothing when only a set-aside list lies beside an absent index", async () => {
    const store = await storeWithLink("conv-a");
    await writeFile(`${indexPath()}.bad-2026-12-01T00-00-00-000Z`, "{ not json");
    expect(await sweepUploadStores(dataDir, fileIndex(), { indexPath: indexPath() })).toMatchObject({ removed: 0, skipped: "index-absent" });
    expect(await readFile(join(store, "a.txt"), "utf8")).toBe("kept");
  });

  it("removes nothing when its own listing finds the index unreadable and sets it aside", async () => {
    const store = await storeWithLink("conv-a");
    await writeFile(indexPath(), "{ not json");
    const index = fileIndex();
    expect(await sweepUploadStores(dataDir, index, { indexPath: indexPath() })).toEqual({ removed: 0, failed: 0, skipped: "index-unreadable" });
    expect(index.notice()).toBe("index-unreadable");
    expect(await readFile(join(store, "a.txt"), "utf8")).toBe("kept");
  });

  it("removes nothing when the index was already reported unreadable before the sweep", async () => {
    const store = await storeWithLink("conv-a");
    await writeFile(indexPath(), JSON.stringify({ version: 1, entries: [] }));
    const index = { ...memoryConversationIndex(), notice: () => "index-unreadable" as const };
    expect(await sweepUploadStores(dataDir, index, { indexPath: indexPath() })).toMatchObject({ removed: 0, skipped: "index-unreadable" });
    expect(await readFile(join(store, "a.txt"), "utf8")).toBe("kept");
  });

  it("on a readable index file removes the orphans and keeps the listed stores, as before", async () => {
    // Ids as the contract has them (16 to 64 letters, digits and hyphens): a file of shorter ones is set aside.
    const mine = await storeWithLink("conv-mine-0123456789");
    const gone = await storeWithLink("conv-gone-0123456789");
    const index = fileIndex();
    await index.put(entry("conv-mine-0123456789"));
    expect(await sweepUploadStores(dataDir, index, { indexPath: indexPath() })).toEqual({ removed: 1, failed: 0 });
    expect(index.notice()).toBeUndefined();
    expect(await exists(gone)).toBe(false);
    expect(await readFile(join(mine, "a.txt"), "utf8")).toBe("kept");
    await outsideIntact();
  });
});

/**
 * The sweep over an in-memory index, with an index file present and no notice raised - the index the
 * sweep trusts (046 review N2); what is in the file does not matter here, the memory index answers.
 */
async function sweepTrusted(index: ConversationIndex, options: Omit<SweepOptions, "indexPath"> = {}) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(conversationIndexPath(dataDir), JSON.stringify({ version: 1, entries: [] }));
  return sweepUploadStores(dataDir, { ...index, notice: () => undefined }, { indexPath: conversationIndexPath(dataDir), ...options });
}

describe("046 T1309 the broker-start sweep (R-608)", () => {
  it("removes every store whose id is not in the index and keeps the listed ones, another broker's included", async () => {
    const index = memoryConversationIndex([entry("conv-mine"), entry("conv-foreign", { lease: { browserRunId: "run-other", pid: 1, at: new Date().toISOString() } })]);
    const mine = await storeWithLink("conv-mine");
    const foreign = await storeWithLink("conv-foreign");
    const gone = await storeWithLink("conv-gone");
    const alsoGone = uploadStorePath(dataDir, "conv-gone-2");
    await mkdir(alsoGone, { recursive: true });

    expect(await sweepTrusted(index)).toEqual({ removed: 2, failed: 0 });

    expect(await exists(gone)).toBe(false);
    expect(await exists(alsoGone)).toBe(false);
    expect(await readFile(join(mine, "a.txt"), "utf8")).toBe("kept");
    expect(await readFile(join(foreign, "a.txt"), "utf8")).toBe("kept");
    await outsideIntact();
  });

  it("removes a store that is itself a junction as a link, never what it leads to", async () => {
    await mkdir(join(dataDir, "uploads"), { recursive: true });
    await symlink(outside, join(dataDir, "uploads", "conv-gone"), "junction");
    expect(await sweepTrusted(memoryConversationIndex())).toEqual({ removed: 1, failed: 0 });
    expect(await readdir(join(dataDir, "uploads"))).toEqual([]);
    await outsideIntact();
  });

  it("keeps a store whose conversation was listed by the time it came to remove it (another broker added it)", async () => {
    const index = memoryConversationIndex();
    const late = await storeWithLink("conv-late");
    const listing: ConversationIndex = {
      ...index,
      list: async () => {
        const listed = await index.list();
        await index.put(entry("conv-late"));
        return listed;
      },
    };
    expect(await sweepTrusted(listing)).toEqual({ removed: 0, failed: 0 });
    expect(await exists(late)).toBe(true);
  });

  it("logs a store it could not remove and goes on with the rest", async () => {
    await storeWithLink("conv-a");
    const b = await storeWithLink("conv-b");
    const logs: string[] = [];
    const swept = await sweepTrusted(memoryConversationIndex(), {
      log: (code, detail) => logs.push(`${code} ${detail ?? ""}`.trim()),
      remove: async (path) => {
        if (path === b) throw Object.assign(new Error("in use"), { code: "EBUSY" });
        const { rm } = await import("node:fs/promises");
        await rm(path, { recursive: true, force: true });
      },
    });
    expect(swept).toEqual({ removed: 1, failed: 1 });
    expect(logs).toEqual(["broker.upload-store.sweep-failed EBUSY"]);
    expect(await exists(b)).toBe(true);
    expect(await exists(uploadStorePath(dataDir, "conv-a"))).toBe(false);
  });

  it("finds nothing to do without an uploads folder, and leaves a stray file there alone", async () => {
    expect(await sweepTrusted(memoryConversationIndex())).toEqual({ removed: 0, failed: 0 });
    await mkdir(join(dataDir, "uploads"), { recursive: true });
    await writeFile(join(dataDir, "uploads", "stray.txt"), "x");
    expect(await sweepTrusted(memoryConversationIndex())).toEqual({ removed: 0, failed: 0 });
    expect(await readdir(join(dataDir, "uploads"))).toEqual(["stray.txt"]);
  });
});
