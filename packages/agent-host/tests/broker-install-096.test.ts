import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationAgent } from "@hallpass/contracts";
import { compareVersions, installedAdapterDirectory, packagePin } from "../src/broker/agents.js";
import { prepareAgentsAtStart, removeEarlierVersions } from "../src/broker/install.js";

/**
 * #96 (item 3): an install of an earlier pinned version - `<version>.installed.json` and the
 * `.install-*` tree it names, or a 0.15.0 `<version>` folder - is removed at a broker start once no
 * other Hallpass broker may be running an agent from it: no other broker's sidecar in `brokers\`
 * names a live process, and no conversation in `conversations.json` is leased by one. The pointer
 * goes first, so the tree is then an unnamed `.install-*` that `cleanStaging` removes, now or at a
 * later start. The current pin's install is never touched.
 */

const AGENT = "claude-code" as const;
const PIN = packagePin(AGENT)!;
const USHER = packagePin("usher")!;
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
async function plainInstall(version: string): Promise<string> {
  const folder = join(agentDir(), version);
  const dir = join(folder, "node_modules", ...PIN.package.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: PIN.package, version }));
  return folder;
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
    expect(compareVersions(EARLIER, PIN.version)).toBe(-1);
    const earlier = await install(EARLIER, "old001");
    const earlierPlain = await plainInstall(EARLIER);
    const current = await install(PIN.version, "cur001");
    const later = await install(LATER, "new001");
    const currentPlain = await plainInstall(PIN.version);

    await prepareAgentsAtStart(data, { isAlive: () => false, selfPid: SELF });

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

    await prepareAgentsAtStart(data, { isAlive: (pid) => pid === OTHER_BROKER, selfPid: SELF });

    expect(await exists(earlier.pointer)).toBe(true);
    expect(await exists(earlier.tree)).toBe(true);
    expect(await exists(earlierPlain)).toBe(true);

    // That broker has ended (its browser was closed): the next start removes it.
    await prepareAgentsAtStart(data, { isAlive: () => false, selfPid: SELF + 1 });

    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(false);
    expect(await exists(earlierPlain)).toBe(false);
  });

  it("removes nothing of an agent whose pointer it cannot read, and still cleans another agent", async () => {
    const earlier = await install(EARLIER, "old003");
    const current = await install(PIN.version, "cur003");
    const usherEarlier = await install(EARLIER, "old004", "usher");
    const usherCurrent = await install(USHER.version, "cur004", "usher");

    await prepareAgentsAtStart(data, {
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
    expect(await exists(usherEarlier.pointer)).toBe(false);
    expect(await exists(usherEarlier.tree)).toBe(false);
    expect(await exists(usherCurrent.tree)).toBe(true);
  });

  it("a tree that cannot be removed now (held open) is removed at a later start; its pointer is gone at once", async () => {
    const earlier = await install(EARLIER, "old005");
    const current = await install(PIN.version, "cur005");

    await prepareAgentsAtStart(data, {
      isAlive: () => false,
      selfPid: SELF,
      removeTree: async (path) => {
        if (path === earlier.tree) throw busy(path);
        await realRemove(path);
      },
    });

    expect(await exists(earlier.pointer)).toBe(false);
    expect(await exists(earlier.tree)).toBe(true);

    await prepareAgentsAtStart(data, { isAlive: () => false, selfPid: SELF + 1 });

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
    const first = prepareAgentsAtStart(data, {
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

    await prepareAgentsAtStart(data, { isAlive: () => false, selfPid: SELF + 1 });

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
      expect(await exists(earlierPlain)).toBe(false);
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
    const packageJson = join(earlierPlain, "node_modules", ...PIN.package.split("/"), "package.json");

    const first = await removeEarlierVersions(data, {
      isAlive: () => false,
      selfPid: SELF,
      removeTree: async (path) => {
        throw busy(path);
      },
    });

    expect(first).toEqual([]);
    expect(await exists(earlierPlain)).toBe(true);
    expect(await exists(packageJson)).toBe(false);

    const later = await removeEarlierVersions(data, { isAlive: () => false, selfPid: SELF + 1 });

    expect(later).toEqual([earlierPlain]);
    expect(await exists(earlierPlain)).toBe(false);
  });

  describe("only an install of a strictly lower major.minor.patch than the pin is let go", () => {
    it.each([
      ["0.2.1-rc.2", "0.2.1-rc.10", false],
      ["0.2.1-rc.2", "0.2.1-RC.2", false],
      ["0.2.1-rc.2", "0.2.0", true],
      ["1.13.1", "1.13.1-beta.1", false],
      ["1.12.9", "1.12.9-rc.1", false],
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
  });
});
