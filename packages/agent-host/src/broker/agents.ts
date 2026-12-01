import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CONVERSATION_AGENTS,
  type ConversationAccepts,
  type ConversationAgent,
  type ConversationAgentAvailability,
  type ConversationAgentNote,
  type ConversationError,
  panelAgentEntry,
  type PANEL_AGENT_ENTRIES,
  type PanelAgentEntry,
} from "@hallpass/contracts";
import { hostDataDirectory } from "../host-paths.js";
import { redact, withoutEnvironmentValues } from "./redact.js";
import { runCommand } from "./run-command.js";
import { joinUnder, pathFor } from "./data-path.js";

/**
 * The agents the side panel runs, and what speaks ACP to them (019/T530, T531, T534; R-314, R-322; 021
 * R-345; 042 R-553). 044 (R-590): the panel runs Usher alone - a `fetched` agent: an ACP package the
 * broker fetches into the agent folder from the manifest and lockfile Hallpass ships, and starts under
 * its own node.
 *
 * The other kinds of the entries (`AgentKind`) are only ever retired ones now: `adapter` (Claude Code,
 * Codex: an ACP adapter Hallpass downloaded beside the owner's own CLI) and `installed` (Hermes: the
 * owner's own program). Nothing of them is looked up, checked or started (R-554: the launcher, the
 * install command and the pool refuse a retired id first); an adapter keeps its package pin so #96's
 * start-up cleanup can let go of its downloads.
 *
 * Everything that touches the machine (running a command, reading a file) goes through `AgentPorts`
 * so the tests decide what "the machine" holds.
 */

export type AgentKind = "adapter" | "installed" | "fetched";

type DescriptionCommon = {
  /** The entry's id. */
  id: string;
  /** What the owner sees in sentences: the entry's English name. */
  label: string;
  /** The version Hallpass was tested with: the pinned package's (an installed program has none). */
  tested: string;
  /**
   * 042 R-556: the agent's own mode in the panel's one launch shape, set with `session/set_mode` and
   * confirmed after every session opening; absent for an agent without ACP modes (nothing is set).
   */
  agentMode?: string;
  /** How a stopped conversation continues (R-352): with replay (`session/load`) or without (`session/resume`). */
  continueWith: "session/load" | "session/resume";
  /** 023 R-365: the agent can be given MCP servers - Hallpass's browser tools among them. */
  takesBrowserTools: boolean;
  /**
   * 023 R-365: the agent starts its MCP servers before it answers `session/new` / `session/load`, so
   * a run whose `hallpass` server never greeted within 10 s of that did not take the tools.
   */
  checksBrowserTools: boolean;
  /** 042 R-557..R-559: how the entry keeps the agent to the browser tools. */
  lock: PanelAgentEntry["lock"];
  /** 042 R-559: how readiness learns the agent is signed in, and the owner's next step when it is not. */
  signIn: PanelAgentEntry["signIn"];
  /** 042 R-554: no longer offered in the panel; never launched. */
  retired: boolean;
};

/** A retired adapter entry (044): only its package pin is kept, for #96's cleanup of its downloads. */
export type AdapterDescription = DescriptionCommon & {
  kind: "adapter";
  /** npm package name of the ACP adapter it was. */
  package: string;
  version: string;
};

/** A retired installed-program entry (044): nothing of the program is kept. */
export type InstalledDescription = DescriptionCommon & { kind: "installed" };

export type FetchedDescription = DescriptionCommon & {
  kind: "fetched";
  /** npm package name, as in `agents/<agent>/package.json`; pinned exactly. */
  package: string;
  version: string;
  /** After the package's bin entry, run by the broker's node (R-345). */
  launchArgs: readonly string[];
  installTimeoutMs: number;
  /** Its `npm ci` command line (R-357). */
  npmCiArgs: readonly string[];
  expectedAccepts: ConversationAccepts;
  /** Always said beside its state. */
  notes: readonly ConversationAgentNote[];
};

export type AgentDescription = AdapterDescription | InstalledDescription | FetchedDescription;

/**
 * R-357: a fetched agent keeps its optional dependencies - a package's platform native bindings are
 * optionalDependencies, and without them it cannot boot ("No usable native binding found"). No install
 * script runs.
 */
export const FETCHED_NPM_CI_ARGS = ["ci", "--ignore-scripts", "--no-audit", "--no-fund"] as const;

/**
 * 042 R-553 (data-model "Host-only hooks"): what the broker does for one agent beyond its entry, keyed
 * by entry id. 044: no shipped entry has any - Claude Code's and Hermes' went with them - so an entry
 * launches on its data alone; a test may inject an entry with hooks (`injectTestAgentEntry`) to drive
 * the generic ACP paths they switch on.
 */
export type AgentHooks = {
  agentMode?: string;
  checksBrowserTools?: boolean;
  notes?: readonly ConversationAgentNote[];
  /** What the panel says when the agent did not take the browser tools; default names the agent by its label. */
  browserToolsMissing?: string;
  /** Where the agent keeps its model and key, said when it could not reach its model; default `<label>'s own settings`. */
  modelSettingsAt?: string;
};

/** An entry's description: its data, with its hooks where it has them. */
function descriptionOf(entry: PanelAgentEntry, hooks: AgentHooks): AgentDescription {
  const common: DescriptionCommon = {
    id: entry.id,
    label: entry.names["en-US"],
    tested: entry.obtain.kind === "installed" ? "" : entry.obtain.version,
    ...(hooks.agentMode === undefined ? {} : { agentMode: hooks.agentMode }),
    continueWith: entry.continueWith === "load" ? "session/load" : "session/resume",
    takesBrowserTools: entry.takesBrowserTools,
    checksBrowserTools: hooks.checksBrowserTools ?? false,
    lock: entry.lock,
    signIn: entry.signIn,
    retired: entry.retired !== undefined,
  };
  switch (entry.obtain.kind) {
    case "adapter":
      return { ...common, kind: "adapter", package: entry.obtain.package, version: entry.obtain.version };
    case "installed":
      return { ...common, kind: "installed" };
    case "fetched":
      return {
        ...common,
        kind: "fetched",
        package: entry.obtain.package,
        version: entry.obtain.version,
        launchArgs: entry.start.launchArgs ?? [],
        installTimeoutMs: entry.obtain.installTimeoutMs,
        npmCiArgs: FETCHED_NPM_CI_ARGS,
        expectedAccepts: entry.start.expectedAccepts ?? { image: false, context: false },
        notes: hooks.notes ?? [],
      };
  }
}

/** TEST ONLY (T1145): entries a test injected, looked up before the shipped ones. */
const injectedEntries = new Map<string, { entry: PanelAgentEntry; hooks: AgentHooks }>();

/**
 * TEST ONLY - the host never calls this (T1145, R-553). Adds `entry` (and its `hooks`) to the lookup
 * under its id, ahead of the shipped entries, so a test drives the broker's paths for an entry
 * shape no shipped entry has (an agent with ACP modes, one that takes no MCP servers, one that
 * continues with `session/resume`) through the same lookup every caller uses. The id need not be a
 * shipped one: cast it to `ConversationAgent` to pass it in. Returns the undo; call it in `afterEach`.
 */
export function injectTestAgentEntry(entry: PanelAgentEntry, hooks: AgentHooks = {}): () => void {
  injectedEntries.set(entry.id, { entry, hooks });
  return () => {
    injectedEntries.delete(entry.id);
  };
}

/** The entry of `agent`: an injected one (tests), else the shipped one. */
export function agentEntry(agent: ConversationAgent): PanelAgentEntry {
  return injectedEntries.get(agent)?.entry ?? panelAgentEntry(agent);
}

/** The host hooks of `agent`: an injected entry's (tests); no shipped entry has any. */
export function agentHooks(agent: ConversationAgent): AgentHooks {
  return injectedEntries.get(agent)?.hooks ?? {};
}

/** 042 R-553: the description of `agent` - its entry (contracts `panel-agents.ts`) and its host hooks. */
export function describeAgent(agent: ConversationAgent): AgentDescription {
  return descriptionOf(agentEntry(agent), agentHooks(agent));
}

/** 042 R-554: the entry is retired - it is never launched, installed, checked or tested. */
export function isRetired(agent: ConversationAgent): boolean {
  return agentEntry(agent).retired !== undefined;
}

/**
 * The shipped descriptions per id, their kinds read from the entries themselves (042 architecture
 * review): a new entry needs no table here. The retired entries keep their kinds so a stored
 * conversation of theirs still names its agent.
 */
type ShippedEntry<A extends ConversationAgent> = Extract<(typeof PANEL_AGENT_ENTRIES)[number], { id: A }>;
type DescriptionOfKind<K> = K extends "adapter" ? AdapterDescription : K extends "installed" ? InstalledDescription : FetchedDescription;
type ShippedDescriptions = { readonly [A in ConversationAgent]: DescriptionOfKind<ShippedEntry<A>["obtain"]["kind"]> };

/**
 * The shipped agents' descriptions, in contract order, for tests that read a field of one kind.
 * Host code asks `describeAgent`, which also sees an entry a test injected.
 */
export const AGENT_DESCRIPTIONS: ShippedDescriptions = Object.fromEntries(
  CONVERSATION_AGENTS.map((agent) => [agent, descriptionOf(panelAgentEntry(agent), {})]),
) as unknown as ShippedDescriptions;

/** The npm package an agent's folder holds (fetched; a retired adapter's, for the cleanup); undefined for an installed program. */
export function packagePin(agent: ConversationAgent): { package: string; version: string } | undefined {
  const description = describeAgent(agent);
  return description.kind === "installed" ? undefined : { package: description.package, version: description.version };
}

export type ExecResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  /** 024 R-374: the command was ended at its bound before it finished. */
  timedOut?: boolean;
};

/**
 * 024 R-374: how long one external command may take; absent, the 15 s bound of a real launch.
 * `signal` aborted ends the command's tree (the readiness check's background retry, when it is superseded).
 */
export type ExecOptions = { timeoutMs?: number; signal?: AbortSignal };

export type AgentPorts = {
  /** `%LOCALAPPDATA%\hallpass`. */
  dataDir: string;
  /** The node that runs a fetched agent: the broker's own (`process.execPath`). */
  nodePath: string;
  fs: {
    readText(path: string): Promise<string>;
  };
  /** Run `file args` to the end. May reject when the file cannot be started. */
  exec(file: string, args: string[], options?: ExecOptions): Promise<ExecResult>;
};

/** The bound of an external command a launch runs (the sign-in check before a start). */
export const LAUNCH_EXEC_BOUND_MS = 15_000;

/** The real machine. */
export function defaultAgentPorts(env: NodeJS.ProcessEnv = process.env): AgentPorts {
  return {
    dataDir: hostDataDirectory(env),
    nodePath: process.execPath,
    fs: {
      readText: (path) => readFile(path, "utf8"),
    },
    exec: async (file, args, options) => {
      const { code, stdout, stderr, timedOut } = await runCommand(file, args, {
        timeoutMs: options?.timeoutMs ?? LAUNCH_EXEC_BOUND_MS,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
      return { code, stdout, stderr, timedOut };
    },
  };
}

function requirePackage(agent: ConversationAgent): { package: string; version: string } {
  const pin = packagePin(agent);
  if (pin === undefined) throw new Error(`${describeAgent(agent).label} is not fetched by Hallpass`);
  return pin;
}

/**
 * `<data>\agents\<agent>\<package version>` - where 0.15.0 and earlier put the pinned package's
 * `npm ci` tree, renamed into place whole, so complete. A newer install stays where its `npm ci` ran
 * and `installPointerPath` names it (R-362); `installedAdapterDirectory` says which one is the install.
 * An installed program has none: this throws for it.
 */
export function adapterDirectory(dataDir: string, agent: ConversationAgent): string {
  return joinUnder(dataDir, "agents", agent, requirePackage(agent).version);
}

/** The folder an install's `npm ci` runs in, and stays in: `agents\<agent>\.install-<broker pid>-<random>`. */
export const INSTALL_TREE_PREFIX = ".install-";
const INSTALL_TREE_NAME = /^\.install-\d+-[0-9a-z]+$/u;

/**
 * R-362: `<data>\agents\<agent>\<package version>.installed.json` = `{"folder":".install-<pid>-<random>"}`.
 * Created whole, and only once the tree it names was verified, so a tree it names is complete.
 */
export function installPointerPath(dataDir: string, agent: ConversationAgent): string {
  return joinUnder(dataDir, "agents", agent, `${requirePackage(agent).version}.installed.json`);
}

/** The tree folder a pointer names, or undefined: a bare `.install-*` name, so nothing outside the agent folder. */
export function parseInstallPointer(text: string): string | undefined {
  try {
    const folder: unknown = (JSON.parse(text) as { folder?: unknown } | null)?.folder;
    return typeof folder === "string" && INSTALL_TREE_NAME.test(folder) ? folder : undefined;
  } catch {
    return undefined;
  }
}

/** R-362 (L3): how many times a read the file system refused is tried, and how far apart. */
export type ReadRetry = { attempts: number; delayMs: number };
/** Under a second in all: a real-time file scanner looks at a file this small in far less. */
export const READ_RETRY: ReadRetry = { attempts: 5, delayMs: 250 };

/** R-362 (L3): a file of the install that is there but could not be read - not a missing or damaged one. */
export class UnreadableInstallFileError extends Error {}

const NOT_FOUND = new Set(["ENOENT", "ENOTDIR"]);

/**
 * R-362 (L3): a small file of the install (the pointer, the pinned package.json), or undefined when it
 * is not there. Only not-found says "not there": any other refusal of the file system (EBUSY, EPERM,
 * EACCES - a real-time file scanner holding it open) says nothing about the install, so the read is
 * tried again and, if it still fails, throws `UnreadableInstallFileError` - never read as absent,
 * which would start a download or replace a good pointer. An error with no errno code did not come
 * from the file system and reads as not there. The message names the file, not its path.
 */
export async function readInstallFile(
  readText: (path: string) => Promise<string>,
  path: string,
  retry: ReadRetry = READ_RETRY,
): Promise<string | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await readText(path);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || NOT_FOUND.has(code)) return undefined;
      if (attempt >= retry.attempts) {
        throw new UnreadableInstallFileError(`${win32.basename(path)} could not be read (${code}); another program may be holding it open`);
      }
      await delay(retry.delayMs);
    }
  }
}

/**
 * R-362: the tree the pointer names when there is one, else the 0.15.0 folder - the one place to look.
 * A pointer that is there but cannot be read throws (L3): it is not passed over for the 0.15.0 folder,
 * which may hold an older install, so launch fails saying so instead of starting something else.
 */
export async function installedAdapterDirectory(
  dataDir: string,
  agent: ConversationAgent,
  readText: (path: string) => Promise<string>,
  retry: ReadRetry = READ_RETRY,
): Promise<string> {
  const text = await readInstallFile(readText, installPointerPath(dataDir, agent), retry);
  const folder = text === undefined ? undefined : parseInstallPointer(text);
  return folder === undefined ? adapterDirectory(dataDir, agent) : joinUnder(dataDir, "agents", agent, folder);
}

const adapterPackageDirectory = async (agent: ConversationAgent, ports: AgentPorts) =>
  joinUnder(
    await installedAdapterDirectory(ports.dataDir, agent, (path) => ports.fs.readText(path)),
    "node_modules",
    ...requirePackage(agent).package.split("/"),
  );

/**
 * The pinned package's package.json and the folder it was read from (the one launch then uses).
 * A pointer held open throws (R-362, L3), so launch says why instead of "not installed".
 */
async function readAdapterManifest(
  agent: ConversationAgent,
  ports: AgentPorts,
): Promise<{ packageDir: string; manifest: { name?: unknown; version?: unknown; bin?: unknown } } | undefined> {
  if (packagePin(agent) === undefined) return undefined;
  try {
    const packageDir = await adapterPackageDirectory(agent, ports);
    const manifest: unknown = JSON.parse(await ports.fs.readText(joinUnder(packageDir, "package.json")));
    return manifest && typeof manifest === "object" ? { packageDir, manifest: manifest as Record<string, unknown> } : undefined;
  } catch (error) {
    if (error instanceof UnreadableInstallFileError) throw error;
    return undefined;
  }
}

/**
 * Installed = the pinned package's own package.json is there, at the pinned version (data-model).
 * A pointer held open is not installed for now; the install then fails saying why and downloads nothing (R-362, L3).
 */
export async function isAdapterInstalled(agent: ConversationAgent, ports: AgentPorts): Promise<boolean> {
  const pin = packagePin(agent);
  if (pin === undefined) return false;
  const read = await readAdapterManifest(agent, ports).catch(() => undefined);
  return read?.manifest.version === pin.version;
}

export type AgentStatus = {
  availability: ConversationAgentAvailability;
};

/**
 * 042 R-559: how long `<cli> status --json` may take before the sign-in is "could not check". Measured
 * on Usher 0.1.0 (042): the first run after a download took 10.4 s, then 7.3, 6.3 and 4.4 s, so 10 s
 * made every fresh download read Needs sign-in. Usher 0.3.0 (one bundle) answers in about 1.4-2.7 s
 * cold, inside the 5 s readiness bound; the 30 s retry stays for a busy machine. The settings page's
 * readiness check asks it at READINESS_EXEC_BOUND_MS, so it holds no overview, and retries a miss in
 * the background at this bound (`signInTimedOut`).
 */
export const SIGN_IN_CHECK_BOUND_MS = 30_000;

/** A provider name as the status command may say one; anything else is not taken from its output. */
const PROVIDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/**
 * 042 R-559 (U1): the providers `<cli> status --json` says have a usable credential - names only, and
 * nothing else of the output is kept. Read leniently while the command's shape is settled on Usher's
 * side: `{ "providers": [...] }` or the list itself, each provider a name or an object with `name`
 * (or `provider` / `id`) and, if it says so, whether it is usable (`usable`, `signedIn`, `ok`,
 * `available`). Undefined when the output is no such answer.
 */
export function usableProviders(stdout: string): string[] | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  const list = Array.isArray(answer)
    ? answer
    : answer && typeof answer === "object" && Array.isArray((answer as { providers?: unknown }).providers)
      ? ((answer as { providers: unknown[] }).providers)
      : undefined;
  if (list === undefined) return undefined;
  const names: string[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      if (PROVIDER_NAME.test(item)) names.push(item);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = [record.name, record.provider, record.id].find((value): value is string => typeof value === "string");
    if (name === undefined || !PROVIDER_NAME.test(name)) continue;
    const said = [record.usable, record.signedIn, record.ok, record.available].find((value): value is boolean => typeof value === "boolean");
    if (said !== false) names.push(name);
  }
  return names.map((name) => redact(name));
}

/**
 * 042 R-559: whether a fetched agent with an `usher-status` sign-in has a provider it can use, from
 * `<node> <bin entry> status --json` bounded at SIGN_IN_CHECK_BOUND_MS. `none` and `unknown` (no
 * answer in time, a failed command, an answer that is not one) are both needs-sign-in.
 */
async function signInState(agent: ConversationAgent, ports: AgentPorts): Promise<"signed-in" | "none" | "unknown"> {
  try {
    const entry = await packageBinEntry(agent, ports);
    const result = await withinBound(
      ports.exec(ports.nodePath, [entry, "status", "--json"], { timeoutMs: SIGN_IN_CHECK_BOUND_MS }),
      { code: null, stdout: "", stderr: "", timedOut: true },
      SIGN_IN_CHECK_BOUND_MS,
    );
    if (result.timedOut === true || result.code !== 0) return "unknown";
    const providers = usableProviders(result.stdout);
    if (providers === undefined) return "unknown";
    return providers.length > 0 ? "signed-in" : "none";
  } catch {
    return "unknown";
  }
}

/**
 * A fetched agent has no program to find: it needs the download (needs-install) until its pinned
 * package is in the agent folder, and always carries its notes; one whose entry checks the sign-in
 * with `usher-status` is needs-sign-in (042 R-559) until its status command names a usable provider;
 * then it is ready.
 *
 * 044: an entry of another kind is a retired one (R-590), which no caller asks about (the commands
 * refuse it first): it is `missing`, and nothing of it is looked up.
 */
export async function agentAvailability(agent: ConversationAgent, ports: AgentPorts): Promise<AgentStatus> {
  const description = describeAgent(agent);
  if (description.kind !== "fetched") return { availability: { agent, availability: "missing" } };
  const nextStep = description.signIn.nextStep["en-US"];
  const installed = await isAdapterInstalled(agent, ports);
  const notes = description.notes.length > 0 ? { notes: [...description.notes] } : {};
  if (installed && description.signIn.check === "usher-status") {
    const signIn = await signInState(agent, ports);
    if (signIn !== "signed-in") {
      return {
        availability: {
          agent,
          availability: "needs-sign-in",
          version: description.version,
          detail:
            signIn === "none"
              ? `${description.label} has no provider it can use yet. ${nextStep}`
              : `Hallpass could not check whether ${description.label} is signed in. ${nextStep}`,
          ...notes,
        },
      };
    }
  }
  return {
    availability: {
      agent,
      availability: installed ? "ready" : "needs-install",
      ...(installed ? { version: description.version } : {}),
      ...notes,
    },
  };
}

/** 024 R-374: how long one external command of the settings page's readiness check may take. */
export const READINESS_EXEC_BOUND_MS = 5_000;
/** A command that ignores its bound (its kill did not end it) still costs no more than this. */
const READINESS_GUARD_MS = 500;

export type ReadinessOptions = {
  /** The bound of each external command (default `READINESS_EXEC_BOUND_MS`); the background retry's is the sign-in check's. */
  boundMs?: number;
  /** Aborted, the check's commands end: a retry that a newer check superseded, or the broker's shutdown. */
  signal?: AbortSignal;
};

/** 024 R-374: one check run in the background after the first, and what it is bounded and stopped by. */
export type ReadinessAttempt = { boundMs: number; signal: AbortSignal };

export type ReadinessStatus = AgentStatus & {
  /**
   * 042 R-559: the sign-in check (`status --json`) did not answer within the bound - worth one retry
   * in the background at SIGN_IN_CHECK_BOUND_MS (Usher 0.1.0 took 10.4 s cold, 4-7 s warm; 0.3.0 about 1.4-2.7 s cold).
   */
  signInTimedOut?: true;
};

/** At most `bound` plus the guard, then `fallback`: a program that outlives its kill does not hold the check. */
function withinBound<T>(work: Promise<T>, fallback: T, bound = READINESS_EXEC_BOUND_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<T>((done) => {
    timer = setTimeout(() => done(fallback), bound + READINESS_GUARD_MS);
    timer.unref?.();
  });
  return Promise.race([work, guard]).finally(() => clearTimeout(timer));
}

/**
 * 024 R-374 (D-024-19, FR-397): the settings page's readiness check - `agentAvailability`, with every
 * external command bounded at 5 s instead of a launch's 15 s, plus what the page shows beside it: when
 * it ran and whether the agent's runs get the browser tools. Local facts only: no model is called. A
 * sign-in check that timed out says so (`signInTimedOut`, 042 R-559): the caller retries it once at
 * SIGN_IN_CHECK_BOUND_MS, in the background (`boundMs`).
 */
export async function checkAgentReadiness(agent: ConversationAgent, ports: AgentPorts, options: ReadinessOptions = {}): Promise<ReadinessStatus> {
  const description = describeAgent(agent);
  const bound = options.boundMs ?? READINESS_EXEC_BOUND_MS;
  const timedOut = new Set<string>();
  const bounded: AgentPorts = {
    ...ports,
    // Every command, the sign-in check (R-559) too, at this check's bound: one that runs longer is
    // retried in the background by the caller (`signInTimedOut`), so it holds no overview.
    exec: async (file, args) => {
      const missed: ExecResult = { code: null, stdout: "", stderr: "", timedOut: true };
      const execOptions: ExecOptions = { timeoutMs: bound, ...(options.signal === undefined ? {} : { signal: options.signal }) };
      const result = await withinBound(ports.exec(file, args, execOptions), missed, bound);
      if (result.timedOut === true) timedOut.add(file);
      return result;
    },
  };
  const checkedAt = new Date().toISOString();
  const status = await agentAvailability(agent, bounded);
  const availability: ConversationAgentAvailability = { ...status.availability, checkedAt };
  // 042 R-559: "could not check" because the status command ran out of time is not an answer yet.
  const signInTimedOut =
    description.kind === "fetched" &&
    description.signIn.check === "usher-status" &&
    availability.availability === "needs-sign-in" &&
    timedOut.has(ports.nodePath);
  if (description.kind === "fetched") {
    // 042 R-559: a fetched agent that takes MCP servers (Usher) gets the browser tools once it is there.
    if (!description.takesBrowserTools) availability.browserTools = "not-supported";
    else if (availability.availability === "needs-install") availability.browserTools = "needs-helper";
    else availability.browserTools = "available";
  }
  return { availability, ...(signInTimedOut ? { signInTimedOut: true as const } : {}) };
}

export type AdapterLaunchSpec = {
  command: string;
  args: string[];
  /** Added to the environment the broker passes on - not the whole environment. */
  env: Record<string, string>;
};

/**
 * The absolute path of the pinned package's `bin` entry: the bin named like the package if there is
 * one, otherwise the first; never one outside the package's folder.
 */
async function packageBinEntry(agent: ConversationAgent, ports: AgentPorts): Promise<string> {
  const description = describeAgent(agent);
  const read = await readAdapterManifest(agent, ports);
  if (!read) throw new Error(`the ${description.label} package is not installed`);
  const { manifest, packageDir } = read;
  const unscoped = requirePackage(agent).package.split("/").pop();
  const entries: [string, unknown][] =
    typeof manifest.bin === "string"
      ? [[unscoped ?? "", manifest.bin]]
      : manifest.bin && typeof manifest.bin === "object"
        ? Object.entries(manifest.bin as Record<string, unknown>)
        : [];
  const chosen = entries.find(([name]) => name === unscoped) ?? entries[0];
  const bin = typeof chosen?.[1] === "string" && chosen[1] ? chosen[1] : undefined;
  if (!bin) throw new Error("the package's package.json has no bin entry");
  const entry = pathFor(packageDir).resolve(packageDir, bin);
  if (!entry.toLowerCase().startsWith(`${packageDir.toLowerCase()}${pathFor(packageDir).sep}`)) {
    throw new Error("the package's bin entry points outside its folder");
  }
  return entry;
}

/**
 * How to start an agent, in its one launch shape (042 R-556): the broker's node on the fetched
 * package's `bin` entry with the entry's launch arguments. 044: only a fetched agent is ever started.
 */
export async function adapterLaunchSpec(agent: ConversationAgent, ports: AgentPorts): Promise<AdapterLaunchSpec> {
  const description = describeAgent(agent);
  if (description.kind !== "fetched") throw new Error(`${description.label} is not started by Hallpass`);
  const entry = await packageBinEntry(agent, ports);
  return { command: ports.nodePath, args: [entry, ...description.launchArgs], env: {} };
}

export type StartFailureVersions = {
  agent: ConversationAgent;
  tested: string;
  /** Absent when the agent's version is not known. */
  found?: string;
};

const DETAIL_MAX = 600;

/** The text of whatever a failed ACP request threw: an Error, a JSON-RPC error object or a string. */
function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const { message, data } = error as { message?: unknown; data?: unknown };
    const parts: string[] = [];
    if (typeof message === "string" && message) parts.push(message);
    if (typeof data === "string" && data) parts.push(data);
    else if (data && typeof data === "object") {
      const details = (data as { details?: unknown }).details;
      parts.push(typeof details === "string" ? details : safeJson(data));
    }
    if (parts.length > 0) return parts.join(": ");
  }
  return "";
}

const safeJson = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
};

/**
 * Map a failure at `initialize` or the first `session/new` to the error the panel shows (T534). No
 * version found is `agent-missing`; a refusal from another version than the tested one is
 * `agent-version` - "tested with X, found Y" - and one from the tested version itself is no version
 * problem (R-358): it is the start failure `agent-exited`, "<agent> <version> could not start". Each
 * carries the agent's own words, redacted (R-326) and kept within the contract's 600 characters.
 * `env` (T692, SC-161): the environment the agent ran with; no value of it is said.
 * `connectorMismatch`: the failure itself shows the agent does not fit (the modes it offers differ),
 * so it is `agent-version` whatever the version.
 */
export function classifyStartFailure(
  step: "initialize" | "session/new",
  error: unknown,
  versions: StartFailureVersions,
  env: Readonly<Record<string, string | undefined>> = {},
  connectorMismatch = false,
): ConversationError {
  const label = describeAgent(versions.agent).label;
  // Classified by the agent's own words; shown without any value of its environment.
  const raw = errorText(error);
  const said = redact(withoutEnvironmentValues(raw, env)).replace(/\s+/g, " ").trim();
  const missing = versions.found === undefined;
  const versionProblem = connectorMismatch || versions.found !== versions.tested;
  const header = missing
    ? `${label} was not found (tested with ${label} ${versions.tested}).`
    : versionProblem
      ? `Tested with ${label} ${versions.tested}, found ${versions.found}.`
      : `${label} ${versions.found} could not start.`;
  const room = DETAIL_MAX - header.length - ` The agent said (${step}): `.length;
  const body = said
    ? ` The agent said (${step}): ${said.length > room ? `${said.slice(0, Math.max(room - 3, 0))}...` : said}`
    : ` The agent gave no reason at ${step}.`;
  const code = missing ? "agent-missing" : versionProblem ? "agent-version" : "agent-exited";
  return { code, detail: `${header}${body}`.slice(0, DETAIL_MAX) };
}
