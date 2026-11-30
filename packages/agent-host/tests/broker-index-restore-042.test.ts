import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationEntry } from "@hallpass/contracts";

/**
 * Two readers racing to put a `.bad-*` back: when armed, the first restore rename waits until a second
 * reader has reached its own (so both found the file and parsed it), then runs; the second runs after
 * it and loses. Pass-through otherwise, and released after 2 s if no second reader comes.
 */
const race = vi.hoisted(() => {
  const state = {
    armed: false,
    arrivals: 0,
    second: () => {},
    secondArrived: Promise.resolve(),
    arrived: () => {},
    firstArrived: Promise.resolve(),
    first: Promise.resolve(),
  };
  return {
    state,
    arm() {
      state.armed = true;
      state.arrivals = 0;
      state.firstArrived = new Promise<void>((resolve) => {
        state.arrived = resolve;
      });
      state.secondArrived = new Promise<void>((resolve) => {
        state.second = resolve;
        setTimeout(resolve, 2_000);
      });
    },
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (!race.state.armed || !String(from).includes(".bad-")) return actual.rename(from, to);
      race.state.arrivals += 1;
      if (race.state.arrivals === 1) {
        race.state.arrived();
        await race.state.secondArrived;
        const done = actual.rename(from, to);
        race.state.first = done.then(
          () => undefined,
          () => undefined,
        );
        return done;
      }
      race.state.second();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await race.state.first;
      return actual.rename(from, to);
    },
  };
});
import { fileConversationIndex } from "../src/broker/index-store.js";
import { makeTempDir, removeDir } from "./conversation-harness.js";

/**
 * 042 T1149 (R-554 "Downgrade"): an older Hallpass that met an id it does not know set the whole index
 * aside as `conversations.json.bad-<time>`. When `conversations.json` is missing and the newest
 * `.bad-*` beside it parses now, the broker puts it back and logs `index.restored`; one that does not
 * parse is left alone, and an index that is there is never replaced.
 */

const NOW = Date.parse("2026-11-22T12:00:00.000Z");

let dir: string;
let data: string;
let path: string;
let logs: string[];

beforeEach(async () => {
  dir = await makeTempDir("hallpass-index-restore-");
  data = join(dir, "data");
  path = join(data, "conversations.json");
  logs = [];
  await mkdir(data, { recursive: true });
});

afterEach(async () => {
  race.state.armed = false;
  await removeDir(dir);
});

const entry = (n: number, agent: ConversationEntry["agent"] = "claude-code"): ConversationEntry => {
  const at = new Date(NOW - n * 60_000).toISOString();
  return {
    conversationId: `conv-${String(n).padStart(16, "0")}`,
    agent,
    agentSessionId: `session-${n}`,
    title: `Conversation ${n}`,
    folder: { kind: "scratch" },
    mode: "strict",
    createdAt: at,
    lastUsedAt: at,
    resumable: true,
  };
};
const file = (entries: ConversationEntry[]) => JSON.stringify({ version: 1, entries });
const index = () => fileConversationIndex({ path, now: () => NOW, log: (code, detail) => logs.push(detail === undefined ? code : `${code} ${detail}`) });
const ids = (entries: ConversationEntry[]) => entries.map((item) => item.conversationId);

describe("restoring a set-aside index (R-554)", () => {
  it("puts the newest parsable .bad-* back when the index is missing, and logs index.restored", async () => {
    await writeFile(join(data, "conversations.json.bad-2026-11-20T10-00-00-000Z"), file([entry(9)]));
    await writeFile(join(data, "conversations.json.bad-2026-11-21T10-00-00-000Z"), file([entry(1), entry(2, "codex")]));

    expect(ids(await index().list())).toEqual(ids([entry(1), entry(2)]));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: 1, entries: [entry(1), entry(2, "codex")] });
    expect(logs).toEqual(["index.restored conversations.json.bad-2026-11-21T10-00-00-000Z"]);
    const names = await readdir(data);
    expect(names).not.toContain("conversations.json.bad-2026-11-21T10-00-00-000Z");
    // The older one stays for the owner.
    expect(names).toContain("conversations.json.bad-2026-11-20T10-00-00-000Z");
  });

  it("leaves an unparsable newest one alone and starts empty", async () => {
    await writeFile(join(data, "conversations.json.bad-2026-11-20T10-00-00-000Z"), file([entry(9)]));
    await writeFile(join(data, "conversations.json.bad-2026-11-21T10-00-00-000Z"), "{ not json");

    expect(await index().list()).toEqual([]);
    expect(logs).toEqual([]);
    expect(await readdir(data)).toEqual(["conversations.json.bad-2026-11-20T10-00-00-000Z", "conversations.json.bad-2026-11-21T10-00-00-000Z"]);
  });

  it("never replaces an index that is there", async () => {
    await writeFile(path, file([entry(3)]));
    await writeFile(join(data, "conversations.json.bad-2026-11-21T10-00-00-000Z"), file([entry(1)]));

    expect(ids(await index().list())).toEqual(ids([entry(3)]));
    expect(logs).toEqual([]);
  });

  // 042 review: two readers meet the missing index together; the one whose rename loses reads what
  // the other put back instead of starting empty - and, in a change, writing over it.
  it("a reader that loses the restore reads the restored index, not an empty one", async () => {
    await writeFile(join(data, "conversations.json.bad-2026-11-21T10-00-00-000Z"), file([entry(1)]));
    race.arm();
    const [first, second] = await Promise.all([index().list(), index().list()]);
    expect(race.state.arrivals).toBe(2);
    expect(ids(first)).toEqual(ids([entry(1)]));
    expect(ids(second)).toEqual(ids([entry(1)]));
  });

  it("a change that overlaps the restore keeps the restored entries", async () => {
    await writeFile(join(data, "conversations.json.bad-2026-11-21T10-00-00-000Z"), file([entry(1)]));
    race.arm();
    // The list's reader wins the rename; the change's reader, started once it is held there, loses.
    const listed = index().list();
    await race.state.firstArrived;
    await Promise.all([listed, index().put(entry(5))]);
    expect(race.state.arrivals).toBe(2);
    expect(ids(JSON.parse(await readFile(path, "utf8")).entries)).toContain(entry(1).conversationId);
  });

  it("with nothing set aside, a missing index is simply empty", async () => {
    expect(await index().list()).toEqual([]);
    expect(logs).toEqual([]);
  });
});
