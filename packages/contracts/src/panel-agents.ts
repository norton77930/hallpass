import { z } from "zod";

/**
 * 042 R-553 - one shipped entry per agent the side panel has ever run (data-model.md "Panel agent
 * entry", contracts/panel-agent-entry.md). The extension, the settings page and the broker read the
 * same entries; `CONVERSATION_AGENTS` (conversation.ts) is derived from their ids, so the id list and
 * the data cannot drift.
 *
 * Only data lives here: no Node or Chrome import. What spawns processes or writes files - the host's
 * `launchSettings` (Hermes' managed layer) and `beforeLaunch` hooks - stays in the agent host, keyed by
 * entry id, absent for most entries.
 *
 * R-554: a retired entry is never offered or launched, and its id still parses in stored data.
 * Users cannot add entries (FR-597): nothing reads one from a file, a setting or a message.
 */

const text = z.string().min(1).max(600);
const localeSchema = <T extends z.ZodType>(value: T) => z.strictObject({ "en-US": value, "zh-TW": value });

/** An exact npm version, as pinned in the agent's manifest folder. */
const exactVersionSchema = z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/u, { message: "expected an exact version" });

const downloadedShape = {
  package: z.string().min(1).max(214),
  version: exactVersionSchema,
  /** For the owner's eyes ("60 MB"). */
  downloadSize: z.string().min(1).max(40),
  /** How long its `npm ci` may take (021 R-346). */
  installTimeoutMs: z.number().int().positive(),
};

/** How the agent reaches the machine: a Hallpass-fetched ACP adapter, the owner's own install, or a fetched agent. */
export const panelAgentObtainSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("adapter"), ...downloadedShape }),
  z.strictObject({ kind: z.literal("installed") }),
  z.strictObject({ kind: z.literal("fetched"), ...downloadedShape }),
]);

/**
 * What keeps the agent to the browser tools (R-557..R-559). `none` describes a retired entry that never
 * had one; an offered entry may not carry it.
 */
export const panelAgentLockSchema = z.discriminatedUnion("kind", [
  /** R-557: the lowest Claude Code version the lock was measured on; below it readiness is `version-problem`. */
  z.strictObject({ kind: z.literal("claude-tool-list"), minVersion: exactVersionSchema }),
  z.strictObject({ kind: z.literal("hermes-managed") }),
  z.strictObject({ kind: z.literal("browser-only-by-build") }),
  z.strictObject({ kind: z.literal("none") }),
]);

export const panelAgentEntrySchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u, { message: "expected a lower-case id" }),
  names: localeSchema(z.string().min(1).max(60)),
  /** Short notes said beside the agent; the same count in both locales. */
  notes: localeSchema(z.array(text).max(8)),
  /** One character, unique across entries (the agent mark in menus and the drawer). */
  mark: z.string().regex(/^.$/u, { message: "expected one character" }),
  obtain: panelAgentObtainSchema,
  /** As in the 021 descriptions. */
  start: z.strictObject({
    cliFile: z.string().min(1).max(120).optional(),
    launchArgs: z.array(z.string().min(1).max(120)).max(16).optional(),
    expectedAccepts: z.strictObject({ image: z.boolean(), context: z.boolean() }).optional(),
  }),
  /** How a stopped conversation continues: `session/load` (replay) or `session/resume`. */
  continueWith: z.enum(["load", "resume"]),
  lock: panelAgentLockSchema,
  /** Every offered entry takes them; a retired entry keeps its old value. */
  takesBrowserTools: z.boolean(),
  /** R-559: how readiness learns the agent is signed in, and what the owner is told to do when it is not. */
  signIn: z.strictObject({
    check: z.enum(["usher-status", "none"]),
    nextStep: localeSchema(text),
    /** 044 R-596: the terminal command the first-open card shows and copies; the same in every locale. */
    command: z.string().min(1).max(200).optional(),
  }),
  /**
   * 042 R-560, FR-599: the entry is a first-open candidate - on a first open the panel selects the first
   * such entry, in entry order, that is ready, else shows the setup card. Compile-time data only: it is
   * never sent between the extension and the host. Absent means not a candidate.
   */
  firstOpen: z.boolean().optional(),
  /** R-554: no longer offered in the panel; the agent still reaches Hallpass over MCP. */
  retired: z.strictObject({ since: exactVersionSchema, route: z.literal("mcp") }).optional(),
  /** FR-598: reserved, unused. */
  profile: z
    .strictObject({
      source: z.string().min(1).max(200).optional(),
      version: z.string().min(1).max(64).optional(),
      signature: z.string().min(1).max(1024).optional(),
    })
    .optional(),
});
export type PanelAgentEntry = z.infer<typeof panelAgentEntrySchema>;

const TEN_MINUTES = 10 * 60 * 1000;

/** Keeps each entry's literal `id` while checking the rest against the entry type. */
function defineEntries<const T extends readonly PanelAgentEntry[]>(entries: T): T {
  return entries;
}

/** The shipped entries, in the panel's list order and the default-agent fallback order. */
export const PANEL_AGENT_ENTRIES = defineEntries([
  {
    id: "claude-code",
    names: { "en-US": "Claude Code", "zh-TW": "Claude Code" },
    notes: { "en-US": [], "zh-TW": [] },
    mark: "C",
    obtain: {
      kind: "adapter",
      package: "@agentclientprotocol/claude-agent-acp",
      version: "0.81.2",
      downloadSize: "60 MB",
      installTimeoutMs: TEN_MINUTES,
    },
    start: { cliFile: "claude.exe" },
    continueWith: "load",
    lock: { kind: "claude-tool-list", minVersion: "2.1.330" },
    takesBrowserTools: true,
    // 042 R-560, FR-599: locked Claude Code is the first thing a first open selects.
    firstOpen: true,
    signIn: {
      check: "none",
      nextStep: {
        "en-US": "Sign in to Claude Code in a terminal (run claude), then check again.",
        "zh-TW": "請在終端機登入 Claude Code（執行 claude），然後再檢查一次。",
      },
    },
    // 044 R-590: Claude Code reaches Hallpass over MCP; the side panel runs Usher alone.
    retired: { since: "0.29.0", route: "mcp" },
  },
  {
    id: "usher",
    names: { "en-US": "Usher", "zh-TW": "Usher" },
    notes: {
      "en-US": [
        "Usher is a browser-only agent: it has no file, search or shell tools. It uses its own model key; Hallpass never asks for or stores a key.",
      ],
      "zh-TW": [
        "Usher 是只能操作瀏覽器的代理：它沒有檔案、搜尋或命令列工具。它使用自己的模型金鑰；Hallpass 不會要求或儲存任何金鑰。",
      ],
    },
    mark: "U",
    obtain: {
      kind: "fetched",
      package: "@norton77930/usher",
      version: "0.3.0",
      downloadSize: "19 MB",
      installTimeoutMs: TEN_MINUTES,
    },
    // Its bin `usher`, with no arguments, serves ACP on stdio. Since 0.2.0 it takes pictures and attached
    // pages in a prompt (measured on 0.3.0: initialize says image and embeddedContext).
    start: { expectedAccepts: { image: true, context: true } },
    continueWith: "load",
    lock: { kind: "browser-only-by-build" },
    takesBrowserTools: true,
    // 042 R-560, FR-599: the second first-open candidate, after Claude Code.
    firstOpen: true,
    signIn: {
      check: "usher-status",
      command: "npx @norton77930/usher@0.3.0 login anthropic",
      nextStep: {
        "en-US":
          "Give Usher a model key: in a terminal run npx @norton77930/usher@0.3.0 login anthropic (or openai, google), or set that provider's API key variable, then check again.",
        "zh-TW":
          "請給 Usher 一組模型金鑰：在終端機執行 npx @norton77930/usher@0.3.0 login anthropic（或 openai、google），或設定該供應商的 API 金鑰環境變數，然後再檢查一次。",
      },
    },
  },
  {
    id: "codex",
    names: { "en-US": "Codex", "zh-TW": "Codex" },
    notes: { "en-US": [], "zh-TW": [] },
    mark: "X",
    obtain: {
      kind: "adapter",
      package: "@agentclientprotocol/codex-acp",
      version: "1.13.1",
      downloadSize: "20 MB",
      installTimeoutMs: TEN_MINUTES,
    },
    start: { cliFile: "codex.cmd" },
    continueWith: "load",
    lock: { kind: "none" },
    takesBrowserTools: true,
    signIn: {
      check: "none",
      nextStep: {
        "en-US": "Sign in to Codex in a terminal (run codex), then check again.",
        "zh-TW": "請在終端機登入 Codex（執行 codex），然後再檢查一次。",
      },
    },
    retired: { since: "0.28.0", route: "mcp" },
  },
  {
    id: "hermes",
    names: { "en-US": "Hermes", "zh-TW": "Hermes" },
    notes: {
      "en-US": [
        "Hermes runs with its own settings and model (its settings folder is %LOCALAPPDATA%\\hermes, or HERMES_HOME if set). Hallpass never asks for or stores a key.",
      ],
      "zh-TW": [
        "Hermes 會使用它自己的設定與模型（設定資料夾是 %LOCALAPPDATA%\\hermes；若有設定 HERMES_HOME，則以它為準）。Hallpass 不會要求或儲存任何金鑰。",
      ],
    },
    mark: "H",
    obtain: { kind: "installed" },
    start: { cliFile: "hermes", launchArgs: ["acp"], expectedAccepts: { image: true, context: false } },
    continueWith: "load",
    lock: { kind: "hermes-managed" },
    takesBrowserTools: true,
    signIn: {
      check: "none",
      nextStep: {
        "en-US": "Set up Hermes' model in a terminal with hermes model, then check again.",
        "zh-TW": "請在終端機用 hermes model 設定 Hermes 的模型，然後再檢查一次。",
      },
    },
    // 044 R-590: Hermes reaches Hallpass over MCP; the side panel runs Usher alone.
    retired: { since: "0.29.0", route: "mcp" },
  },
  {
    id: "deepseek",
    names: { "en-US": "DeepSeek", "zh-TW": "DeepSeek" },
    notes: {
      "en-US": [
        "DeepSeek runs with its own settings and the key variable its provider names in your environment. Hallpass never asks for or stores a key.",
      ],
      "zh-TW": ["DeepSeek 會使用它自己的設定，以及你環境中其供應商指定的金鑰變數。Hallpass 不會要求或儲存任何金鑰。"],
    },
    mark: "D",
    obtain: {
      kind: "fetched",
      package: "@deepseek-ai/dsh",
      version: "0.2.1-rc.2",
      downloadSize: "730 MB",
      installTimeoutMs: 30 * 60 * 1000,
    },
    start: { launchArgs: ["--profile", "acp"], expectedAccepts: { image: true, context: false } },
    continueWith: "resume",
    lock: { kind: "none" },
    // 023 R-365: it takes no MCP servers.
    takesBrowserTools: false,
    signIn: {
      check: "none",
      nextStep: {
        "en-US": "Set DeepSeek's model and key variable in its own settings, then check again.",
        "zh-TW": "請在 DeepSeek 自己的設定中設定模型與金鑰變數，然後再檢查一次。",
      },
    },
    retired: { since: "0.28.0", route: "mcp" },
  },
]);

type IdsOf<T extends readonly { id: string }[]> = { readonly [K in keyof T]: T[K]["id"] };

/** The entries' ids, in entry order; `CONVERSATION_AGENTS` is this tuple. */
export const PANEL_AGENT_IDS = PANEL_AGENT_ENTRIES.map((entry) => entry.id) as unknown as IdsOf<
  typeof PANEL_AGENT_ENTRIES
>;
export type PanelAgentId = (typeof PANEL_AGENT_IDS)[number];

/** The entries the panel and the settings page offer: every entry that is not retired (R-554). */
export function panelAgents(): readonly PanelAgentEntry[] {
  return PANEL_AGENT_ENTRIES.filter((entry: PanelAgentEntry) => entry.retired === undefined);
}

/** The entry of `id`; every id of `PANEL_AGENT_IDS` has one. */
export function panelAgentEntry(id: PanelAgentId): PanelAgentEntry {
  const entry = PANEL_AGENT_ENTRIES.find((candidate: PanelAgentEntry) => candidate.id === id);
  if (entry === undefined) throw new Error(`no panel agent entry ${id}`);
  return entry;
}

/** One thing wrong with one entry: the entry's id (or `#<index>` when it has none) and the field. */
export type PanelAgentEntryProblem = { entry: string; field: string; message: string };

/**
 * US5-2: checks every entry against the schema and the rules across entries (unique id and mark, the
 * same number of notes in both locales, an offered entry takes the browser tools under a lock).
 * Answers every problem found; an empty list means the entries are sound.
 */
export function validateEntries(entries: readonly unknown[]): PanelAgentEntryProblem[] {
  const problems: PanelAgentEntryProblem[] = [];
  const ids = new Set<string>();
  const marks = new Set<string>();
  entries.forEach((raw, index) => {
    const rawId = typeof raw === "object" && raw !== null ? (raw as { id?: unknown }).id : undefined;
    const name = typeof rawId === "string" && rawId.length > 0 ? rawId : `#${index}`;
    const add = (field: string, message: string): void => {
      problems.push({ entry: name, field, message });
    };
    const parsed = panelAgentEntrySchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) add(issue.path.map(String).join(".") || "(entry)", issue.message);
      return;
    }
    const entry = parsed.data;
    if (ids.has(entry.id)) add("id", "another entry has this id");
    ids.add(entry.id);
    if (marks.has(entry.mark)) add("mark", "another entry has this mark");
    marks.add(entry.mark);
    if (entry.notes["en-US"].length !== entry.notes["zh-TW"].length) add("notes", "both locales need the same number of notes");
    if (entry.retired === undefined) {
      if (!entry.takesBrowserTools) add("takesBrowserTools", "an offered entry takes the browser tools");
      if (entry.lock.kind === "none") add("lock", "an offered entry has a lock");
    }
  });
  return problems;
}
