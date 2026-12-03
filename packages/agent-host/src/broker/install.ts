import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { CONVERSATION_AGENTS, type ConversationAgent, type ConversationError } from "@hallpass/contracts";
import { isProcessAlive } from "../bridge-link.js";
import {
  INSTALL_TREE_PREFIX,
  READ_RETRY,
  UnreadableInstallFileError,
  adapterDirectory,
  describeAgent,
  installPointerPath,
  installedAdapterDirectory,
  isRetired,
  packagePin,
  parseInstallPointer,
  readInstallFile,
  type ReadRetry,
} from "./agents.js";
import { redactedTail } from "./redact.js";
import { INSTALL_STATE_FILE, LAST_TEST_FILE, markInterruptedInstalls } from "./shared-agent-state.js";
import type { runCommand } from "./run-command.js";
import { joinUnder, pathFor } from "../data-path.js";
import { conversationIndexPath } from "./index-store.js";

/**
 * The first-use install of the pinned ACP adapter (019/T532, T533; R-314), on the owner's consent -
 * and, the same way, of a fetched ACP agent (021 R-345: DeepSeek). An installed program (Hermes) is
 * never downloaded.
 *
 * Hallpass writes no download or hashing code of its own: the installed Node's npm runs
 * `npm ci` against the `package.json` + `package-lock.json` Hallpass ships, which checks every
 * tarball against the lockfile's `integrity` hash and so refuses anything altered or unpinned.
 * The command line is the agent's (`npmCiArgs`): for an adapter `--omit=optional` leaves out its
 * bundled CLI (the owner's own CLI is used, R-315); a fetched agent keeps its optional dependencies,
 * which hold its platform native bindings (R-357). `--ignore-scripts` means no install script runs.
 *
 * R-362: the tree is never moved. Until 0.15.0 `npm ci` ran in a staging folder that was then
 * renamed to `agents\<agent>\<version>`; under a real-time file scanner that one rename of DeepSeek's
 * 611 packages took 41 minutes (the scanner walks the moved tree before the call returns). Now
 * `npm ci` runs in `agents\<agent>\.install-<broker pid>-<random>` and the tree stays there: once the
 * pinned package is verified inside it, the small pointer `<version>.installed.json` naming it is
 * created whole (a hard link of a written file, which fails when the pointer exists), and only a
 * tree a pointer names is installed (`installedAdapterDirectory`), so launch never sees a
 * half-written one. A 0.15.0 `<version>` folder (renamed whole, so complete) still counts when
 * there is no pointer.
 *
 * T572: every install writes its own folder, so two brokers (two browsers) installing at once never
 * touch each other's tree. The first to create the pointer wins; the other finds the pointer, removes
 * its own tree (never named, so nothing runs from it) and answers with the winner's. Any failure
 * removes the install's own folder (FR-300; #96: one call at a time, the answer waiting for it at most
 * `OWN_TREE_WAIT_MS` - `letOwnTreeGo`); a broker start lists what a crash of a broker left
 * behind and removes it after its relay attach (`prepareAgentsAtStart`, `removeListedTrees`) - never a
 * tree a pointer names, nor one whose broker is alive.
 *
 * R-362 (L3): only a pointer or pinned package.json that is not there, or does not say the pinned
 * install, is missing or damaged. One the file system will not let be read (a real-time file scanner
 * holding it open) is read again briefly, then the install fails saying so: no download, no pointer
 * replaced, no tree removed because of it.
 *
 * Progress is the phases, and - 024 R-376 addendum - an estimate: npm prints no byte counts to a
 * pipe, and walking DeepSeek's 63 600 files takes seconds, so each second the installed package
 * folders (a `package.json` there) are counted against what the shipped lockfile expects
 * (`expectedPackageEntries`), and time left comes from the last 30 s (`createInstallEstimator`).
 *
 * 024 R-377: an install can be cancelled (`InstallControl.signal`): npm's whole process tree is ended
 * and its folder removed as after any failure.
 */

const STAGING_PREFIX = ".staging-";
const DETAIL_MAX = 600;

/**
 * The shipped `agents` folder, from the folder of the broker's entry: beside it in the package's
 * flat `host/` (`host/broker.js` + `host/agents`), else beside that folder in the dev build
 * (`packages/agent-host/dist/broker.js` + `packages/agent-host/agents`).
 */
export function shippedManifestsDirectory(
  entryDir: string,
  isDirectory: (path: string) => boolean = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true,
): string {
  const beside = join(entryDir, "agents");
  return isDirectory(beside) ? beside : join(entryDir, "..", "agents");
}

export type InstallPhase = "preparing" | "downloading" | "finishing";
export type InstallProgress = { phase: InstallPhase; bytes?: number };

/** 024 R-376 addendum: how often the install tree's package folders are counted while npm runs. */
export const INSTALL_ESTIMATE_INTERVAL_MS = 1_000;
/** The estimate never says more than this until the pinned package is verified in the tree. */
export const INSTALL_ESTIMATE_CAP = 95;
/** Time left is said only from this percent on ... */
const ETA_FROM_PERCENT = 10;
/** ... and from the growth over this last stretch. */
const ETA_WINDOW_MS = 30_000;

/** One count of the tree: installed package folders of the expected ones; percent and time left as said. */
export type InstallEstimate = { installed: number; expected: number; percent: number | null; etaSeconds: number | null };

/** 024 R-376 / R-377: what the caller of `installAgent` hears and can do beyond the phases. */
export type InstallControl = {
  /** Aborted: npm's process tree is ended and the install fails as cancelled (R-377). */
  signal?: AbortSignal;
  /** Each count of the tree during `downloading` (R-376 addendum). */
  onEstimate?: (estimate: InstallEstimate) => void;
};

/**
 * 024 R-376 addendum: the package folders an `npm ci` of this lockfile leaves - its entries under
 * `node_modules/` (nested ones too), less every optional one for an adapter (`--omit=optional`), and
 * for a fetched agent less the optional ones whose `os` / `cpu` leave this platform out. Measured:
 * Codex 18 expected = 18 installed, DeepSeek 613 expected for 611 installed.
 */
export function expectedPackageEntries(
  lockText: string,
  kind: "adapter" | "fetched",
  platform: { os: string; cpu: string } = { os: process.platform, cpu: process.arch },
): string[] {
  const packages = (JSON.parse(lockText) as { packages?: Record<string, { optional?: unknown; os?: unknown; cpu?: unknown }> }).packages ?? {};
  const allows = (list: unknown, value: string): boolean => {
    if (!Array.isArray(list) || list.length === 0) return true;
    const entries = list.filter((item): item is string => typeof item === "string");
    if (entries.includes(`!${value}`)) return false;
    const positive = entries.filter((item) => !item.startsWith("!"));
    return positive.length === 0 || positive.includes(value);
  };
  return Object.entries(packages)
    .filter(([key, entry]) => {
      if (!key.startsWith("node_modules/")) return false;
      if (entry.optional !== true) return true;
      return kind === "fetched" && allows(entry.os, platform.os) && allows(entry.cpu, platform.cpu);
    })
    .map(([key]) => key);
}

/**
 * 024 R-376 addendum: percent = installed / expected, none before the first folder (Preparing), at
 * most 95 until verified; time left only from 10 % on, from the growth since the oldest count of the
 * last 30 s, and none while nothing grew in that stretch.
 */
export function createInstallEstimator(expected: number): { sample(installed: number, at: number): InstallEstimate } {
  const counts: { installed: number; at: number }[] = [];
  return {
    sample(installed, at) {
      const base = counts.find((count) => count.at >= at - ETA_WINDOW_MS);
      counts.push({ installed, at });
      while (counts.length > 0 && counts[0]!.at < at - ETA_WINDOW_MS) counts.shift();
      if (installed <= 0 || expected <= 0) return { installed, expected, percent: null, etaSeconds: null };
      const share = Math.min(installed / expected, 1);
      const percent = Math.min(INSTALL_ESTIMATE_CAP, Math.floor(share * 100));
      let etaSeconds: number | null = null;
      if (share * 100 >= ETA_FROM_PERCENT && base !== undefined && at > base.at && installed > base.installed) {
        const perMs = (installed - base.installed) / (at - base.at);
        etaSeconds = Math.round(Math.max(expected - installed, 0) / perMs / 1000);
      }
      return { installed, expected, percent, etaSeconds };
    },
  };
}

/** How many of the expected package folders hold their `package.json` now. */
async function countInstalled(tree: string, entries: readonly string[]): Promise<number> {
  const present = await Promise.all(entries.map((key) => isFile(joinUnder(tree, ...key.split("/"), "package.json"))));
  return present.filter(Boolean).length;
}

/** Counts the tree each `intervalMs` while npm runs, one count at a time; `stop` ends it. */
function estimateWhileRunning(
  tree: string,
  kind: "adapter" | "fetched",
  intervalMs: number,
  onEstimate: (estimate: InstallEstimate) => void,
): { stop(): void } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let estimator: ReturnType<typeof createInstallEstimator> | undefined;
  let entries: string[] | undefined;
  const tick = async (): Promise<void> => {
    try {
      entries ??= expectedPackageEntries(await readFile(joinUnder(tree, "package-lock.json"), "utf8"), kind);
      estimator ??= createInstallEstimator(entries.length);
      const installed = await countInstalled(tree, entries);
      if (!stopped) onEstimate(estimator.sample(installed, Date.now()));
    } catch {
      // A lockfile that cannot be read leaves the estimate out; the phases still go on.
    }
    if (!stopped) {
      timer = setTimeout(() => void tick(), intervalMs);
      timer.unref?.();
    }
  };
  timer = setTimeout(() => void tick(), 0);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

export type InstallPorts = {
  /** `%LOCALAPPDATA%\hallpass`. */
  dataDir: string;
  /** The shipped `agents` folder: `<agent>\package.json` + `package-lock.json`. */
  manifestsDir: string;
  /** The node whose npm runs (`process.execPath`); `npm.cmd` is looked for next to it. */
  nodePath: string;
  /** Runs a command to completion (injected in tests). */
  run: typeof runCommand;
  randomSuffix?: () => string;
  /** Reads a small file whole: the pointer, a package.json (injected in tests). */
  readText?: (path: string) => Promise<string>;
  /** How a read the file system refused is tried again (R-362, L3; injected in tests). */
  readRetry?: ReadRetry;
  /** 024 R-376 addendum: how often the tree is counted (default `INSTALL_ESTIMATE_INTERVAL_MS`; injected in tests). */
  estimateIntervalMs?: number;
  /** #96: removes a folder and everything in it (default `removeTreeOneAtATime`; injected in tests). */
  removeTree?: (path: string) => Promise<void>;
  /** #96: how long the answer waits for the install's own tree to go (default `OWN_TREE_WAIT_MS`; injected in tests). */
  removalWaitMs?: number;
};

/** #96: the most a failed, cancelled or losing install's answer waits for the removal of its own tree. */
export const OWN_TREE_WAIT_MS = 2_000;

export type InstallResult = { ok: true; directory: string } | { ok: false; error: ConversationError };

const failure = (detail: string): InstallResult => ({
  ok: false,
  error: { code: "install-failed", detail: detail.slice(0, DETAIL_MAX) },
});

/** 024 R-377: what a cancelled install answers; the contract has no code of its own for it. */
export const INSTALL_CANCELLED_DETAIL = "You cancelled the download.";

const isFile = (path: string) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

/** What `removeTreeOneAtATime` needs to know of an entry: a folder, a regular file, or neither (a link). */
export type TreeEntryKind = { isDirectory(): boolean; isFile(): boolean };

/** The file-system calls `removeTreeOneAtATime` makes (injected in tests). */
export type TreeFs = {
  lstat(path: string): Promise<TreeEntryKind>;
  readdir(path: string): Promise<(TreeEntryKind & { name: string })[]>;
  unlink(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
};

const nodeTreeFs: TreeFs = {
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path, { withFileTypes: true }),
  unlink: (path) => unlink(path),
  rmdir: (path) => rmdir(path),
  chmod: (path, mode) => chmod(path, mode),
};

/** A file held open (a scanner), a read-only file, a folder not empty yet: tried again, a few times. */
const TREE_RETRY_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
const TREE_RETRY: ReadRetry = { attempts: 5, delayMs: 100 };

/**
 * #96 item 10: remove a tree issuing one file-system call at a time. Node's recursive `rm` runs many
 * at once and fills the thread pool every file call shares: measured on a 20 000-file tree, a small
 * `readFile` in the same process waited 103 s - the broker's own reads (the conversation list, the
 * install pointers) would wait as long while the tree goes after the relay attach.
 *
 * Folders are walked, files and links unlinked one by one, then the folder is removed. A link - a
 * symbolic link or a junction - is removed as a link and never followed. What is not there any more
 * counts as removed (another broker may be removing the same tree); a call refused for a file held
 * open, a read-only file or a folder not yet empty is tried again a few times, each after the delay,
 * and then fails: what is left is an unnamed leftover a later start lists again. Only a regular file
 * refused (EPERM, EACCES) has its mode changed before the next try (a read-only file): `chmod` follows
 * links, so a link's would change a file outside the tree - a link is only ever unlinked.
 */
export async function removeTreeOneAtATime(path: string, fs: TreeFs = nodeTreeFs, retry: ReadRetry = TREE_RETRY): Promise<void> {
  const settle = async <T>(call: () => Promise<T>, onRefused?: () => Promise<void>): Promise<T | undefined> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code === "ENOENT") return undefined;
        if (typeof code !== "string" || !TREE_RETRY_CODES.has(code) || attempt >= retry.attempts) throw error;
        // #96: the mode change does not replace the wait - a file held open answers EPERM too.
        if (onRefused !== undefined && (code === "EPERM" || code === "EACCES")) await onRefused().catch(() => undefined);
        await new Promise((done) => setTimeout(done, retry.delayMs));
      }
    }
  };
  const removeFile = (file: string, kind: TreeEntryKind) =>
    settle(() => fs.unlink(file), kind.isFile() ? () => fs.chmod(file, 0o666) : undefined);
  const removeFolder = async (folder: string): Promise<void> => {
    const entries = await settle(() => fs.readdir(folder));
    if (entries === undefined) return;
    const paths = pathFor(folder);
    for (const entry of entries) {
      const child = paths.join(folder, entry.name);
      // A junction or a symbolic link to a folder is a link here, not a directory: unlinked, never followed.
      if (entry.isDirectory()) await removeFolder(child);
      else await removeFile(child, entry);
    }
    await settle(() => fs.rmdir(folder));
  };
  const info = await settle(() => fs.lstat(path));
  if (info === undefined) return;
  if (info.isDirectory()) await removeFolder(path);
  else await removeFile(path, info);
}

/**
 * Whether the pinned package's package.json is inside an `npm ci` tree, at the pinned version.
 * R-362 (L3): one held open throws `UnreadableInstallFileError` rather than reading as absent.
 */
async function pinnedAdapterPresent(agent: ConversationAgent, tree: string, read: Read, retry: ReadRetry): Promise<boolean> {
  const adapter = packagePin(agent);
  if (adapter === undefined) return false;
  const text = await readInstallFile(read, joinUnder(tree, "node_modules", ...adapter.package.split("/"), "package.json"), retry);
  if (text === undefined) return false;
  try {
    return (JSON.parse(text) as { version?: unknown } | null)?.version === adapter.version;
  } catch {
    return false;
  }
}

/** `npm.cmd` next to the running node, else the one on the PATH (R-314). */
async function npmCommand(nodePath: string): Promise<string> {
  const beside = win32.join(win32.dirname(nodePath), "npm.cmd");
  return (await isFile(beside)) ? beside : "npm.cmd";
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function installAgent(
  agent: ConversationAgent,
  ports: InstallPorts,
  onProgress?: (progress: InstallProgress) => void,
  control: InstallControl = {},
): Promise<InstallResult> {
  const description = describeAgent(agent);
  const { signal } = control;
  const cancelled = (): boolean => signal?.aborted === true;
  // 044 R-590: only a fetched agent (Usher) is downloaded; the other kinds are retired ones, refused before this.
  if (description.kind !== "fetched") return failure(`${description.label} is no longer offered in the side panel; Hallpass downloads nothing for it.`);
  const pin = { package: description.package, version: description.version };
  onProgress?.({ phase: "preparing" });
  const agentDir = joinUnder(ports.dataDir, "agents", agent);
  const legacyDir = adapterDirectory(ports.dataDir, agent);
  // T572: named with this broker's pid, so another browser's broker starting meanwhile leaves it alone.
  const suffix = (ports.randomSuffix ?? (() => randomBytes(6).toString("hex")))();
  const tree = joinUnder(agentDir, `${INSTALL_TREE_PREFIX}${process.pid}-${suffix}`);
  const read = ports.readText ?? readText;
  const retry = ports.readRetry ?? READ_RETRY;
  // #96 item 10: one call at a time, so the broker's own reads go on meanwhile (no recursive `rm`).
  const removeTree = ports.removeTree ?? ((path: string) => removeTreeOneAtATime(path));
  let keepTree = false;
  try {
    await mkdir(agentDir, { recursive: true });
    let current;
    try {
      current = await installedAdapterDirectory(ports.dataDir, agent, read, retry);
      if (await pinnedAdapterPresent(agent, current, read, retry)) {
        onProgress?.({ phase: "finishing" });
        return { ok: true, directory: current };
      }
    } catch (error) {
      if (!(error instanceof UnreadableInstallFileError)) throw error;
      // R-362 (L3): held open is not missing - a download now could replace a good install.
      return failure(`The ${description.label} install already here could not be checked: ${redactedTail(error.message, 400)}. Try again in a moment.`);
    }
    // A 0.15.0 `<version>` folder that is not a verified install is a leftover nothing launches from.
    // A pointer's tree that is not (damaged since) is left alone: the pointer is replaced below.
    // #96: removed before the download, as before - only when it is there, and one call at a time.
    if (current === legacyDir && (await isPresent(legacyDir))) await removeTree(legacyDir);

    await mkdir(tree);
    for (const name of ["package.json", "package-lock.json"]) {
      try {
        await copyFile(joinUnder(ports.manifestsDir, agent, name), joinUnder(tree, name));
      } catch {
        return failure(`The pinned ${name} for ${description.label} is missing from this Hallpass install.`);
      }
    }

    if (cancelled()) return failure(INSTALL_CANCELLED_DETAIL);
    onProgress?.({ phase: "downloading" });
    const estimating =
      control.onEstimate === undefined
        ? undefined
        : estimateWhileRunning(tree, description.kind, ports.estimateIntervalMs ?? INSTALL_ESTIMATE_INTERVAL_MS, control.onEstimate);
    let run;
    try {
      run = await ports.run(await npmCommand(ports.nodePath), description.npmCiArgs, {
        cwd: tree,
        // R-346: 10 minutes for the slim adapters (57-77 MB on a poor connection), 30 for DeepSeek's 611 packages.
        timeoutMs: description.installTimeoutMs,
        // 024 R-377: cancel ends npm's whole tree.
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      return failure(`npm could not be started: ${redactedTail(messageOf(error), 400)}`);
    } finally {
      estimating?.stop();
    }
    if (run.aborted === true || cancelled()) return failure(INSTALL_CANCELLED_DETAIL);
    if (run.timedOut) return failure("npm ci did not finish in time and was stopped.");
    if (run.code !== 0) {
      const head = `npm ci failed (exit ${run.code ?? "none"}): `;
      return failure(head + redactedTail(run.stderr || run.stdout, DETAIL_MAX - head.length));
    }
    if (!(await pinnedAdapterPresent(agent, tree, read, retry))) {
      return failure(`npm finished, but ${pin.package} ${pin.version} is not in the result.`);
    }

    onProgress?.({ phase: "finishing" });
    let directory;
    try {
      directory = await pointAt(agent, ports.dataDir, tree, `${tree}.pointer`, read, retry);
    } catch (error) {
      return failure(`The install could not be put in place: ${redactedTail(messageOf(error), 400)}`);
    }
    keepTree = directory === tree;
    return { ok: true, directory };
  } catch (error) {
    return failure(`The install failed: ${redactedTail(messageOf(error), 400)}`);
  } finally {
    // After any failure, or when another broker's install was in place first, this is the cleanup.
    if (!keepTree) await letOwnTreeGo(tree, removeTree, ports.removalWaitMs ?? OWN_TREE_WAIT_MS);
  }
}

const isPresent = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/**
 * #96: an install's own tree after a failure, a cancel or a lost race goes one call at a time. No
 * pointer names it, so nothing launches from it while it goes. The answer waits for it at most
 * `waitMs`: a tree npm barely began is gone before the answer, and DeepSeek's 63 600 files (minutes)
 * go on in the background. A removal that fails (held open) is swallowed, and one the broker's exit
 * cuts short leaves an unnamed `.install-<pid>-*` that a later start lists - its own pid included,
 * since the list is made before that broker installs. An install right after draws a new random
 * suffix, and its tree's `mkdir` is not recursive, so it never writes into this one.
 */
async function letOwnTreeGo(tree: string, remove: (path: string) => Promise<void>, waitMs: number): Promise<void> {
  const removing = Promise.resolve()
    .then(() => remove(tree))
    .catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([removing, new Promise<void>((done) => (timer = setTimeout(done, waitMs)))]);
  clearTimeout(timer);
}

type Read = (path: string) => Promise<string>;
const readText: Read = (path) => readFile(path, "utf8");

/**
 * Make the pointer name `tree` (verified), and answer with the install that is in place.
 * T572: the pointer is created by a hard link of a fully written file, which fails when it exists,
 * so the first finished install wins whole and no reader sees half a pointer. A pointer that is
 * there and names a verified install is kept (the caller drops its own tree); one whose tree was
 * damaged since is replaced (a small-file rename, not of the tree). R-362 (L3): one that cannot be
 * read, or whose tree's package.json cannot, is never replaced - `UnreadableInstallFileError` fails the install.
 */
async function pointAt(
  agent: ConversationAgent,
  dataDir: string,
  tree: string,
  temp: string,
  read: Read,
  retry: ReadRetry,
): Promise<string> {
  const pointer = installPointerPath(dataDir, agent);
  await writeFile(temp, `${JSON.stringify({ folder: pathFor(tree).basename(tree) })}\n`, { flag: "wx" });
  try {
    try {
      await link(temp, pointer);
      return tree;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const current = await installedAdapterDirectory(dataDir, agent, read, retry);
    if (await pinnedAdapterPresent(agent, current, read, retry)) return current;
    await rename(temp, pointer);
    return tree;
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

/** What a broker start reads and does to the agent folders; each is injected in tests. */
export type AgentFolderCleanupOptions = {
  isAlive?: (pid: number) => boolean;
  /** This broker's pid: one on a file of a broker or an install is an earlier process's (the pid was reused). */
  selfPid?: number;
  readText?: (path: string) => Promise<string>;
  readRetry?: ReadRetry;
  /** Removes a folder and everything in it (a tree held open fails it; the next start tries again). */
  removeTree?: (path: string) => Promise<void>;
  /** The pin an agent's install is judged against; tests set one, for the versions `removeEarlierVersions` keeps. */
  pinOf?: (agent: ConversationAgent) => { package: string; version: string } | undefined;
};

/** What the start step did and left for later (`prepareAgentsAtStart`). */
export type AgentsAtStart = {
  /** Downloads left running by a broker that is gone, now marked `interrupted`. */
  interrupted: ConversationAgent[];
  /** An earlier pinned version's pointers and 0.15.0 folders let go (#96). */
  earlier: string[];
  /** A retired entry's pointers and 0.15.0 folders let go, of every version (#96 item 11). */
  retired: string[];
  /** The trees to remove after the first relay attach (`removeListedTrees`); none is removed yet (#96 item 10). */
  pending: string[];
};

/**
 * 024 R-378: what a broker does with the agent folders when it starts, before it dials its relay - a
 * download left running by a broker that is gone is marked `interrupted` (shown until the next
 * attempt); #96: an earlier pinned version's install, and every install of a retired entry, that no
 * other broker can be using is let go (`removeEarlierVersions`: pointers, and a 0.15.0 folder's
 * pinned package.json); then the trees left behind are listed (`listLeftoverTrees`), the ones whose
 * pointer just went included.
 *
 * #96 item 10: no tree is removed here. Removing DeepSeek's 63 600-file tree took 213 s on the owner's
 * machine (a rename about 30 minutes), and nothing of the broker answers until this returns. The trees
 * go after the first relay attach (`removeListedTrees`), in the background. The list is made before
 * this broker can start any install, so a tree named with its own pid in it is an earlier process's.
 */
export async function prepareAgentsAtStart(dataDir: string, options: AgentFolderCleanupOptions = {}): Promise<AgentsAtStart> {
  const interrupted = await markInterruptedInstalls(dataDir, {
    ...(options.isAlive === undefined ? {} : { isAlive: options.isAlive }),
    ...(options.selfPid === undefined ? {} : { selfPid: options.selfPid }),
  }).catch((): ConversationAgent[] => []);
  const letGo = await letGoOfInstalls(dataDir, options).catch((): LetGo[] => []);
  const leftovers = await listLeftoverTrees(dataDir, options).catch((): string[] => []);
  const folders = letGo.filter((item) => item.folder).map((item) => item.path);
  return {
    interrupted,
    earlier: letGo.filter((item) => !item.retired).map((item) => item.path),
    retired: letGo.filter((item) => item.retired).map((item) => item.path),
    pending: [...new Set([...leftovers, ...folders])],
  };
}

/**
 * #96 item 10: remove the trees `prepareAgentsAtStart` listed, one at a time - run after the first
 * relay attach, not awaited by it. Only a name on the list is ever touched, so a tree this broker
 * creates after the list (its own `.install-<pid>-*`) is never one. Before each tree it is looked at
 * again, as `cleanStaging` always did: one whose owner pid is alive now and not this broker's is
 * skipped, and so is one a pointer of its agent names now - or every one of an agent whose pointers
 * cannot all be read (R-362, L1 and L3) - and a 0.15.0 `<version>` folder while another broker may run
 * (`anotherBrokerMayRun`). A removal that throws (held open) is skipped and the rest go
 * on; what is left of it is an unnamed leftover the next start lists again. Returns what it removed.
 */
export async function removeListedTrees(dataDir: string, listed: readonly string[], options: AgentFolderCleanupOptions = {}): Promise<string[]> {
  const isAlive = options.isAlive ?? isProcessAlive;
  const selfPid = options.selfPid ?? process.pid;
  const read = options.readText ?? readText;
  const retry = options.readRetry ?? READ_RETRY;
  // One call at a time (`removeTreeOneAtATime`): the broker's own file reads go on meanwhile.
  const remove = options.removeTree ?? ((path: string) => removeTreeOneAtATime(path));
  const agentDirs = new Set(CONVERSATION_AGENTS.map((agent) => joinUnder(dataDir, "agents", agent)));
  const removed: string[] = [];
  for (const path of listed) {
    const paths = pathFor(path);
    const agentDir = paths.dirname(path);
    const name = paths.basename(path);
    // Only what a start of this data folder lists: a tree in an agent's folder.
    if (!agentDirs.has(agentDir)) continue;
    const owner = INSTALL_WORK_OWNER.exec(name);
    if (owner !== null) {
      const pid = Number(owner[1]);
      if (pid !== selfPid && isAlive(pid)) continue;
    }
    const named = await namedTrees(agentDir, read, retry);
    if (named === undefined || named.has(name.toLowerCase())) continue;
    // #96: a 0.15.0 `<version>` folder has no pid in its name and no pointer names it; it was listed
    // once no other broker could run it, minutes ago. Asked again here; a later start lists it again.
    const versionFolder = !name.startsWith(STAGING_PREFIX) && !name.startsWith(INSTALL_TREE_PREFIX);
    if (versionFolder && (await anotherBrokerMayRun(dataDir, isAlive, selfPid))) continue;
    try {
      await remove(path);
      removed.push(path);
    } catch {
      // Held open by something: the next start lists it again.
    }
  }
  return removed;
}

/**
 * #96 item 10: what the broker calls on each relay attach (`onAttached` in broker.ts). The first call
 * starts the removal of the trees the start listed, in the background: the attach does not wait for
 * it, and shutdown does not either (what an exit leaves half removed is an unnamed tree a later start
 * lists). Every later call does nothing. A removal that fails is swallowed; `broker.staging-cleaned
 * <n>` is logged when it removed any.
 */
export function createListedTreesRemoval(
  pending: readonly string[],
  remove: (listed: readonly string[]) => Promise<string[]>,
  log: (code: string, detail?: string) => void,
): () => void {
  let started = false;
  return () => {
    if (started) return;
    started = true;
    void Promise.resolve()
      .then(() => remove(pending))
      .then((removed) => {
        if (removed.length > 0) log("broker.staging-cleaned", String(removed.length));
      })
      .catch(() => undefined);
  };
}

/** `.staging-<pid>-<random>` (0.15.0) and `.install-<pid>-<random>[.pointer]`: the pid of the broker whose install it is. */
const INSTALL_WORK_OWNER = /^\.(?:staging|install)-(\d+)-/u;
const POINTER_SUFFIX = ".installed.json";
/** A pinned version as a pointer's or a 0.15.0 folder's name carries it. */
const VERSION_NAME = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/u;

/**
 * Whether `candidate` is a version earlier than `pin`: its major.minor.patch is strictly below the
 * pin's, or - #96 item 7 - it is the pin's own major.minor.patch with a pre-release tag and the pin
 * has none (`1.13.1-rc.1` before `1.13.1`). Two tags are never compared (`rc.10` against `rc.2` is a
 * string compare and a name differing in case is the same file on NTFS), so under a tagged pin the
 * same numbers with any tag or none - the pin itself included - are kept; a higher major.minor.patch
 * is kept whatever its tag; and what does not parse as a version is kept.
 */
function isEarlierThanPin(candidate: string, pin: string): boolean {
  const parse = (version: string): { core: number[]; tagged: boolean } | undefined => {
    const match = VERSION_NAME.exec(version);
    return match === null ? undefined : { core: [Number(match[1]), Number(match[2]), Number(match[3])], tagged: match[4] !== undefined };
  };
  const left = parse(candidate);
  const right = parse(pin);
  if (left === undefined || right === undefined) return false;
  for (let index = 0; index < 3; index++) {
    if (left.core[index]! !== right.core[index]!) return left.core[index]! < right.core[index]!;
  }
  return left.tagged && !right.tagged;
}

/**
 * #96: whether a broker other than this one may be running an agent now - from any Hallpass version,
 * in any browser, since every broker since 019 leaves both marks in the shared data folder:
 *
 * - its sidecar `brokers\<browserId>.json` (R-312), written by its relay, removed at its shutdown;
 * - the lease on each conversation its agent runs, in `conversations.json` (R-319), cleared when
 *   that agent ends - so it still counts through a shutdown's last seconds, after the sidecar went.
 *
 * Either one naming a live pid other than this broker's says yes. Whatever cannot be read or does
 * not parse says yes too: "not known" never lets an install go. A pid Windows has reused for an
 * unrelated process reads as a broker - the cleanup waits for a later start, which is the safe side.
 * An agent outlives its broker on no platform the side panel runs agents on (Windows: the
 * kill-on-close job, R-313), so no live broker means no agent running from any tree.
 */
async function anotherBrokerMayRun(dataDir: string, isAlive: (pid: number) => boolean, selfPid: number): Promise<boolean> {
  const live = (pid: unknown): boolean =>
    typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid !== selfPid && isAlive(pid) : true;
  const readJson = async (path: string): Promise<{ absent: true } | { absent: false; value: unknown }> => {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return { absent: true };
      throw error;
    }
    return { absent: false, value: JSON.parse(text) as unknown };
  };
  try {
    // `brokersDirectory()` (host-paths.ts): the data folder's `brokers`. A relay's `*.tmp` is not a sidecar yet.
    const brokers = joinUnder(dataDir, "brokers");
    let names: string[] = [];
    try {
      names = await readdir(brokers);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    }
    for (const name of names.filter((entry) => entry.toLowerCase().endsWith(".json"))) {
      const sidecar = await readJson(joinUnder(brokers, name));
      if (!sidecar.absent && live((sidecar.value as { pid?: unknown } | null)?.pid)) return true;
    }
    const index = await readJson(conversationIndexPath(dataDir));
    if (index.absent) return false;
    const entries = (index.value as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries)) return true;
    return entries.some((entry: unknown) => {
      const lease = (entry as { lease?: unknown } | null)?.lease;
      return lease !== undefined && live((lease as { pid?: unknown } | null)?.pid);
    });
  } catch {
    return true;
  }
}

/**
 * #96: an install of an earlier pinned version than this Hallpass's (its pin was bumped since) is let
 * go once no other broker may be running an agent from it (`anotherBrokerMayRun`) - this broker never
 * does: it launches only its own pin's install. Its pointer `<earlier>.installed.json` is removed, and
 * nothing else: the tree it named is then an unnamed `.install-*`, which the start's list of leftover
 * trees takes (`listLeftoverTrees`), removed after the relay attach or at a later start when it is held
 * open - so a crash between the two leaves only an unnamed leftover, and no launch ever finds a pointer
 * to a half-removed tree. A 0.15.0 `<earlier>` folder has no pointer: only the pinned package's
 * package.json goes here (without it no Hallpass takes the folder for an install); the folder is on
 * the start's list of trees (#96 item 10: no tree is removed before the relay dial).
 *
 * Kept: the current pin's install, a later version's (a newer Hallpass in another browser; under a
 * tagged pin one whose major.minor.patch is the pin's, with any tag, none or letter case, counts as the
 * pin's; under an untagged pin a tagged one of its major.minor.patch is earlier - `isEarlierThanPin`),
 * anything whose name is not a version, and everything of an agent whose pointers cannot all be read
 * (R-362, L3: which tree is installed is then not known). Whether a broker may run is asked again
 * before each removal.
 *
 * #96 item 11: a retired entry (R-554) is never launched, installed or continued (`resolveLaunch`, the
 * install command and the pool refuse it first), so every version of its install is let go - its pin's
 * own included - under the same rules. An offered entry's current pin install is never let go.
 * Returns what it let go (pointers and 0.15.0 folders).
 */
export async function removeEarlierVersions(dataDir: string, options: AgentFolderCleanupOptions = {}): Promise<string[]> {
  return (await letGoOfInstalls(dataDir, options)).map((item) => item.path);
}

/** One install let go: its pointer, or a 0.15.0 folder (a tree still to remove), and whether its entry is retired. */
type LetGo = { path: string; folder: boolean; retired: boolean };

async function letGoOfInstalls(dataDir: string, options: AgentFolderCleanupOptions): Promise<LetGo[]> {
  const isAlive = options.isAlive ?? isProcessAlive;
  const selfPid = options.selfPid ?? process.pid;
  const read = options.readText ?? readText;
  const retry = options.readRetry ?? READ_RETRY;
  const removed: LetGo[] = [];
  for (const agent of CONVERSATION_AGENTS) {
    const pin = (options.pinOf ?? packagePin)(agent);
    const retired = isRetired(agent);
    if (pin === undefined) {
      // 044 R-593: a retired installed-kind entry (Hermes) has no download, only what Hallpass wrote for
      // it - its managed settings layer, install state and last test: the whole folder goes, one call at
      // a time, a link in it removed as a link and never followed. It is small, so it goes now.
      if (!retired) continue;
      const folder = joinUnder(dataDir, "agents", agent);
      if (!(await isPresent(folder))) continue;
      if (await anotherBrokerMayRun(dataDir, isAlive, selfPid)) return removed;
      try {
        await (options.removeTree ?? ((path: string) => removeTreeOneAtATime(path)))(folder);
        removed.push({ path: folder, folder: false, retired });
      } catch {
        // Held open by something: the next start tries again.
      }
      continue;
    }
    const letsGo = (version: string): boolean => (retired ? VERSION_NAME.test(version) : isEarlierThanPin(version, pin.version));
    const agentDir = joinUnder(dataDir, "agents", agent);
    let entries;
    try {
      entries = await readdir(agentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    if ((await namedTrees(agentDir, read, retry)) === undefined) continue;
    for (const entry of entries) {
      const isPointer = entry.isFile() && entry.name.endsWith(POINTER_SUFFIX);
      if (!isPointer && !entry.isDirectory()) continue;
      const version = isPointer ? entry.name.slice(0, -POINTER_SUFFIX.length) : entry.name;
      if (!letsGo(version)) continue;
      if (await anotherBrokerMayRun(dataDir, isAlive, selfPid)) return removed;
      const path = joinUnder(agentDir, entry.name);
      try {
        // A small file either way: the pointer, or what makes a 0.15.0 folder an install.
        await rm(isPointer ? path : joinUnder(path, "node_modules", ...pin.package.split("/"), "package.json"), { force: true });
        removed.push({ path, folder: !isPointer, retired });
      } catch {
        // Held open by something: the next start tries again.
      }
    }
    // 044 R-593: a retired entry's shared state files (its last download, its last Test) say nothing any more.
    if (!retired) continue;
    for (const name of [INSTALL_STATE_FILE, LAST_TEST_FILE]) {
      const path = joinUnder(agentDir, name);
      if (!(await isPresent(path))) continue;
      if (await anotherBrokerMayRun(dataDir, isAlive, selfPid)) return removed;
      await rm(path, { force: true }).catch(() => undefined);
    }
  }
  return removed;
}

/**
 * The tree folders the pointers in `agentDir` name now (lower case). Undefined when the folder or a
 * pointer cannot be read (R-362, L3): which tree is installed is then not known.
 */
async function namedTrees(agentDir: string, read: Read, retry: ReadRetry): Promise<Set<string> | undefined> {
  try {
    const named = new Set<string>();
    for (const entry of await readdir(agentDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(POINTER_SUFFIX)) continue;
      const text = await readInstallFile(read, joinUnder(agentDir, entry.name), retry);
      const folder = text === undefined ? undefined : parseInstallPointer(text);
      if (folder !== undefined) named.add(folder.toLowerCase());
    }
    return named;
  } catch {
    return undefined;
  }
}

/**
 * Remove what a crash mid-install left under `agents\<agent>`: 0.15.0's `.staging-*` folders and
 * `.install-*` trees and pointer files that no `<version>.installed.json` names (`listLeftoverTrees`,
 * then `removeListedTrees`, which looks at each again). The broker runs the two halves apart (#96
 * item 10): the list before its relay dial, the removal after the first attach.
 */
export async function cleanStaging(dataDir: string, options: AgentFolderCleanupOptions = {}): Promise<string[]> {
  return removeListedTrees(dataDir, await listLeftoverTrees(dataDir, options), options);
}

/**
 * What a crash mid-install left under `agents\<agent>`, listed and not removed. T572: not one whose
 * owning broker is alive - another browser's broker may be downloading into it right now - and never
 * a tree a pointer names (R-362: that is the install, maybe running). A folder of this broker's own
 * pid is an earlier process's (the pid was reused) - true only while this broker has started no
 * install, which is when the start step lists; one with no pid in its name is from before the pid was
 * in it.
 *
 * R-362 (L1): an installer creates its pointer before it exits, so the pointers are read again after
 * a tree's broker is found dead - one that named its tree and exited between the first read and the
 * pid check is seen then. (L3): when a pointer cannot be read, nothing of that agent is listed.
 */
async function listLeftoverTrees(dataDir: string, options: AgentFolderCleanupOptions): Promise<string[]> {
  const isAlive = options.isAlive ?? isProcessAlive;
  const selfPid = options.selfPid ?? process.pid;
  const read = options.readText ?? readText;
  const retry = options.readRetry ?? READ_RETRY;
  const listed: string[] = [];
  for (const agent of CONVERSATION_AGENTS) {
    const agentDir = joinUnder(dataDir, "agents", agent);
    let entries;
    try {
      entries = await readdir(agentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const named = await namedTrees(agentDir, read, retry);
    if (named === undefined) continue;
    for (const entry of entries) {
      if (!entry.name.startsWith(STAGING_PREFIX) && !entry.name.startsWith(INSTALL_TREE_PREFIX)) continue;
      if (named.has(entry.name.toLowerCase())) continue;
      const owner = INSTALL_WORK_OWNER.exec(entry.name);
      if (owner !== null) {
        const pid = Number(owner[1]);
        if (pid !== selfPid && isAlive(pid)) continue;
      }
      const namedNow = await namedTrees(agentDir, read, retry);
      if (namedNow === undefined || namedNow.has(entry.name.toLowerCase())) continue;
      listed.push(joinUnder(agentDir, entry.name));
    }
  }
  return listed;
}
