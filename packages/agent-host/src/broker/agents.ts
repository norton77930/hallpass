import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  AGENT_VERSION_RETRY_BOUND_MS,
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
import {
  HERMES_AGENT_MODE,
  hermesLaunchSettings,
  writeLaunchFiles,
  type LaunchSettings,
} from "./agent-launch-settings.js";
import { redact, withoutEnvironmentValues } from "./redact.js";
import { runCommand } from "./run-command.js";
import { WHERE_EXE } from "./windows-programs.js";
import { dotEnvNames, hermesHome, hermesKeyEnvName, userEnvironmentNames, type UserEnvironmentPorts } from "./user-environment.js";
import { joinUnder, pathFor } from "./data-path.js";

/**
 * Finding the owner's coding agent and what speaks ACP to it (019/T530, T531, T534; R-314, R-315,
 * R-322; 021 R-345, R-348). An agent is obtained one of three ways (`AgentKind`):
 *
 * - `adapter` (Claude Code): the owner has the CLI; the broker installs the slim ACP adapter
 *   beside it (install.ts) and starts the adapter with the CLI's absolute path in an environment
 *   variable, so the adapter does not need its own bundled copy;
 * - `installed` (Hermes): the owner installed a program that speaks ACP itself; the broker only finds
 *   it, checks its exact version and starts it;
 * - `fetched` (Usher, S6): an ACP package the broker fetches into the agent folder from the manifest and
 *   lockfile Hallpass ships, like an adapter, and starts under its own node.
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
  /**
   * The version Hallpass was tested with (R-315): the CLI's (adapter; later ones are accepted), the
   * program's (installed; required exactly), or the package's (fetched; pinned exactly).
   */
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
   * a run whose `hallpass` server never greeted within 10 s of that did not take the tools (Hermes).
   */
  checksBrowserTools: boolean;
  /**
   * 023 R-369: where the name of the variable the agent reads its key from is found - Hermes: its home's
   * `config.yaml`, `model.key_env` / `model.api_key_env` (user-environment.ts). Absent: not looked for.
   */
  keyNameSource?: "hermes-config";
  /** 042 R-557..R-559: how the entry keeps the agent to the browser tools. */
  lock: PanelAgentEntry["lock"];
  /** 042 R-559: how readiness learns the agent is signed in, and the owner's next step when it is not. */
  signIn: PanelAgentEntry["signIn"];
  /** 042 R-554: no longer offered in the panel; never launched. */
  retired: boolean;
};

export type AdapterDescription = DescriptionCommon & {
  kind: "adapter";
  /** npm package name of the ACP adapter, as in `agents/<agent>/package.json`. */
  package: string;
  version: string;
  /** The CLI file `where.exe` is asked for. */
  cliFile: string;
  /** How long its `npm ci` may take (R-346). */
  installTimeoutMs: number;
  /** Its `npm ci` command line (R-314, R-357). */
  npmCiArgs: readonly string[];
};

export type InstalledDescription = DescriptionCommon & {
  kind: "installed";
  /** The program `where.exe` is asked for. */
  cliFile: string;
  /** Its ACP command line after the program (R-345). */
  launchArgs: readonly string[];
  /** R-355: what it is expected to accept before its first start; the start's own answer wins. */
  expectedAccepts: ConversationAccepts;
};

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
 * R-314 / R-315: an adapter's `npm ci` leaves out its optional dependencies - the adapter's bundled CLI,
 * since the owner's own CLI is used. No install script runs either way.
 */
export const ADAPTER_NPM_CI_ARGS = ["ci", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund"] as const;

/**
 * R-357: a fetched agent keeps its optional dependencies - a package's platform native bindings are
 * optionalDependencies, and without them it cannot boot ("No usable native binding found").
 */
export const FETCHED_NPM_CI_ARGS = ["ci", "--ignore-scripts", "--no-audit", "--no-fund"] as const;

/** What an adapter's hook adds to its environment, beside the adapter's own `bin` entry (`entry`). */
export type BeforeLaunchContext = { cliPath: string; entry: string; ports: AgentPorts };

/**
 * 042 R-553 (data-model "Host-only hooks"): what the broker does for one agent beyond its entry, keyed
 * by entry id and absent for most entries - an entry with no hooks launches on its data alone.
 */
export type AgentHooks = {
  /** The version tested with; default the entry's pinned package version. An `installed` entry must have one (hooksUnmet). */
  tested?: string;
  /**
   * Which of the host's setup-step readers an `installed` entry uses (Git Bash, the program, its MCP
   * component, its key variable). Only Hermes' exists; an `installed` entry without it is not Hermes (hooksUnmet).
   */
  setupSteps?: "hermes";
  agentMode?: string;
  checksBrowserTools?: boolean;
  keyNameSource?: "hermes-config";
  notes?: readonly ConversationAgentNote[];
  /** What the panel says when the agent did not take the browser tools; default names the agent by its label. */
  browserToolsMissing?: string;
  /** Where the agent keeps its model and key, said when it could not reach its model; default `<label>'s own settings`. */
  modelSettingsAt?: string;
  /** Where the program usually is when it is not on the PATH (R-315, R-345). */
  knownLocations?: (env: AgentPorts["env"]) => string[];
  /** The environment and files the launch sets (agent-launch-settings.ts). */
  launchSettings?: (dataDir: string) => LaunchSettings;
  /** An adapter's environment: what hands it the owner's CLI. */
  beforeLaunch?: (context: BeforeLaunchContext) => Promise<Record<string, string>>;
};

const userBin = (env: AgentPorts["env"], file: string) => (env.USERPROFILE ? [win32.join(env.USERPROFILE, ".local", "bin", file)] : []);

/**
 * The shipped agents' hooks. Claude Code: R-557's lock was measured on 2.1.330 (the entry's
 * `minVersion`), so that is the version it was tested with; its adapter gets the CLI's absolute path
 * in `CLAUDE_CODE_EXECUTABLE` (R-315). Hermes (R-347, R-558): `default` under the one managed layer.
 * Retired entries (Codex, DeepSeek; R-554) have none: they are never launched.
 */
const AGENT_HOOKS: Readonly<Partial<Record<string, AgentHooks>>> = {
  "claude-code": {
    tested: "2.1.330",
    agentMode: "default",
    knownLocations: (env) => userBin(env, "claude.exe"),
    beforeLaunch: async ({ cliPath }) => ({ CLAUDE_CODE_EXECUTABLE: cliPath }),
    modelSettingsAt: "Claude Code's own sign-in and model settings",
  },
  hermes: {
    tested: "0.22.2",
    setupSteps: "hermes",
    agentMode: HERMES_AGENT_MODE,
    checksBrowserTools: true,
    keyNameSource: "hermes-config",
    browserToolsMissing:
      "Hermes did not take Hallpass's browser tools, so it cannot use this browser. Hermes needs its optional MCP component for them: add it to your Hermes installation, then start a new conversation.",
    modelSettingsAt: "Hermes' own settings (run `hermes model` in a terminal; they live in %LOCALAPPDATA%\\hermes, or HERMES_HOME if set)",
    knownLocations: (env) => userBin(env, "hermes.exe"),
    launchSettings: hermesLaunchSettings,
  },
};

/** An entry's description: its data, with its hooks where it has them. */
function descriptionOf(entry: PanelAgentEntry, hooks: AgentHooks): AgentDescription {
  const common: DescriptionCommon = {
    id: entry.id,
    label: entry.names["en-US"],
    tested: hooks.tested ?? (entry.obtain.kind === "installed" ? "" : entry.obtain.version),
    ...(hooks.agentMode === undefined ? {} : { agentMode: hooks.agentMode }),
    continueWith: entry.continueWith === "load" ? "session/load" : "session/resume",
    takesBrowserTools: entry.takesBrowserTools,
    checksBrowserTools: hooks.checksBrowserTools ?? false,
    ...(hooks.keyNameSource === undefined ? {} : { keyNameSource: hooks.keyNameSource }),
    lock: entry.lock,
    signIn: entry.signIn,
    retired: entry.retired !== undefined,
  };
  const accepts = entry.start.expectedAccepts ?? { image: false, context: false };
  const launchArgs = entry.start.launchArgs ?? [];
  switch (entry.obtain.kind) {
    case "adapter":
      return {
        ...common,
        kind: "adapter",
        package: entry.obtain.package,
        version: entry.obtain.version,
        cliFile: entry.start.cliFile ?? entry.id,
        installTimeoutMs: entry.obtain.installTimeoutMs,
        npmCiArgs: ADAPTER_NPM_CI_ARGS,
      };
    case "installed":
      return { ...common, kind: "installed", cliFile: entry.start.cliFile ?? entry.id, launchArgs, expectedAccepts: accepts };
    case "fetched":
      return {
        ...common,
        kind: "fetched",
        package: entry.obtain.package,
        version: entry.obtain.version,
        launchArgs,
        installTimeoutMs: entry.obtain.installTimeoutMs,
        npmCiArgs: FETCHED_NPM_CI_ARGS,
        expectedAccepts: accepts,
        notes: hooks.notes ?? [],
      };
  }
}

/** TEST ONLY (T1145): entries a test injected, looked up before the shipped ones. */
const injectedEntries = new Map<string, { entry: PanelAgentEntry; hooks: AgentHooks }>();

/**
 * TEST ONLY - the host never calls this (T1145, R-553). Adds `entry` (and its `hooks`) to the lookup
 * under its id, ahead of the shipped entries, so a test drives the broker's paths for an entry
 * shape no shipped entry has yet (Usher's: fetched, with the browser tools, `usher-status`
 * sign-in) through the same lookup every caller uses. The id need not be a shipped one: cast it to
 * `ConversationAgent` to pass it in. Returns the undo; call it in `afterEach`.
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

/** The host hooks of `agent`, none when it has none. */
export function agentHooks(agent: ConversationAgent): AgentHooks {
  return injectedEntries.get(agent)?.hooks ?? AGENT_HOOKS[agent] ?? {};
}

/** 042 R-553: the description of `agent` - its entry (contracts `panel-agents.ts`) and its host hooks. */
export function describeAgent(agent: ConversationAgent): AgentDescription {
  return descriptionOf(agentEntry(agent), agentHooks(agent));
}

/** 042 R-554: the entry is retired - its conversations are read-only and it is never launched. */
export function isRetired(agent: ConversationAgent): boolean {
  return agentEntry(agent).retired !== undefined;
}

/**
 * 042 R-558 (architecture review N2): the one place a lock that needs the host is checked - an entry
 * locked `hermes-managed` without the hook that writes its managed layer would start unlocked, so it
 * is not started at all. Answers why, or undefined when the lock can be applied.
 */
export function lockUnmet(agent: ConversationAgent): string | undefined {
  if (agentEntry(agent).lock.kind === "hermes-managed" && agentHooks(agent).launchSettings === undefined) {
    return `Hallpass cannot keep ${agentEntry(agent).names["en-US"]} to the browser tools, so it was not started.`;
  }
  return undefined;
}

/**
 * 042 T1177 F4 (architecture review I2): the one place an `installed` entry's host hooks are checked. What
 * the host does for an installed program - the version it was tested with, the setup steps, the Git Bash
 * note - is Hermes'; an installed entry without those hooks is never treated as Hermes: it is not ready
 * and is not started. Answers why, or undefined when the hooks are there (and for every other kind).
 */
export function hooksUnmet(agent: ConversationAgent): string | undefined {
  const entry = agentEntry(agent);
  if (entry.obtain.kind !== "installed") return undefined;
  const hooks = agentHooks(agent);
  if (hooks.tested !== undefined && hooks.setupSteps !== undefined) return undefined;
  return `Hallpass cannot check ${entry.names["en-US"]} on this computer yet, so it was not started.`;
}

/** The launch settings of `agent` (agent-launch-settings.ts): none unless its hooks say. */
export function launchSettings(agent: ConversationAgent, dataDir: string): LaunchSettings {
  return agentHooks(agent).launchSettings?.(dataDir) ?? { env: {}, files: [] };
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
  CONVERSATION_AGENTS.map((agent) => [agent, descriptionOf(panelAgentEntry(agent), AGENT_HOOKS[agent] ?? {})]),
) as unknown as ShippedDescriptions;

/** The versions each agent was tested with (R-315, R-345); for the messages. */
export const TESTED_AGENT_VERSIONS: Readonly<Record<ConversationAgent, string>> = Object.fromEntries(
  CONVERSATION_AGENTS.map((agent) => [agent, AGENT_DESCRIPTIONS[agent].tested]),
) as Record<ConversationAgent, string>;

/** The npm package an agent's folder holds (adapter, fetched); undefined for an installed program. */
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
  env: {
    USERPROFILE?: string | undefined;
    APPDATA?: string | undefined;
    /** Where Git for Windows usually is (R-348). */
    ProgramFiles?: string | undefined;
    /** cmd.exe, for an agent program that is a batch file. */
    ComSpec?: string | undefined;
  };
  /** The node that runs the adapter: the broker's own (`process.execPath`). */
  nodePath: string;
  fs: {
    exists(path: string): Promise<boolean>;
    readText(path: string): Promise<string>;
    /** Replace the file whole (write beside it, then rename), creating its folder. */
    writeText(path: string, text: string): Promise<void>;
  };
  /** Run `file args` to the end. May reject when the file cannot be started. */
  exec(file: string, args: string[], options?: ExecOptions): Promise<ExecResult>;
};

/** The bound of an external command a launch runs (`where.exe`, `--version` before a start). */
export const LAUNCH_EXEC_BOUND_MS = 15_000;

/** The real machine. */
export function defaultAgentPorts(env: NodeJS.ProcessEnv = process.env): AgentPorts {
  return {
    dataDir: hostDataDirectory(env),
    env: { USERPROFILE: env.USERPROFILE, APPDATA: env.APPDATA, ProgramFiles: env.ProgramFiles, ComSpec: env.ComSpec },
    nodePath: process.execPath,
    fs: {
      exists: (path) =>
        access(path).then(
          () => true,
          () => false,
        ),
      readText: (path) => readFile(path, "utf8"),
      writeText: async (path, text) => {
        await mkdir(pathFor(path).dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        try {
          await writeFile(temp, text, "utf8");
          await rename(temp, path);
        } finally {
          await rm(temp, { force: true }).catch(() => undefined);
        }
      },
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
 * `npm ci` tree (an adapter or a fetched agent), renamed into place whole, so complete. A newer
 * install stays where its `npm ci` ran and `installPointerPath` names it (R-362);
 * `installedAdapterDirectory` says which one is the install. An installed program has none: this
 * throws for it.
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

/** The first semver in a CLI's `--version` output (`2.1.302 (Claude Code)`). */
export function parseVersion(text: string): string | undefined {
  return /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(text)?.[0];
}

/** A path later handed to cmd.exe must not carry a quote or a percent sign (run-command.ts). */
const shellSafe = (path: string) => !/["%\r\n\0]/.test(path);

/** Where the program usually is when it is not on the PATH (R-315, R-345). */
function knownLocations(agent: ConversationAgent, env: AgentPorts["env"]): string[] {
  return agentHooks(agent).knownLocations?.(env) ?? [];
}

/** `where.exe <name>`, the lines it printed; none when it fails or cannot run. */
async function whereAll(name: string, ports: AgentPorts): Promise<string[]> {
  try {
    const where = await ports.exec(WHERE_EXE, [name]);
    if (where.code === 0) return where.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    // where.exe missing or blocked: the known locations are the only route left.
  }
  return [];
}

/**
 * The absolute path of the owner's CLI or program: `where.exe` on the PATH first, then the known
 * per-user locations (R-315, R-345). Undefined means it is not installed as far as the broker can
 * tell - and always for a fetched agent, which has no program of the owner's.
 */
export async function discoverCli(agent: ConversationAgent, ports: AgentPorts): Promise<string | undefined> {
  const description = describeAgent(agent);
  if (description.kind === "fetched") return undefined;
  const found = await whereAll(description.cliFile, ports);
  for (const candidate of [...found, ...knownLocations(agent, ports.env)]) {
    if (shellSafe(candidate) && (await ports.fs.exists(candidate))) return candidate;
  }
  return undefined;
}

/** A bash that is Git for Windows' own (`...\Git\bin\bash.exe`, `...\Git\usr\bin\bash.exe`), not WSL's launcher. */
const GIT_BASH = /\\Git\\(?:usr\\)?bin\\bash\.exe$/i;

/**
 * R-348: whether Git Bash is on this machine - Hermes' command tool needs it. A `bash` on the PATH
 * counts only inside a Git install; otherwise `%ProgramFiles%\Git\bin\bash.exe`.
 */
export async function findGitBash(ports: AgentPorts): Promise<string | undefined> {
  const fallback = ports.env.ProgramFiles ? [win32.join(ports.env.ProgramFiles, "Git", "bin", "bash.exe")] : [];
  for (const candidate of [...(await whereAll("bash", ports)).filter((line) => GIT_BASH.test(line)), ...fallback]) {
    if (await ports.fs.exists(candidate)) return candidate;
  }
  return undefined;
}

/** `<cli> --version`, parsed; undefined when it fails, times out or prints nothing like a version. */
export async function readCliVersion(cliPath: string, ports: AgentPorts): Promise<string | undefined> {
  try {
    const result = await ports.exec(cliPath, ["--version"]);
    if (result.code !== 0) return undefined;
    return parseVersion(result.stdout) ?? parseVersion(result.stderr);
  } catch {
    return undefined;
  }
}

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
  /** Present whenever the CLI or program was found. Never sent to the panel. */
  cliPath?: string;
};

/** -1, 0 or 1 as `a` is below, at or above `b`; a pre-release is below its release. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) => {
    const [core = "", pre] = version.split("-", 2);
    return { numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0), pre };
  };
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.numbers.length, right.numbers.length); index++) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (left.pre === right.pre) return 0;
  if (left.pre === undefined) return 1;
  if (right.pre === undefined) return -1;
  return left.pre < right.pre ? -1 : 1;
}

/**
 * 042 R-559: how long `<cli> status --json` may take before the sign-in is "could not check". Measured
 * on Usher 0.1.0 (042): the first run after a download took 10.4 s, then 7.3, 6.3 and 4.4 s, so 10 s
 * made every fresh download read Needs sign-in. Usher 0.3.0 (one bundle) answers in about 1.4-2.7 s
 * cold, inside the 5 s readiness bound; the 30 s retry stays for a busy machine and for other entries
 * with a status check. 30 s is AGENT_VERSION_RETRY_BOUND_MS, the bound of the
 * other slow-start command. The settings page's readiness check asks it at READINESS_EXEC_BOUND_MS, so
 * it holds no overview, and retries a miss in the background at this bound (`signInTimedOut`).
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
 * missing (no CLI) | version-problem (found, but `--version` gives nothing usable) | needs-install
 * (the pinned adapter is not there) | needs-sign-in (042 R-559) | ready. A CLI newer than the tested
 * one is still ready: there is no hard range, a start failure is what says "different version"
 * (classifyStartFailure) - except below the floor of a Claude Code lock (R-557: the version the lock
 * was measured on, the entry's `minVersion`), which is a version problem, as is a version that cannot
 * be read: the lock is not trusted on a version it was not measured on, so the agent is not started.
 *
 * 021: an installed program (Hermes) must be exactly the tested version - another one is a version
 * problem naming both - and needs nothing downloaded; without Git Bash it stays ready with the
 * `git-missing` note (R-348). A fetched agent has no program to find: it needs the download until its
 * pinned package is in the agent folder, and always carries its notes; one whose entry checks the
 * sign-in with `usher-status` is needs-sign-in until its status command names a usable provider.
 */
export async function agentAvailability(agent: ConversationAgent, ports: AgentPorts): Promise<AgentStatus> {
  const description = describeAgent(agent);
  const nextStep = description.signIn.nextStep["en-US"];
  // T1177 F4: an installed entry without its host hooks is not judged by Hermes' rules - it is not ready.
  const unmet = hooksUnmet(agent);
  if (unmet !== undefined) return { availability: { agent, availability: "version-problem", detail: unmet } };
  if (description.kind === "fetched") {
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
  const cliPath = await discoverCli(agent, ports);
  if (!cliPath) return { availability: { agent, availability: "missing" } };
  const version = await readCliVersion(cliPath, ports);
  const floor = description.lock.kind === "claude-tool-list" ? description.lock.minVersion : undefined;
  const update = `Update ${description.label} to ${floor} or later, then check again.`;
  if (!version) {
    return {
      availability: {
        agent,
        availability: "version-problem",
        detail: `${description.label} was found, but \`--version\` did not print a version number.${floor === undefined ? "" : ` ${update}`}`,
      },
      cliPath,
    };
  }
  if (floor !== undefined && compareVersions(version, floor) < 0) {
    return {
      availability: {
        agent,
        availability: "version-problem",
        version,
        detail: `Hallpass keeps ${description.label} to the browser tools from ${description.label} ${floor} on; this computer has ${description.label} ${version}. ${update}`,
      },
      cliPath,
    };
  }
  if (description.kind === "installed") {
    if (version !== description.tested) {
      return {
        availability: {
          agent,
          availability: "version-problem",
          version,
          detail: `Hallpass works with ${description.label} ${description.tested}; this computer has ${description.label} ${version}.`,
        },
        cliPath,
      };
    }
    const gitMissing = (await findGitBash(ports)) === undefined;
    return { availability: { agent, availability: "ready", version, ...(gitMissing ? { notes: ["git-missing"] } : {}) }, cliPath };
  }
  const installed = await isAdapterInstalled(agent, ports);
  return { availability: { agent, availability: installed ? "ready" : "needs-install", version }, cliPath };
}

/** 024 R-374: how long one external command of the settings page's readiness check may take. */
export const READINESS_EXEC_BOUND_MS = 5_000;
/** #25: the background retry of a `--version` that missed READINESS_EXEC_BOUND_MS (the contract's bound). */
export const VERSION_RETRY_BOUND_MS = AGENT_VERSION_RETRY_BOUND_MS;
/** A command that ignores its bound (its kill did not end it) still costs no more than this. */
const READINESS_GUARD_MS = 500;

export type ReadinessOptions = {
  /** The environment this broker was started with: where Hermes' home is, whether the browser has its key variable. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Hermes' settings and the user's environment names (023 R-369); default: the real ones, bounded at 5 s. */
  userEnvironment?: UserEnvironmentPorts;
  /** The bound of each external command (default `READINESS_EXEC_BOUND_MS`); the background retry's is the launch's. */
  boundMs?: number;
  /** Aborted, the check's commands end: a retry that a newer check superseded, or the broker's shutdown. */
  signal?: AbortSignal;
};

/** 024 R-374: one check run in the background after the first, and what it is bounded and stopped by. */
export type ReadinessAttempt = { boundMs: number; signal: AbortSignal };

export type ReadinessStatus = AgentStatus & {
  /**
   * 024 R-374: the program was found, but its `--version` did not answer within the bound - worth
   * one retry in the background at VERSION_RETRY_BOUND_MS (a slow `hermes --version` takes 6-11 s,
   * T794; a busy machine's, more than 15 s - #25).
   */
  versionTimedOut?: true;
  /**
   * 042 R-559: the sign-in check (`status --json`) did not answer within the bound - worth one retry
   * in the background at SIGN_IN_CHECK_BOUND_MS (Usher 0.1.0 took 10.4 s cold, 4-7 s warm; 0.3.0 about 1.4-2.7 s cold).
   */
  signInTimedOut?: true;
};

const boundedUserEnvironment: UserEnvironmentPorts = {
  readText: (path) => readFile(path, "utf8"),
  run: async (file, args, options) => {
    const { code, stdout } = await runCommand(file, args, {
      timeoutMs: READINESS_EXEC_BOUND_MS,
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    return { code, stdout };
  },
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

/** A program `where.exe` or a known location names, that is there, but whose path cmd.exe would misread. */
async function refusedCli(agent: ConversationAgent, ports: AgentPorts): Promise<boolean> {
  const description = describeAgent(agent);
  if (description.kind === "fetched") return false;
  for (const candidate of [...(await whereAll(description.cliFile, ports)), ...knownLocations(agent, ports.env)]) {
    if (!shellSafe(candidate) && (await ports.fs.exists(candidate))) return true;
  }
  return false;
}

/** Hermes' optional MCP component (`mcp`, its browser tools' client): in the program's own environment. */
function mcpComponentLocations(cliPath: string, env: AgentPorts["env"]): string[] {
  const inEnvironment = win32.join(win32.dirname(cliPath), "..", "Lib", "site-packages", "mcp", "__init__.py");
  const uvTool = env.APPDATA ? [win32.join(env.APPDATA, "uv", "tools", "hermes-agent", "Lib", "site-packages", "mcp", "__init__.py")] : [];
  return [win32.resolve(inEnvironment), ...uvTool];
}

async function anyExists(paths: readonly string[], ports: AgentPorts): Promise<boolean> {
  const found = await Promise.all(paths.map((path) => ports.fs.exists(path)));
  return found.includes(true);
}

/**
 * Hermes' setup steps (frames.md, in `CONVERSATION_SETUP_STEPS` order): Git Bash, Hermes itself, its MCP
 * component, the key variable it names, and whether the browser was started after that variable was set.
 * The key steps are names only (user-environment.ts): with no variable named there is nothing to set up.
 */
async function hermesSetupSteps(
  status: AgentStatus,
  ports: AgentPorts,
  options: ReadinessOptions,
): Promise<{ steps: NonNullable<ConversationAgentAvailability["setupSteps"]>; mcp: boolean }> {
  const env = options.env ?? {};
  const userEnvironment = options.userEnvironment ?? boundedUserEnvironment;
  const home = hermesHome(env);
  const keyName = async (): Promise<{ inBrowser: boolean; set: boolean }> => {
    if (home === undefined) return { inBrowser: true, set: true };
    const config = await withinBound(userEnvironment.readText(win32.join(home, "config.yaml")).catch(() => undefined), undefined);
    const name = config === undefined ? undefined : hermesKeyEnvName(config);
    if (name === undefined) return { inBrowser: true, set: true };
    const same = (other: string) => other.toUpperCase() === name.toUpperCase();
    const dotEnv = await withinBound(userEnvironment.readText(win32.join(home, ".env")).catch(() => ""), "");
    const inBrowser = Object.keys(env).some((key) => same(key) && env[key] !== undefined) || dotEnvNames(dotEnv).some(same);
    if (inBrowser) return { inBrowser, set: true };
    const userNames = await withinBound(userEnvironmentNames(userEnvironment, options.signal), []);
    return { inBrowser, set: userNames.some(same) };
  };
  const [git, mcp, key] = await Promise.all([
    findGitBash(ports),
    status.cliPath === undefined ? Promise.resolve(false) : anyExists(mcpComponentLocations(status.cliPath, ports.env), ports),
    keyName(),
  ]);
  return {
    mcp,
    steps: [
      { step: "git", found: git !== undefined },
      { step: "hermes", found: status.availability.availability === "ready" },
      { step: "mcp-component", found: mcp },
      { step: "key-variable", found: key.set },
      { step: "browser-restart", found: key.inBrowser },
    ],
  };
}

/**
 * 024 R-374 (D-024-19, FR-397): the settings page's readiness check - `agentAvailability`, with every
 * external command bounded at 5 s instead of a launch's 15 s, plus what the page shows beside it: when
 * it ran, Hermes' setup steps, and whether the agent's runs get the browser tools. Local facts only: a
 * program is asked `--version` and nothing else, so no model is called. A program that does not answer
 * in time is Not installed ("did not answer"); a program at a path Hallpass will not hand to cmd.exe is
 * Not installed with that reason, never with the path. Run per agent in parallel by the caller, so one
 * hung program costs only its own row. A found program whose `--version` timed out says so
 * (`versionTimedOut`): the caller retries it once at VERSION_RETRY_BOUND_MS, in the background (`boundMs`).
 * Likewise a sign-in check that timed out (`signInTimedOut`, 042 R-559), retried at SIGN_IN_CHECK_BOUND_MS.
 */
export async function checkAgentReadiness(agent: ConversationAgent, ports: AgentPorts, options: ReadinessOptions = {}): Promise<ReadinessStatus> {
  const description = describeAgent(agent);
  const bound = options.boundMs ?? READINESS_EXEC_BOUND_MS;
  const timedOut = new Set<string>();
  const bounded: AgentPorts = {
    ...ports,
    // Every command, the sign-in check (R-559) too, at this check's bound: one that runs longer is
    // retried in the background by the caller (`versionTimedOut`, `signInTimedOut`), so it holds no overview.
    exec: async (file, args) => {
      const callBound = bound;
      const missed: ExecResult = { code: null, stdout: "", stderr: "", timedOut: true };
      const execOptions: ExecOptions = { timeoutMs: callBound, ...(options.signal === undefined ? {} : { signal: options.signal }) };
      const result = await withinBound(ports.exec(file, args, execOptions), missed, callBound);
      if (result.timedOut === true) timedOut.add(file);
      return result;
    },
  };
  const checkedAt = new Date().toISOString();
  const status = await agentAvailability(agent, bounded);
  let availability: ConversationAgentAvailability = { ...status.availability };
  if (availability.availability === "missing" && (await refusedCli(agent, bounded))) {
    availability.detail = `${description.label} was found in a folder whose name has a quote, a percent sign or a line break; Hallpass will not run it from there.`;
  }
  const versionTimedOut = availability.availability === "version-problem" && status.cliPath !== undefined && timedOut.has(status.cliPath);
  if (versionTimedOut) {
    availability = {
      agent,
      availability: "version-problem",
      detail: `${description.label} was found, but did not answer \`--version\` within ${bound / 1000} s.`,
    };
  }
  // 042 R-559: "could not check" because the status command ran out of time is not an answer yet.
  const signInTimedOut =
    description.kind === "fetched" &&
    description.signIn.check === "usher-status" &&
    availability.availability === "needs-sign-in" &&
    timedOut.has(ports.nodePath);
  availability.checkedAt = checkedAt;
  if (description.kind === "fetched") {
    // 042 R-559: a fetched agent that takes MCP servers (Usher) gets the browser tools once it is there.
    if (!description.takesBrowserTools) availability.browserTools = "not-supported";
    else if (availability.availability === "needs-install") availability.browserTools = "needs-helper";
    else availability.browserTools = "available";
  } else if (description.kind === "adapter") {
    if (availability.availability === "needs-install") availability.browserTools = "needs-helper";
    if (availability.availability === "ready") availability.browserTools = "available";
  } else if (agentHooks(agent).setupSteps === "hermes") {
    const { steps, mcp } = await hermesSetupSteps(status, bounded, options);
    availability.setupSteps = steps;
    if (status.cliPath !== undefined) availability.browserTools = mcp ? "available" : "missing-component";
  }
  return {
    availability,
    ...(status.cliPath === undefined ? {} : { cliPath: status.cliPath }),
    ...(versionTimedOut ? { versionTimedOut: true as const } : {}),
    ...(signInTimedOut ? { signInTimedOut: true as const } : {}),
  };
}

export type AdapterLaunchSpec = {
  command: string;
  args: string[];
  /** Added to the environment the broker passes on - not the whole environment. */
  env: Record<string, string>;
  /**
   * The arguments are one command line already quoted for cmd.exe (a batch-file program, as
   * run-command.ts starts one): spawn them with `windowsVerbatimArguments`.
   */
  windowsVerbatimArguments?: true;
};

const isBatch = (file: string) => /\.(cmd|bat)$/i.test(file);

/**
 * A program's own command line: the program itself, or - for a `.cmd` / `.bat`, which Node refuses
 * to spawn without a shell since 20.12 (CVE-2024-27980) - `cmd.exe /d /s /c "<file> <args>"` with
 * verbatim arguments, exactly as run-command.ts builds it. `discoverCli` already refused a path with a
 * quote, a percent sign or a line break, and the arguments are fixed ones.
 */
function programLaunch(file: string, args: readonly string[], env: Record<string, string>, ports: AgentPorts): AdapterLaunchSpec {
  if (!isBatch(file)) return { command: file, args: [...args], env };
  if ([file, ...args].some((part) => !shellSafe(part))) throw new Error("refusing to pass a quote, percent sign or line break to cmd.exe");
  const quote = (part: string) => (/[\s&|<>^()]/.test(part) ? `"${part}"` : part);
  return {
    command: ports.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${[file, ...args].map(quote).join(" ")}"`],
    env,
    windowsVerbatimArguments: true,
  };
}

/**
 * The absolute path of the pinned package's `bin` entry (an adapter or a fetched agent): the bin named
 * like the package if there is one, otherwise the first; never one outside the package's folder.
 */
async function packageBinEntry(agent: ConversationAgent, ports: AgentPorts): Promise<string> {
  const description = describeAgent(agent);
  const read = await readAdapterManifest(agent, ports);
  if (!read) {
    throw new Error(`the ${description.label} ${description.kind === "adapter" ? "adapter" : "package"} is not installed`);
  }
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
  if (!bin) throw new Error("the adapter's package.json has no bin entry");
  const entry = pathFor(packageDir).resolve(packageDir, bin);
  if (!entry.toLowerCase().startsWith(`${packageDir.toLowerCase()}${pathFor(packageDir).sep}`)) {
    throw new Error("the adapter's bin entry points outside the adapter folder");
  }
  return entry;
}

/**
 * How to start an agent, in its one launch shape (042 R-556).
 *
 * - An adapter: the broker's node on the adapter's `bin` entry, with the environment its hook adds -
 *   Claude Code's CLI's absolute path in `CLAUDE_CODE_EXECUTABLE` (R-315).
 * - An installed program (Hermes): the program itself, after its launch files are written, with the
 *   environment its launch settings add (the managed layer, R-558).
 * - A fetched agent: the broker's node on the fetched package's `bin` entry with the entry's launch
 *   arguments and its launch settings.
 */
export async function adapterLaunchSpec(agent: ConversationAgent, cliPath: string | undefined, ports: AgentPorts): Promise<AdapterLaunchSpec> {
  const description = describeAgent(agent);
  const settings = launchSettings(agent, ports.dataDir);
  if (description.kind === "installed") {
    if (cliPath === undefined) throw new Error(`${description.label} was not found`);
    await writeLaunchFiles(settings.files, ports.fs);
    return programLaunch(cliPath, description.launchArgs, { ...settings.env }, ports);
  }
  if (description.kind === "adapter" && cliPath === undefined) throw new Error(`${description.label} was not found`);
  const entry = await packageBinEntry(agent, ports);
  if (description.kind === "fetched") {
    await writeLaunchFiles(settings.files, ports.fs);
    return { command: ports.nodePath, args: [entry, ...description.launchArgs], env: { ...settings.env } };
  }
  if (cliPath === undefined) throw new Error(`${description.label} was not found`);
  const hook = agentHooks(agent).beforeLaunch;
  const env = hook === undefined ? {} : await hook({ cliPath, entry, ports });
  return { command: ports.nodePath, args: [entry], env: { ...settings.env, ...env } };
}

export type StartFailureVersions = {
  agent: ConversationAgent;
  tested: string;
  /** Absent when no CLI was found to hand the adapter. */
  found?: string;
};

/** What the adapters say when they were not given a usable executable (R-315 evidence). */
const MISSING_EXECUTABLE = /native binary not found|CLAUDE_CODE_EXECUTABLE|missing optional dependency/i;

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
 * Map a failure at `initialize` or the first `session/new` to the error the panel shows (T534,
 * R-315). No CLI to hand the adapter, or the adapter saying it has no usable executable, is
 * `agent-missing`; a refusal from another version than the tested one is `agent-version` - "tested
 * with X, found Y" - and one from the tested version itself is no version problem (R-358): it is the
 * start failure `agent-exited`, "<agent> <version> could not start". Each carries the agent's own
 * words, redacted (R-326) and kept within the contract's 600 characters.
 * `env` (T692, SC-161): the environment the agent ran with; no value of it is said.
 * `connectorMismatch`: the failure itself shows the connector does not fit (the modes it offers
 * differ), so it is `agent-version` whatever the version.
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
  const missing = versions.found === undefined || MISSING_EXECUTABLE.test(raw);
  const versionProblem = connectorMismatch || versions.found !== versions.tested;
  const header = missing
    ? versions.found === undefined
      ? `${label} was not found (tested with ${label} ${versions.tested}).`
      : `${label} ${versions.found} could not be used by the connector (tested with ${versions.tested}).`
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
