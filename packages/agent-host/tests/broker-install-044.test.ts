import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationAgent } from "@hallpass/contracts";
import { isRetired, packagePin } from "../src/broker/agents.js";
import { prepareAgentsAtStart, removeListedTrees, type AgentFolderCleanupOptions } from "../src/broker/install.js";

/**
 * 044 T1239 (R-593, FR-643): what Hallpass wrote for Claude Code and Hermes goes at a broker start, by
 * #96's cleanup. Claude Code's adapter installs (a 0.15.0 `<version>` folder, a pointer and the tree it
 * names) and its shared state files; Hermes' whole folder - the managed settings layer, its install state
 * and last test. A link inside is removed as a link, never followed; Usher's folder is untouched.
 */

const SELF = 4_200_000;
const INSTALLER = 4_200_001;
const gone = { isAlive: () => false, selfPid: SELF } satisfies AgentFolderCleanupOptions;

let root: string;
let data: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hallpass-install-044-"));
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
const agentDir = (agent: ConversationAgent) => join(data, "agents", agent);

/** A finished pinned install: the tree with the package at `version`, and the pointer naming it. */
async function install(agent: ConversationAgent, version: string, suffix: string): Promise<{ tree: string; pointer: string }> {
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
async function plainInstall(agent: ConversationAgent, version: string): Promise<string> {
  const pin = packagePin(agent)!;
  const folder = join(agentDir(agent), version);
  const dir = join(folder, "node_modules", ...pin.package.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: pin.package, version }));
  return folder;
}

/** A broker start as `broker.ts` runs it: the start step, then the listed trees after the first attach. */
async function startAndAttach() {
  const prepared = await prepareAgentsAtStart(data, gone);
  await removeListedTrees(data, prepared.pending, gone);
}

describe("044 T1239: a start removes what Hallpass wrote for Claude Code and Hermes", () => {
  it("Claude Code's installs and state files, Hermes' whole folder (a link in it unfollowed); Usher's folder untouched", async () => {
    expect(isRetired("claude-code")).toBe(true);
    expect(isRetired("hermes")).toBe(true);
    expect(isRetired("usher")).toBe(false);

    const claudeVersion = packagePin("claude-code")!.version;
    const claudePlain = await plainInstall("claude-code", claudeVersion);
    const claude = await install("claude-code", claudeVersion, "cc0044");
    for (const name of ["install-state.json", "last-test.json"]) await writeFile(join(agentDir("claude-code"), name), "{}");

    const hermesManaged = join(agentDir("hermes"), "managed", "browser-only");
    await mkdir(hermesManaged, { recursive: true });
    await writeFile(join(hermesManaged, "config.yaml"), 'platform_toolsets:\n  acp: ["no_mcp"]\n');
    for (const name of ["install-state.json", "last-test.json"]) await writeFile(join(agentDir("hermes"), name), "{}");
    // A folder outside the data folder, linked from inside Hermes' folder: the link goes, its target stays.
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep.txt"), "the owner's file");
    await symlink(outside, join(agentDir("hermes"), "linked"), "junction");

    const usher = await install("usher", packagePin("usher")!.version, "us0044");
    await writeFile(join(agentDir("usher"), "last-test.json"), "{}");
    const usherBefore = (await readdir(agentDir("usher"))).sort();

    await startAndAttach();

    for (const path of [claudePlain, claude.pointer, claude.tree]) expect(await exists(path), path).toBe(false);
    for (const name of ["install-state.json", "last-test.json"]) expect(await exists(join(agentDir("claude-code"), name)), name).toBe(false);
    expect(await exists(agentDir("hermes"))).toBe(false);
    expect(await exists(join(outside, "keep.txt"))).toBe(true);
    expect((await readdir(agentDir("usher"))).sort()).toEqual(usherBefore);
    expect(await exists(usher.tree)).toBe(true);
  });

  it("keeps Hermes' folder while another broker may run", async () => {
    await mkdir(join(agentDir("hermes"), "managed", "browser-only"), { recursive: true });
    await writeFile(join(agentDir("hermes"), "managed", "browser-only", "config.yaml"), "x");
    await mkdir(join(data, "brokers"), { recursive: true });
    await writeFile(join(data, "brokers", "chrome-other.json"), JSON.stringify({ pid: INSTALLER }));

    await prepareAgentsAtStart(data, { isAlive: (pid) => pid === INSTALLER, selfPid: SELF });

    expect(await exists(join(agentDir("hermes"), "managed", "browser-only", "config.yaml"))).toBe(true);
  });
});
