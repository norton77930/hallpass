import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import {
  AGENT_TOOL_NAMES,
  CONVERSATION_DIAGNOSTIC_LINES_MAX,
  CONVERSATION_DIAGNOSTIC_LINE_MAX_CHARS,
  CONVERSATION_MAX_ATTACHMENTS,
  CONVERSATION_TEXT_MAX_CHARS,
  CONVERSATION_TOOL_KINDS,
  CONVERSATION_TOOL_REASONS,
  type AgentToolName,
  type ConversationAccepts,
  type ConversationAgent,
  type ConversationAttachmentKind,
  type ConversationAttachmentSummary,
  type ConversationEntry,
  type ConversationError,
  type ConversationEvent,
  type ConversationEventPayload,
  type ConversationFolder,
  type ConversationMode,
  type ConversationModelChoice,
  type ConversationModelOffer,
  type ConversationModelState,
  type ConversationModelWant,
  type ConversationState,
  type ConversationView,
  type QuestionField,
  type QuestionReply,
} from "@hallpass/contracts";
import { isProcessAlive } from "../bridge-link.js";
import { agentHooks, classifyStartFailure, describeAgent, isRetired, type AdapterLaunchSpec, type StartFailureVersions } from "./agents.js";
import { ATTACHMENT_IDLE_MS, AttachmentStore, type AttachPiece, type ReadyAttachment } from "./attachments.js";
import { resourceChip, splitReplayedOwnerText } from "./replayed-attachments.js";
import { PANEL_SERVER_NAME, type ConversationBrowserAccess, type PanelServerName } from "./browser-token.js";
import type { ConversationIndex, FolderList } from "./conversation-index.js";
import { ConversationEventLog, type ConversationPage } from "./event-log.js";
import { currentOf, readModelOffer, requestsFor, resolveTarget } from "./model-offer.js";
import { memoryModelStore, type AgentModels, type ModelStore } from "./model-store.js";
import { ensureScratchFolder, isDirectory, scratchFolderPath } from "./folders.js";
import { redact, withoutEnvironmentValues, withoutUserProfile, withSecrets } from "./redact.js";
import { checkReply, questionFromRequest, summarize } from "./questions.js";
import { killTree } from "./run-command.js";
import { defaultUserEnvironmentPorts, keyNameOnlyInUserSettings, type UserEnvironmentPorts } from "./user-environment.js";

/**
 * One conversation with the owner's own coding agent, and the broker's pool of them (019 T539;
 * R-316 modes, R-317 permissions, R-318 the live log, R-319 lease, FR-289 - FR-298, FR-311).
 *
 * A `Conversation` owns one agent process at a time - the pinned ACP adapter, or under test the fake
 * agent - started as a child of the broker, so it sits inside the broker's kill-on-close job (R-313).
 * It speaks ACP as the client over the agent's stdio, through the SDK's `client()` builder.
 *
 * Its rules, each cited where it is enforced:
 * - strict is set *and confirmed* after every `session/new` and `session/load` before anything else
 *   is sent (R-316, FR-289); the panel's two modes map to an allow-list per agent and nothing else is
 *   ever sent or shown (FR-292, SC-140);
 * - a mode change the owner did not make cancels the turn, puts the owner's mode back and says so;
 * - permission answers are the adapter's *once* options; "for this conversation" is a broker rule
 *   (R-317); no answer means the agent waits, with no timer (FR-294);
 * - text is coalesced to at most one frame per 50 ms; every event goes into a 256 KB log (R-318);
 * - an unexpected exit is `crashed` plus an `agent-exited` notice, never a retry (FR-298).
 *
 * Everything shown to the owner - text, titles, summaries, notes, notices - passes `redact()` (R-326).
 *
 * The `ConversationPool` holds them: the cap of three live agents with idle-longest eviction
 * (FR-311), the 10-minute idle stop and resume through `session/load` (FR-297), the index entry and
 * its lease across browsers (R-319). The index and folder list are the seams of
 * `conversation-index.ts`, host files since S7 (`index-store.ts`, `folders.ts`).
 *
 * The browser connection (S6, T552; R-321, R-322; `browser-token.ts`) belongs to the agent run: a
 * token minted when the agent is spawned and handed to the worker before `initialize`, the same token
 * in the `hallpass` entry of every `session/new` / `session/load` of that run (a mode reload too),
 * handed again with each message's start tab, revoked when the agent ends however it ends.
 */

export const CONVERSATION_IDLE_MS = 10 * 60_000;
export const CONVERSATION_RUNNING_CAP = 3;
/** R-318: at most one text frame per conversation per 50 ms. */
export const TEXT_FRAME_INTERVAL_MS = 50;
/** How long an agent gets to leave after its stdin closes before it is killed (R-312's 3 s). */
const AGENT_STOP_BOUND_MS = 3_000;
/** T577: how often a conversation listed as in use in another browser is looked at again. */
const LEASE_RECHECK_MS = 1_000;
/**
 * 023 R-367: how much of one line of the agent's error output is read before it is scrubbed and cut to
 * 500 characters - room for a variable's value that starts just before the 500th character to be
 * recognised whole. A value the read limit itself cuts is dropped with the cut (`withoutCutValue`).
 */
const OUTPUT_LINE_READ_MAX = 16 * 1024;
/** `withoutEnvironmentValues` replaces values of at least this many characters (SC-161). */
const SCRUBBED_VALUE_MIN = 8;

/**
 * 023 R-367: `text`, cut short at a read limit, without its longest ending that a value of `env` (one
 * `withoutEnvironmentValues` would replace) begins with - what is left of a value the cut went through.
 * A value the cut did not touch stays whole and is scrubbed as before.
 */
function withoutCutValue(text: string, env: Readonly<Record<string, string | undefined>>): string {
  let drop = 0;
  for (const value of Object.values(env)) {
    if (typeof value !== "string" || value.length < SCRUBBED_VALUE_MIN) continue;
    // Only endings shorter than the value: a whole value is found by the scrub.
    const from = Math.max(text.length - value.length + 1, 0);
    for (let at = text.indexOf(value[0]!, from); at >= 0 && text.length - at > drop; at = text.indexOf(value[0]!, at + 1)) {
      if (value.startsWith(text.slice(at))) {
        drop = text.length - at;
        break;
      }
    }
  }
  return text.slice(0, text.length - drop);
}
/** 023 R-365: how long after `session/new` / `session/load` a checked agent's `hallpass` server has to greet. */
export const BROWSER_CHECK_MS = 10_000;
const NEW_TITLE = "New conversation";

export type ClockTimer = { cancel(): void };
/** Injected so tests can skip the idle limit (T538) while coalescing still runs on real time. */
export type Clock = { now(): number; setTimer(fn: () => void, ms: number): ClockTimer };

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimer(fn, ms) {
    const handle = setTimeout(fn, ms);
    return { cancel: () => clearTimeout(handle) };
  },
};

/**
 * 042 R-556 / R-557: what a `session/new` / `session/load` / `session/resume` carries for this agent: an entry locked by
 * Claude Code's tool list gets `tools: []` (none of its own tools) and `strictMcpConfig` (no MCP
 * server but the session's own `hallpass`), on every session of every run. Passed as session options:
 * nothing in the owner's Claude settings or installation is written. M1 measured both are needed:
 * `tools: []` alone still ran a user-level MCP tool. Any other lock is not a session option.
 */
export function sessionMeta(agent: ConversationAgent): { _meta: Record<string, unknown> } | undefined {
  if (describeAgent(agent).lock.kind !== "claude-tool-list") return undefined;
  return { _meta: { claudeCode: { options: { tools: [], strictMcpConfig: true } } } };
}

export type CommandOutcome<T = undefined> = { ok: true; value?: T } | { ok: false; error: ConversationError };
/** Whether an agent run may start - a new conversation's, or a stopped one's again (the broker's consent check, FR-299). */
export type ResumeGate = () => Promise<CommandOutcome>;
export type LaunchResolution =
  | { ok: true; spec: AdapterLaunchSpec; versions: StartFailureVersions }
  | { ok: false; error: ConversationError };

const failure = (code: ConversationError["code"], detail: string): { ok: false; error: ConversationError } => ({
  ok: false,
  error: { code, detail: clip(redact(detail), 600) },
});

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(max - 3, 0))}...`;
}

const shown = (text: string, max: number) => clip(redact(text), max);

/* 025 model picker helpers (R-398 - R-406) */
type ModelCurrent = ConversationModelState["current"];
/** R-398: "reports none" - no chip. */
const NO_MODELS: ConversationModelOffer = { source: "models", models: [], efforts: [] };
/** The `model` event's names and the notices' names (contracts: 120). */
const NAME_MAX = 120;
/** The agent's own words inside a `model-refused` notice. */
const REFUSAL_TEXT_MAX = 1024;
/** FR-403: `set-model`s that may wait behind the one in flight; one more is refused `busy`. */
const MODEL_SWITCH_QUEUE_MAX = 4;
/**
 * 0.17.0 (owner 2026-10-26): how long a model or effort set request may go unanswered before the
 * change is `model-refused` (a real Hermes took 114 s). The gate shortens it in test mode.
 */
export const MODEL_SET_BOUND_MS = 30_000;

/** R-406: live state only when the agent lists a model and names its current one. */
function modelStateOf(offer: ConversationModelOffer, current: ModelCurrent | undefined): ConversationModelState | undefined {
  if (offer.models.length === 0 || current === undefined) return undefined;
  return { ...offer, current: { ...current } };
}

/** The parser's shapes (no explicit `undefined` under exactOptionalPropertyTypes). */
const currentParts = (current: ModelCurrent): { model: string; effort?: string } => ({
  model: current.model,
  ...(current.effort === undefined ? {} : { effort: current.effort }),
});
const wantedParts = (wanted: { model?: string | undefined; effort?: string | undefined }): { model?: string; effort?: string } => ({
  ...(wanted.model === undefined ? {} : { model: wanted.model }),
  ...(wanted.effort === undefined ? {} : { effort: wanted.effort }),
});

/**
 * 0.17.0: what a session opening leaves in the index entry - what the agent reports, except when its
 * set went unanswered within the bound: the agent did not say no, so the choice it was asked for
 * (the entry's, or a start's target) stays, and the next opening asks again.
 */
function openedModel(conversation: Conversation, remembered: ConversationModelWant | undefined): ConversationModelChoice | undefined {
  const reported = conversation.modelChoice;
  if (conversation.modelOpening.outcome !== "timed-out" || remembered === undefined) return reported;
  const model = remembered.model ?? reported?.model;
  if (model === undefined) return reported;
  // The part it did not ask for is what the agent reported (data-model: the entry's `model`).
  const effort = remembered.effort ?? reported?.effort;
  return { model, ...(effort === undefined ? {} : { effort }) };
}

function offerOf(state: ConversationModelState): ConversationModelOffer {
  const { current: _current, ...offer } = state;
  return offer;
}

const modelName = (state: ConversationModelState, value: string): string =>
  state.models.find((entry) => entry.value === value)?.name ?? clip(value, NAME_MAX);
const effortName = (state: ConversationModelState, value: string): string =>
  state.efforts.find((entry) => entry.value === value)?.name ?? clip(value, NAME_MAX);

type ToolKind = (typeof CONVERSATION_TOOL_KINDS)[number];

function toolKind(kind: unknown): ToolKind {
  return typeof kind === "string" && (CONVERSATION_TOOL_KINDS as readonly string[]).includes(kind) ? (kind as ToolKind) : "other";
}

/**
 * The adapter's own name for the tool, when it gives one: the Claude adapter's `_meta.claudeCode.toolName`
 * only (042 review: no other namespace is read, so another agent's `_meta` cannot name a browser tool).
 */
function adapterToolName(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const claudeCode = (meta as { claudeCode?: unknown }).claudeCode;
  if (!claudeCode || typeof claudeCode !== "object") return undefined;
  const name = (claudeCode as { toolName?: unknown }).toolName;
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

/**
 * 042 R-555 (contracts/permission-answers.md): the browser tool a permission request names, when it
 * names one of the session's own `hallpass` server - `serverName` is this run's entry name - and only
 * then. A tool name the adapter gives (`_meta.claudeCode.toolName`, the Claude adapter's
 * `mcp__<server>__<tool>`) decides when there is one; otherwise the title `<server> - <tool> (MCP)`.
 * Both are matched whole and `<tool>` must be in the contracts' tool list, so `hallpass - evil (MCP)`
 * or `mcp__hallpass_x__click` names none.
 */
export function requestedBrowserTool(toolCall: { title?: string | null; _meta?: unknown }, serverName: string): AgentToolName | undefined {
  const named = adapterToolName(toolCall._meta);
  const prefix = `mcp__${serverName}__`;
  const titled = `${serverName} - `;
  const suffix = " (MCP)";
  const tool =
    named !== undefined
      ? named.startsWith(prefix)
        ? named.slice(prefix.length)
        : undefined
      : typeof toolCall.title === "string" && toolCall.title.startsWith(titled) && toolCall.title.endsWith(suffix)
        ? toolCall.title.slice(titled.length, -suffix.length)
        : undefined;
  return tool !== undefined && (AGENT_TOOL_NAMES as readonly string[]).includes(tool) ? (tool as AgentToolName) : undefined;
}

/** A short description of a tool's input: the command, the path, the URL, or its JSON (FR-287). */
function summarizeInput(rawInput: unknown, locations?: ReadonlyArray<{ path: string }> | null): string {
  if (rawInput && typeof rawInput === "object") {
    const input = rawInput as Record<string, unknown>;
    for (const key of ["command", "cmd", "file_path", "filePath", "path", "notebook_path", "url", "pattern", "query"]) {
      const value = input[key];
      if (typeof value === "string" && value) return value;
      if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
    }
    try {
      return JSON.stringify(rawInput);
    } catch {
      return "";
    }
  }
  if (typeof rawInput === "string") return rawInput;
  return locations?.map((location) => location.path).join(", ") ?? "";
}

/** What a card says beyond its title: the input, and for an edit the file and the start of the change (FR-290). */
function permissionDetail(toolCall: acp.ToolCallUpdate): string {
  const parts = [summarizeInput(toolCall.rawInput, toolCall.locations)];
  for (const item of toolCall.content ?? []) {
    if (item.type === "diff") parts.push(`${item.path}\n${item.newText.slice(0, 1_500)}`);
    else if (item.type === "content" && item.content.type === "text") parts.push(item.content.text.slice(0, 1_500));
  }
  return parts.filter(Boolean).join("\n");
}

/**
 * R-353 / FR-353: what an announced action says for a card that names only its id - the input, the
 * change, and the agent's own reason for it (DeepSeek's `rawInput.justification`).
 */
function announcedDetail(update: acp.ToolCallUpdate): string {
  const input = update.rawInput && typeof update.rawInput === "object" ? (update.rawInput as Record<string, unknown>) : undefined;
  const reason = [input?.justification, input?.reason].find((value): value is string => typeof value === "string" && value.length > 0);
  return [permissionDetail(update), reason ?? ""].filter(Boolean).join("\n");
}

const TOOL_STATUS: Record<string, "pending" | "running" | "done" | "failed"> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  failed: "failed",
};

/**
 * T572: the notice code of a turn the agent ended for another reason than `end_turn` / `cancelled`
 * (ACP `StopReason`). Fixed codes only: an agent's own reason can outgrow the contract's code bound.
 */
const STOP_NOTICE_CODES: Readonly<Partial<Record<string, string>>> = {
  max_tokens: "stop-max_tokens",
  max_turn_requests: "stop-max_turn_requests",
  refusal: "stop-refusal",
};

/**
 * 022 R-336 / FR-333: a message's prompt - its text (if any), each picture as an image, the tab, and
 * each file. A message without attachments is the one text block it always was.
 *
 * 042 R-568 (T1177 F7; supersedes 023 R-366's tab file and the path line of 022 R-336): the broker is the
 * only party that can read an attachment, and no offered agent can read a file, so the prompt carries
 * the text itself and never a local path. The tab is one text resource (its title, a blank line, its
 * text) for an agent that takes page context; for one that does not (`tabAsText`) it is one text block,
 * a header naming it as an attached tab with its title and address, a blank line, its text. Each file
 * is one text block: a header naming it, a blank line, its content (`take` refused anything that is not
 * text, so `text` is there).
 */
export function promptBlocks(text: string, attachments: readonly ReadyAttachment[], tabAsText = false): acp.ContentBlock[] {
  const blocks: acp.ContentBlock[] = [];
  if (text.length > 0 || attachments.length === 0) blocks.push({ type: "text", text });
  for (const attachment of attachments) {
    if (attachment.kind === "image") blocks.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
  }
  for (const attachment of attachments) {
    if (attachment.kind !== "tab") continue;
    blocks.push(
      tabAsText
        ? { type: "text", text: `Attached tab: ${attachment.title} (${attachment.url})\n\n${attachment.text}` }
        : {
            type: "resource",
            resource: { uri: attachment.url, mimeType: "text/plain", text: `${attachment.title}\n\n${attachment.text}` },
          },
    );
  }
  for (const attachment of attachments) {
    if (attachment.kind === "file") blocks.push({ type: "text", text: `Attached file: ${attachment.name}\n\n${attachment.text}` });
  }
  return blocks;
}

/**
 * R-343: the owner's bubble's attachments, in the order the owner added them (the send's ids), as
 * the composer showed them - not the prompt's order; a thumbnail only for a picture.
 */
function attachmentSummaries(attachments: readonly ReadyAttachment[]): ConversationAttachmentSummary[] {
  return attachments.map((attachment): ConversationAttachmentSummary => {
    switch (attachment.kind) {
      case "image":
        return {
          kind: "image",
          name: attachment.name,
          size: attachment.size,
          ...(attachment.thumbnail === undefined ? {} : { thumbnail: attachment.thumbnail }),
        };
      case "tab":
        return { kind: "tab", name: attachment.name, ...(attachment.cut ? { cut: true } : {}) };
      case "file":
        return { kind: "file", name: attachment.name, size: attachment.size, path: attachment.path };
    }
  });
}

/** R-343: a picture the agent replays of the owner's earlier message; the broker cannot shrink it. */
const REPLAYED_IMAGE: ConversationAttachmentSummary = { kind: "image", name: "image" };

/** What an old panel may still send for a permission card; 042 (R-555) opens none, so none is open. */
type OwnerAnswer = "allow-once" | "reject" | "allow-conversation";

/** 029 R-435: a form question waiting for the owner. */
type HeldQuestion = {
  requestId: string;
  fields: QuestionField[];
  resolve: (response: acp.CreateElicitationResponse) => void;
  /** Stops listening for the agent's own withdrawal (its `$/cancel_request`). */
  release: () => void;
};
type QuestionEnding = "answered" | "skipped" | "cancelled" | "withdrawn" | "agent-exited";

/** What an owner's reply to a question did (`Conversation.questionReply`). */
export type QuestionReplyResult = { kind: "answered" } | { kind: "not-open" } | { kind: "invalid"; reason: string };

/** R-353: what the agent announced about an action (`tool_call` / `tool_call_update`) during this turn. */
type Announced = { title?: string; kind?: ToolKind; detail?: string };

/**
 * `stopped`: the owner pressed Stop; the conversation says so when the turn ends (US1.4).
 * `rejected`: the actions the broker refused this turn (R-555); their failed rows show as refused.
 */
type Turn = { cancelled: boolean; stopped: boolean; rejected: Set<string>; thinkingSaid?: true };

type ToolReason = (typeof CONVERSATION_TOOL_REASONS)[number];

type ToolView = {
  kind: ToolKind;
  title: string;
  inputSummary: string;
  status: "pending" | "running" | "done" | "failed" | "refused";
  /** 042 R-562: why a browser step failed, or that the broker refused a request that was not one. */
  reason?: ToolReason;
};

/**
 * 042 R-562 (contracts/tool-answers.md): a failed `hallpass` call's reason, from the JSON answer the
 * tool's result carries - `busy` `tab-in-flight` is a busy tab, `busy` `queue-timeout` a wait that ran
 * out, `denied` the site's refusal (its consent card or rules); anything else, or text that is not
 * such an answer, is `other`. Only the reason is read: nothing else of the answer is kept.
 */
export function failedStepReason(content: acp.ToolCallUpdate["content"]): ToolReason {
  const text = (content ?? [])
    .map((item) => (item.type === "content" && item.content.type === "text" ? item.content.text : ""))
    .join("")
    .trim();
  // The answer itself, or (an adapter that wraps a tool's words) the one JSON object inside them.
  const parse = (candidate: string): unknown => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };
  const answer = parse(text) ?? parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  if (!answer || typeof answer !== "object") return "other";
  const { outcome, reason } = answer as { outcome?: unknown; reason?: unknown };
  if (outcome === "busy" && reason === "queue-timeout") return "queue-timeout";
  if (outcome === "busy" && reason === "tab-in-flight") return "tab-busy";
  if (outcome === "denied") return "refused-by-site";
  return "other";
}

export type ConversationDeps = {
  clock: Clock;
  onEvent: (payload: ConversationEventPayload) => void;
  /** Every state change (the pool clears the lease and refreshes the overview). */
  onStateChange?: (conversation: Conversation) => void;
  /** The idle limit passed with no turn and no card (FR-297). */
  onIdle?: (conversation: Conversation) => void;
  idleMs?: number;
  spawnAgent?: (spec: AdapterLaunchSpec, cwd: string) => ChildProcess;
  /** S6 (T552, R-321/R-322): the browser connection handed to each agent run. None: no `mcpServers`. */
  browser?: ConversationBrowserAccess;
  log?: (code: string, detail?: string) => void;
  /** 023 R-369: what the key-name check reads; the machine's own by default. */
  userEnvironment?: UserEnvironmentPorts;
  /** 025 R-406: the agent itself reported other models or values (`config_option_update`); the overview follows. */
  onModelChange?: (conversation: Conversation) => void;
  /** 025: the bound on each model or effort set request (MODEL_SET_BOUND_MS). */
  modelSetBoundMs?: number;
};

/**
 * 025 R-403 / R-405: how the last session opening's model target went - nothing to send (none
 * wanted, or the agent already reports it), sent and accepted, refused by the agent, not answered
 * within MODEL_SET_BOUND_MS (0.17.0: the agent did not say no - the entry keeps the choice and the
 * next opening asks again), or no longer offered.
 */
export type ModelOpeningOutcome = "kept" | "applied" | "refused" | "timed-out" | "unavailable";

export type StartRequest = {
  cwd: string;
  spec: AdapterLaunchSpec;
  versions: StartFailureVersions;
  /**
   * The agent's own session id: continue it instead of `session/new` - with `session/load` (replayed),
   * or with `session/resume` (not replayed, R-352) when that is all the agent offers.
   */
  resume?: string;
  /** 021 R-351: the panel mode this run starts in - strict unless a restart for a launch-time mode. */
  mode?: ConversationMode;
  /** 021 R-351: this run replaces a live one of the same conversation for a mode change; its rules stay. */
  restart?: true;
  /**
   * T579 (D-019-14, R-331): asked at the hand-out itself - nothing awaits between it and the token's mint -
   * whether no withdrawal came since the caller's consent check began; `false` starts nothing.
   */
  mayHandOut?: () => boolean;
  /**
   * 025 R-403: the model (and effort) this opening ends on - the start's choice, the store's, or the
   * index entry's - applied after the mode is confirmed and before the start returns. Absent: the
   * agent's own. The start's may name an effort alone.
   */
  model?: ConversationModelWant;
};

export type StartOutcome =
  | { ok: true; agentSessionId: string }
  | { ok: false; error: ConversationError; unknownSession?: boolean };

/**
 * The broker's own process tree: a plain child, stdio piped. 023 R-367 (replaces R-326's ignored
 * stderr): its error output is piped too and always read, into the run's scrubbed diagnostic lines.
 */
export function spawnAgentProcess(spec: AdapterLaunchSpec, cwd: string): ChildProcess {
  return spawn(spec.command, spec.args, {
    cwd,
    env: { ...process.env, ...spec.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // 021: a batch-file agent (Hermes' hermes-acp.cmd) comes as one command line quoted for cmd.exe.
    ...(spec.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
  });
}

/** 024 R-387: agent runs of this broker in the order they started - a conversation's or a test's. */
let runSerials = 0;
export const nextRunSerial = (): number => ++runSerials;

/** Lets SDK notification handlers that were dispatched before a response settle (they run on microtasks). */
const settle = () => new Promise<void>((done) => setImmediate(done));

class AgentExited extends Error {
  constructor(readonly code: number | null) {
    super(`the agent exited${code === null ? "" : ` (exit ${code})`}`);
  }
}

/** A model or effort set request the agent did not answer within the bound. */
class ModelSetTimedOut extends Error {
  constructor(readonly boundMs: number) {
    super(`no answer within ${boundMs} ms`);
  }
}

export class Conversation {
  readonly log = new ConversationEventLog();
  private stateValue: ConversationState = "stopped";
  private modeValue: ConversationMode = "strict";
  /**
   * The agent's mode id the owner chose (through `mode`); anything else reported is drift. None for
   * an agent without ACP modes (DeepSeek): its mode is its launch environment (R-351).
   */
  private ownerModeId: string | undefined;
  /** R-316: drift is watched only once strict has been confirmed. */
  private watchingMode = false;
  /** The last mode the agent reported since it was last set, for the confirmation. */
  private reportedModeId: string | undefined;
  private sessionId: string | undefined;
  private child: ChildProcess | undefined;
  /** R-321: this agent run's browser token; minted at spawn, revoked at its exit. Never logged. */
  private browserToken: string | undefined;
  /**
   * T558 + R-322: after a withdrawal, the token a mode reload's entry carries instead - minted, never
   * handed to the worker, so that server is refused `not-admitted` while the entry still keeps the
   * owner's own `hallpass` out of the reloaded session. Never logged; gone with the run.
   */
  private inertToken: string | undefined;
  /** R-322: this run's entry name, decided before `session/new` and kept for a mode reload. */
  private serverName: PanelServerName = PANEL_SERVER_NAME;
  private connection: acp.ClientConnection | undefined;
  private exited: Promise<never> | undefined;
  /** `starting`: closed for a restart (R-351) - the next run of the same conversation follows at once. */
  private closing: { target: "stopped" | "gone" | "starting" } | undefined;
  private turn: Turn | undefined;
  /** 029: form questions waiting for the owner; they hold the conversation (R-437). */
  private readonly questions = new Map<string, HeldQuestion>();
  private cardCounter = 0;
  private readonly tools = new Map<string, ToolView>();
  /** R-353: this turn's announced actions by `toolCallId`, for a card whose request names only the id. */
  private readonly announced = new Map<string, Announced>();
  /** R-354: the owner stopped this conversation while it was starting; the start ends `start-cancelled`. */
  private cancelRequested = false;
  /**
   * R-352: this broker continued the conversation with `session/resume` before showing any of it, so
   * the agent replayed none of its earlier turns (the projection's `replay: "none"`).
   */
  private replayNoneValue = false;
  /** SC-161: the environment Hallpass added for this run; its values never reach a log or the panel. */
  private launchEnv: Readonly<Record<string, string>> = {};
  /** `session/load` replay: shown when this broker has no log of it yet, dropped when it has. */
  private replay: "off" | "show" | "drop" = "off";
  /**
   * SC-137: this broker has shown some of the conversation itself (text or a tool). Its own state,
   * mode and notice entries do not count: a new broker's resume has logged `starting` by then.
   */
  private contentShown = false;
  /** A drift's `session/set_mode` back to the owner's mode, while it is in flight (R-316). */
  private modeReset: Promise<void> | undefined;
  private readonly outbox: ConversationEvent[] = [];
  private lastTextAt = Number.NEGATIVE_INFINITY;
  private flushTimer: ClockTimer | undefined;
  private idleTimer: ClockTimer | undefined;
  private lastActivity: number;
  /** 022 R-336: what this run's agent said at `initialize` it takes besides text. */
  private acceptsValue: ConversationAccepts | undefined;
  /** 023 R-365: this run's `hallpass` server greeted (the worker's `conversation-browser-attached`). */
  private browserAttachedRun = false;
  /** 023 R-365: the 10 s after session creation or load within which that greeting is expected. */
  private browserCheck: ClockTimer | undefined;
  /** 023 R-365 (data-model `browserNoticeSent`): one `browser-tools-missing` per conversation, restarts included. */
  private browserNoticeSent = false;
  /** 023 R-369: a turn of this run went through - a later failure is not the "first message" any more. */
  private turnWentThrough = false;
  /** 023 R-369: this run already looked for a key the browser cannot see. */
  private keyNameChecked = false;
  /** 024 R-379: that look, once begun: resolves with the variable it named, if any. */
  private keyNameCheck: Promise<string | undefined> | undefined;
  /**
   * 023 R-367 (FR-371/372): the last lines the latest run printed about itself, scrubbed and cut.
   * Memory only - never logged, never written; a new run starts a new list, removal drops it.
   */
  private outputLines: string[] = [];
  /** 024 R-387: when this conversation's latest run started, among every run of this broker; 0 before one. */
  private runSerialValue = 0;
  /** 025 R-406: the running agent's offer and what it reports as current; none until it reports a model. */
  private modelStateValue: ConversationModelState | undefined;
  /** 025 R-401: the offer the last session opening reported (empty when the agent reports none). */
  private openedOfferValue: ConversationModelOffer | undefined;
  private openedOutcomeValue: ModelOpeningOutcome = "kept";
  /** 025 FR-403: a `set-model` in flight or queued behind one; nothing else is sent meanwhile. */
  private switching = false;
  /** 025 FR-403: the `set-model`s waiting behind the one in flight, oldest first; `false` when the run ended. */
  private switchQueue: Array<(go: boolean) => void> = [];
  /**
   * 0.17.0: per part, the serial of the newest set request sent, and of the newest whose word was
   * followed (an answer in time or late; the agent's own report or a session opening counts as the
   * newest sent). A late answer is followed only when it is newer than what was followed.
   */
  private readonly modelSetSent = { model: 0, effort: 0 };
  private readonly modelSetFollowed = { model: 0, effort: 0 };

  constructor(
    readonly conversationId: string,
    readonly agent: ConversationAgent,
    private readonly deps: ConversationDeps,
  ) {
    this.ownerModeId = describeAgent(agent).agentMode;
    this.lastActivity = deps.clock.now();
  }

  /** R-352: the agent continued this conversation without replaying its earlier turns here. */
  get replayNone(): boolean {
    return this.replayNoneValue;
  }

  get state(): ConversationState {
    return this.stateValue;
  }

  get mode(): ConversationMode {
    return this.modeValue;
  }

  get agentSessionId(): string | undefined {
    return this.sessionId;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** When it last did something; the cap evicts the live one with the oldest (FR-311). */
  get lastActivityAt(): number {
    return this.lastActivity;
  }

  /** 022 R-336 / R-344: pictures and page context, as the agent's last `initialize` said; unknown before one. */
  get accepts(): ConversationAccepts | undefined {
    return this.acceptsValue;
  }

  /** Has an agent process (starting, idle, running or waiting). */
  get live(): boolean {
    return this.child !== undefined;
  }

  /** 029 R-437: form questions waiting for the owner (042 R-555: no permission card waits any more). */
  private get ownerWaits(): number {
    return this.questions.size;
  }

  /** Idle for the cap: no turn and no card (data-model: only `idle` counts). */
  get evictable(): boolean {
    return this.stateValue === "idle" && this.turn === undefined && this.ownerWaits === 0 && !this.switching;
  }

  /** 025 R-406: the running agent's models and current values, once it reported them. */
  get models(): ConversationModelState | undefined {
    return this.live ? this.modelStateValue : undefined;
  }

  /** 025 R-404: what the agent reports as current, as values (the index entry's `model`). */
  get modelChoice(): ConversationModelChoice | undefined {
    const current = this.modelStateValue?.current;
    return current === undefined ? undefined : { ...current };
  }

  /** 025 R-401 / R-405: what the last session opening reported and how its target went (the pool writes the store). */
  get modelOpening(): { offer?: ConversationModelOffer; outcome: ModelOpeningOutcome } {
    return { ...(this.openedOfferValue === undefined ? {} : { offer: this.openedOfferValue }), outcome: this.openedOutcomeValue };
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Start and resume                                                                           */
  /* ----------------------------------------------------------------------------------------- */

  async start(request: StartRequest): Promise<StartOutcome> {
    // T572: one agent process per conversation; a second would be orphaned and write into this log.
    if (this.child !== undefined) return failure("busy", "The agent of this conversation is already running.");
    // R-354: stopped while it waited for its slot, its folder or the consent check - nothing is spawned.
    if (this.cancelRequested) return this.startCancelled();
    if (request.mayHandOut?.() === false) {
      this.setState(request.resume ? "stopped" : "gone");
      return failure("consent-needed", "You withdrew the side-panel agent's access to this browser; the agent was not started.");
    }
    // 042 R-556: one launch shape per agent. `mode` is only the label the conversation keeps (one of
    // 0.26 opens in the one shape whichever mode it was in); it changes nothing the agent is sent.
    const mode = request.mode ?? "strict";
    this.closing = undefined;
    this.watchingMode = false;
    this.modeValue = mode;
    this.ownerModeId = describeAgent(this.agent).agentMode;
    this.announced.clear();
    this.launchEnv = request.spec.env;
    this.inertToken = undefined;
    // 023 R-365: a new run, a new greeting to wait for (it may come before `session/new` answers).
    this.browserAttachedRun = false;
    this.cancelBrowserCheck();
    this.turnWentThrough = false;
    this.keyNameChecked = false;
    this.keyNameCheck = undefined;
    // 025: a new run reports its models afresh (R-406).
    this.modelStateValue = undefined;
    this.openedOfferValue = undefined;
    this.openedOutcomeValue = "kept";
    this.dropQueuedSwitches();
    this.switching = false;
    this.setState("starting");
    // R-322: decided once per run (the owner's Codex config may have changed since the last one),
    // read while the agent initialises.
    const naming: Promise<PanelServerName> = (this.deps.browser?.serverName(this.agent) ?? Promise.resolve(PANEL_SERVER_NAME)).catch(
      (): PanelServerName => PANEL_SERVER_NAME,
    );

    let child: ChildProcess;
    try {
      child = (this.deps.spawnAgent ?? spawnAgentProcess)(request.spec, request.cwd);
    } catch (error) {
      this.setState(request.resume ? "stopped" : "gone");
      return { ok: false, error: classifyStartFailure("initialize", error, request.versions, this.runEnv()) };
    }
    this.child = child;
    this.readOutput(child);
    this.exited = new Promise<never>((_resolve, reject) => {
      child.once("exit", (code) => reject(new AgentExited(code)));
      child.once("error", (error) => reject(error));
    });
    this.exited.catch(() => undefined);
    child.once("exit", (code) => this.onExit(child, code));
    child.once("error", () => this.onExit(child, null));
    child.stdin?.on("error", () => undefined);
    // R-321: a new run, a new token - with the worker before the agent can start the mcp-server.
    const browser = this.deps.browser;
    if (browser !== undefined) {
      this.browserToken = browser.mint();
      browser.grant({ conversationId: this.conversationId, token: this.browserToken });
    }
    const connection = acp
      .client({ name: "hallpass" })
      // The SDK walks each incoming message through these handlers in order, one await per handler,
      // and handles messages side by side. An update must not fall behind the request the agent sent
      // after it (DeepSeek asks with the id alone and its card needs the announced action, R-353), so
      // the update's handler comes first: an earlier update never needs more steps than a later request.
      .onNotification("session/update", ({ params }) => this.onUpdate(params))
      .onRequest("session/request_permission", ({ params }) => this.onPermission(params))
      .onRequest("elicitation/create", ({ params, signal }) => this.onQuestion(params, signal))
      .connect(
        acp.ndJsonStream(
          Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
        ),
      );
    this.connection = connection;

    let step: "initialize" | "session/new" | "session/load" | "session/resume" | "session/set_mode" | "model" = "initialize";
    /** 025 R-398: the session answer, read for its models once the mode is confirmed. */
    let opened: unknown;
    let modelNotices: ConversationEvent[] = [];
    try {
      const init = await this.request(() =>
        connection.agent.request("initialize", {
          protocolVersion: acp.PROTOCOL_VERSION,
          // 029 R-429 (D-029-1): form questions, never links.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
          clientInfo: { name: "hallpass", version: "0.0.0" },
        }),
      );
      // 022 R-336: ACP's baseline is text only; pictures and embedded context are what it says it takes.
      const promptCapabilities = init.agentCapabilities?.promptCapabilities;
      this.acceptsValue = { image: promptCapabilities?.image === true, context: promptCapabilities?.embeddedContext === true };
      this.serverName = await naming;
      const mcpServers = this.mcpServers();
      let modes: acp.SessionModeState | null | undefined;
      if (request.resume !== undefined && init.agentCapabilities?.loadSession !== true && init.agentCapabilities?.sessionCapabilities?.resume != null) {
        // R-352 (T666): an agent without `session/load` that resumes (DeepSeek) continues the session
        // without replaying it; what this broker never showed of it, the panel cannot show either.
        step = "session/resume";
        this.sessionId = request.resume;
        const resumed = await this.request(() =>
          // 042 R-557: a resume carries the lock as a new session and a load do.
          connection.agent.request("session/resume", { sessionId: request.resume!, cwd: request.cwd, mcpServers, ...sessionMeta(this.agent) }),
        );
        await settle();
        if (!this.contentShown) this.replayNoneValue = true;
        modes = resumed.modes;
        opened = resumed;
      } else if (request.resume !== undefined) {
        step = "session/load";
        if (init.agentCapabilities?.loadSession !== true) throw new Error("the agent cannot load a conversation");
        this.sessionId = request.resume;
        this.replay = this.contentShown ? "drop" : "show";
        // 042 R-557: every load carries the lock, as every new session does (Claude Code).
        const loaded = await this.request(() =>
          connection.agent.request("session/load", {
            sessionId: request.resume!,
            cwd: request.cwd,
            mcpServers,
            ...sessionMeta(this.agent),
          }),
        );
        await settle();
        this.flushText();
        this.replay = "off";
        modes = loaded.modes;
        opened = loaded;
      } else {
        step = "session/new";
        const created = await this.request(() =>
          connection.agent.request("session/new", { cwd: request.cwd, mcpServers, ...sessionMeta(this.agent) }),
        );
        this.sessionId = created.sessionId;
        modes = created.modes;
        opened = created;
      }

      // R-316 / FR-289: the agent's mode, set and confirmed, before anything of the owner's goes out.
      // R-351: an agent without ACP modes (DeepSeek) runs in its launch environment's mode; nothing is set.
      const targetId = this.ownerModeId;
      if (targetId !== undefined) {
        step = "session/set_mode";
        if (!modes?.availableModes.some((mode) => mode.id === targetId)) {
          throw new Error(`the agent does not offer its "${targetId}" mode`);
        }
        this.reportedModeId = undefined;
        await this.request(() => connection.agent.request("session/set_mode", { sessionId: this.sessionId!, modeId: targetId }));
        await settle();
        if (this.reportedModeId !== undefined && this.reportedModeId !== targetId) {
          throw new Error(`the agent reported "${this.reportedModeId}" after being set to "${targetId}"`);
        }
      }
      this.watchingMode = true;
      // 025 R-403 (SC-179): the model target, after the mode and before the start returns - so before any prompt.
      step = "model";
      modelNotices = await this.openModels(connection, this.sessionId!, opened, request.model);
    } catch (error) {
      this.replay = "off";
      await this.kill();
      if (this.cancelRequested) return this.startCancelled();
      if (request.resume !== undefined) {
        this.setState("stopped");
        if (step === "session/load" || step === "session/resume") {
          const unknownSession = isUnknownSession(error);
          return {
            ok: false,
            unknownSession,
            error: failure(
              "cannot-resume",
              unknownSession
                ? `${describeAgent(this.agent).label} no longer has this conversation.`
                : `${describeAgent(this.agent).label} could not continue this conversation: ${this.scrubbed(errorMessage(error))}`,
            ).error,
          };
        }
      } else {
        this.setState("gone");
      }
      if (error instanceof AgentExited && step !== "initialize" && step !== "session/new") {
        return failure("agent-exited", `${describeAgent(this.agent).label} ${this.scrubbed(error.message)} while starting.`);
      }
      const failedAt = step === "initialize" || step === "session/set_mode" ? step : "session/new";
      const refused = startFailure(this.agent, failedAt, error, request.versions, this.runEnv());
      if (refused.code === MODEL_UNREACHABLE_NOTICE) {
        this.deps.log?.("conversation.model-unreachable", `${this.conversationId} ${refused.detail}`);
        // 023 R-369: said before the start's own failure goes back, so it is in the conversation's log first.
        const variable = await this.sayKeyOnlyInUserSettings();
        // 023 R-369 (FR-369): a first start's conversation is dropped with its failure, so the notice
        // never reaches the panel; the same hint goes in the failure the panel does show. Name only.
        if (variable !== undefined && request.resume === undefined) {
          return { ok: false, error: startFailure(this.agent, failedAt, error, request.versions, this.runEnv(), keyEnvHint(this.agent, variable)) };
        }
      }
      return { ok: false, error: refused };
    }

    // R-354: stopped just as the start finished - the agent is already being killed.
    if (this.cancelRequested) {
      this.replay = "off";
      await this.kill();
      return this.startCancelled();
    }
    this.enqueue({ type: "mode", mode });
    for (const notice of modelNotices) this.enqueue(notice);
    this.touch();
    this.setState("idle");
    this.armIdle();
    this.checkBrowserTools();
    return { ok: true, agentSessionId: this.sessionId! };
  }

  /* ----------------------------------------------------------------------------------------- */
  /* 025 The model and its effort                                                               */
  /* ----------------------------------------------------------------------------------------- */

  /**
   * R-398 / R-403 / R-405: a session was opened (new, load, resume) and its mode confirmed. Reads the
   * offer and current from the agent's answer, then ends on `wanted` sending only the parts that
   * differ. Not a change: no `model` line (FR-401). A value no longer offered sends nothing and says
   * `model-unavailable`; a refusal says `model-refused` and the opening goes on with the agent's own.
   * Returns the notices to show after the mode line. An agent that ends meanwhile throws (`AgentExited`).
   */
  private async openModels(
    connection: acp.ClientConnection,
    sessionId: string,
    answer: unknown,
    wanted: ConversationModelWant | undefined,
  ): Promise<ConversationEvent[]> {
    const offer = readModelOffer(answer) ?? NO_MODELS;
    this.openedOfferValue = offer;
    this.openedOutcomeValue = "kept";
    this.modelStateValue = modelStateOf(offer, currentOf(answer));
    // The opening's answer is the agent's word: a late answer from before it is older (a mode reload).
    this.followedAllSent();
    const state = this.modelStateValue;
    if (state === undefined) return [];
    const target = resolveTarget(offer, currentParts(state.current), wanted === undefined ? undefined : wantedParts(wanted));
    if (target.kind === "none") return [];
    if (target.kind === "unavailable") {
      this.openedOutcomeValue = "unavailable";
      return [this.modelNotice("model-unavailable", `${this.label} no longer offers ${clip(target.model, NAME_MAX)}; the conversation uses ${modelName(state, state.current.model)} instead.`)];
    }
    const refused = await this.applyModel(connection, sessionId, wantedParts(wanted!), () => undefined);
    this.openedOutcomeValue = refused === undefined ? "applied" : refused.timedOut ? "timed-out" : "refused";
    return refused === undefined ? [] : [refused.notice];
  }

  /**
   * R-399 / R-403: the model first, then the effort as the agent's answer to the model left it (a
   * model change may move or narrow the efforts, D-025-12) - each one request, never retried, no slash
   * command (FR-402). `accepted` hears each part the agent took, with what was current before it.
   * Returns the first part refused - its `model-refused` notice and the agent's scrubbed text (nothing after it is sent).
   */
  private async applyModel(
    connection: acp.ClientConnection,
    sessionId: string,
    wanted: { model?: string; effort?: string },
    accepted: (part: "model" | "effort", before: ModelCurrent) => void,
  ): Promise<{ notice: ConversationEvent; text: string; timedOut?: true } | undefined> {
    for (const part of ["model", "effort"] as const) {
      const value = wanted[part];
      const state = this.modelStateValue;
      if (value === undefined || state === undefined) continue;
      const target = resolveTarget(offerOf(state), currentParts(state.current), { [part]: value });
      if (target.kind !== "send" || target[part] === undefined) continue;
      const request = requestsFor(offerOf(state), sessionId, { [part]: value })[0];
      if (request === undefined) continue;
      const before = { ...state.current };
      const serial = ++this.modelSetSent[part];
      try {
        const answer = await this.request(() =>
          this.boundedSet(
            () =>
              request.method === "session/set_config_option"
                ? connection.agent.request("session/set_config_option", request.params)
                : connection.agent.request("session/set_model", request.params),
            (late) => this.followLateAnswer(connection, part, value, serial, late),
          ),
        );
        await settle();
        // #23: the agent answered, then its exit was reported while the answer settled - no line
        // after that notice; the change ends as one the exit cut short.
        if (this.connection !== connection) throw new AgentExited(null);
        this.followModelAnswer(answer, part, value);
        this.modelSetFollowed[part] = Math.max(this.modelSetFollowed[part], serial);
      } catch (error) {
        if (error instanceof AgentExited || !this.live) throw error;
        // Its output closed before the exit was reported: the agent went away, it did not refuse.
        if (connection.signal.aborted) throw new AgentExited(null);
        if (error instanceof ModelSetTimedOut) {
          this.deps.log?.("conversation.model-set-timed-out", `${this.conversationId} ${request.method}`);
          // What is current now: the agent may have reported a change while this one waited.
          const text = this.modelTimedOutText(part, value, this.modelStateValue?.current ?? before, error.boundMs);
          return { notice: this.modelNotice("model-refused", text), text, timedOut: true };
        }
        const text = this.scrubbed(errorMessage(error));
        return { notice: this.modelRefused(part, value, before, text), text };
      }
      accepted(part, before);
    }
    return undefined;
  }

  /**
   * 0.17.0: one set request, bounded at MODEL_SET_BOUND_MS - past it, `ModelSetTimedOut`. The late
   * answer resolves nothing: a success goes to `onLate`, a late refusal says nothing.
   */
  private boundedSet(send: () => Promise<unknown>, onLate: (answer: unknown) => void): Promise<unknown> {
    const boundMs = this.deps.modelSetBoundMs ?? MODEL_SET_BOUND_MS;
    return new Promise((resolve, reject) => {
      let late = false;
      const timer = this.deps.clock.setTimer(() => {
        late = true;
        reject(new ModelSetTimedOut(boundMs));
      }, boundMs);
      send().then(
        (answer) => {
          if (late) {
            onLate(answer);
            return;
          }
          timer.cancel();
          resolve(answer);
        },
        (error: unknown) => {
          if (late) return;
          timer.cancel();
          reject(error);
        },
      );
    });
  }

  /**
   * 0.17.0: a timed-out set the agent answered after all - it did switch. Followed as the agent's own
   * report is (R-406): the answer's session options when it carries them, else the asked value (a
   * `session/set_model` answers `{}`); no line, no second result, the entry follows (`onModelChange`).
   * Not for another run, nor when the word followed for that part is newer (`serial` not above
   * `modelSetFollowed`): a later request's answer, the agent's own report or a session opening.
   */
  private followLateAnswer(connection: acp.ClientConnection, part: "model" | "effort", value: string, serial: number, answer: unknown): void {
    if (this.connection !== connection || !this.live || this.modelStateValue === undefined) return;
    if (serial <= this.modelSetFollowed[part]) return;
    this.modelSetFollowed[part] = serial;
    this.followLatePart(answer, part, value);
    this.deps.onModelChange?.(this);
  }

  /**
   * #24: a late answer's options may predate a change of the other part the agent accepted while it
   * was held, so only the asked part is taken from it. A model part brings that model's offer; the
   * effort followed meanwhile stays unless that model does not offer it (D-025-12: it moved).
   */
  private followLatePart(answer: unknown, part: "model" | "effort", value: string): void {
    const state = this.modelStateValue;
    if (state === undefined) return;
    const reported = state.source === "config" ? modelStateOf(readModelOffer(answer) ?? NO_MODELS, currentOf(answer)) : undefined;
    if (reported === undefined || reported.source !== "config") {
      this.modelStateValue = { ...state, current: { ...state.current, [part]: value } };
      return;
    }
    if (part === "effort") {
      const effort = reported.current.effort ?? value;
      this.modelStateValue = { ...state, current: { ...state.current, effort } };
      return;
    }
    const kept = state.current.effort;
    const effort = kept !== undefined && reported.efforts.some((entry) => entry.value === kept) ? kept : reported.current.effort;
    this.modelStateValue = { ...reported, current: { model: reported.current.model, ...(effort === undefined ? {} : { effort }) } };
  }

  /**
   * R-406 (FR-409): what the agent reports by itself in a `config_option_update` replaces the live
   * offer and current, with no line. Followed once the opening has read the session's models; the
   * older list is never in it.
   */
  private followReportedModels(answer: unknown): void {
    if (this.modelStateValue?.source !== "config") return;
    const reported = modelStateOf(readModelOffer(answer) ?? NO_MODELS, currentOf(answer));
    if (reported === undefined || reported.source !== "config") return;
    this.modelStateValue = reported;
    this.followedAllSent();
    this.deps.onModelChange?.(this);
  }

  /** 0.17.0: the agent's own word on both parts - every set request sent so far is older than it. */
  private followedAllSent(): void {
    this.modelSetFollowed.model = this.modelSetSent.model;
    this.modelSetFollowed.effort = this.modelSetSent.effort;
  }

  /**
   * R-406: an accepted request's answer replaces the offer and current when it carries the session
   * options (`session/set_config_option`); one that says nothing (`session/set_model` answers `{}`)
   * leaves the offer and makes the asked value current.
   */
  private followModelAnswer(answer: unknown, part: "model" | "effort", value: string): void {
    const state = this.modelStateValue;
    if (state === undefined) return;
    const reported = state.source === "config" ? modelStateOf(readModelOffer(answer) ?? NO_MODELS, currentOf(answer)) : undefined;
    if (reported !== undefined && reported.source === "config") {
      this.modelStateValue = reported;
      return;
    }
    this.modelStateValue = { ...state, current: { ...state.current, [part]: value } };
  }

  /**
   * R-402 (FR-403 - FR-405): the owner's change between turns - refused `busy` while a turn runs, a
   * card waits or a mode switch is under way; `model-unknown` for a value the live offer does not
   * list. A change that arrives while another is in flight waits behind it (at most
   * MODEL_SWITCH_QUEUE_MAX; one more is `busy`) and is then judged against what the agent reports at
   * that moment - a part already current sends nothing; the run ending meanwhile answers
   * `agent-exited`. One `model` line per part the agent accepted (D-025-12: a model change that
   * moved the effort names it, `effortChanged`); a refusal keeps what the agent reports and says
   * `model-refused` - in a notice and in the result.
   */
  async setModel(wanted: { model?: string; effort?: string }): Promise<CommandOutcome> {
    if (this.switching) {
      if (this.switchQueue.length >= MODEL_SWITCH_QUEUE_MAX) {
        return failure("busy", "The conversation is already changing its model; try again in a moment.");
      }
      const child = this.child;
      const go = await new Promise<boolean>((resolve) => this.switchQueue.push(resolve));
      if (!go) return failure("agent-exited", `${this.label} ended while changing its model.`);
      // The switch is this change's now: every way out hands it on.
      const refused = this.child === child ? this.modelChangeRefusal(wanted) : failure("agent-exited", `${this.label} ended while changing its model.`);
      if (refused !== undefined) {
        this.releaseSwitch();
        return refused;
      }
    } else {
      const refused = this.modelChangeRefusal(wanted);
      if (refused !== undefined) return refused;
      this.switching = true;
    }
    const connection = this.connection!;
    const sessionId = this.sessionId!;
    this.cancelIdle();
    try {
      const refused = await this.applyModel(connection, sessionId, wanted, (part, before) => {
        this.enqueue(this.modelLine(part, before, wanted));
        this.touch();
      });
      if (refused === undefined) return { ok: true };
      this.enqueue(refused.notice);
      return failure("model-refused", refused.text.trim() === "" ? `${this.label} refused the change.` : refused.text);
    } catch {
      return failure("agent-exited", `${this.label} ended while changing its model.`);
    } finally {
      this.releaseSwitch();
    }
  }

  /**
   * Why a change may not go now (switching aside): not running - or leaving, its output closed before
   * its exit is seen - a turn or card, or a value not offered.
   */
  private modelChangeRefusal(wanted: { model?: string; effort?: string }): CommandOutcome | undefined {
    if (this.connection === undefined || this.connection.signal.aborted || this.sessionId === undefined || !this.live || !this.watchingMode) {
      return failure("agent-exited", "The agent is not running; the model applies when the conversation continues.");
    }
    if (this.stateValue !== "idle" || this.turn !== undefined || this.ownerWaits > 0 || this.modeReset !== undefined) {
      return failure("busy", "The agent is still answering; stop it or wait for the end of its turn, then change the model.");
    }
    const state = this.modelStateValue;
    if (state === undefined) return failure("model-unknown", `${this.label} reports no models Hallpass could choose from.`);
    if (wanted.model !== undefined && !state.models.some((entry) => entry.value === wanted.model)) {
      return failure("model-unknown", `That model is not one ${this.label} offers in this conversation.`);
    }
    if (wanted.effort !== undefined && !state.efforts.some((entry) => entry.value === wanted.effort)) {
      return failure("model-unknown", `That reasoning effort is not one ${this.label} offers in this conversation.`);
    }
    return undefined;
  }

  /** FR-403: the switch goes to the oldest queued change, or ends (the idle countdown starts again). */
  private releaseSwitch(): void {
    const next = this.switchQueue.shift();
    if (next !== undefined) {
      next(true);
      return;
    }
    this.switching = false;
    this.armIdle();
  }

  /** FR-403: the run ended - every queued change answers `agent-exited`, none is sent. */
  private dropQueuedSwitches(): void {
    for (const go of this.switchQueue.splice(0)) go(false);
  }

  /**
   * FR-404 / D-025-12, by the agent's own names: a model part names the model, plus the effort with
   * `effortChanged` when the model moved it (and the owner did not ask for another one); an effort
   * part names the model and the effort.
   */
  private modelLine(part: "model" | "effort", before: ModelCurrent, wanted: { model?: string; effort?: string }): ConversationEvent {
    const state = this.modelStateValue!;
    const model = modelName(state, state.current.model);
    const effort = state.current.effort;
    if (part === "effort") return { type: "model", model, ...(effort === undefined ? {} : { effort: effortName(state, effort) }) };
    const moved = effort !== undefined && effort !== before.effort && effort !== wanted.effort;
    const followed = wanted.effort !== undefined && state.efforts.some((entry) => entry.value === wanted.effort);
    return { type: "model", model, ...(moved && !followed ? { effort: effortName(state, effort), effortChanged: true as const } : {}) };
  }

  /** R-402: "<agent> kept <kept>: it refused <asked> (<the agent's own text>)." - names, and the agent's text scrubbed. */
  private modelRefused(part: "model" | "effort", asked: string, before: ModelCurrent, agentText: string): ConversationEvent {
    const state = this.modelStateValue!;
    const name = part === "model" ? (value: string) => modelName(state, value) : (value: string) => effortName(state, value);
    const kept = part === "model" ? name(before.model) : before.effort === undefined ? "its own effort" : name(before.effort);
    const reason = clip(agentText.trim(), REFUSAL_TEXT_MAX);
    return this.modelNotice("model-refused", `${this.label} kept ${kept}: it refused ${name(asked)}${reason === "" ? "" : ` (${reason})`}.`);
  }

  /**
   * 0.17.0: "<agent> did not answer within <n> s, so the model is unchanged: it keeps <kept> and did
   * not switch to <asked>." - names only; the panel says it in the owner's language.
   */
  private modelTimedOutText(part: "model" | "effort", asked: string, before: ModelCurrent, boundMs: number): string {
    const state = this.modelStateValue!;
    const name = part === "model" ? (value: string) => modelName(state, value) : (value: string) => effortName(state, value);
    const kept = part === "model" ? name(before.model) : before.effort === undefined ? "its own effort" : name(before.effort);
    const seconds = Math.max(1, Math.round(boundMs / 1000));
    return `${this.label} did not answer within ${seconds} s, so the model is unchanged: it keeps ${kept} and did not switch to ${name(asked)}.`;
  }

  private modelNotice(code: "model-refused" | "model-unavailable", text: string): ConversationEvent {
    return { type: "notice", code, agent: this.agent, text: shown(text, 2048) };
  }

  private get label(): string {
    return describeAgent(this.agent).label;
  }

  /**
   * 023 R-365 (D-023-2, FR-364): after the session was created or loaded, whether this run took the
   * browser tools. An agent that takes no MCP servers (DeepSeek) is told at once; one that starts them
   * before answering (Hermes) has 10 s for its server to greet; others are not checked (FR-374). Only
   * a run that was offered the tools - a browser connection, a token not withdrawn - is checked.
   */
  private checkBrowserTools(): void {
    if (this.browserNoticeSent || this.deps.browser === undefined) return;
    const description = describeAgent(this.agent);
    if (!description.takesBrowserTools) {
      this.sayBrowserToolsMissing();
      return;
    }
    if (!description.checksBrowserTools || this.browserToken === undefined || this.browserAttachedRun) return;
    this.browserCheck = this.deps.clock.setTimer(() => {
      this.browserCheck = undefined;
      if (this.live && this.browserToken !== undefined && !this.browserAttachedRun) this.sayBrowserToolsMissing();
    }, BROWSER_CHECK_MS);
  }

  /**
   * 023 R-369 (D-023-6, FR-369/370): after a start or first turn failed for the agent's model or key,
   * whether the variable its settings name as its key source is in the owner's user settings but not in
   * what this run got (nor in the agent's own `.env`) - the browser started before it was set. Once per
   * run, only for an agent whose description says where that name is. Names only: no value is read
   * into Hallpass, and nothing of it goes to the broker log. Gives the variable's name when it said so.
   */
  private sayKeyOnlyInUserSettings(): Promise<string | undefined> {
    if (this.keyNameChecked || describeAgent(this.agent).keyNameSource !== "hermes-config") return Promise.resolve(undefined);
    this.keyNameChecked = true;
    this.keyNameCheck = (async () => {
      const variable = await keyNameOnlyInUserSettings(this.runEnv(), this.deps.userEnvironment ?? defaultUserEnvironmentPorts).catch(
        () => undefined,
      );
      if (variable === undefined) return undefined;
      this.enqueue({ type: "notice", code: "key-env-not-in-browser", agent: this.agent, variable, text: keyEnvHint(this.agent, variable) });
      return variable;
    })();
    return this.keyNameCheck;
  }

  /**
   * 024 R-379: this run's key-name check (023 R-369) once a failure began it - its notice said when it
   * resolves, with the variable's name if it found one; none when no check began.
   */
  get keyNameCheckDone(): Promise<string | undefined> | undefined {
    return this.keyNameCheck;
  }

  private sayBrowserToolsMissing(): void {
    if (this.browserNoticeSent) return;
    this.browserNoticeSent = true;
    this.enqueue({ type: "notice", code: "browser-tools-missing", agent: this.agent, text: agentHooks(this.agent).browserToolsMissing ?? `${describeAgent(this.agent).label} did not take Hallpass's browser tools.` });
  }

  private cancelBrowserCheck(): void {
    this.browserCheck?.cancel();
    this.browserCheck = undefined;
  }

  /**
   * 023 R-367: this run's error output, always read (the agent never blocks on a full pipe), kept as
   * its last 50 lines. Each line loses every value of the environment the run got, then the user's
   * profile folder (024 R-387), then key-shaped text, and only then is cut to 500 characters - so no beginning of a value is left at the cut. A
   * line is read up to `OUTPUT_LINE_READ_MAX` characters; the rest of a longer one is dropped unread,
   * and so is the end of what was read that a value could begin with (`withoutCutValue`) - the text
   * before it may shrink below 500 characters once scrubbed.
   */
  private readOutput(child: ChildProcess): void {
    const lines: string[] = [];
    this.outputLines = lines;
    this.runSerialValue = nextRunSerial();
    const stream = child.stderr;
    if (stream === null || stream === undefined) return;
    const env = this.runEnv();
    const keep = (raw: string): void => {
      const text = raw.replace(/\r$/u, "");
      if (text.trim().length === 0) return;
      // 024 R-387: the profile folder in any case or slash, here where the line is kept, so a reply
      // by conversation and one by agent hand out the same line.
      const scrubbed = withoutUserProfile(withoutEnvironmentValues(text, env), env.USERPROFILE);
      lines.push(redact(scrubbed).slice(0, CONVERSATION_DIAGNOSTIC_LINE_MAX_CHARS));
      if (lines.length > CONVERSATION_DIAGNOSTIC_LINES_MAX) lines.shift();
    };
    let partial = "";
    // Once a line is cut, the rest of it is not read: joined to the cut, it would hide a cut value.
    let cut = false;
    const add = (piece: string): void => {
      if (cut) return;
      partial += piece;
      if (partial.length <= OUTPUT_LINE_READ_MAX) return;
      partial = withoutCutValue(partial.slice(0, OUTPUT_LINE_READ_MAX), env);
      cut = true;
    };
    const endLine = (): void => {
      keep(partial);
      partial = "";
      cut = false;
    };
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      const [first, ...rest] = chunk.split("\n");
      add(first!);
      for (const part of rest) {
        endLine();
        add(part);
      }
    });
    stream.once("end", endLine);
    stream.on("error", () => undefined);
  }

  /** 023 R-367 (FR-372): the latest run's lines, for the panel's conversation details. */
  diagnostics(): string[] {
    return [...this.outputLines];
  }

  /** 024 R-387: the order of this conversation's latest run among the broker's runs (`nextRunSerial`); 0 before one. */
  get runSerial(): number {
    return this.runSerialValue;
  }

  /** 023 R-365: the worker accepted this conversation's `hallpass` server greeting - this run has the tools. */
  browserAttached(): void {
    if (!this.live) return;
    this.browserAttachedRun = true;
    this.cancelBrowserCheck();
  }

  /** SC-161: everything this run's agent was started with - the broker's environment and the launch's own. */
  private runEnv(): Readonly<Record<string, string | undefined>> {
    return { ...process.env, ...this.launchEnv };
  }

  /**
   * SC-161 (T692): the agent's own words with no value of any variable it ran with, on every path
   * that shows them - nor the browser token or an extra server's values (S21), which travel in the
   * `session/new` parameters rather than the environment and an agent may echo back in an error.
   */
  private scrubbed(text: string): string {
    return withoutEnvironmentValues(
      text,
      withSecrets(this.runEnv(), { browserToken: this.browserToken ?? this.inertToken }),
    );
  }

  /** R-322: this run's `hallpass` entry, or nothing without a browser connection; then (027 R-419) the run's extras. */
  private mcpServers(): acp.McpServer[] {
    const browser = this.deps.browser;
    const token = this.browserToken ?? this.inertToken;
    const own = browser === undefined || token === undefined ? [] : browser.servers(this.conversationId, token, this.serverName);
    return own;
  }

  /** The run's token, handed to the worker again (a new relay's worker holds none); a revoked run has none. */
  regrant(): void {
    if (this.browserToken === undefined || !this.live) return;
    this.deps.browser?.grant({ conversationId: this.conversationId, token: this.browserToken });
  }

  /**
   * T558: the owner withdrew consent - this run loses browser access for good. The agent keeps
   * running; only its next agent process (a start or resume) is minted a token again.
   */
  revokeBrowserToken(): void {
    if (this.browserToken === undefined) return;
    this.browserToken = undefined;
    // 023 R-365: a run without access is not asked whether it took the tools.
    this.cancelBrowserCheck();
    this.deps.browser?.grant({ conversationId: this.conversationId, token: null });
    // A reload with no entry would let the owner's own `hallpass` load for this session (R-322).
    this.inertToken = this.deps.browser?.mint();
  }

  /**
   * The pool's admission holds the slot from here until `start` settles (FR-311). A Stop already
   * recorded stays: `start` ends with it (T668) - only `startCancelled` clears it.
   */
  reserve(): void {
    this.setState("starting");
  }

  /**
   * R-354 (T659): Stop on a conversation that is still starting ends the start - the agent's process
   * tree is killed (the broker sets no timeout of its own on a start, which may take minutes), and
   * `start` ends `stopped` with `start-cancelled`. Before the agent is spawned, `start` sees the
   * request and spawns nothing. `listed` (T668): a first start the pool lists, Stopped while it still
   * waits for its slot - not `starting` yet, the Stop is recorded all the same.
   */
  async cancelStart(listed = false): Promise<void> {
    if (this.stateValue !== "starting" && !(listed && this.child === undefined)) return;
    this.cancelRequested = true;
    const child = this.child;
    if (child === undefined) return;
    const gone = new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("exit", () => done());
    });
    killTree(child.pid);
    child.kill();
    await gone;
  }

  /** R-354: the start the owner stopped ends here: not started, said with `start-cancelled`. */
  private startCancelled(): StartOutcome {
    this.cancelRequested = false;
    this.setState("stopped", "start-cancelled");
    return failure("start-cancelled", `You stopped ${describeAgent(this.agent).label} while it was starting.`);
  }

  /** A request that fails as soon as the agent exits, rather than whenever the stream notices. */
  private request<T>(send: () => Promise<T>): Promise<T> {
    return Promise.race([send(), this.exited ?? Promise.reject(new AgentExited(null))]);
  }

  /* ----------------------------------------------------------------------------------------- */
  /* The owner's commands                                                                        */
  /* ----------------------------------------------------------------------------------------- */

  /** Whether a message could go now: a running agent, idle, no turn and no mode reload. */
  canSend(): CommandOutcome {
    if (this.connection === undefined || this.sessionId === undefined || !this.live) {
      return failure("agent-exited", "The agent is not running.");
    }
    if (this.stateValue !== "idle" || this.turn !== undefined || this.switching) {
      // T547 (G3): its own code, so the panel can say "wait or stop" rather than "the helper is gone".
      return failure("busy", "The agent is still answering; stop it or wait for the end of its turn.");
    }
    return { ok: true };
  }

  /**
   * `startTabId`: the tab the owner was viewing, the turn's first browser target (FR-306).
   * `attachments` (022): ready, files already in place; the pool checked them against `accepts`.
   */
  send(text: string, startTabId?: number, attachments: readonly ReadyAttachment[] = []): CommandOutcome {
    const ready = this.canSend();
    if (!ready.ok) return ready;
    const connection = this.connection!;
    this.cancelIdle();
    this.touch();
    // R-321 / FR-306: the token again with this turn's start tab, before the prompt can use it.
    // Without one, the grant still replaces a start tab an earlier turn left unused.
    if (this.browserToken !== undefined) {
      this.deps.browser?.grant({
        conversationId: this.conversationId,
        token: this.browserToken,
        ...(startTabId === undefined ? {} : { startTabId }),
      });
    }
    const summaries = attachmentSummaries(attachments);
    this.enqueue({ type: "text", role: "owner", text, ...(summaries.length === 0 ? {} : { attachments: summaries }) });
    const turn: Turn = { cancelled: false, stopped: false, rejected: new Set() };
    this.turn = turn;
    this.setState("running");
    const sessionId = this.sessionId!;
    const blocks = promptBlocks(text, attachments, this.acceptsValue !== undefined && !this.acceptsValue.context);
    const prompt = () => connection.agent.request("session/prompt", { sessionId, prompt: blocks });
    Promise.resolve()
      .then((): Promise<acp.PromptResponse> => (turn.cancelled ? Promise.resolve({ stopReason: "cancelled" }) : prompt()))
      .then(
        async (response) => {
          await settle();
          this.turnWentThrough = true;
          // R-316: the turn is over only once a drifted mode is set back.
          await this.modeReset;
          if (response.stopReason !== "end_turn" && response.stopReason !== "cancelled") {
            this.enqueue({
              type: "notice",
              code: STOP_NOTICE_CODES[response.stopReason] ?? "stop-other",
              text: shown(`The agent ended its turn: ${String(response.stopReason)}.`, 2048),
            });
          }
          this.endTurn(turn);
        },
        async (error: unknown) => {
          await settle();
          if (this.turn !== turn || !this.live) return;
          if (connection.signal.aborted) {
            // The agent's output closed under the turn: it is leaving. Its exit is the crash
            // (FR-298, cards closed `agent-exited`); one that lingers without a voice is ended.
            this.child?.kill();
            return;
          }
          const said = errorMessage(error);
          // SC-161: no value of any variable the agent ran with, whichever notice says it.
          const clean = redact(this.scrubbed(said));
          if (isModelUnreachable(said)) {
            // R-356 / FR-355: where the agent's own setting lives.
            this.deps.log?.("conversation.model-unreachable", `${this.conversationId} ${clip(clean, 600)}`);
            this.enqueue({ type: "notice", code: MODEL_UNREACHABLE_NOTICE, text: shown(`${modelSetupHint(this.agent)} The agent said: ${clean}`, 2048) });
            // 023 R-369: the first message of the run - said when the check is done, the turn ends now.
            if (!this.turnWentThrough) void this.sayKeyOnlyInUserSettings();
          } else {
            this.enqueue({ type: "notice", code: "turn-failed", text: shown(`The agent's turn failed: ${clean}`, 2048) });
          }
          this.endTurn(turn);
        },
      );
    return { ok: true };
  }

  /** Stop the current turn: `session/cancel`, open cards closed as cancelled (FR-285). */
  stop(): CommandOutcome {
    if (this.turn === undefined) return { ok: true };
    this.turn.stopped = true;
    this.cancelTurn();
    return { ok: true };
  }

  /**
   * Ends the agent on purpose: idle limit or eviction (`stopped`, resumable), removal or broker
   * shutdown (`gone`). Its stdin closes first (an ACP agent ends with its input), then it is killed
   * after the bound; the job is the backstop either way.
   */
  async close(target: "stopped" | "gone"): Promise<void> {
    return this.end(target);
  }

  /** `close`, or for a restart (R-351) `starting`: the conversation shows that it is starting again. */
  private async end(target: "stopped" | "gone" | "starting"): Promise<void> {
    this.cancelIdle();
    const child = this.child;
    if (child === undefined) {
      if (this.stateValue !== "crashed" || target === "gone") this.setState(target);
      return;
    }
    this.closing = { target };
    const gone = new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("exit", () => done());
    });
    child.stdin?.end();
    const timer = setTimeout(() => child.kill(), AGENT_STOP_BOUND_MS);
    await gone;
    clearTimeout(timer);
  }

  page(fromSeq: number): ConversationPage {
    return this.log.page(fromSeq);
  }

  /* ----------------------------------------------------------------------------------------- */
  /* What the agent sends                                                                       */
  /* ----------------------------------------------------------------------------------------- */

  private onUpdate(params: acp.SessionNotification): void {
    if (this.sessionId !== undefined && params.sessionId !== this.sessionId) return;
    const update = params.update;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "user_message_chunk": {
        if (this.replay === "drop") return;
        // Outside a replay the owner's words are the broker's own echo (`send`), not the agent's.
        if (update.sessionUpdate === "user_message_chunk" && this.replay !== "show") return;
        if (update.sessionUpdate === "user_message_chunk" && update.content.type === "image") {
          // 022 R-343: a picture of the owner's earlier message, shown as a chip without a thumbnail.
          this.enqueue({ type: "text", role: "owner", text: "", attachments: [REPLAYED_IMAGE] });
          return;
        }
        if (update.sessionUpdate === "user_message_chunk" && update.content.type === "resource") {
          // Issue #96 item 5: an attached page the agent replays as the resource itself, shown as a chip.
          if ("text" in update.content.resource && typeof update.content.resource.text === "string") {
            const attachments = [resourceChip({ uri: update.content.resource.uri, text: update.content.resource.text })];
            this.enqueue({ type: "text", role: "owner", text: "", attachments });
          }
          return;
        }
        if (update.content.type !== "text") return;
        if (update.sessionUpdate === "user_message_chunk") {
          // Issue #96 item 5: an attached page or file that came back as text is a chip, not its text.
          const split = splitReplayedOwnerText(update.content.text);
          if (split !== undefined) {
            this.enqueue({ type: "text", role: "owner", text: split.text, attachments: split.attachments });
            return;
          }
        }
        this.enqueue({ type: "text", role: update.sessionUpdate === "agent_message_chunk" ? "agent" : "owner", text: update.content.text });
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        if (this.replay === "drop") return;
        // FR-285 / T537: after stop, nothing more of that turn's tools is shown.
        if (this.turn?.cancelled) return;
        this.announce(update);
        this.showTool(update);
        return;
      }
      case "agent_thought_chunk": {
        // 023 R-371: that the agent thinks, once per live turn - never the thought itself.
        const turn = this.turn;
        if (this.replay !== "off" || turn === undefined || turn.cancelled || turn.thinkingSaid) return;
        turn.thinkingSaid = true;
        this.enqueue({ type: "activity", activity: "thinking" });
        return;
      }
      case "current_mode_update": {
        this.reportedModeId = update.currentModeId;
        // An agent without ACP modes (R-351) has no mode of the owner's to drift from or to set back.
        if (this.watchingMode && this.ownerModeId !== undefined && update.currentModeId !== this.ownerModeId) {
          this.onDrift(update.currentModeId);
        }
        return;
      }
      case "config_option_update": {
        // 025 R-406 (FR-409): the agent's own report replaces the live offer and current - no line.
        this.followReportedModels({ configOptions: update.configOptions });
        return;
      }
      default:
        return;
    }
  }

  /** `refusedAs`: why the broker itself refused the action (R-555), kept for the row's later updates. */
  private showTool(update: acp.ToolCallUpdate & { kind?: acp.ToolKind | null }, refusedAs?: ToolReason): void {
    const id = clip(update.toolCallId, 128);
    const known = this.tools.get(id);
    const mapped = update.status ? TOOL_STATUS[update.status] : undefined;
    const status =
      mapped === "failed" && this.turn?.rejected.has(update.toolCallId) ? "refused" : (mapped ?? known?.status ?? "pending");
    const title = typeof update.title === "string" ? shown(update.title, 200) : (known?.title ?? "");
    // R-562: a failed call of the session's own browser tools says why, from the tool's answer.
    const reason =
      refusedAs ??
      known?.reason ??
      (status === "failed" && requestedBrowserTool({ title: known?.title ?? update.title ?? null }, this.serverName) !== undefined
        ? failedStepReason(update.content)
        : undefined);
    const view: ToolView = {
      kind: update.kind ? toolKind(update.kind) : (known?.kind ?? "other"),
      title,
      inputSummary:
        update.rawInput !== undefined || update.locations
          ? shown(summarizeInput(update.rawInput, update.locations), 400)
          : (known?.inputSummary ?? ""),
      status,
      ...(reason === undefined ? {} : { reason }),
    };
    this.tools.set(id, view);
    this.enqueue({ type: "tool", toolCallId: id, ...view });
  }

  /** R-353: what this turn's `tool_call` / `tool_call_update` said of an action, merged per id. */
  private announce(update: acp.ToolCallUpdate & { kind?: acp.ToolKind | null }): void {
    const before = this.announced.get(update.toolCallId);
    const detail = announcedDetail(update);
    this.announced.set(update.toolCallId, {
      ...before,
      ...(typeof update.title === "string" && update.title.length > 0 ? { title: update.title } : {}),
      ...(update.kind ? { kind: toolKind(update.kind) } : {}),
      ...(detail.length > 0 ? { detail } : {}),
    });
  }

  private onPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const { toolCall, options } = params;
    // A request outside a live turn, or after the owner (or a drift) cancelled it, is answered cancelled.
    if (this.turn === undefined || this.turn.cancelled) return Promise.resolve({ outcome: { outcome: "cancelled" } });
    const id = clip(toolCall.toolCallId, 128);
    const known = this.tools.get(id);
    const announced = this.announced.get(toolCall.toolCallId);
    const kind = toolCall.kind ? toolKind(toolCall.kind) : (announced?.kind ?? known?.kind ?? "other");
    const title = toolCall.title ?? announced?.title ?? known?.title ?? "";
    // 042 R-555: a tool of this run's own `hallpass` server runs without a card - the browser's site
    // gate is its consent, as on every other route. Only a *once* answer is ever sent (R-317).
    const once = options.find((option) => option.kind === "allow_once");
    const named = requestedBrowserTool({ title: toolCall.title ?? announced?.title ?? null, _meta: toolCall._meta }, this.serverName);
    if (named !== undefined && once !== undefined) {
      if (known === undefined) this.showTool({ ...toolCall, kind, title });
      return Promise.resolve({ outcome: { outcome: "selected", optionId: once.optionId } });
    }
    // Anything else - which a locked agent cannot ask for - is refused, so the panel stays fail-closed
    // if a lock ever leaks. The log names the conversation and the kind, never what the action said.
    this.deps.log?.("permission.non-browser", `${this.conversationId} ${kind}`);
    this.turn.rejected.add(toolCall.toolCallId);
    this.showTool({ ...toolCall, kind, title, status: "failed" }, "not-a-browser-tool");
    // Only a *once* answer: with no reject-once option the request is cancelled, never answered "always".
    const reject = options.find((option) => option.kind === "reject_once");
    return Promise.resolve(
      reject === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: reject.optionId } },
    );
  }

  /**
   * 029 R-431: a form question for this session during a live turn becomes a card; anything else
   * (outside a turn, another session, request-scoped, a link) is answered `cancel` and never shown.
   */
  private onQuestion(params: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse> {
    const cancel: acp.CreateElicitationResponse = { action: "cancel" };
    if (this.turn === undefined || this.turn.cancelled) return Promise.resolve(cancel);
    if (params.mode !== "form") return Promise.resolve(cancel);
    const scope = params as { sessionId?: unknown };
    if (typeof scope.sessionId !== "string" || scope.sessionId !== this.sessionId) return Promise.resolve(cancel);
    const form = params as Extract<acp.CreateElicitationRequest, { mode: "form" }>;
    const mapped = questionFromRequest(form);
    // R-430: the tool call it names, only when this turn announced it; never a guess.
    const callId = typeof (form as { toolCallId?: unknown }).toolCallId === "string" ? (form as { toolCallId: string }).toolCallId : undefined;
    const announced = callId === undefined ? undefined : this.announced.get(callId);
    const toolTitle = announced?.title?.trim() ? shown(announced.title, 200) : undefined;
    const requestId = `q-${++this.cardCounter}`;
    return new Promise((resolve) => {
      // Only the agent's own `$/cancel_request` (-32800) is a withdrawal; a closing connection aborts
      // every request too, and that ending is the exit's (`agent-exited`, from onExit).
      const onWithdrawn = () => {
        const reason: unknown = signal.reason;
        if (!(reason instanceof acp.RequestError) || reason.code !== -32800) return;
        const held = this.questions.get(requestId);
        if (held !== undefined) this.closeQuestion(held, "withdrawn", cancel);
      };
      signal.addEventListener("abort", onWithdrawn, { once: true });
      this.questions.set(requestId, {
        requestId,
        fields: mapped.fields,
        resolve,
        release: () => signal.removeEventListener("abort", onWithdrawn),
      });
      this.enqueue({
        type: "question",
        requestId,
        message: redact(mapped.message),
        ...(announced !== undefined && callId !== undefined ? { toolCallId: clip(callId, 128) } : {}),
        ...(toolTitle !== undefined ? { toolTitle } : {}),
        fields: mapped.fields,
        ...(mapped.skipOnly ? { skipOnly: true as const } : {}),
        ...(mapped.waitsMs !== undefined ? { waitsMs: mapped.waitsMs } : {}),
      });
      this.setState("waiting-for-owner");
    });
  }

  private closeQuestion(question: HeldQuestion, ending: QuestionEnding, response: acp.CreateElicitationResponse, summary?: string): void {
    if (!this.questions.delete(question.requestId)) return;
    question.release();
    this.enqueue({ type: "question-closed", requestId: question.requestId, ending, ...(summary !== undefined ? { summary } : {}) });
    question.resolve(response);
    if (this.ownerWaits === 0 && this.stateValue === "waiting-for-owner") this.setState("running");
  }

  /**
   * 029 R-434: the owner's Send or Skip. Send is checked against the fields shown; a reply that does
   * not fit leaves the card open. A card already closed (answered in another panel document) is not open.
   */
  questionReply(requestId: string, reply: QuestionReply): QuestionReplyResult {
    const question = this.questions.get(requestId);
    if (question === undefined) return { kind: "not-open" };
    if (reply.action === "decline") {
      this.closeQuestion(question, "skipped", { action: "decline" });
      return { kind: "answered" };
    }
    const checked = checkReply(question.fields, reply.values);
    if (!checked.ok) return { kind: "invalid", reason: checked.reason };
    this.closeQuestion(question, "answered", { action: "accept", content: checked.content }, summarize(question.fields, checked.content));
    return { kind: "answered" };
  }

  /** R-316: the agent changed its own mode. Cancel what is pending, put the owner's mode back, say so. */
  private onDrift(modeId: string): void {
    const label = this.modeValue === "strict" ? "strict mode" : "the mode Hallpass chose";
    if (this.turn !== undefined && !this.turn.cancelled) this.cancelTurn();
    this.enqueue({
      type: "mode",
      mode: this.modeValue,
      note: shown(`The agent switched itself to its "${modeId}" mode; Hallpass stopped the turn and set ${label} back.`, 400),
    });
    const connection = this.connection;
    const sessionId = this.sessionId;
    const ownerModeId = this.ownerModeId;
    if (connection === undefined || sessionId === undefined || ownerModeId === undefined) return;
    const reset: Promise<void> = connection.agent.request("session/set_mode", { sessionId, modeId: ownerModeId }).then(
      () => undefined,
      (error: unknown) => {
        if (!this.live) return;
        // An agent left in a mode the owner did not choose is not left running.
        this.enqueue({
          type: "notice",
          code: "mode-reset-failed",
          text: shown(`Hallpass could not set the mode back (${this.scrubbed(errorMessage(error))}); the agent was stopped.`, 2048),
        });
        void this.close("stopped");
      },
    );
    this.modeReset = reset;
    void reset.finally(() => {
      if (this.modeReset === reset) this.modeReset = undefined;
    });
  }

  private cancelTurn(): void {
    const turn = this.turn;
    if (turn === undefined) return;
    turn.cancelled = true;
    // ACP: a client that cancels answers its open permission requests `cancelled`.
    for (const question of [...this.questions.values()]) this.closeQuestion(question, "cancelled", { action: "cancel" });
    const connection = this.connection;
    if (connection !== undefined && this.sessionId !== undefined) {
      connection.agent.notify("session/cancel", { sessionId: this.sessionId }).catch(() => undefined);
    }
  }

  private endTurn(turn: Turn): void {
    if (this.turn !== turn) return;
    this.turn = undefined;
    this.announced.clear();
    if (turn.stopped) {
      this.enqueue({ type: "notice", code: "turn-stopped", text: "Stopped. Nothing more from that turn will run." });
    }
    for (const question of [...this.questions.values()]) this.closeQuestion(question, "cancelled", { action: "cancel" });
    this.touch();
    if (this.live && (this.stateValue === "running" || this.stateValue === "waiting-for-owner")) {
      this.setState("idle");
      this.armIdle();
    }
  }

  private onExit(child: ChildProcess, code: number | null): void {
    if (this.child !== child) return;
    this.child = undefined;
    // R-321: the token dies with the run, however it ended (stop, idle, eviction, crash, failed start).
    if (this.browserToken !== undefined) {
      this.browserToken = undefined;
      this.deps.browser?.grant({ conversationId: this.conversationId, token: null });
    }
    this.inertToken = undefined;
    this.connection?.close();
    this.connection = undefined;
    this.watchingMode = false;
    this.cancelIdle();
    this.cancelBrowserCheck();
    // FR-403: changes queued behind a switch never reach a later run; the one in flight hears the exit itself.
    this.dropQueuedSwitches();
    this.turn = undefined;
    this.announced.clear();
    for (const question of [...this.questions.values()]) this.closeQuestion(question, "agent-exited", { action: "cancel" });
    const closing = this.closing;
    this.closing = undefined;
    if (closing !== undefined) {
      this.setState(closing.target);
      return;
    }
    // An exit during start is the start's to report.
    if (this.stateValue === "starting") return;
    // FR-298: say so, offer "continue" (the next message resumes), never retry on its own.
    this.enqueue({
      type: "notice",
      code: "agent-exited",
      text: `${describeAgent(this.agent).label} ended unexpectedly${code === null ? "" : ` (exit ${code})`}. Send a message to continue.`,
    });
    this.deps.log?.("conversation.agent-exited", `${this.conversationId} ${code ?? "signal"}`);
    this.setState("crashed");
  }

  private async kill(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    this.closing = { target: "gone" };
    const gone = new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("exit", () => done());
    });
    child.kill();
    await gone;
    this.closing = undefined;
  }

  /* ----------------------------------------------------------------------------------------- */
  /* State, idle and the outgoing events                                                        */
  /* ----------------------------------------------------------------------------------------- */

  /** `code`: R-354's `start-cancelled`, on the `stopped` that ends a start the owner stopped. */
  private setState(state: ConversationState, code?: "start-cancelled"): void {
    if (this.stateValue === state) return;
    this.stateValue = state;
    if (state !== "idle") this.cancelIdle();
    this.enqueue({ type: "state", state, ...(code === undefined ? {} : { code }) });
    this.deps.onStateChange?.(this);
  }

  private touch(): void {
    this.lastActivity = this.deps.clock.now();
  }

  /**
   * 022 T618: a piece of an attachment for its next message arrived - activity like a message: the
   * idle stop counts from now, and eviction sees it as recently used.
   */
  noteActivity(): void {
    this.touch();
    if (this.idleTimer !== undefined) this.armIdle();
  }

  /** FR-297: only an idle conversation with no card counts down; a waiting card never expires (FR-294). */
  private armIdle(): void {
    this.cancelIdle();
    if (!this.evictable) return;
    this.idleTimer = this.deps.clock.setTimer(() => {
      this.idleTimer = undefined;
      if (this.evictable && this.live) this.deps.onIdle?.(this);
    }, this.deps.idleMs ?? CONVERSATION_IDLE_MS);
  }

  private cancelIdle(): void {
    this.idleTimer?.cancel();
    this.idleTimer = undefined;
  }

  /**
   * In order, with text held to one frame per 50 ms (R-318): a text chunk joins the text still
   * waiting at the end of the outbox; anything else waits behind it, so order is never changed.
   */
  private enqueue(event: ConversationEvent): void {
    if (event.type === "text" && event.text.length === 0 && event.attachments === undefined) return;
    if (event.type === "text" || event.type === "tool") this.contentShown = true;
    if (event.type === "text") {
      const last = this.outbox.at(-1);
      // 022: the owner's attachments stay with the words they came with, at most 11 to one event.
      const attachments = [...(last?.type === "text" ? (last.attachments ?? []) : []), ...(event.attachments ?? [])];
      if (
        last?.type === "text" &&
        last.role === event.role &&
        last.text.length + event.text.length <= CONVERSATION_TEXT_MAX_CHARS &&
        attachments.length <= CONVERSATION_MAX_ATTACHMENTS
      ) {
        this.outbox[this.outbox.length - 1] = {
          ...last,
          text: last.text + event.text,
          ...(attachments.length === 0 ? {} : { attachments }),
        };
      } else if (event.text.length === 0) {
        this.outbox.push(event);
      } else {
        for (let start = 0; start < event.text.length; start += CONVERSATION_TEXT_MAX_CHARS) {
          this.outbox.push({
            type: "text",
            role: event.role,
            text: event.text.slice(start, start + CONVERSATION_TEXT_MAX_CHARS),
            ...(start === 0 && event.attachments !== undefined ? { attachments: event.attachments } : {}),
          });
        }
      }
    } else {
      this.outbox.push(event);
    }
    this.drain();
  }

  private drain(): void {
    while (this.outbox.length > 0) {
      const head = this.outbox[0]!;
      if (head.type === "text") {
        const wait = this.lastTextAt + TEXT_FRAME_INTERVAL_MS - this.deps.clock.now();
        if (wait > 0) {
          this.flushTimer ??= this.deps.clock.setTimer(() => {
            this.flushTimer = undefined;
            this.drain();
          }, wait);
          return;
        }
        this.lastTextAt = this.deps.clock.now();
      }
      this.outbox.shift();
      this.emit(head);
    }
  }

  /** Lets text that arrived before a response settle into the outbox (replay); the rate still holds. */
  private flushText(): void {
    this.drain();
  }

  private emit(event: ConversationEvent): void {
    const shownEvent: ConversationEvent = event.type === "text" ? { ...event, text: redact(event.text) } : event;
    const seq = this.log.append(shownEvent);
    this.deps.onEvent({ conversationId: this.conversationId, seq, event: shownEvent });
  }
}

/**
 * What an agent's error says, as the notices show it (after scrubbing and their own cut). 0.16.1: the
 * Codex connector fails a turn its account cannot run (usage limit, a refused sign-in) with the
 * generic JSON-RPC -32603 "Internal error" and puts Codex's own words in `data.message` (the ACP SDK's
 * own wrapping: `data.details`); those words are said, in place of a bare "Internal error".
 */
function errorMessage(error: unknown): string {
  const message = plainErrorMessage(error);
  const detail = errorDataText(error);
  if (detail === "" || message.includes(detail)) return message;
  return message === "" || GENERIC_RPC_MESSAGE.test(message) ? detail : `${message}: ${detail}`;
}

/** The JSON-RPC message that says nothing beyond its code: replaced by the error's detail when it has one. */
const GENERIC_RPC_MESSAGE = /^internal error$/iu;

/**
 * 0.16.1: the text of an error's `data` - itself, or its `message` / `details` / `detail` - read up
 * to `OUTPUT_LINE_READ_MAX`. Every notice that says it scrubs it and then cuts it far shorter, so a
 * value this read limit cuts never reaches what is shown.
 */
function errorDataText(error: unknown): string {
  const data = error && typeof error === "object" ? (error as { data?: unknown }).data : undefined;
  let text = "";
  if (typeof data === "string") text = data;
  else if (data && typeof data === "object") {
    const fields = data as { message?: unknown; details?: unknown; detail?: unknown };
    const found = [fields.message, fields.details, fields.detail].find((value) => typeof value === "string" && value.trim() !== "");
    text = typeof found === "string" ? found : "";
  }
  return text.trim().slice(0, OUTPUT_LINE_READ_MAX);
}

function plainErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return String(error);
}

/** R-356: the notice code of a turn the agent could not run because its model was out of reach. */
const MODEL_UNREACHABLE_NOTICE: ConversationError["code"] = "agent-model-unreachable";

/**
 * R-356: an agent's error that names its model endpoint or its key - the connection refused or not
 * made, 401 / 403, or a key variable that is missing. Not a key prompt: the hint names where the
 * agent's own setting lives (FR-355).
 */
const MODEL_UNREACHABLE: readonly RegExp[] = [
  /\bECONNREFUSED\b|connection refused|\bENOTFOUND\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|could not connect|failed to connect|fetch failed/iu,
  /\b40[13]\b|unauthori[sz]ed|forbidden|authentication failed|invalid[ _-]?api[ _-]?key|incorrect api key/iu,
  /\b[A-Z][A-Z0-9_]*_(?:API_KEY|KEY|TOKEN)\b[^\n]{0,40}\b(?:not set|missing|unset|required|empty)\b/u,
  /\b(?:missing|no)\b[^\n]{0,20}\bapi[ _-]?key\b/iu,
  // R-358: Hermes with no model chosen yet ("not connected to any AI provider yet. Run `hermes model`").
  /not connected to any (?:ai )?provider|\bno (?:ai |model )?provider\b|\bhermes model\b/iu,
];

export function isModelUnreachable(text: string): boolean {
  return MODEL_UNREACHABLE.some((pattern) => pattern.test(text));
}

/** FR-355: where each agent keeps its model and key - its own configuration, never Hallpass; 042: the host hook table says where, an entry with none is named by its label. */
function modelSetupHint(agent: ConversationAgent): string {
  const label = describeAgent(agent).label;
  const where = agentHooks(agent).modelSettingsAt ?? `${label}'s own settings`;
  return `${label} could not reach its model. Check ${where}; Hallpass never asks for or keeps a key.`;
}

export { withoutEnvironmentValues };

/**
 * T692 (R-356, FR-355): a start the agent refused because its model is out of reach (a 401, a refused
 * connection, R-358: no provider chosen yet) says where the agent's own setting lives, as a turn does;
 * any other refusal is `classifyStartFailure`'s - a version problem only when another version than the
 * tested one was found, or the modes it offers do not fit (`session/set_mode`, said as `session/new`).
 * `env` is everything the agent ran with: no value of it is said (SC-161). 023 R-369: `keyHint`, when
 * given, follows the setup hint - before the agent's own words, so the 600-character cut never reaches it.
 */
function startFailure(
  agent: ConversationAgent,
  step: "initialize" | "session/new" | "session/set_mode",
  error: unknown,
  versions: StartFailureVersions,
  env: Readonly<Record<string, string | undefined>>,
  keyHint?: string,
): ConversationError {
  const shownStep = step === "initialize" ? "initialize" : "session/new";
  const classified = classifyStartFailure(shownStep, error, versions, env, step === "session/set_mode");
  const said = errorMessage(error);
  if (classified.code === "agent-missing" || !isModelUnreachable(said)) return classified;
  const hints = keyHint === undefined ? modelSetupHint(agent) : `${modelSetupHint(agent)} ${keyHint}`;
  return failure(MODEL_UNREACHABLE_NOTICE, `${hints} The agent said (${shownStep}): ${withoutEnvironmentValues(said, env)}`).error;
}

/**
 * 023 R-369 (D-023-6, FR-369/370): the variable named as the agent's key source is in the owner's user
 * settings, but this browser started before it was. `variable` is a name (`conversationEnvNameSchema`),
 * never a value.
 */
function keyEnvHint(agent: ConversationAgent, variable: string): string {
  return `${variable} is set in your Windows user settings, but this browser started before it was, so ${describeAgent(agent).label} did not get it. Quit the browser completely (also when it keeps running in the background), then open it again.`;
}

/** R-319: a `session/load` refused for an unknown session marks the entry "cannot continue" (FR-304). */
function isUnknownSession(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return code === -32002 || /not found|unknown session|no such session/iu.test(plainErrorMessage(error));
}

/* ------------------------------------------------------------------------------------------- */
/* The pool                                                                                     */
/* ------------------------------------------------------------------------------------------- */

export type ConversationPoolOptions = {
  /** `%LOCALAPPDATA%\hallpass`; scratch folders live under `scratch\<conversationId>` (D-019-8). */
  dataDir: string;
  browserRunId: string;
  /** The lease's pid: the broker's own. */
  brokerPid?: number;
  index: ConversationIndex;
  folders: FolderList;
  /** 042 R-556: the agent's one launch shape; R-554: a retired agent is refused `agent-retired` before any lookup. */
  resolveLaunch: (agent: ConversationAgent) => Promise<LaunchResolution>;
  onEvent: (payload: ConversationEventPayload) => void;
  /** Something the overview shows changed (a state, the list). */
  onChange?: () => void;
  clock?: Clock;
  cap?: number;
  idleMs?: number;
  /** 025: the bound on each model or effort set request (MODEL_SET_BOUND_MS; shortened in test mode). */
  modelSetBoundMs?: number;
  isAlive?: (pid: number) => boolean;
  spawnAgent?: (spec: AdapterLaunchSpec, cwd: string) => ChildProcess;
  /** S6 (T552): each agent run's browser token and `hallpass` entry (`browser-token.ts`). */
  browser?: ConversationBrowserAccess;
  folderExists?: (path: string) => Promise<boolean>;
  newConversationId?: () => string;
  log?: (code: string, detail?: string) => void;
  /** 023 R-369: what the key-name check reads (Hermes' files, the user's variable names); the machine's own by default. */
  userEnvironment?: UserEnvironmentPorts;
  /** 025 R-401: each agent's last offer and the owner's last choice (`agent-models.json`); in memory by default. */
  models?: ModelStore;
};

/**
 * What an admission gave (T572): the slot, reserved for `conversation` (`settle` ends a resume's
 * wait for any `open` that joins it), or an outcome to join instead of starting another agent.
 */
type Admission =
  | { kind: "reserved"; conversation: Conversation; settle: (outcome: CommandOutcome<Conversation>) => void }
  | { kind: "joined"; outcome: Promise<CommandOutcome<Conversation>> };

/** The first line of the first message, trimmed, as the list's title (data-model). */
function titleOf(text: string): string | undefined {
  const line = text.split(/\r?\n/u).find((part) => part.trim().length > 0)?.trim();
  return line === undefined ? undefined : clip(redact(line), 120);
}

export class ConversationPool {
  private readonly conversations = new Map<string, Conversation>();
  private readonly clock: Clock;
  private readonly cap: number;
  private readonly brokerPid: number;
  private readonly isAlive: (pid: number) => boolean;
  /** Admission (cap check + reservation) is one at a time, so two starts cannot both take the last slot. */
  private admission: Promise<unknown> = Promise.resolve();
  /** T572: each resume in flight, from its reservation until its start settles; an `open` joins it. */
  private readonly resuming = new Map<string, Promise<CommandOutcome<Conversation>>>();
  /** Index read-modify-writes, one at a time (file writes since S7, T560). */
  private writes: Promise<unknown> = Promise.resolve();
  private shuttingDown = false;
  /** T577: listed as in use in another browser, and the next look at whether that is still so. */
  private heldElsewhere = new Set<string>();
  private releaseCheck: ClockTimer | undefined;
  /**
   * T579 (D-019-14, R-331): how many withdrawals there have been. A start or resume notes it before its
   * consent check and hands out a token only while it is unchanged, so a withdrawal that lands while
   * that check is under way (a file read, then seconds of discovery) is never answered by a token.
   */
  private revocations = 0;
  /** 022 R-340: each conversation's staged attachments, until its message is sent or they are dropped. */
  private readonly attachments = new Map<string, AttachmentStore>();
  /** T618: drops of staged attachments still removing their part files; `shutdown` waits for them. */
  private readonly clearing = new Set<Promise<void>>();
  /** 022 R-344: what each agent said it accepts at its last `initialize` in this broker. */
  private readonly lastAccepts = new Map<ConversationAgent, ConversationAccepts>();
  /**
   * R-354: new conversations whose first start is under way. They have no index entry until the agent
   * has a session, so the list shows them from here (state `starting`, not resumable); a cancelled or
   * failed first start leaves nothing behind.
   */
  private readonly firstStarts = new Map<string, { agent: ConversationAgent; folder: ConversationFolder; mode: ConversationMode; at: string }>();

  /** 025 R-401: each agent's remembered offer and choice. */
  private readonly models: ModelStore;

  constructor(private readonly options: ConversationPoolOptions) {
    this.models = options.models ?? memoryModelStore();
    this.clock = options.clock ?? systemClock;
    this.cap = options.cap ?? CONVERSATION_RUNNING_CAP;
    this.brokerPid = options.brokerPid ?? process.pid;
    this.isAlive = options.isAlive ?? isProcessAlive;
  }

  state(conversationId: string): ConversationState | undefined {
    return this.conversations.get(conversationId)?.state;
  }

  agentPid(conversationId: string): number | undefined {
    return this.conversations.get(conversationId)?.pid;
  }

  /**
   * `mayStart`: the consent (FR-299), asked again once the agent is found and right before it is
   * launched - discovery takes seconds, and a withdrawal meanwhile must start nothing (T572).
   *
   * `mode` (FR-361): the mode the owner chose before the first message; the agent is started in it
   * and confirms it as on any start (R-316). For an agent whose mode is fixed once started (D-021-16)
   * it is the conversation's mode for good.
   */
  async start(
    agent: ConversationAgent,
    folder: ConversationFolder,
    mayStart?: ResumeGate,
    mode: ConversationMode = "strict",
    model?: ConversationModelWant,
  ): Promise<CommandOutcome<{ conversationId: string }>> {
    if (this.shuttingDown) return failure("broker-unavailable", "Hallpass is shutting down.");
    if (isRetired(agent)) return retired();
    const mayHandOut = this.noWithdrawalSinceNow();
    if (folder.kind === "project") {
      if (!(await this.options.folders.has(folder.path))) return failure("folder-missing", "That folder is not in your folder list.");
      if (!(await this.folderExists(folder.path))) return failure("folder-missing", `The folder ${folder.path} does not exist any more.`);
    }
    const launch = await this.options.resolveLaunch(agent);
    if (!launch.ok) return launch;

    const conversationId = (this.options.newConversationId ?? randomUUID)();
    const conversation = this.create(conversationId, agent);
    // R-354: listed from here while it is starting, so the panel can stop the start by its id.
    this.firstStarts.set(conversationId, { agent, folder, mode, at: this.iso() });
    this.options.onChange?.();
    try {
      return await this.startNew(conversation, folder, mode, launch, mayStart, mayHandOut, model);
    } finally {
      // The list follows: the entry is now in the index, or gone with a failed or cancelled start.
      this.firstStarts.delete(conversationId);
      this.options.onChange?.();
    }
  }

  private async startNew(
    conversation: Conversation,
    folder: ConversationFolder,
    mode: ConversationMode,
    launch: Extract<LaunchResolution, { ok: true }>,
    mayStart: ResumeGate | undefined,
    mayHandOut: () => boolean,
    model: ConversationModelWant | undefined,
  ): Promise<CommandOutcome<{ conversationId: string }>> {
    const { conversationId, agent } = conversation;
    const admitted = await this.admit(conversation);
    if (!admitted.ok) {
      this.conversations.delete(conversationId);
      return admitted;
    }
    const cwd = await this.prepareFolder(conversationId, folder);
    if (cwd === undefined) {
      this.conversations.delete(conversationId);
      this.options.onChange?.();
      return failure("folder-missing", "The conversation's scratch folder could not be created.");
    }
    if (mayStart !== undefined) {
      const allowed = await mayStart();
      if (!allowed.ok) {
        this.conversations.delete(conversationId);
        this.options.onChange?.();
        return allowed;
      }
    }
    // 025 R-403: the chip's choice, else the store's last one for this agent, else the agent's own.
    const target = model ?? (await this.agentModels())[agent]?.choice;
    // Nothing awaits between the consent above and the spawn (and the token's mint) inside `start`.
    const started = await conversation.start({
      cwd,
      spec: launch.spec,
      versions: launch.versions,
      mode,
      mayHandOut,
      ...(target === undefined ? {} : { model: target }),
    });
    if (!started.ok) {
      this.conversations.delete(conversationId);
      this.options.onChange?.();
      return { ok: false, error: started.error };
    }
    this.noteAccepts(conversation);
    await this.recordModels(conversation, "new", model !== undefined);
    const at = this.iso();
    const reported = openedModel(conversation, target);
    await this.write(async () =>
      this.options.index.put({
        conversationId,
        agent,
        agentSessionId: started.agentSessionId,
        title: NEW_TITLE,
        folder,
        mode,
        createdAt: at,
        lastUsedAt: at,
        resumable: true,
        ...(reported === undefined ? {} : { model: reported }),
        lease: this.lease(),
      }),
    );
    this.options.onChange?.();
    return { ok: true, value: { conversationId } };
  }

  /**
   * `mayResume`: asked before a stopped conversation's agent is started again (the consent, FR-299).
   * `attachmentIds` (022): attachments staged by `attach`, checked before an agent is resumed for
   * them, against what the agent accepts once it runs (R-344), and only then given their place; a
   * refused or failed send drops the attachments it named and removes any file it placed (R-340,
   * FR-332). T618: nothing else staged goes with them, and a `busy` refusal keeps them all - the
   * owner sends again once the turn ends, and the 10-minute expiry bounds what waits.
   */
  async send(
    conversationId: string,
    text: string,
    activeTabId?: number,
    mayResume?: ResumeGate,
    attachmentIds: readonly string[] = [],
  ): Promise<CommandOutcome> {
    const withAttachments = attachmentIds.length > 0;
    const refuse = async (outcome: { ok: false; error: ConversationError }): Promise<CommandOutcome> => {
      if (withAttachments && outcome.error.code !== "busy") await this.attachments.get(conversationId)?.cancelMany(attachmentIds);
      return outcome;
    };
    let kinds: ConversationAttachmentKind[] = [];
    if (withAttachments) {
      const checked = (await this.attachments.get(conversationId)?.check(attachmentIds)) ?? unknownAttachment();
      if (!checked.ok) return refuse(checked);
      kinds = checked.value!;
    }
    let conversation = this.conversations.get(conversationId);
    if (conversation === undefined || !conversation.live) {
      const resumed = await this.resume(conversationId, "send", mayResume);
      if (!resumed.ok) return refuse(resumed);
      conversation = resumed.value!;
    }
    let ready: ReadyAttachment[] = [];
    const store = this.attachments.get(conversationId);
    if (withAttachments) {
      const accepts = conversation.accepts;
      if (accepts !== undefined && !accepts.image && kinds.includes("image")) {
        return refuse(failure("attachment-not-accepted", `${describeAgent(conversation.agent).label} does not take pictures.`));
      }
      const can = conversation.canSend();
      if (!can.ok) return refuse(can);
      if (store === undefined) return refuse(unknownAttachment());
      // 042 R-568: an agent that takes no page context gets the tab as text, a file its text - not a refusal, not a path.
      const taken = await store.take(attachmentIds);
      if (!taken.ok) return taken;
      ready = taken.value;
    }
    const sent = conversation.send(text, activeTabId, ready);
    if (!sent.ok) {
      if (store !== undefined) await store.discard(ready);
      return refuse(sent);
    }
    const title = titleOf(text);
    await this.update(conversationId, (entry) => ({
      ...entry,
      lastUsedAt: this.iso(),
      ...(entry.title === NEW_TITLE && title !== undefined ? { title } : {}),
    }));
    return { ok: true };
  }

  /**
   * 022 R-337: one piece of an attachment for the conversation's next message, staged in its folder
   * (files) or in memory. The conversation need not be running: its folder is the index entry's.
   */
  async attach(conversationId: string, piece: AttachPiece): Promise<CommandOutcome> {
    if (this.shuttingDown) return failure("broker-unavailable", "Hallpass is shutting down.");
    const entry = await this.options.index.get(conversationId);
    if (entry === undefined) return unknown();
    if (this.foreign(entry)) return inUseElsewhere();
    let store = this.attachments.get(conversationId);
    if (store === undefined) {
      store = new AttachmentStore({
        folder: this.folderOf(entry),
        clock: this.clock,
        ...(this.options.log === undefined ? {} : { log: this.options.log }),
      });
      this.attachments.set(conversationId, store);
    }
    // T618: a transfer under way keeps its conversation from the idle stop (and, below, eviction).
    this.conversations.get(conversationId)?.noteActivity();
    return store.receive(piece);
  }

  /** T618: a piece reached this conversation within the attachment idle limit (a transfer under way). */
  private receivingAttachment(conversationId: string): boolean {
    const at = this.attachments.get(conversationId)?.lastPieceAt;
    return at !== undefined && this.clock.now() - at < ATTACHMENT_IDLE_MS;
  }

  /** 022 R-340: the owner removed an attachment, or the panel gave its transfer up; ok when unknown. */
  async cancelAttachment(conversationId: string, attachmentId: string): Promise<CommandOutcome> {
    await this.attachments.get(conversationId)?.cancel(attachmentId);
    return { ok: true };
  }

  /** 022 R-344: what this agent said it accepts at its last start in this broker, if it has started. */
  agentAccepts(agent: ConversationAgent): ConversationAccepts | undefined {
    return this.lastAccepts.get(agent);
  }

  async stop(conversationId: string): Promise<CommandOutcome> {
    const conversation = this.conversations.get(conversationId);
    if (conversation === undefined) return (await this.known(conversationId)) ? { ok: true } : unknown();
    // R-354 (T659): a start is stopped by ending it; its own result says `start-cancelled`. A first
    // start is listed before its admission (T668): Stopped while it waits for its slot, it ends too.
    const listed = this.firstStarts.has(conversationId) && !conversation.live;
    if (conversation.state === "starting" || listed) {
      await conversation.cancelStart(listed);
      return { ok: true };
    }
    return conversation.stop();
  }

  /**
   * An old panel's answer to a permission card. 042 R-555: the broker answers every permission request
   * itself and opens no card, so no card is open - which, as for a card answered in another panel
   * (FR-288), is no error. Nothing is sent to the agent.
   */
  async answer(conversationId: string, _requestId: string, _answer: OwnerAnswer): Promise<CommandOutcome> {
    const conversation = this.conversations.get(conversationId);
    if (conversation === undefined && !(await this.known(conversationId))) return unknown();
    if (conversation === undefined || !conversation.live) {
      return failure("agent-exited", "The agent that asked is no longer running.");
    }
    return { ok: true };
  }

  /** 029 R-434: a question card's Send or Skip; the first reply wins, a later one is `not-found`. */
  async questionReply(conversationId: string, requestId: string, reply: QuestionReply): Promise<CommandOutcome> {
    const conversation = this.conversations.get(conversationId);
    if (conversation === undefined && !(await this.known(conversationId))) return unknown();
    if (conversation === undefined || !conversation.live) {
      return failure("agent-exited", "The agent that asked is no longer running.");
    }
    const result = conversation.questionReply(requestId, reply);
    if (result.kind === "not-open") return failure("not-found", "This question is no longer waiting for an answer.");
    if (result.kind === "invalid") return failure("question-invalid", result.reason);
    return { ok: true };
  }

  /**
   * 042 R-556: a conversation has one mode, the one it started with, for good. An older panel's mode
   * change is refused `mode-fixed` - running, starting or stopped - and nothing is sent to the agent.
   */
  async setMode(conversationId: string, _mode: ConversationMode): Promise<CommandOutcome> {
    if (!this.conversations.has(conversationId) && !this.firstStarts.has(conversationId) && !(await this.known(conversationId))) {
      return unknown();
    }
    return failure("mode-fixed", "Side-panel conversations no longer have modes to choose from; this one keeps the one it has.");
  }

  /**
   * 025 R-402 (FR-403 - FR-405): change a running conversation's model or effort. Accepted: the entry
   * and the store's choice become what the agent then reports. Not running: `agent-exited`, and the
   * entry keeps the asked values for when it continues (R-403 applies them, or says they are gone).
   */
  async setModel(conversationId: string, asked: { model?: string | undefined; effort?: string | undefined }): Promise<CommandOutcome> {
    const wanted = wantedParts(asked);
    const conversation = this.conversations.get(conversationId);
    if (conversation?.live) {
      const changed = await conversation.setModel(wanted);
      const reported = conversation.modelChoice;
      if (changed.ok && reported !== undefined) {
        await this.update(conversationId, (entry) => ({ ...entry, model: reported }));
        try {
          await this.models.recordChoice(conversation.agent, reported);
        } catch {
          this.options.log?.("broker.models-write-failed", conversationId);
        }
        this.options.onChange?.();
      }
      return changed;
    }
    const entry = await this.options.index.get(conversationId);
    if (entry === undefined && conversation === undefined) return unknown();
    // 042 R-554: a retired agent's conversation does not continue, so nothing is kept for when it would.
    if (entry !== undefined && isRetired(entry.agent)) return retired();
    const model = wanted.model ?? entry?.model?.model;
    if (entry !== undefined && model !== undefined && !this.foreign(entry)) {
      // An effort the agent does not offer with that model is dropped when it continues (R-403).
      const effort = wanted.effort ?? entry.model?.effort;
      await this.update(conversationId, (current) => ({ ...current, model: { model, ...(effort === undefined ? {} : { effort }) } }));
    }
    return failure("agent-exited", "The agent is not running; the model applies when the conversation continues.");
  }

  /** FR-304: opening an entry replays it from the agent's own record (a resume); a live one is just there. */
  async open(conversationId: string, mayResume?: ResumeGate): Promise<CommandOutcome> {
    const conversation = this.conversations.get(conversationId);
    if (conversation?.live) return { ok: true };
    const resumed = await this.resume(conversationId, "open", mayResume);
    return resumed.ok ? { ok: true } : resumed;
  }

  /** Removes the entry only (FR-304: nothing else is deleted - not the scratch folder, not the agent's record). */
  async remove(conversationId: string): Promise<CommandOutcome> {
    const entry = await this.options.index.get(conversationId);
    const conversation = this.conversations.get(conversationId);
    if (entry === undefined && conversation === undefined) return unknown();
    if (entry !== undefined && this.foreign(entry)) return inUseElsewhere();
    if (conversation !== undefined) await conversation.close("gone");
    this.conversations.delete(conversationId);
    // 022 R-340 / FR-340: what was staged goes; files already sent stay in the owner's folder.
    await this.dropAttachments(conversationId);
    await this.write(() => this.options.index.remove(conversationId));
    this.options.onChange?.();
    return { ok: true };
  }

  /** The live log's pages (R-318); a conversation this broker has not run has an empty one. */
  page(conversationId: string, fromSeq: number): { ok: true; value: ConversationPage } | { ok: false; error: ConversationError } {
    const conversation = this.conversations.get(conversationId);
    if (conversation === undefined) return { ok: true, value: { fromSeq, events: [], more: false } };
    return { ok: true, value: conversation.page(fromSeq) };
  }

  async views(): Promise<ConversationView[]> {
    const entries = await this.options.index.list();
    this.watchReleases(entries.filter((entry) => this.foreign(entry)).map((entry) => entry.conversationId));
    // R-354: a first start under way, listed (newest first, as the index lists) until it ends.
    const listed = new Set(entries.map((entry) => entry.conversationId));
    const starting: ConversationView[] = [...this.firstStarts]
      .filter(([conversationId]) => !listed.has(conversationId))
      .reverse()
      .map(([conversationId, pending]) => ({
        conversationId,
        agent: pending.agent,
        title: NEW_TITLE,
        folder: pending.folder,
        mode: pending.mode,
        createdAt: pending.at,
        lastUsedAt: pending.at,
        resumable: false,
        state: "starting",
      }));
    return [...starting, ...entries.map((entry) => {
      const conversation = this.conversations.get(entry.conversationId);
      const { agentSessionId: _session, lease: _lease, model: entryModel, ...shownEntry } = entry;
      const live = conversation?.live === true;
      return {
        ...shownEntry,
        mode: conversation?.live ? conversation.mode : entry.mode,
        state: conversation?.state ?? "stopped",
        ...(this.foreign(entry) ? { inUseElsewhere: true } : {}),
        // 022 R-344: a running agent's own answer; otherwise the panel falls back to the agent's.
        ...(conversation?.live && conversation.accepts !== undefined ? { accepts: conversation.accepts } : {}),
        // 021 R-352 (T666): continued without a replay, so the earlier turns are not in the panel's log.
        ...(conversation?.replayNone ? { replay: "none" as const } : {}),
        // 025 R-406 / R-404: a running agent's own report; otherwise what the entry kept.
        ...(live && conversation.models !== undefined ? { models: conversation.models } : {}),
        ...(!live && entryModel !== undefined ? { model: entryModel } : {}),
      };
    })];
  }

  /** 025 R-401: every agent's remembered offer and last choice (the overview's `agents[].models`); none when unreadable. */
  async agentModels(): Promise<AgentModels> {
    return this.models.read().catch((): AgentModels => ({}));
  }

  /**
   * 025 R-401 / R-405: after a session opening - the offer replaces the stored one only at a
   * `session/new`; the choice becomes what the agent reports when the start carried one that was not
   * refused, or when the remembered one is no longer offered. A failed write is logged, never the
   * opening's failure.
   */
  private async recordModels(conversation: Conversation, opening: "new" | "continued", carried: boolean): Promise<void> {
    const { offer, outcome } = conversation.modelOpening;
    const current = conversation.modelChoice;
    try {
      if (opening === "new" && offer !== undefined) await this.models.recordOffer(conversation.agent, offer, this.iso());
      if (current !== undefined && (outcome === "unavailable" || (carried && outcome !== "refused" && outcome !== "timed-out"))) {
        await this.models.recordChoice(conversation.agent, current);
      }
    } catch {
      this.options.log?.("broker.models-write-failed", conversation.conversationId);
    }
  }

  folderOf(entry: ConversationEntry): string {
    return entry.folder.kind === "scratch" ? scratchFolderPath(this.options.dataDir, entry.conversationId) : entry.folder.path;
  }

  /**
   * R-321: every live run's token, handed to the worker again. A worker revokes them all when the
   * broker's link goes or a new relay starts, so the broker calls this on each attach.
   */
  regrantBrowserTokens(): void {
    for (const conversation of this.conversations.values()) conversation.regrant();
  }

  /** T558: consent withdrawn - every live run's token is revoked and not handed again (FR-299). */
  /** 023 R-367 (FR-372): what the conversation's latest run printed about itself; none for one this pool does not hold. */
  /**
   * 024 R-387: the agent's conversation whose run started last in this broker, with that run's lines;
   * none when no conversation of it has run here (a removed one is gone with its lines).
   */
  latestRun(agent: ConversationAgent): { conversationId: string; serial: number; lines: string[] } | undefined {
    let latest: Conversation | undefined;
    for (const conversation of this.conversations.values()) {
      if (conversation.agent !== agent || conversation.runSerial === 0) continue;
      if (latest === undefined || conversation.runSerial > latest.runSerial) latest = conversation;
    }
    return latest === undefined ? undefined : { conversationId: latest.conversationId, serial: latest.runSerial, lines: latest.diagnostics() };
  }

  diagnostics(conversationId: string): string[] {
    return this.conversations.get(conversationId)?.diagnostics() ?? [];
  }

  /** 023 R-365: the worker's `conversation-browser-attached` - that conversation's server greeted. */
  browserAttached(conversationId: string): void {
    this.conversations.get(conversationId)?.browserAttached();
  }

  revokeBrowserTokens(): void {
    // T579: first, so a start whose consent check is under way hands nothing out after this.
    this.revocations += 1;
    for (const conversation of this.conversations.values()) conversation.revokeBrowserToken();
  }

  /** T579: whether no withdrawal has come since this call (`revokeBrowserTokens`). */
  private noWithdrawalSinceNow(): () => boolean {
    const seen = this.revocations;
    return () => this.revocations === seen;
  }

  /** Every agent ended, every lease of this broker cleared (R-319). */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.releaseCheck?.cancel();
    this.releaseCheck = undefined;
    await Promise.all([...this.conversations.values()].map((conversation) => conversation.close("gone")));
    await Promise.all([...this.attachments.keys()].map((conversationId) => this.dropAttachments(conversationId)));
    // T618: drops begun by the agents' own ending (their state change) are awaited too.
    await Promise.all([...this.clearing]);
    await this.writes.catch(() => undefined);
  }

  /** 022 R-340: a conversation's staged attachments, part files included, are dropped. */
  private async dropAttachments(conversationId: string): Promise<void> {
    const store = this.attachments.get(conversationId);
    if (store === undefined) return;
    this.attachments.delete(conversationId);
    const cleared = store.clear().catch(() => undefined);
    this.clearing.add(cleared);
    try {
      await cleared;
    } finally {
      this.clearing.delete(cleared);
    }
  }

  /** 022 R-344: the agent's answer at this start, remembered as its last seen; the overview follows. */
  private noteAccepts(conversation: Conversation): void {
    if (conversation.accepts !== undefined) this.lastAccepts.set(conversation.agent, conversation.accepts);
  }

  /* ----------------------------------------------------------------------------------------- */

  private create(conversationId: string, agent: ConversationAgent): Conversation {
    const conversation = new Conversation(conversationId, agent, {
      clock: this.clock,
      onEvent: this.options.onEvent,
      onStateChange: (changed) => this.onStateChange(changed),
      onIdle: (idle) => void idle.close("stopped"),
      // 025 R-406 / R-404: the agent's own change shows in the views, and the conversation follows it -
      // the entry takes it, so a later resume ends on it; the store's choice stays the owner's.
      onModelChange: (changed) => void this.followAgentModel(changed),
      ...(this.options.idleMs === undefined ? {} : { idleMs: this.options.idleMs }),
      ...(this.options.modelSetBoundMs === undefined ? {} : { modelSetBoundMs: this.options.modelSetBoundMs }),
      ...(this.options.spawnAgent === undefined ? {} : { spawnAgent: this.options.spawnAgent }),
      ...(this.options.browser === undefined ? {} : { browser: this.options.browser }),
      ...(this.options.log === undefined ? {} : { log: this.options.log }),
      ...(this.options.userEnvironment === undefined ? {} : { userEnvironment: this.options.userEnvironment }),
    });
    this.conversations.set(conversationId, conversation);
    return conversation;
  }

  /** 025 R-406 / R-404: the agent changed its own model or effort - the entry's `model` becomes what it reports. */
  private async followAgentModel(conversation: Conversation): Promise<void> {
    this.options.onChange?.();
    await this.update(conversation.conversationId, (entry) => {
      const reported = conversation.modelChoice;
      return reported === undefined ? entry : { ...entry, model: reported };
    });
  }

  private onStateChange(conversation: Conversation): void {
    const state = conversation.state;
    if (state === "stopped" || state === "crashed" || state === "gone") {
      // 022 R-340: what was staged for its next message goes with the agent's run.
      void this.dropAttachments(conversation.conversationId);
      // R-319: the lease goes with the agent (idle stop, eviction, crash, shutdown).
      void this.update(conversation.conversationId, (entry) => {
        if (entry.lease === undefined || !this.mine(entry.lease)) return entry;
        const { lease: _lease, ...rest } = entry;
        return rest;
      });
    }
    this.options.onChange?.();
  }

  private async resume(conversationId: string, how: "open" | "send", mayResume?: ResumeGate): Promise<CommandOutcome<Conversation>> {
    if (this.shuttingDown) return failure("broker-unavailable", "Hallpass is shutting down.");
    const mayHandOut = this.noWithdrawalSinceNow();
    const entry = await this.options.index.get(conversationId);
    if (entry === undefined) return unknown();
    // 042 R-554: a retired agent's conversation is read-only - nothing is looked up, asked or launched.
    if (isRetired(entry.agent)) return retired();
    if (this.foreign(entry)) return inUseElsewhere();
    if (!entry.resumable) return failure("cannot-resume", "The agent can no longer continue this conversation.");
    // A resume starts an agent run and mints it a browser token: the same consent as a start.
    if (mayResume !== undefined) {
      const allowed = await mayResume();
      if (!allowed.ok) return allowed;
    }
    const cwd = this.folderOf(entry);
    if (!(await this.folderExists(cwd))) {
      return failure(
        "folder-missing",
        entry.folder.kind === "scratch"
          ? "This conversation's scratch folder was deleted, so it cannot continue."
          : `The folder ${cwd} does not exist any more, so this conversation cannot continue.`,
      );
    }
    // 042 R-556: the conversation keeps its stored mode label; the launch is the agent's one shape.
    const mode: ConversationMode = entry.mode;
    const launch = await this.options.resolveLaunch(entry.agent);
    if (!launch.ok) return launch;
    const existing = this.conversations.get(conversationId);
    const created = existing ?? this.create(conversationId, entry.agent);
    const admitted = await this.admit(created, how);
    if (!admitted.ok) {
      // Not if another caller's resume holds it now (it is starting or live under that caller).
      if (existing === undefined && this.conversations.get(conversationId) === created && !created.live && created.state !== "starting") {
        this.conversations.delete(conversationId);
      }
      return admitted;
    }
    const admission = admitted.value!;
    // T572: the conversation was already starting (an open joins that start) or live.
    if (admission.kind === "joined") return admission.outcome;
    const conversation = admission.conversation;
    let outcome: CommandOutcome<Conversation> = failure("broker-unavailable", "Hallpass could not continue this conversation.");
    try {
      const started = await conversation.start({
        cwd,
        spec: launch.spec,
        versions: launch.versions,
        resume: entry.agentSessionId,
        mode,
        mayHandOut,
        // 025 R-403 / R-404: a continued conversation ends on the model it had.
        ...(entry.model === undefined ? {} : { model: entry.model }),
      });
      if (!started.ok) {
        if (started.unknownSession) await this.update(conversationId, (current) => ({ ...current, resumable: false }));
        this.options.onChange?.();
        outcome = { ok: false, error: started.error };
        return outcome;
      }
      this.noteAccepts(conversation);
      await this.recordModels(conversation, "continued", false);
      await this.update(conversationId, (current) => {
        const reported = openedModel(conversation, current.model);
        return { ...current, mode, lastUsedAt: this.iso(), ...(reported === undefined ? {} : { model: reported }), lease: this.lease() };
      });
      this.options.onChange?.();
      outcome = { ok: true, value: conversation };
      return outcome;
    } finally {
      this.resuming.delete(conversationId);
      admission.settle(outcome);
    }
  }

  /**
   * FR-311: room for one more live agent. At the cap the live one idle longest is stopped (it
   * resumes on its next message); a running turn or an open card is never stopped. `starting` marks
   * the reservation, so the slot is held while the agent comes up.
   *
   * T572: a resume (`join`) is admitted once per conversation. The check is here, inside the
   * serialised section and with the reservation, because a caller's own `live` check comes before
   * the seconds of index read, consent and discovery: a conversation already starting is joined by
   * an `open` (it settles with that start) and refused `busy` to a `send`; one already live is
   * handed back as it is. Neither starts a second agent.
   */
  private admit(conversation: Conversation, join?: "open" | "send"): Promise<CommandOutcome<Admission>> {
    const run = async (): Promise<CommandOutcome<Admission>> => {
      const id = conversation.conversationId;
      let target = conversation;
      if (join !== undefined) {
        const current = this.conversations.get(id);
        // Dropped by another caller whose admission failed meanwhile: this one keeps it listed.
        if (current === undefined) this.conversations.set(id, conversation);
        else target = current;
        if (target.state === "starting") {
          if (join === "send") return failure("busy", "The agent of this conversation is still starting; send again in a moment.");
          return { ok: true, value: { kind: "joined", outcome: this.resuming.get(id) ?? Promise.resolve({ ok: true, value: target }) } };
        }
        if (target.live) return { ok: true, value: { kind: "joined", outcome: Promise.resolve({ ok: true, value: target }) } };
      }
      const live = [...this.conversations.values()].filter(
        (other) => other !== target && (other.live || other.state === "starting"),
      );
      if (live.length >= this.cap) {
        // T618: nor one an attachment is on its way to (a piece within the attachment idle limit).
        const victim = live
          .filter((other) => other.evictable && !this.receivingAttachment(other.conversationId))
          .sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0];
        if (victim === undefined) {
          return failure(
            "too-many-running",
            `${this.cap} conversations are already running or waiting for you; stop one or answer its card first.`,
          );
        }
        this.options.log?.("conversation.evicted", victim.conversationId);
        await victim.close("stopped");
      }
      target.reserve();
      let settle: (outcome: CommandOutcome<Conversation>) => void = () => undefined;
      if (join !== undefined) this.resuming.set(id, new Promise((done) => (settle = done)));
      return { ok: true, value: { kind: "reserved", conversation: target, settle } };
    };
    const result = this.admission.then(run, run);
    this.admission = result.catch(() => undefined);
    return result;
  }

  private async prepareFolder(conversationId: string, folder: ConversationFolder): Promise<string | undefined> {
    if (folder.kind === "project") return folder.path;
    // D-019-8 / T562: `<data>\scratch\<conversationId>`, made here, never deleted by Hallpass.
    return ensureScratchFolder(this.options.dataDir, conversationId);
  }

  private folderExists(path: string): Promise<boolean> {
    return (this.options.folderExists ?? isDirectory)(path);
  }

  private async known(conversationId: string): Promise<boolean> {
    return (await this.options.index.get(conversationId)) !== undefined;
  }

  private lease(): NonNullable<ConversationEntry["lease"]> {
    return { browserRunId: this.options.browserRunId, pid: this.brokerPid, at: this.iso() };
  }

  private mine(lease: NonNullable<ConversationEntry["lease"]>): boolean {
    return lease.browserRunId === this.options.browserRunId && lease.pid === this.brokerPid;
  }

  /** R-319: held by another broker whose process is alive. A dead holder's lease is ignored. */
  private foreign(entry: ConversationEntry): boolean {
    return entry.lease !== undefined && !this.mine(entry.lease) && this.isAlive(entry.lease.pid);
  }

  /**
   * T577 (D-019-14): the conversations last listed as in use in another browser. Another broker's
   * release reaches only the file, so while any is listed the index is looked at again every
   * `LEASE_RECHECK_MS`; one that is free now - released, removed, or its holder dead - makes the
   * list go out again (`onChange`). Nothing is looked at while none is listed.
   */
  private watchReleases(heldElsewhere: string[]): void {
    this.heldElsewhere = new Set(heldElsewhere);
    if (this.heldElsewhere.size === 0 || this.shuttingDown) {
      this.releaseCheck?.cancel();
      this.releaseCheck = undefined;
      return;
    }
    this.releaseCheck ??= this.clock.setTimer(() => {
      this.releaseCheck = undefined;
      void this.checkReleases();
    }, LEASE_RECHECK_MS);
  }

  private async checkReleases(): Promise<void> {
    if (this.shuttingDown) return;
    const entries = await this.options.index.list().catch(() => undefined);
    if (entries === undefined) {
      this.watchReleases([...this.heldElsewhere]);
      return;
    }
    const before = this.heldElsewhere.size;
    const still = entries
      .filter((entry) => this.heldElsewhere.has(entry.conversationId) && this.foreign(entry))
      .map((entry) => entry.conversationId);
    this.watchReleases(still);
    if (still.length < before) this.options.onChange?.();
  }

  private iso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  private write<T>(task: () => Promise<T>): Promise<T> {
    const result = this.writes.then(task, task);
    this.writes = result.catch(() => undefined);
    return result;
  }

  private update(conversationId: string, change: (entry: ConversationEntry) => ConversationEntry): Promise<void> {
    return this.write(async () => {
      const entry = await this.options.index.get(conversationId);
      if (entry === undefined) return;
      const next = change(entry);
      if (next !== entry) await this.options.index.put(next);
    });
  }
}

const unknown = (): { ok: false; error: ConversationError } =>
  // T547 (G3): `not-found`, not `cannot-resume` - nothing about the conversation failed, there is none.
  failure("not-found", "This conversation is not in the list any more.");
const inUseElsewhere = (): { ok: false; error: ConversationError } =>
  failure("in-use-elsewhere", "This conversation is running in another browser.");
/** 042 R-554: the agent left the side panel; its conversations stay listed and never start again. */
const retired = (): { ok: false; error: ConversationError } =>
  failure("agent-retired", "This agent is no longer offered in the side panel; this conversation cannot be continued.");
const unknownAttachment = (): { ok: false; error: ConversationError } =>
  failure("attachment-unknown", "An attachment of this message is no longer held; add it again.");
