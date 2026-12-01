import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationAgent } from "@hallpass/contracts";
import { adapterDirectory, installPointerPath, installedAdapterDirectory, isRetired, packagePin } from "../src/broker/agents.js";
import {
  createListedTreesRemoval,
  installAgent,
  prepareAgentsAtStart,
  removeEarlierVersions,
  removeListedTrees,
  removeTreeOneAtATime,
  type AgentFolderCleanupOptions,
  type InstallPorts,
  type TreeFs,
} from "../src/broker/install.js";

/**
 * #96 (item 3): an install of an earlier pinned version - `<version>.installed.json` and the
 * `.install-*` tree it names, or a 0.15.0 `<version>` folder - is removed at a broker start once no
 * other Hallpass broker may be running an agent from it: no other broker's sidecar in `brokers\`
 * names a live process, and no conversation in `conversations.json` is leased by one. The pointer
 * goes first, so the tree is then an unnamed `.install-*` that the start lists and removes after the
 * first relay attach (item 10), or at a later start. An offered entry's current pin install is never
 * touched; a retired entry's every version goes (item 11); "earlier" is a lower major.minor.patch, or
 * the pin's own with a tag under an untagged pin (item 7). Item 8: what cannot be read or does not
 * parse as a lease or a version keeps the install.
 */

const AGENT = "usher" as const;
const PIN = packagePin(AGENT)!;
const CODEX = packagePin("codex")!;
/** Below every pin; one above all of them is a later Hallpass's, which an earlier one keeps. */
const EARLIER = "0.0.1";
const LATER = "999.0.0";
const SELF = 4_100_000;
const OTHER_BROKER = 4_100_001;
/** The broker that installed a tree; gone long since. */
const INSTALLER = 4_100_002;

let root: string;
let data: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hallpass-install-096-"));
  data = join(root, "data");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
const list = async (path: string) => (await readdir(path).catch(() => [] as string[])).sort();
const agentDir = (agent: ConversationAgent = AGENT) => join(data, "agents", agent);

/** A finished install of `version`: the tree with the package at that version, and the pointer naming it. */
async function install(version: string, suffix: string, agent: ConversationAgent = AGENT): Promise<{ tree: string; pointer: string }> {
  const pin = packagePin(agent)!;
  const tree = join(agentDir(agent), `.install-${INSTALLER}-${suffix}`);
  const dir = join(tree, "node_modules", ...pin.package.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: pin.package, version }));
  const pointer = join(agentDir(agent), `${version}.installed.json`);
  await writeFile(pointer, JSON.stringify({ folder: `.install-${INSTALLER}-${suffix}` }));
  return { tree, pointer };
}

/** A 0.15.0 install: the `npm ci` tree renamed whole to `agents\<agent>\<version>`. */
async function plainInstall(version: string, agent: ConversationAgent = AGENT): Promise<string> {
  const pin = packagePin(agent)!;
  const folder = join(agentDir(agent), version);
  const dir = join(folder, "node_modules", ...pin.package.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: pin.package, version }));
  return folder;
}

/** The package.json a 0.15.0 folder is taken for an install by. */
const plainPackageJson = (folder: string, agent: ConversationAgent = AGENT) =>
  join(folder, "node_modules", ...packagePin(agent)!.package.split("/"), "package.json");

/**
 * A broker start as `broker.ts` runs it: the start step before the relay dial, then - after the first
 * attach - the removal of the trees it listed (#96 item 10).
 */
async function startAndAttach(options: AgentFolderCleanupOptions) {
  const prepared = await prepareAgentsAtStart(data, options);
  return { ...prepared, removed: await removeListedTrees(data, prepared.pending, options) };
}

/** What a relay writes for the broker it spawned (019 R-312). */
async function brokerSidecar(pid: number): Promise<void> {
  await mkdir(join(data, "brokers"), { recursive: true });
  const record = { pid, browserRunId: "run-other", secretSha256: "a".repeat(64), startedAt: "2026-11-30T09:00:00.000Z" };
  await writeFile(join(data, "brokers", "chrome-other.json"), `${JSON.stringify(record)}\n`);
}

/** A conversation another broker's agent is running (R-319 lease). */
async function leasedConversation(pid: number): Promise<void> {
  await mkdir(data, { recursive: true });
  const entry = {
    conversationId: "c-0001",
    agent: AGENT,
    agentSessionId: "s-1",
    title: "Running elsewhere",
    folder: "C:\\work",
    mode: "ask",
    createdAt: "2026-11-30T09:00:00.000Z",
    lastUsedAt: "2026-11-30T09:00:00.000Z",
    resumable: true,
    lease: { browserRunId: "run-other", pid, at: "2026-11-30T09:00:00.000Z" },
  };
  await writeFile(join(data, "conversations.json"), JSON.stringify({ version: 1, entries: [entry] }));
}

const busy = (path: string) => Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${path}'`), { code: "EBUSY" });
const realRemove = (path: string) => rm(path, { recursive: true, force: true });

describe("#96: an earlier pinned version's install is removed at broker start once nothing can be using it", () => {
  it("removes an earlier version's pointer, the tree it names and a 0.15.0 folder of it; keeps the current pin's and a later version's", async () => {
    const earlier = await install(EARLIER, "old001");
    const earlierPlain = await plainInstall(EARLIER);
    const current = await install(PIN.version, "cur001");
    const later = await install(LATER, "new001");
    const currentPlain = await plainInstall(PIN.version);

    await startAndAttach({ isAlive: () => false, selfPid: SELF });

    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(false);
    expect(await exists(earlierPlain)).toBe(false);
    expect(await list(agentDir())).toEqual(
      [`.install-${INSTALLER}-cur001`, `${PIN.version}.installed.json`, `.install-${INSTALLER}-new001`, `${LATER}.installed.json`, PIN.version].sort(),
    );
    expect(await installedAdapterDirectory(data, AGENT, (path) => readFile(path, "utf8"))).toBe(current.tree);
    expect(await exists(later.tree)).toBe(true);
    expect(await exists(currentPlain)).toBe(true);
  });

  it.each([
    ["a live broker's sidecar", brokerSidecar],
    ["a conversation leased by a live broker", leasedConversation],
  ])("keeps an earlier version's install while %s says another broker may run it, and removes it at a later start once none is", async (_, otherBroker) => {
    const earlier = await install(EARLIER, "old002");
    const earlierPlain = await plainInstall(EARLIER);
    await install(PIN.version, "cur002");
    await otherBroker(OTHER_BROKER);

    await startAndAttach({ isAlive: (pid) => pid === OTHER_BROKER, selfPid: SELF });

    expect(await exists(earlier.pointer)).toBe(true);
    expect(await exists(earlier.tree)).toBe(true);
    expect(await exists(earlierPlain)).toBe(true);

    // That broker has ended (its browser was closed): the next start removes it.
    await startAndAttach({ isAlive: () => false, selfPid: SELF + 1 });

    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(false);
    expect(await exists(earlierPlain)).toBe(false);
  });

  it("removes nothing of an agent whose pointer it cannot read, and still cleans another agent", async () => {
    const earlier = await install(EARLIER, "old003");
    const current = await install(PIN.version, "cur003");
    // 044: Usher is the one offered agent, so "another agent" is a retired one, all of whose installs go.
    const otherEarlier = await install(EARLIER, "old004", "codex");
    const otherCurrent = await install(CODEX.version, "cur004", "codex");

    await startAndAttach({
      isAlive: () => false,
      selfPid: SELF,
      readText: async (path) => {
        if (path === current.pointer) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
        return readFile(path, "utf8");
      },
      readRetry: { attempts: 2, delayMs: 0 },
    });

    expect(await exists(earlier.pointer)).toBe(true);
    expect(await exists(earlier.tree)).toBe(true);
    expect(await exists(current.tree)).toBe(true);
    expect(await exists(otherEarlier.pointer)).toBe(false);
    expect(await exists(otherEarlier.tree)).toBe(false);
    expect(await exists(otherCurrent.pointer)).toBe(false);
    expect(await exists(otherCurrent.tree)).toBe(false);
  });

  it("a tree that cannot be removed now (held open) is removed at a later start; its pointer is gone at once", async () => {
    const earlier = await install(EARLIER, "old005");
    const current = await install(PIN.version, "cur005");

    await startAndAttach({
      isAlive: () => false,
      selfPid: SELF,
      removeTree: async (path) => {
        if (path === earlier.tree) throw busy(path);
        await realRemove(path);
      },
    });

    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(true);

    await startAndAttach({ isAlive: () => false, selfPid: SELF + 1 });

    expect(await exists(earlier.tree)).toBe(false);
    expect(await exists(current.tree)).toBe(true);
    expect(await exists(current.pointer)).toBe(true);
  });

  it("after a crash between the pointer's removal and the tree's, the next start removes the tree", async () => {
    const earlier = await install(EARLIER, "old006");
    const current = await install(PIN.version, "cur006");
    let crashed!: () => void;
    const crash = new Promise<"crashed">((resolveCrash) => (crashed = () => resolveCrash("crashed")));

    // The process dies as the tree's removal starts: nothing after it runs.
    const first = startAndAttach({
      isAlive: () => false,
      selfPid: SELF,
      removeTree: (path) => {
        if (path !== earlier.tree) return realRemove(path);
        crashed();
        return new Promise<void>(() => {});
      },
    });
    expect(await Promise.race([crash, first.then(() => "finished" as const)])).toBe("crashed");
    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(true);

    await startAndAttach({ isAlive: () => false, selfPid: SELF + 1 });

    expect(await exists(earlier.tree)).toBe(false);
    expect(await list(agentDir())).toEqual([`.install-${INSTALLER}-cur006`, `${PIN.version}.installed.json`].sort());
    expect(await exists(current.tree)).toBe(true);
  });

  describe("what is not known keeps the install, what is this broker's own does not", () => {
    const sidecarText = (text: string) => async () => {
      await mkdir(join(data, "brokers"), { recursive: true });
      await writeFile(join(data, "brokers", "chrome-damaged.json"), text);
    };
    const indexText = (text: string) => async () => {
      await mkdir(data, { recursive: true });
      await writeFile(join(data, "conversations.json"), text);
    };
    const index = (value: unknown) => indexText(JSON.stringify(value));
    const leaseEntry = (lease: unknown) => ({ conversationId: "c-0002", agent: AGENT, agentSessionId: "s-2", lease });

    it.each([
      ["a sidecar that is not JSON", sidecarText("{ not json")],
      ["a sidecar without a pid", sidecarText(JSON.stringify({ browserRunId: "run-other" }))],
      ["a sidecar whose pid is not an integer", sidecarText(JSON.stringify({ pid: "4100001" }))],
      ["a sidecar whose pid is 1.5", sidecarText(JSON.stringify({ pid: 1.5 }))],
      ["a conversations.json that is not JSON", indexText("{ not json")],
      ["a conversations.json whose entries is not an array", index({ version: 1, entries: {} })],
      ["a conversations.json that is null", indexText("null")],
      ["a lease without a pid", index({ version: 1, entries: [leaseEntry({ browserRunId: "run-other" })] })],
      ["a lease whose pid is not an integer", index({ version: 1, entries: [leaseEntry({ pid: "4100001" })] })],
      // #96 item 8: a lease that is there as null is not "no lease"; pid 0 names no process this can check.
      ["a lease that is null", index({ version: 1, entries: [leaseEntry(null)] })],
      ["a lease whose pid is 0", index({ version: 1, entries: [leaseEntry({ browserRunId: "run-other", pid: 0, at: "2026-11-30T09:00:00.000Z" })] })],
      // A sidecar that is there but cannot be read for a reason other than not-found (here EISDIR).
      [
        "a sidecar that is there but cannot be read",
        async () => {
          await mkdir(join(data, "brokers", "chrome-locked.json"), { recursive: true });
        },
      ],
    ])("removes nothing while %s", async (_, damage) => {
      const earlier = await install(EARLIER, "old010");
      const earlierPlain = await plainInstall(EARLIER);
      await install(PIN.version, "cur010");
      await damage();

      // Every pid reads as gone: only what cannot be read stands in the way.
      const removed = await removeEarlierVersions(data, { isAlive: () => false, selfPid: SELF });

      expect(removed).toEqual([]);
      expect(await exists(earlier.pointer)).toBe(true);
      expect(await exists(earlier.tree)).toBe(true);
      expect(await exists(earlierPlain)).toBe(true);
    });

    it.each([
      ["a sidecar", brokerSidecar],
      ["a conversation lease", leasedConversation],
    ])("does not count %s that names this broker's own pid", async (_, mark) => {
      const earlier = await install(EARLIER, "old011");
      const earlierPlain = await plainInstall(EARLIER);
      await install(PIN.version, "cur011");
      await mark(SELF);

      // The pid is alive (it is this process): only another broker's mark would block.
      await removeEarlierVersions(data, { isAlive: () => true, selfPid: SELF });

      expect(await exists(earlier.pointer)).toBe(false);
      expect(await exists(plainPackageJson(earlierPlain))).toBe(false);
    });
  });

  it("keeps what is not a version in the agent folder, and the tree the current pointer names", async () => {
    await install(EARLIER, "old012");
    const current = await install(PIN.version, "cur012");
    const dir = agentDir();
    await writeFile(join(dir, "install-state.json"), "{}");
    await writeFile(join(dir, "x.y.installed.json"), JSON.stringify({ folder: `.install-${INSTALLER}-cur012` }));
    await mkdir(join(dir, "notes"), { recursive: true });
    await mkdir(join(dir, "x.y"), { recursive: true });

    await removeEarlierVersions(data, { isAlive: () => false, selfPid: SELF });

    expect(await list(dir)).toEqual(
      [`.install-${INSTALLER}-cur012`, `.install-${INSTALLER}-old012`, `${PIN.version}.installed.json`, "install-state.json", "notes", "x.y", "x.y.installed.json"].sort(),
    );
    expect(await exists(current.tree)).toBe(true);
  });

  it("a 0.15.0 folder whose removal failed has lost its package.json at once and is removed at a later start", async () => {
    const earlierPlain = await plainInstall(EARLIER);
    await install(PIN.version, "cur013");

    const first = await startAndAttach({
      isAlive: () => false,
      selfPid: SELF,
      removeTree: async (path) => {
        throw busy(path);
      },
    });

    expect(first.earlier).toEqual([earlierPlain]);
    expect(first.removed).toEqual([]);
    expect(await exists(earlierPlain)).toBe(true);
    expect(await exists(plainPackageJson(earlierPlain))).toBe(false);

    const later = await startAndAttach({ isAlive: () => false, selfPid: SELF + 1 });

    expect(later.removed).toEqual([earlierPlain]);
    expect(await exists(earlierPlain)).toBe(false);
  });

  describe("only an install of an earlier version than the pin is let go: a lower major.minor.patch, or the pin's own with a tag when the pin has none", () => {
    it.each([
      ["0.2.1-rc.2", "0.2.1-rc.10", false],
      ["0.2.1-rc.2", "0.2.1-RC.2", false],
      ["0.2.1-rc.2", "0.2.1-rc.1", false],
      ["0.2.1-rc.2", "0.2.1", false],
      ["0.2.1-rc.2", "0.2.0", true],
      // #96 item 8: a higher core with a tag is a later Hallpass's, whatever the tag says.
      ["0.2.1-rc.2", "0.2.2-alpha", false],
      // #96 item 7: an untagged pin is later than every tagged version of its own core.
      ["1.13.1", "1.13.1-beta.1", true],
      ["1.13.1", "1.13.1-BETA.1", true],
      ["1.12.9", "1.12.9-rc.1", true],
      ["1.13.1", "1.13.1", false],
      ["1.13.1", "1.14.0-rc.1", false],
      ["1.13.1", "1.12.9", true],
      ["1.13.1", "0.99.99", true],
    ])("pin %s: the install of %s is removed: %s", async (pinVersion, candidate, isRemoved) => {
      const earlier = await install(candidate, "old014");

      await removeEarlierVersions(data, {
        isAlive: () => false,
        selfPid: SELF,
        pinOf: (agent) => (agent === AGENT ? { package: PIN.package, version: pinVersion } : undefined),
      });

      expect(await exists(earlier.pointer)).toBe(!isRemoved);
    });

    it("an untagged pin's own core with a tag is removed as a 0.15.0 folder too", async () => {
      const tagged = await plainInstall("1.13.1-rc.1");
      const same = await plainInstall("1.13.1");

      const removed = await removeEarlierVersions(data, {
        isAlive: () => false,
        selfPid: SELF,
        pinOf: (agent) => (agent === AGENT ? { package: PIN.package, version: "1.13.1" } : undefined),
      });

      expect(removed).toEqual([tagged]);
      expect(await exists(same)).toBe(true);
    });

    // #96 item 8: names the version pattern refuses, each below its pin if it were read loosely; and a
    // leading zero, which reads as the pin's own number (kept), not as text below it.
    it.each([
      ["0.0.1+build", "1.13.1"],
      ["1.2", "1.13.1"],
      ["0.0.1.bak", "1.13.1"],
      ["0.013.1", "0.13.1"],
    ])("keeps a pointer and a folder named %s under pin %s", async (name, pinVersion) => {
      const pointer = await install(name, "odd015");
      const folder = await plainInstall(name);

      const removed = await removeEarlierVersions(data, {
        isAlive: () => false,
        selfPid: SELF,
        pinOf: (agent) => (agent === AGENT ? { package: PIN.package, version: pinVersion } : undefined),
      });

      expect(removed).toEqual([]);
      expect(await exists(pointer.pointer)).toBe(true);
      expect(await exists(folder)).toBe(true);
    });

    it("judges a 0.15.0 folder against the pin it is given, not the shipped one", async () => {
      // Above the shipped pin, below the test pin: only the test pin makes it earlier.
      const earlierPlain = await plainInstall("999.0.0");
      const pinPlain = await plainInstall("1000.0.0");

      const removed = await removeEarlierVersions(data, {
        isAlive: () => false,
        selfPid: SELF,
        pinOf: (agent) => (agent === AGENT ? { package: PIN.package, version: "1000.0.0" } : undefined),
      });

      expect(removed).toEqual([earlierPlain]);
      expect(await exists(plainPackageJson(earlierPlain))).toBe(false);
      expect(await exists(plainPackageJson(pinPlain))).toBe(true);
    });
  });
});

/** An unnamed tree some broker's install left (or is writing, while its pid lives). */
async function leftover(name: string, agent: ConversationAgent = AGENT): Promise<string> {
  const tree = join(agentDir(agent), name);
  await mkdir(join(tree, "node_modules"), { recursive: true });
  return tree;
}

const WITHIN_MS = 2_000;
/** Whether `work` settles within `WITHIN_MS`. */
const settles = (work: Promise<unknown>) =>
  Promise.race([
    work.then(() => "settled" as const),
    new Promise<"still running">((done) => setTimeout(() => done("still running"), WITHIN_MS)),
  ]);

describe("#96 item 11: a retired entry's install of every version is let go under the same no-other-broker rule", () => {
  it.each(["codex", "deepseek"] as const)(
    "%s: every version's pointer (its pin's own too) and a 0.15.0 folder's package.json go before the dial; the trees are listed; an offered entry's install stays",
    async (agent) => {
      expect(isRetired(agent)).toBe(true);
      expect(isRetired(AGENT)).toBe(false);
      const pin = packagePin(agent)!;
      const earlier = await install(EARLIER, "rold20", agent);
      const current = await install(pin.version, "rcur20", agent);
      const later = await install(LATER, "rnew20", agent);
      const plain = await plainInstall(pin.version, agent);
      const offered = await install(PIN.version, "cur020");

      const prepared = await prepareAgentsAtStart(data, { isAlive: () => false, selfPid: SELF });

      for (const pointer of [earlier.pointer, current.pointer, later.pointer]) expect(await exists(pointer)).toBe(false);
      expect(await exists(plainPackageJson(plain, agent))).toBe(false);
      expect([...prepared.retired].sort()).toEqual([earlier.pointer, current.pointer, later.pointer, plain].sort());
      // No tree goes before the dial.
      for (const tree of [earlier.tree, current.tree, later.tree, plain]) expect(await exists(tree)).toBe(true);
      expect([...prepared.pending].sort()).toEqual([earlier.tree, current.tree, later.tree, plain].sort());
      expect(await exists(offered.pointer)).toBe(true);
      expect(await installedAdapterDirectory(data, AGENT, (path) => readFile(path, "utf8"))).toBe(offered.tree);

      expect([...(await removeListedTrees(data, prepared.pending, { isAlive: () => false, selfPid: SELF }))].sort()).toEqual(
        [earlier.tree, current.tree, later.tree, plain].sort(),
      );
      expect(await list(agentDir(agent))).toEqual([]);
      expect(await exists(offered.tree)).toBe(true);
    },
  );

  it.each([
    ["a live broker's sidecar", brokerSidecar],
    ["a conversation leased by a live broker", leasedConversation],
  ])("keeps everything of a retired entry while %s says another broker may run", async (_, otherBroker) => {
    const pin = packagePin("codex")!;
    const earlier = await install(EARLIER, "rold21", "codex");
    const current = await install(pin.version, "rcur21", "codex");
    const plain = await plainInstall(pin.version, "codex");
    await otherBroker(OTHER_BROKER);

    const prepared = await prepareAgentsAtStart(data, { isAlive: (pid) => pid === OTHER_BROKER, selfPid: SELF });

    expect(prepared.retired).toEqual([]);
    expect(prepared.pending).toEqual([]);
    for (const path of [earlier.pointer, current.pointer, earlier.tree, current.tree, plainPackageJson(plain, "codex")]) expect(await exists(path)).toBe(true);
  });

  it("keeps everything of a retired entry one of whose pointers cannot be read, and still lets another retired entry go", async () => {
    const codex = await install(packagePin("codex")!.version, "rcur22", "codex");
    const codexEarlier = await install(EARLIER, "rold22", "codex");
    const deepseek = await install(packagePin("deepseek")!.version, "rcur23", "deepseek");

    const prepared = await prepareAgentsAtStart(data, {
      isAlive: () => false,
      selfPid: SELF,
      readText: async (path) => {
        if (path === codex.pointer) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
        return readFile(path, "utf8");
      },
      readRetry: { attempts: 2, delayMs: 0 },
    });

    expect(prepared.retired).toEqual([deepseek.pointer]);
    expect(prepared.pending).toEqual([deepseek.tree]);
    for (const path of [codex.pointer, codex.tree, codexEarlier.pointer, codexEarlier.tree]) expect(await exists(path)).toBe(true);
  });
});

describe("#96 item 10: the start step removes no tree; it lists them, and the trees go after the first relay attach", () => {
  const DEAD = 4_100_003;

  it("with a tree removal that never finishes the start step still completes, without calling it, and lists the trees to remove", async () => {
    const dead = await leftover(`.install-${DEAD}-left30`);
    const staging = await leftover(`.staging-${DEAD}-stg030`);
    // This broker's own pid on a leftover is an earlier process's: nothing of this one's exists yet.
    const own = await leftover(`.install-${SELF}-own030`);
    const otherLive = await leftover(`.install-${OTHER_BROKER}-live30`);
    const earlier = await install(EARLIER, "old030");
    const earlierPlain = await plainInstall(EARLIER);
    const current = await install(PIN.version, "cur030");
    const retired = await install(packagePin("codex")!.version, "rcur30", "codex");
    const calls: string[] = [];

    const work = prepareAgentsAtStart(data, {
      isAlive: (pid) => pid === OTHER_BROKER,
      selfPid: SELF,
      removeTree: (path) => {
        calls.push(path);
        return new Promise<void>(() => {});
      },
    });

    expect(await settles(work)).toBe("settled");
    const prepared = await work;
    expect(calls).toEqual([]);
    expect([...prepared.pending].sort()).toEqual([dead, staging, own, earlier.tree, earlierPlain, retired.tree].sort());
    for (const tree of [dead, staging, own, otherLive, earlier.tree, earlierPlain, current.tree, retired.tree]) expect(await exists(tree)).toBe(true);
    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(plainPackageJson(earlierPlain))).toBe(false);
    expect(await exists(current.pointer)).toBe(true);
  });

  describe("removeListedTrees", () => {
    const gone = { isAlive: () => false, selfPid: SELF } satisfies AgentFolderCleanupOptions;

    it("removes the listed trees one at a time and returns them", async () => {
      const trees = [await leftover(`.install-${DEAD}-a00031`), await leftover(`.install-${DEAD}-b00031`), await leftover(`.staging-${DEAD}-c00031`)];
      const { pending } = await prepareAgentsAtStart(data, gone);
      let running = 0;
      let most = 0;

      const removed = await removeListedTrees(data, pending, {
        ...gone,
        removeTree: async (path) => {
          most = Math.max(most, ++running);
          await new Promise((done) => setTimeout(done, 10));
          await realRemove(path);
          running--;
        },
      });

      expect([...removed].sort()).toEqual([...trees].sort());
      expect(most).toBe(1);
      for (const tree of trees) expect(await exists(tree)).toBe(false);
    });

    it("re-reads the pointers before each tree and skips one a pointer names again", async () => {
      const named = await leftover(`.install-${DEAD}-nam032`);
      const other = await leftover(`.install-${DEAD}-oth032`);
      const { pending } = await prepareAgentsAtStart(data, gone);
      expect([...pending].sort()).toEqual([named, other].sort());
      // An install that finished in another broker named the tree after the list was made.
      await writeFile(join(agentDir(), `${LATER}.installed.json`), JSON.stringify({ folder: `.install-${DEAD}-nam032` }));

      const removed = await removeListedTrees(data, pending, gone);

      expect(removed).toEqual([other]);
      expect(await exists(named)).toBe(true);
    });

    it("skips a tree whose owner pid is alive now (another broker), not one of this broker's own pid", async () => {
      const reused = await leftover(`.install-${OTHER_BROKER}-reu033`);
      const own = await leftover(`.install-${SELF}-own033`);
      const { pending } = await prepareAgentsAtStart(data, gone);
      expect([...pending].sort()).toEqual([reused, own].sort());

      const removed = await removeListedTrees(data, pending, { isAlive: (pid) => pid === OTHER_BROKER || pid === SELF, selfPid: SELF });

      expect(removed).toEqual([own]);
      expect(await exists(reused)).toBe(true);
    });

    it("never touches a tree created after the list, this broker's own new install included", async () => {
      const listedTree = await leftover(`.install-${DEAD}-old034`);
      const { pending } = await prepareAgentsAtStart(data, gone);
      const mine = await leftover(`.install-${SELF}-new034`);
      const late = await leftover(`.install-${DEAD}-lat034`);
      const touched: string[] = [];

      const removed = await removeListedTrees(data, pending, {
        ...gone,
        removeTree: async (path) => {
          touched.push(path);
          await realRemove(path);
        },
      });

      expect(removed).toEqual([listedTree]);
      expect(touched).toEqual([listedTree]);
      expect(await exists(mine)).toBe(true);
      expect(await exists(late)).toBe(true);
    });

    it.each([
      ["a live broker's sidecar", brokerSidecar],
      ["a conversation leased by a live broker", leasedConversation],
    ])("asks again right before a listed 0.15.0 <version> folder goes: kept while %s appeared after the list, removed once none may run", async (_, otherBroker) => {
      const earlierPlain = await plainInstall(EARLIER);
      const dead = await leftover(`.install-${DEAD}-dea036`);
      await install(PIN.version, "cur036");
      const { pending } = await prepareAgentsAtStart(data, gone);
      expect([...pending].sort()).toEqual([earlierPlain, dead].sort());
      // Another browser's broker started between the list and the removal (minutes later, after the attach).
      await otherBroker(OTHER_BROKER);

      const removed = await removeListedTrees(data, pending, { isAlive: (pid) => pid === OTHER_BROKER, selfPid: SELF });

      // The pid and pointer re-checks of an `.install-*` tree are unchanged: a dead broker's unnamed tree goes.
      expect(removed).toEqual([dead]);
      expect(await exists(earlierPlain)).toBe(true);

      // That broker has ended: a later removal of the list takes the folder.
      expect(await removeListedTrees(data, [earlierPlain], gone)).toEqual([earlierPlain]);
      expect(await exists(earlierPlain)).toBe(false);
    });

    it("skips a removal that throws and goes on with the rest; the next start lists it again", async () => {
      const held = await leftover(`.install-${DEAD}-hel035`);
      const free = await leftover(`.install-${DEAD}-fre035`);
      const { pending } = await prepareAgentsAtStart(data, gone);
      expect([...pending].sort()).toEqual([held, free].sort());

      const removed = await removeListedTrees(data, [held, free], {
        ...gone,
        removeTree: async (path) => {
          if (path === held) throw busy(path);
          await realRemove(path);
        },
      });

      expect(removed).toEqual([free]);
      expect(await exists(held)).toBe(true);
      expect((await prepareAgentsAtStart(data, { ...gone, selfPid: SELF + 1 })).pending).toEqual([held]);
    });
  });
});

describe("#96 item 10: a listed tree is removed one file-system operation at a time", () => {
  /** The real calls, each counted while in flight; `most` is the largest number at once. */
  function countedFs(before?: (op: string, path: string) => Promise<void>): { fs: TreeFs; most: () => number; calls: () => number } {
    let running = 0;
    let most = 0;
    let calls = 0;
    const counted =
      <A extends unknown[], R>(op: string, call: (path: string, ...rest: A) => Promise<R>) =>
      async (path: string, ...rest: A): Promise<R> => {
        calls++;
        most = Math.max(most, ++running);
        try {
          await before?.(op, path);
          // A turn of the event loop inside each call: an overlapping caller would be seen here.
          await new Promise((done) => setImmediate(done));
          return await call(path, ...rest);
        } finally {
          running--;
        }
      };
    return {
      fs: {
        lstat: counted("lstat", (path) => lstat(path)),
        readdir: counted("readdir", (path) => readdir(path, { withFileTypes: true })),
        unlink: counted("unlink", (path) => unlink(path)),
        rmdir: counted("rmdir", (path) => rmdir(path)),
        chmod: counted("chmod", (path: string, mode: number) => chmod(path, mode)),
      },
      most: () => most,
      calls: () => calls,
    };
  }

  async function nestedTree(): Promise<string> {
    const tree = join(agentDir(), `.install-${INSTALLER}-walk40`);
    for (let pkg = 0; pkg < 4; pkg++) {
      const dir = join(tree, "node_modules", `pkg${pkg}`, "lib", "deep");
      await mkdir(dir, { recursive: true });
      for (let file = 0; file < 5; file++) await writeFile(join(dir, `f${file}.js`), "x");
      await writeFile(join(tree, "node_modules", `pkg${pkg}`, "package.json"), "{}");
    }
    // A read-only file (npm can leave one): removing it needs its mode changed first on Windows.
    const readOnly = join(tree, "node_modules", "pkg0", "readonly.txt");
    await writeFile(readOnly, "r");
    await chmod(readOnly, 0o444);
    return tree;
  }

  it("removes a nested tree, a read-only file included, with never two operations in flight", async () => {
    const tree = await nestedTree();
    const { fs, most, calls } = countedFs();

    await removeTreeOneAtATime(tree, fs);

    expect(await exists(tree)).toBe(false);
    expect(calls()).toBeGreaterThan(20);
    expect(most()).toBe(1);
  });

  it("an entry that vanished meanwhile (another broker removing the same tree) counts as done", async () => {
    const tree = await nestedTree();
    const gone = join(tree, "node_modules", "pkg1", "lib", "deep", "f2.js");
    const goneDir = join(tree, "node_modules", "pkg2");
    const { fs } = countedFs(async (op, path) => {
      if (op === "unlink" && path === gone) await rm(gone, { force: true });
      if (op === "readdir" && path === goneDir) await rm(goneDir, { recursive: true, force: true });
    });

    await removeTreeOneAtATime(tree, fs);
    await removeTreeOneAtATime(join(root, "never-there"), fs);

    expect(await exists(tree)).toBe(false);
  });

  it("removes a listed file (a pointer temporary) as well as a folder", async () => {
    await mkdir(agentDir(), { recursive: true });
    const temp = join(agentDir(), `.install-${INSTALLER}-walk41.pointer`);
    await writeFile(temp, "{}");

    await removeTreeOneAtATime(temp, countedFs().fs);

    expect(await exists(temp)).toBe(false);
  });

  it.runIf(process.platform === "win32")("removes a junction inside the tree as a link, never what it points at", async () => {
    const tree = await nestedTree();
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(tree, "node_modules", "linked"), "junction");

    await removeTreeOneAtATime(tree, countedFs().fs);

    expect(await exists(tree)).toBe(false);
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it("is what removeListedTrees uses unless told otherwise: a listed tree with a read-only file and a junction goes, the junction's target stays", async () => {
    const tree = await nestedTree();
    const outside = join(root, "outside2");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(tree, "node_modules", "linked"), process.platform === "win32" ? "junction" : "dir");

    expect(await removeListedTrees(data, [tree], { isAlive: () => false, selfPid: SELF })).toEqual([tree]);

    expect(await exists(tree)).toBe(false);
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });
});

describe("#96: the walk's refusals are tried again after the delay; a link entry's mode is never changed", () => {
  type Kind = "dir" | "file" | "link";
  const RETRY = { attempts: 3, delayMs: 50 };

  /**
   * A tree that exists only here (`entries` relative to `top`), and the error codes some calls answer
   * with first (`"<op>:<relative path>"`, the top folder being ""). Every call is recorded the same way.
   */
  function scriptedFs(entries: Record<string, Kind>, refusals: Record<string, string[]> = {}) {
    const top = join(root, "scripted");
    const kinds = new Map<string, Kind>([[top, "dir"]]);
    for (const [relative, kind] of Object.entries(entries)) kinds.set(join(top, relative), kind);
    const relativeOf = (path: string) => (path === top ? "" : path.slice(top.length + 1).replaceAll("\\", "/"));
    const calls: string[] = [];
    const queues = new Map(Object.entries(refusals).map(([key, codes]) => [key, [...codes]]));
    const enter = (op: string, path: string) => {
      const key = `${op}:${relativeOf(path)}`;
      calls.push(key);
      const code = queues.get(key)?.shift();
      // A scripted ENOENT is an entry that vanished meanwhile (another broker removing the same tree).
      if (code === "ENOENT") for (const known of [...kinds.keys()]) if (known === path || known.startsWith(`${path}${sep}`)) kinds.delete(known);
      if (code !== undefined) throw Object.assign(new Error(`${code}: ${op} '${path}'`), { code });
      if (op !== "chmod" && !kinds.has(path)) throw Object.assign(new Error(`ENOENT: ${op} '${path}'`), { code: "ENOENT" });
    };
    const children = (path: string) => [...kinds.keys()].filter((child) => child !== path && join(child, "..") === path);
    const fs: TreeFs = {
      lstat: async (path) => {
        enter("lstat", path);
        const kind = kinds.get(path)!;
        return { isDirectory: () => kind === "dir", isFile: () => kind === "file" };
      },
      readdir: async (path) => {
        enter("readdir", path);
        return children(path).map((child) => {
          const kind = kinds.get(child)!;
          return { name: child.slice(path.length + 1), isDirectory: () => kind === "dir", isFile: () => kind === "file" };
        });
      },
      unlink: async (path) => {
        enter("unlink", path);
        kinds.delete(path);
      },
      rmdir: async (path) => {
        enter("rmdir", path);
        if (children(path).length > 0) throw Object.assign(new Error(`ENOTEMPTY: rmdir '${path}'`), { code: "ENOTEMPTY" });
        kinds.delete(path);
      },
      chmod: async (path) => {
        enter("chmod", path);
      },
    };
    return { top, fs, calls, times: (key: string) => calls.filter((call) => call === key).length, left: () => kinds.size };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lets the walk run up to its next wait without moving the clock. */
  const runUntilWaiting = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    ["EBUSY on a file's unlink (held open)", "unlink:pkg/a.js", "EBUSY"],
    ["ENOTEMPTY on a folder's rmdir (not empty yet)", "rmdir:pkg", "ENOTEMPTY"],
  ])("%s is tried again only after the delay, then the tree goes", async (_, key, code) => {
    const scripted = scriptedFs({ pkg: "dir", "pkg/a.js": "file" }, { [key]: [code] });

    const walk = removeTreeOneAtATime(scripted.top, scripted.fs, RETRY);
    await runUntilWaiting();
    expect(scripted.times(key)).toBe(1);
    await vi.advanceTimersByTimeAsync(RETRY.delayMs - 1);
    expect(scripted.times(key)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await walk;

    expect(scripted.times(key)).toBe(2);
    expect(scripted.left()).toBe(0);
  });

  it.each(["EPERM", "EACCES"])("%s on a regular file (read-only): its mode is changed, and it is tried again after the delay", async (code) => {
    const scripted = scriptedFs({ "a.js": "file" }, { "unlink:a.js": [code] });

    const walk = removeTreeOneAtATime(scripted.top, scripted.fs, RETRY);
    await runUntilWaiting();
    expect(scripted.calls).toContain("chmod:a.js");
    // A file held open answers EPERM too: the mode change does not replace the wait.
    expect(scripted.times("unlink:a.js")).toBe(1);
    await vi.advanceTimersByTimeAsync(RETRY.delayMs);
    await walk;

    expect(scripted.times("unlink:a.js")).toBe(2);
    expect(scripted.left()).toBe(0);
  });

  it.each(["EPERM", "EACCES"])("%s on a link entry (symbolic link or junction): no mode change - it would follow the link out of the tree", async (code) => {
    const scripted = scriptedFs({ linked: "link" }, { "unlink:linked": [code] });

    const walk = removeTreeOneAtATime(scripted.top, scripted.fs, RETRY);
    await runUntilWaiting();
    expect(scripted.times("unlink:linked")).toBe(1);
    await vi.advanceTimersByTimeAsync(RETRY.delayMs);
    await walk;

    expect(scripted.calls.filter((call) => call.startsWith("chmod:"))).toEqual([]);
    expect(scripted.times("unlink:linked")).toBe(2);
    expect(scripted.left()).toBe(0);
  });

  it("a link given as the path itself is unlinked without a mode change too", async () => {
    const scripted = scriptedFs({});
    const link = join(scripted.top, "..", "scripted-link");
    const fs: TreeFs = {
      ...scripted.fs,
      lstat: async () => ({ isDirectory: () => false, isFile: () => false }),
      unlink: async (path) => {
        scripted.calls.push(`unlink:${path === link ? "(link)" : path}`);
        if (scripted.times("unlink:(link)") === 1) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      },
    };

    const walk = removeTreeOneAtATime(link, fs, RETRY);
    await vi.advanceTimersByTimeAsync(RETRY.delayMs);
    await walk;

    expect(scripted.calls.filter((call) => call.startsWith("chmod:"))).toEqual([]);
    expect(scripted.times("unlink:(link)")).toBe(2);
  });

  it("throws once the attempts are used up; a code that is not a refusal throws at once", async () => {
    const held = scriptedFs({ "a.js": "file" }, { "unlink:a.js": ["EBUSY", "EBUSY", "EBUSY"] });
    const outcome = removeTreeOneAtATime(held.top, held.fs, RETRY).then(
      () => "removed",
      (error: { code?: string }) => error.code,
    );
    await vi.advanceTimersByTimeAsync(RETRY.delayMs * RETRY.attempts);
    expect(await outcome).toBe("EBUSY");
    expect(held.times("unlink:a.js")).toBe(RETRY.attempts);

    const odd = scriptedFs({ "a.js": "file" }, { "unlink:a.js": ["EINVAL"] });
    await expect(removeTreeOneAtATime(odd.top, odd.fs, RETRY)).rejects.toMatchObject({ code: "EINVAL" });
    expect(odd.times("unlink:a.js")).toBe(1);
  });

  it("ENOENT counts as done, without a wait: a file, a folder's listing and the path itself", async () => {
    const scripted = scriptedFs({ "a.js": "file", pkg: "dir", "pkg/b.js": "file" }, { "unlink:a.js": ["ENOENT"], "readdir:pkg": ["ENOENT"] });

    // No clock moves: a wait anywhere would leave the walk unfinished.
    await removeTreeOneAtATime(scripted.top, scripted.fs, RETRY);
    await removeTreeOneAtATime(join(root, "never-there"), scripted.fs, RETRY);

    expect(scripted.times("unlink:a.js")).toBe(1);
    expect(scripted.times("readdir:pkg")).toBe(1);
    expect(scripted.left()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("#96 item 10: the broker's removal of the listed trees after the first relay attach (broker.ts onAttached)", () => {
  /** Lets every queued promise callback run. */
  const drain = () => new Promise((done) => setImmediate(done));

  it("starts once across several attaches, and an attach returns before the removal settles", async () => {
    const given: (readonly string[])[] = [];
    const logs: string[] = [];
    const onAttached = createListedTreesRemoval(
      ["a", "b"],
      (listed) => {
        given.push(listed);
        return new Promise<string[]>(() => {});
      },
      (code, detail) => logs.push(`${code} ${detail ?? ""}`),
    );

    // Each returns at once though the removal never finishes; a relay restart attaches again.
    expect(onAttached()).toBeUndefined();
    await drain();
    onAttached();
    onAttached();
    await drain();

    expect(given).toEqual([["a", "b"]]);
    expect(logs).toEqual([]);
  });

  it.each([
    [["a", "b"], ["broker.staging-cleaned 2"]],
    [[], []],
  ])("logs broker.staging-cleaned <n> only when it removed some (%j)", async (removed, expected) => {
    const logs: string[] = [];
    const onAttached = createListedTreesRemoval(
      ["a", "b"],
      async () => removed,
      (code, detail) => logs.push(`${code} ${detail ?? ""}`),
    );

    onAttached();
    await drain();

    expect(logs).toEqual(expected);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("EBUSY"))],
    [
      "throws as it is called",
      () => {
        throw new Error("EBUSY");
      },
    ],
  ])("a removal that %s is swallowed: no log, and the attach goes on", async (_, remove) => {
    const logs: string[] = [];
    const onAttached = createListedTreesRemoval(["a"], remove, (code) => logs.push(code));

    expect(() => onAttached()).not.toThrow();
    await drain();

    expect(logs).toEqual([]);
  });
});

describe("#96: installAgent removes its own failed or losing tree, and a 0.15.0 folder that is not an install, with the one-at-a-time walk", () => {
  const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), "..", "agents");
  type Run = InstallPorts["run"];
  const npmExits =
    (code: number, before?: (cwd: string) => Promise<void>): Run =>
    async (_file, _args, options) => {
      await before?.(options?.cwd ?? "");
      return { code, stdout: "", stderr: code === 0 ? "" : "npm error code E500", timedOut: false };
    };
  /** What a finished `npm ci` leaves: the pinned package at the pinned version. */
  const writePinned = async (tree: string) => {
    const dir = join(tree, "node_modules", ...PIN.package.split("/"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: PIN.package, version: PIN.version }));
  };
  const portsWith = (run: Run, extra: Partial<InstallPorts> = {}): InstallPorts => ({
    dataDir: data,
    manifestsDir: SHIPPED,
    nodePath: join(root, "no-node", "node.exe"),
    randomSuffix: () => "own050",
    run,
    ...extra,
  });
  const ownTree = (suffix = "own050") => join(agentDir(), `.install-${process.pid}-${suffix}`);
  /** A removal that never finishes (DeepSeek's 63 600 files), each path it was given recorded. */
  const endless = () => {
    const given: string[] = [];
    return {
      given,
      removeTree: (path: string) => {
        given.push(path);
        return new Promise<void>(() => {});
      },
    };
  };

  it("a failed install answers without waiting for its tree's removal, which it started", async () => {
    const removal = endless();

    const work = installAgent(AGENT, portsWith(npmExits(1), { removeTree: removal.removeTree, removalWaitMs: 10 }));

    expect(await settles(work)).toBe("settled");
    expect(await work).toMatchObject({ ok: false, error: { code: "install-failed" } });
    expect(removal.given).toEqual([ownTree()]);
  });

  it("a losing install (another broker's was in place first) gives its own tree to the removal, not the winner's", async () => {
    const winner = await install(PIN.version, "win051");
    // The winner is pointed at while this install's npm runs.
    await rm(winner.pointer);
    const removal = endless();

    const result = await installAgent(
      AGENT,
      portsWith(
        npmExits(0, async (cwd) => {
          await writePinned(cwd);
          await writeFile(winner.pointer, JSON.stringify({ folder: `.install-${INSTALLER}-win051` }));
        }),
        { removeTree: removal.removeTree, removalWaitMs: 10 },
      ),
    );

    expect(result).toEqual({ ok: true, directory: winner.tree });
    expect(removal.given).toEqual([ownTree()]);
    expect(await installedAdapterDirectory(data, AGENT, (path) => readFile(path, "utf8"))).toBe(winner.tree);
  });

  it("a 0.15.0 folder of the pin that is not an install goes through the removal before the download", async () => {
    const legacy = adapterDirectory(data, AGENT);
    await mkdir(join(legacy, "node_modules"), { recursive: true });
    await writeFile(join(legacy, "stale.txt"), "x");
    const order: string[] = [];

    const result = await installAgent(
      AGENT,
      portsWith(
        npmExits(0, async (cwd) => {
          order.push("npm");
          await writePinned(cwd);
        }),
        {
          removeTree: async (path) => {
            order.push(path);
            await removeTreeOneAtATime(path);
          },
        },
      ),
    );

    expect(result).toEqual({ ok: true, directory: ownTree() });
    expect(order).toEqual([legacy, "npm"]);
    expect(await exists(legacy)).toBe(false);
  });

  it("an install right after a failure writes a new tree of its own; the failed one, still being removed, is never named", async () => {
    const removal = endless();
    // The suffix the install draws itself, not the fixed one of these tests.
    const random = (run: Run): InstallPorts => {
      const { randomSuffix: _fixed, ...rest } = portsWith(run, { removeTree: removal.removeTree, removalWaitMs: 10 });
      return rest;
    };
    const failed = await installAgent(AGENT, random(npmExits(1)));
    expect(failed.ok).toBe(false);
    expect(removal.given).toHaveLength(1);
    const half = removal.given[0]!;
    expect(await exists(half)).toBe(true);

    const retried = await installAgent(AGENT, random(npmExits(0, writePinned)));

    expect(retried.ok).toBe(true);
    if (!retried.ok) return;
    expect(retried.directory).not.toBe(half);
    expect(JSON.parse(await readFile(installPointerPath(data, AGENT), "utf8"))).toEqual({ folder: retried.directory.slice(agentDir().length + 1) });
  });

  it("with the walk it uses unless told otherwise, a small failed tree is gone by the answer", async () => {
    const result = await installAgent(AGENT, portsWith(npmExits(1, writePinned)));

    expect(result.ok).toBe(false);
    expect(await list(agentDir())).toEqual([]);
  });
});
