import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * A stand-in for the owner's coding agent, speaking the ACP subset the broker uses (019/T521,
 * R-329): initialize, session/new, session/load, session/set_mode, session/prompt, session/cancel,
 * session/request_permission, session/update, mode drift and a crash.
 *
 * Run it as a stdio process, the way the broker spawns a real adapter:
 *
 *     node --experimental-strip-types tests/harness/fake-acp-agent.ts
 *
 * or import `serveFakeAcpAgent` to serve it over any pair of web streams. It imports only `node:`
 * modules and the SDK, so it runs under `--experimental-strip-types` with no build.
 *
 * It is deliberately not a model: every behaviour is selected by a keyword in the prompt text (or
 * by an environment variable) and a test can only assert what the *client* did with it.
 *
 * Environment
 * - FAKE_ACP_SCENARIO     `claude` (default): modes default / acceptEdits / plan / auto /
 *                         bypassPermissions, current `auto`. `codex`: read-only / agent /
 *                         agent-full-access, current `agent`.
 *                         021 (T653), shaped like the measured agents:
 *                         `hermes`: loadSession, image yes / embedded context no, modes default /
 *                         accept_edits / dont_ask (current `default`); a tool is announced, then
 *                         its permission request carries title and kind, options `allow_once`
 *                         (allow_once) and `deny` (reject_once).
 *                         `deepseek`: no modes, no loadSession, `sessionCapabilities` list / resume /
 *                         close (`session/resume` continues a session without replaying it), image
 *                         yes / embedded context no; every tool is announced as kind `other` with
 *                         `rawInput { command, justification }` and its permission request carries
 *                         only the `toolCallId`, options `allow-once` (allow_once) and `reject-once`
 *                         (reject_once).
 *                         The `start` log line names every environment variable the process got
 *                         (`envNames`, names only) and the values of Hallpass's own launch settings
 *                         (`launch`: HERMES_MANAGED_DIR, DSH_PERMISSION_MODE, DSH_TELEMETRY_MODE).
 * - FAKE_ACP_HANG_AT=initialize|new   never answer that request (a start that takes forever, T658).
 *                         `prompt` (024 R-379): every turn (not a `/rename`) says its answer, then
 *                         never ends until `session/cancel`.
 * - FAKE_ACP_RESET_ERROR  (021) after a `drift:`, refuse the session/set_mode that puts the mode back
 *                         with this text; `{env:NAME}` in it is replaced by that variable's value.
 * - FAKE_ACP_TURN_ERROR   the message `fail:turn` fails the turn with (T660); `{env:NAME}` in it
 *                         becomes the value of that variable.
 * - FAKE_ACP_LOG=<path>   append one JSON line per received request:
 *                         `{ method, params }` with a summary of the params (session/new and
 *                         session/load include the `_meta` they received as `meta`, null when
 *                         absent - T542a, D-019-12 - and the `mcpServers` entries whole as
 *                         `servers`, T552), plus
 *                         `{ event: "permission-answer", ... }` for what the client chose,
 *                         `{ event: "start" | "child", pid, ... }` for processes.
 * - FAKE_ACP_STORE=<path> keep the transcripts in a JSON file, so `session/load` works across
 *                         processes (without it they live in this process only).
 * - FAKE_ACP_SPAWN_CHILD=1     at start, spawn a long-lived child node process (pid in the log).
 * - FAKE_ACP_SPAWN_DETACHED=1  at start, spawn a detached long-lived node process (pid in the log).
 * - FAKE_ACP_CHUNK_DELAY_MS    pause between chunks (default 0).
 * - FAKE_ACP_FAIL_AT=initialize|new   refuse that request with a JSON-RPC internal error (-32603),
 *                         the way an adapter that cannot start does (T534); `new` lets initialize
 *                         succeed and fails session/new; `prompt` (024 R-379) starts and fails every
 *                         session/prompt but a `/rename` (after counting it), as a model or key that
 *                         refuses does.
 * - FAKE_ACP_FAIL_MESSAGE the error text for FAKE_ACP_FAIL_AT (default `fake agent failed at <step>`).
 * - FAKE_ACP_EXIT_AT=initialize   (021 R-358) exit with code 1 on `initialize` without answering, so the
 *                         connection closes - an agent that crashes at boot (dsh without its bindings).
 * - FAKE_ACP_NEW_DELAY_MS (023) pause before answering session/new (after logging
 *                         `session/new-received`): a server that greets before the session exists.
 * - FAKE_ACP_STDERR_BYTES (023) at start, write about this many bytes to stderr first, as lines of
 *                         1000 `x` (an agent that says a lot about itself).
 * - FAKE_ACP_STDERR_LINES (023) at start, then write this many lines to stderr, each
 *                         FAKE_ACP_STDERR_LINE (default `stderr line {n}`) with `{n}` the line number
 *                         and `{env:NAME}` that variable's value; then log `{ event: "stderr-written" }`.
 * - FAKE_ACP_VERSION      (024) what `fake-acp-agent.ts --version` prints (default `0.0.0 (fake-acp-agent)`);
 *                         run with `--version` the process prints that line and exits 0 without speaking ACP.
 * - FAKE_ACP_VERSION_HANG=1  (024 R-374) the `--version` invocation never prints and never exits: a CLI
 *                         that hangs the readiness check until the caller's bound ends it.
 * - FAKE_ACP_COUNT_PROMPTS=<path>  (024 R-379) append one line per `session/prompt` received, so a test
 *                         can count model calls (a test run sends exactly one).
 * - FAKE_ACP_MODELS       (025 T802) what the agent reports about its models, in the answers of
 *                         `session/new`, `session/load` and `session/resume` (shapes of research R-398,
 *                         invented names only):
 *                         unset / `none`: nothing (no `configOptions`, no `models`).
 *                         `config` (Claude-like): `configOptions` = a `mode` select (category mode),
 *                         a `model` select (category model; `default` "Default (recommended)",
 *                         `model-alpha`, `model-beta`, `model-gamma`), an `effort` select (category
 *                         thought_level; `default`, `low`, `medium`, `high`) and a `fast` boolean;
 *                         current model and effort `default`.
 *                         `config-no-effort` (DeepSeek-like): one `model` select, grouped by provider
 *                         (`acme`: Model One / Model Two, `zenith`: Model Three), each value a JSON
 *                         tuple string (`["acme","model-one"]`), no default, no effort; current Model One.
 *                         `models` (Hermes-like): no `configOptions`; `models.availableModels`
 *                         `acme:model-one`, `acme:model-two`, `zenith:model-three` and twelve
 *                         `orbit:model-four`..`orbit:model-fifteen` (a list that scrolls), current
 *                         `acme:model-one`; set with `session/set_model { sessionId, modelId }`.
 *                         `refuse`: the `config` shape; every `session/set_config_option` and
 *                         `session/set_model` is refused (-32603) with FAKE_ACP_MODELS_ERROR (default
 *                         `fake agent refused the model change`; `{env:NAME}` becomes that value).
 *                         `effort-moves`: the `config` shape, but `model-gamma` offers only `low` and
 *                         `medium`: a change to it with any other effort moves the effort to `medium`.
 *                         `session/set_config_option` answers the full `configOptions` (as ACP says);
 *                         an unknown option or value is refused -32602. A load or resume answers with
 *                         the shape's defaults: the fake does not keep a session's model across one.
 * - FAKE_ACP_SET_DELAY_MS (025) pause before answering session/set_config_option and session/set_model
 *                         (after logging the request), so a test can act while a change is in flight.
 * - FAKE_ACP_SET_DELAY_COUNT=<n>  (025) only the first n sets of this process are held; later ones answer
 *                         at once (unset: every one is held).
 * - prompt keyword `ask:elicit` (#17): asks "Which colour do you prefer?" as a form elicitation (red / blue)
 *                         when the client advertised `elicitation.form` at initialize, and says back
 *                         `elicit:<action>`; otherwise says `elicit:unsupported`.
 * - prompt keywords `ask:form:<shape>` (029 T864): one form question each, only to a client that
 *                         advertised `elicitation.form` (else `elicit:unsupported`); says back
 *                         `elicit:<action>` and, for an accept, `content:<the content as JSON>`.
 *                         `kinds`: one field of each kind of 029 R-432 (`colour` oneOf, `size` enum,
 *                         `toppings` array 1..2, `note` text <= 50, `email` format email, `count`
 *                         integer 1..9 default 2, `price` number, `ok` boolean default true), `colour`
 *                         required. `secret`: one required text field marked `_meta.codex.isSecret`.
 *                         `tool`: announces tool call `mcp__github__create_issue` first and ties the
 *                         question to it. `withdraw`: cancels its own request (`$/cancel_request`) after
 *                         FAKE_ACP_WITHDRAW_MS (default 200) and says `elicit:withdrawn`. `big`: 21 text
 *                         fields. `empty`: a fieldless MCP approval, sent as `session/request_permission`
 *                         (as Codex does), says `permission:<outcome>`. `outside`: ends the turn, then
 *                         asks 100 ms later and logs `{ event: "outside-elicit", action }` (FAKE_ACP_LOG).
 *                         `claude` / `codex` (029 R-438): two questions shaped as Claude Code's question
 *                         tool and as Codex's user-input request are sent - their tags, option preview,
 *                         and each question's own free-text field with its marker.
 * - FAKE_ACP_SET_SNAPSHOT_EARLY=1  (#24) a `session/set_config_option` applies the change and takes the
 *                         options it answers with on arrival, before FAKE_ACP_SET_DELAY_MS: a held answer
 *                         then misses what a later set changed meanwhile (an out-of-order snapshot).
 * - FAKE_ACP_EXIT_AFTER_SET=1  (#23) accept the first set, answer it, then exit with code 3 right away:
 *                         an agent that switched and went away before the client reported the switch.
 * - FAKE_ACP_REQUEST_LOG=<path>  (025 T802) append one JSON line per request (and `session/cancel`) in
 *                         the order received: `{ method, params }`, params a summary - `sessionId`,
 *                         and `modeId` / `configId` + `value` / `modelId` / `text` where the request has
 *                         one. What the model gates read for "every set before the first prompt".
 *
 * Under the broker's test agent these reach the fake through the browser's environment, fixed for the
 * run; `fake-acp-agent-switch.ts` (FAKE_ACP_SWITCH_FILE) changes them between launches, e.g.
 * `{"FAKE_ACP_MODELS":"refuse"}` for a gate's refusal step.
 *
 * A slow fake install (024 R-376, R-377) lives beside this file in `fake-acp-agent-install.ts`.
 *
 * Prompt keywords (whitespace-separated, executed left to right; text with none is echoed)
 * - chunks:N          N `agent_message_chunk` updates, text `part-1;` ... `part-N;`.
 * - think:N           (023) N `agent_thought_chunk` updates, text `thought-1;` ... `thought-N;`.
 * - tool:edit         tool_call (kind edit) -> session/request_permission -> tool_call_update
 *                     completed (+ chunk `done:<id>`) when allowed, or failed (+ chunk
 *                     `refused:<id>`) when the client rejected.
 * - tool:execute      the same with kind execute.
 * - tool:mcp          the same with kind other, titled like an MCP tool ("hallpass - read_page (MCP)").
 *                     The permission request offers allow_once, allow_always, reject_once and
 *                     reject_always, option ids `allow-once` ... `reject-always`.
 * - grant:permissions a request for wider sandbox permissions shaped as the Codex adapter sends it
 *                     (no tool_call before it; toolCall `name` "request_permissions", kind other,
 *                     title "Additional sandbox permissions"; request `_meta.permission.title`
 *                     "Grant permissions?"), with options `allow_permissions_turn` and
 *                     `allow_permissions_turn_strict_auto_review` (allow_once),
 *                     `allow_permissions_session` (allow_always) and `reject_permissions`
 *                     (reject_once). Then one chunk `granted:<id>` or `declined:<id>`.
 * - drift:<modeId>    the agent itself emits `current_mode_update` to <modeId> mid-turn.
 * - tool:unannounced  (021) a permission request for an id no `tool_call` announced, carrying only
 *                     that id, with the scenario's options; then one chunk `done:<id>` or `refused:<id>`.
 * - fail:turn         (021) the turn fails with a JSON-RPC internal error, text FAKE_ACP_TURN_ERROR.
 * - self-model:<value>  (025) with a `config`-type FAKE_ACP_MODELS, the agent switches its own model
 *                     to <value> and says so with a `config_option_update` (the full options).
 * - crash             the process exits with code 3 mid-turn.
 * - hang              the turn never ends until `session/cancel` (then stopReason `cancelled`).
 * - /rename <title>   (the whole prompt) answered locally: one chunk `renamed:<title>`, no tool
 *                     calls; the request is in the log as the session/prompt that came first.
 * - mcp:<tool>[:<json>]  calls <tool> on the session's `hallpass` MCP server - the stdio entry the
 *                     client handed over in `session/new` / `session/load` `mcpServers` - the way a
 *                     real agent uses a browser tool (019 T557): a tool_call (kind other, titled
 *                     "hallpass - <tool> (MCP)") that ends completed or failed, then one chunk
 *                     `mcp:<tool>:ok:<text>` or `mcp:<tool>:error:<text>` (text cut to 1000 chars).
 *                     No permission is asked: the browser's own site rules decide (FR-289). In the
 *                     JSON (no spaces: tokens split on whitespace), the string "$this" becomes the
 *                     first tab `tabs_context` lists as held by this session, and "$ref:<query>" the
 *                     first ref `find` returns for <query> (URI-encoded, so `%20` for a space) on
 *                     that tab. The server is started once per session (again after a
 *                     `session/load`, which carries a new token). Every call to the server, these
 *                     included, is in the log as `{ event: "mcp-call", tool, args, isError, text }`.
 * - ask:mcp:<tool>[:<json>]       (042) a permission request titled "hallpass - <tool> (MCP)" (the
 *                     form Usher and the title-only adapters use), then - when allowed - the same call
 *                     as `mcp:` under that tool call's id; refused: a failed row and `refused:<id>`.
 * - ask:mcp-meta:<tool>[:<json>]  (042) the same, the request titled "<tool>" and naming the tool in
 *                     `_meta.claudeCode.toolName` as `mcp__hallpass__<tool>` (the Claude adapter's form).
 * - ask:title:<title> (042) a permission request titled exactly <title> (URI-encoded) for an action
 *                     that is never run: `done:<id>` when allowed, `refused:<id>` when not.
 * - ask:meta:<name>   (042) the same, titled "Tool", with `_meta.claudeCode.toolName` <name> (URI-encoded).
 *                     Every `ask:` answer is in the log as `permission-answer` with its `title` and `toolName`.
 * - ask:always:<title> (042) as `ask:title:`, offering only allow_once, allow_always and reject_always
 *                     (no reject_once), option ids `allow-once`, `allow-always`, `reject-always`.
 * - mcp-pair:<tool>[:<json>]  (042) two `mcp:<tool>` calls sent at once (two parallel calls on one tab).
 * - mcp-par:<tool>[:<json>];<tool>[:<json>]  (042 T1176) two different `hallpass` calls sent at once, the first
 *                     one first (say a read and a find on one tab: the order they complete in is then what the
 *                     log shows). The JSON has no `;`, and the tab id is written out: `$this` would make each
 *                     call list the tabs first and race the other.
 * - mcp-result:<tool>:<completed|failed>:<text>  (042) a `hallpass - <tool> (MCP)` row that ends with that
 *                     status and that text (URI-encoded) without calling the server; chunk `<status>:<id>`.
 */

export const FAKE_ACP_EXIT_CRASH = 3;

type Mode = { id: string; name: string };

const MODE_SETS: Record<string, { modes: Mode[]; current: string }> = {
  claude: {
    modes: [
      { id: "default", name: "Default" },
      { id: "acceptEdits", name: "Accept Edits" },
      { id: "plan", name: "Plan" },
      { id: "auto", name: "Auto" },
      { id: "bypassPermissions", name: "Bypass Permissions" },
    ],
    current: "auto",
  },
  codex: {
    modes: [
      { id: "read-only", name: "Read Only" },
      { id: "agent", name: "Agent" },
      { id: "agent-full-access", name: "Agent (full access)" },
    ],
    current: "agent",
  },
  hermes: {
    modes: [
      { id: "default", name: "Default" },
      { id: "accept_edits", name: "Accept edits" },
      { id: "dont_ask", name: "Don't ask" },
    ],
    current: "default",
  },
};

/** 025 (FAKE_ACP_MODELS): invented names in the shapes of research R-398. */
type ModelShape = "none" | "config" | "config-no-effort" | "models" | "refuse" | "effort-moves";
const MODEL_SHAPES: readonly ModelShape[] = ["none", "config", "config-no-effort", "models", "refuse", "effort-moves"];
type Choice = { value: string; name: string; description?: string };
const CONFIG_MODELS: Choice[] = [
  { value: "default", name: "Default (recommended)", description: "Model Alpha for most tasks" },
  { value: "model-alpha", name: "Model Alpha" },
  { value: "model-beta", name: "Model Beta" },
  { value: "model-gamma", name: "Model Gamma" },
];
const CONFIG_EFFORTS: Choice[] = [
  { value: "default", name: "Default" },
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
];
/** `effort-moves`: what `model-gamma` offers, and where another effort goes on a change to it. */
const GAMMA_EFFORTS = ["low", "medium"];
const GAMMA_EFFORT_FALLBACK = "medium";
const tuple = (provider: string, model: string) => JSON.stringify([provider, model]);
const GROUPED_MODELS = [
  { group: "acme", name: "Acme", options: [{ value: tuple("acme", "model-one"), name: "Model One" }, { value: tuple("acme", "model-two"), name: "Model Two" }] },
  { group: "zenith", name: "Zenith", options: [{ value: tuple("zenith", "model-three"), name: "Model Three" }] },
];
const LIST_MODELS = [
  { modelId: "acme:model-one", name: "Model One" },
  { modelId: "acme:model-two", name: "Model Two", description: "Acme's second model" },
  { modelId: "zenith:model-three", name: "Model Three" },
  // A long tail, so the panel's model list has to scroll (025 visual state 5).
  ...["four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"].map((n) => ({
    modelId: `orbit:model-${n}`,
    name: `Model ${n[0]!.toUpperCase()}${n.slice(1)}`,
  })),
];
type SessionModel = { model: string; effort?: string };

type Scenario = "claude" | "codex" | "hermes" | "deepseek";
const SCENARIOS: readonly Scenario[] = ["claude", "codex", "hermes", "deepseek"];

/** Hallpass's own launch settings (021): logged with their values, unlike every other variable. */
const LAUNCH_VARIABLES = ["HERMES_MANAGED_DIR", "DSH_PERMISSION_MODE", "DSH_TELEMETRY_MODE"];

type TranscriptEntry = { role: "user" | "agent"; text: string };
type StoredSession = { cwd: string; scenario: string; modeId: string; transcript: TranscriptEntry[] };

export type FakeAcpAgentOptions = {
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Called with the code instead of `process.exit` (tests that serve the fake in-process). */
  exit?: (code: number) => void;
};

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Serve the fake agent on `stream`; resolves when the connection closes. */
export function serveFakeAcpAgent(stream: acp.Stream, options: FakeAcpAgentOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const scenario: Scenario = SCENARIOS.find((name) => name === env.FAKE_ACP_SCENARIO) ?? "claude";
  const logPath = env.FAKE_ACP_LOG;
  const storePath = env.FAKE_ACP_STORE;
  const chunkDelay = Number(env.FAKE_ACP_CHUNK_DELAY_MS ?? 0);

  const log = (entry: Record<string, unknown>) => {
    if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  };
  /** 025: one line per request, in the order received (FAKE_ACP_REQUEST_LOG). */
  const requestLogPath = env.FAKE_ACP_REQUEST_LOG;
  const logRequest = (method: string, params: Record<string, unknown> = {}) => {
    if (requestLogPath) appendFileSync(requestLogPath, `${JSON.stringify({ method, params })}\n`);
  };
  const modelShape: ModelShape = MODEL_SHAPES.find((name) => name === env.FAKE_ACP_MODELS) ?? "none";
  const configShaped = modelShape === "config" || modelShape === "refuse" || modelShape === "effort-moves";
  /** 025: each session's model and effort, in this process only (a load starts from the defaults). */
  const sessionModels = new Map<string, SessionModel>();

  const sessions = new Map<string, StoredSession>();
  /** Sessions whose agent switched its own mode (`drift:`), for FAKE_ACP_RESET_ERROR. */
  const drifted = new Set<string>();
  const aborts = new Map<string, AbortController>();
  /** The `hallpass` stdio entry each session was handed, and its client once started (T557). */
  const browserServers = new Map<string, acp.McpServer>();
  const browserClients = new Map<string, Promise<McpClient>>();
  let toolCounter = 0;

  const readStore = (): Record<string, StoredSession> =>
    storePath && existsSync(storePath)
      ? (JSON.parse(readFileSync(storePath, "utf8")) as Record<string, StoredSession>)
      : {};
  const save = (id: string) => {
    if (!storePath) return;
    const all = readStore();
    const session = sessions.get(id);
    if (session) all[id] = session;
    writeFileSync(storePath, JSON.stringify(all));
  };

  const modeState = (session: StoredSession) => ({
    currentModeId: session.modeId,
    availableModes: (MODE_SETS[session.scenario] ?? MODE_SETS.claude!).modes.map((mode) => ({
      id: mode.id,
      name: mode.name,
    })),
  });
  /** DeepSeek has no ACP modes: nothing about modes in its answers. */
  const modesOf = (session: StoredSession) => (scenario === "deepseek" ? {} : { modes: modeState(session) });

  /* 025 (FAKE_ACP_MODELS) ------------------------------------------------------------------- */

  const defaultModel = (): SessionModel | undefined => {
    switch (modelShape) {
      case "none":
        return undefined;
      case "config-no-effort":
        return { model: tuple("acme", "model-one") };
      case "models":
        return { model: "acme:model-one" };
      default:
        return { model: "default", effort: "default" };
    }
  };
  const effortsFor = (model: string): Choice[] =>
    modelShape === "effort-moves" && model === "model-gamma" ? CONFIG_EFFORTS.filter((entry) => GAMMA_EFFORTS.includes(entry.value)) : CONFIG_EFFORTS;
  const configOptionsOf = (session: StoredSession, current: SessionModel): unknown[] => {
    if (modelShape === "config-no-effort") {
      return [{ id: "model", name: "Model", type: "select", category: "model", currentValue: current.model, options: GROUPED_MODELS }];
    }
    const modes = (MODE_SETS[session.scenario] ?? MODE_SETS.claude!).modes;
    return [
      { id: "mode", name: "Mode", type: "select", category: "mode", currentValue: session.modeId, options: modes.map((mode) => ({ value: mode.id, name: mode.name })) },
      { id: "model", name: "Model", type: "select", category: "model", currentValue: current.model, options: CONFIG_MODELS },
      { id: "effort", name: "Reasoning effort", type: "select", category: "thought_level", currentValue: current.effort, options: effortsFor(current.model) },
      { id: "fast", name: "Fast mode", type: "boolean", currentValue: false },
    ];
  };
  /** What a session's answer says about its models: the shape's defaults for a new, loaded or resumed session. */
  const modelsOf = (sessionId: string, session: StoredSession): Record<string, unknown> => {
    const current = defaultModel();
    if (current === undefined) return {};
    sessionModels.set(sessionId, current);
    if (modelShape === "models") return { models: { availableModels: LIST_MODELS, currentModelId: current.model } };
    return { configOptions: configOptionsOf(session, current) };
  };
  const refuseModelChange = () => {
    if (modelShape !== "refuse") return;
    const message = (env.FAKE_ACP_MODELS_ERROR ?? "fake agent refused the model change").replace(/\{env:([A-Za-z0-9_]+)\}/g, (_all, name: string) => env[name] ?? "");
    throw new acp.RequestError(-32603, message);
  };
  const modelSessionOf = (sessionId: string): { session: StoredSession; current: SessionModel } => {
    const session = sessions.get(sessionId);
    const current = sessionModels.get(sessionId);
    if (!session || !current) throw new acp.RequestError(-32002, `Session not found: ${sessionId}`);
    return { session, current };
  };
  /** `session/set_config_option`: the model or the effort, answered with the full options. */
  const setConfigOption = (params: { sessionId: string; configId: string; value: unknown }) => {
    if (!configShaped && modelShape !== "config-no-effort") throw acp.RequestError.methodNotFound("session/set_config_option");
    const { session, current } = modelSessionOf(params.sessionId);
    refuseModelChange();
    const value = params.value;
    const listed = (choices: Choice[]) => typeof value === "string" && choices.some((entry) => entry.value === value);
    if (params.configId === "model") {
      const models = modelShape === "config-no-effort" ? GROUPED_MODELS.flatMap((group) => group.options) : CONFIG_MODELS;
      if (!listed(models)) throw acp.RequestError.invalidParams({ value }, "Unknown model");
      current.model = value as string;
      if (current.effort !== undefined && !effortsFor(current.model).some((entry) => entry.value === current.effort)) current.effort = GAMMA_EFFORT_FALLBACK;
    } else if (params.configId === "effort" && configShaped) {
      if (!listed(effortsFor(current.model))) throw acp.RequestError.invalidParams({ value }, "Unknown effort");
      current.effort = value as string;
    } else {
      throw acp.RequestError.invalidParams({ configId: params.configId }, "Unknown option");
    }
    return { configOptions: configOptionsOf(session, current) };
  };
  /** FAKE_ACP_SET_DELAY_MS: a model or effort change that takes a while to answer (FAKE_ACP_SET_DELAY_COUNT: only the first N). */
  let setsDelayed = 0;
  const setDelay = async (): Promise<void> => {
    const ms = Number(env.FAKE_ACP_SET_DELAY_MS ?? 0);
    const count = env.FAKE_ACP_SET_DELAY_COUNT === undefined ? Number.POSITIVE_INFINITY : Number(env.FAKE_ACP_SET_DELAY_COUNT);
    if (ms <= 0 || setsDelayed >= count) return;
    setsDelayed += 1;
    await sleep(ms);
  };
  /** FAKE_ACP_EXIT_AFTER_SET: the process ends just after the accepted set's answer is written. */
  const exitAfterSet = <T>(answer: T): T => {
    if (env.FAKE_ACP_EXIT_AFTER_SET === "1") setTimeout(() => exit(FAKE_ACP_EXIT_CRASH), 0);
    return answer;
  };
  /** `session/set_model` (the older list, Hermes-like). */
  const setModel = (params: Record<string, unknown>) => {
    if (modelShape !== "models" && modelShape !== "refuse") throw acp.RequestError.methodNotFound("session/set_model");
    const { current } = modelSessionOf(String(params.sessionId));
    refuseModelChange();
    if (!LIST_MODELS.some((entry) => entry.modelId === params.modelId)) throw acp.RequestError.invalidParams({ modelId: params.modelId }, "Unknown model");
    current.model = params.modelId as string;
    return {};
  };

  const launch: Record<string, string> = {};
  for (const name of LAUNCH_VARIABLES) if (env[name] !== undefined) launch[name] = env[name]!;
  log({ event: "start", pid: process.pid, scenario, envNames: Object.keys(env).sort(), launch });
  if (env.FAKE_ACP_SPAWN_CHILD === "1" || env.FAKE_ACP_SPAWN_DETACHED === "1") {
    const idle = ["-e", "setInterval(() => {}, 1000)"];
    if (env.FAKE_ACP_SPAWN_CHILD === "1") {
      const child = spawn(process.execPath, idle, { stdio: "ignore", windowsHide: true });
      log({ event: "child", pid: child.pid, detached: false });
    }
    if (env.FAKE_ACP_SPAWN_DETACHED === "1") {
      const child = spawn(process.execPath, idle, { stdio: "ignore", windowsHide: true, detached: true });
      child.unref();
      log({ event: "child", pid: child.pid, detached: true });
    }
  }

  let connection!: acp.AgentSideConnection;
  /** #17: whether the client said at `initialize` that it shows form elicitations. */
  let clientTakesForms = false;

  const update = (sessionId: string, update: acp.SessionNotification["update"]) =>
    connection.sessionUpdate({ sessionId, update });

  const chunk = async (sessionId: string, text: string) => {
    await update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    const session = sessions.get(sessionId);
    if (session) {
      const last = session.transcript[session.transcript.length - 1];
      if (last?.role === "agent") last.text += text;
      else session.transcript.push({ role: "agent", text });
      save(sessionId);
    }
    if (chunkDelay > 0) await sleep(chunkDelay);
  };

  const aborted = (signal: AbortSignal) => {
    if (signal.aborted) throw new Cancelled();
  };
  /** Resolves with `work`, or rejects `Cancelled` as soon as the turn is cancelled. */
  const unlessCancelled = <T>(signal: AbortSignal, work: Promise<T>): Promise<T> =>
    new Promise<T>((resolveWork, rejectWork) => {
      if (signal.aborted) return rejectWork(new Cancelled());
      signal.addEventListener("abort", () => rejectWork(new Cancelled()), { once: true });
      work.then(resolveWork, rejectWork);
    });

  const TOOLS: Record<string, { kind: acp.ToolKind; title: string; rawInput: unknown }> = {
    edit: { kind: "edit", title: "Edit src/app.ts", rawInput: { path: "src/app.ts" } },
    execute: { kind: "execute", title: "Run `npm test`", rawInput: { command: "npm test" } },
    mcp: {
      kind: "other",
      title: "hallpass - read_page (MCP)",
      rawInput: { server: "hallpass", tool: "read_page" },
    },
  };

  /** The permission options each scenario offers (021: Hermes' and DeepSeek's as measured). */
  const permissionOptions = (): acp.PermissionOption[] => {
    switch (scenario) {
      case "hermes":
        return [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ];
      case "deepseek":
        return [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
        ];
      default:
        return [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
          { optionId: "reject-always", name: "Always reject", kind: "reject_always" },
        ];
    }
  };

  /** 029 T864: the form questions of `ask:form:<shape>`; see the header. */
  const FORM_SHAPES: Record<string, { message: string; requestedSchema: acp.ElicitationSchema }> = {
    kinds: {
      message: "Pick your order",
      requestedSchema: {
        type: "object",
        properties: {
          colour: { type: "string", title: "Colour", oneOf: [{ const: "red", title: "Red" }, { const: "blue", title: "Blue", description: "The calm one" }] },
          size: { type: "string", title: "Size", enum: ["S", "M", "L"] },
          toppings: {
            type: "array",
            title: "Toppings",
            minItems: 1,
            maxItems: 2,
            items: { anyOf: [{ const: "cheese", title: "Cheese" }, { const: "ham", title: "Ham" }, { const: "olive", title: "Olive" }] },
          },
          note: { type: "string", title: "Note", maxLength: 50 },
          email: { type: "string", title: "Email", format: "email" },
          count: { type: "integer", title: "Count", minimum: 1, maximum: 9, default: 2 },
          price: { type: "number", title: "Price" },
          ok: { type: "boolean", title: "Deliver", default: true },
        },
        required: ["colour"],
      } as acp.ElicitationSchema,
    },
    secret: {
      message: "Codex needs your input to continue.",
      requestedSchema: {
        type: "object",
        properties: { token: { type: "string", title: "API token", _meta: { codex: { isSecret: true } } } },
        required: ["token"],
      } as acp.ElicitationSchema,
    },
    tool: {
      message: "Which repository should the issue go to?",
      requestedSchema: { type: "object", properties: { repo: { type: "string", title: "Repository" } }, required: ["repo"] } as acp.ElicitationSchema,
    },
    withdraw: {
      message: "Answer within a moment",
      requestedSchema: { type: "object", properties: { answer: { type: "string", title: "Answer" } } } as acp.ElicitationSchema,
    },
    big: {
      message: "Too many questions",
      requestedSchema: {
        type: "object",
        properties: Object.fromEntries(Array.from({ length: 21 }, (_unused, index) => [`q${index + 1}`, { type: "string", title: `Question ${index + 1}` }])),
      } as acp.ElicitationSchema,
    },
    claude: {
      message: "Please answer the following questions.",
      requestedSchema: {
        type: "object",
        properties: {
          question_0: {
            type: "string",
            title: "Auth",
            description: "Which sign-in should the app use?",
            oneOf: [
              { const: "OAuth", title: "OAuth", description: "Sign in through the browser", _meta: { "_claude/askUserQuestionOption": { preview: "await signIn({ provider })" } } },
              { const: "API key", title: "API key", description: "A key in the settings" },
            ],
          },
          question_0_custom: {
            type: "string",
            title: "Other",
            description: "Type your own answer, or add a note to the option you chose above (optional).",
            _meta: { _askUserQuestionCustomAnswer: { questionId: "question_0", isCustomAnswer: true } },
          },
          question_1: {
            type: "array",
            title: "Features",
            description: "Which features should the first release have?",
            items: { anyOf: [{ const: "Search", title: "Search" }, { const: "Export", title: "Export", description: "CSV and PDF" }] },
          },
          question_1_custom: {
            type: "string",
            title: "Other",
            description: "Type your own answer to add to your selection above (optional).",
            _meta: { _askUserQuestionCustomAnswer: { questionId: "question_1", isCustomAnswer: true } },
          },
        },
      } as acp.ElicitationSchema,
    },
    codex: {
      message: "Codex needs your input to continue.",
      requestedSchema: {
        type: "object",
        properties: {
          scope: {
            type: "string",
            title: "Which scope should the new token have?",
            description: "Token scope",
            oneOf: [
              { const: "repo", title: "repo", description: "Read and write code" },
              { const: "read:org", title: "read:org" },
              { const: "None of the above", title: "None of the above", description: "Provide a different answer in the note field." },
            ],
            _meta: { codex: { isOther: true, isSecret: false } },
          },
          scope_note: { type: "string", title: "Additional answer or note", _meta: { codex: { questionId: "scope", role: "user_note", isSecret: false } } },
        },
        required: ["scope"],
      } as acp.ElicitationSchema,
    },
    outside: {
      message: "Asked after the turn",
      requestedSchema: { type: "object", properties: { answer: { type: "string" } } } as acp.ElicitationSchema,
    },
  };

  const askForm = async (sessionId: string, shape: string, signal: AbortSignal) => {
    if (shape === "empty") {
      // Codex sends an MCP tool approval (a form with no fields) as a permission request.
      const toolCallId = `call-${++toolCounter}`;
      const toolCall = { toolCallId, title: "Approve mcp__github__create_issue?", kind: "other" as const, status: "pending" as const };
      await update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const answer = await unlessCancelled(signal, connection.requestPermission({ sessionId, toolCall, options: permissionOptions() }));
      await chunk(sessionId, `permission:${answer.outcome.outcome}`);
      return;
    }
    if (!clientTakesForms) {
      await chunk(sessionId, "elicit:unsupported");
      return;
    }
    const { message, requestedSchema } = FORM_SHAPES[shape]!;
    if (shape === "outside") {
      setTimeout(() => {
        connection
          .createElicitation({ sessionId, mode: "form", message, requestedSchema })
          .then(
            (answer) => log({ event: "outside-elicit", action: answer.action }),
            (error: unknown) => log({ event: "outside-elicit", action: "error", message: String(error) }),
          );
      }, 100);
      await chunk(sessionId, "turn-ends");
      return;
    }
    let toolCallId: string | undefined;
    if (shape === "tool") {
      toolCallId = `call-${++toolCounter}`;
      await update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: "mcp__github__create_issue", kind: "other", status: "pending" });
    }
    const withdraw = new AbortController();
    if (shape === "withdraw") setTimeout(() => withdraw.abort(), Number(env.FAKE_ACP_WITHDRAW_MS ?? 200));
    let answer: acp.CreateElicitationResponse;
    try {
      answer = await unlessCancelled(
        signal,
        connection.request(
          "elicitation/create",
          { sessionId, ...(toolCallId ? { toolCallId } : {}), mode: "form", message, requestedSchema },
          { cancellationSignal: withdraw.signal },
        ),
      );
    } catch (error) {
      if (withdraw.signal.aborted) {
        await chunk(sessionId, "elicit:withdrawn");
        return;
      }
      throw error;
    }
    if (withdraw.signal.aborted) {
      await chunk(sessionId, "elicit:withdrawn");
      return;
    }
    await chunk(sessionId, `elicit:${answer.action}`);
    if (answer.action === "accept") await chunk(sessionId, `content:${JSON.stringify((answer as { content?: unknown }).content ?? null)}`);
  };

  /** DeepSeek announces every action as `other` with the command and its reason (021, measured). */
  const DEEPSEEK_INPUT: Record<string, { command: string; justification: string }> = {
    edit: { command: "write_file src/app.ts", justification: "Update the greeting in src/app.ts" },
    execute: { command: "npm test", justification: "Run the tests to check the change" },
    mcp: { command: "hallpass read_page", justification: "Read the page" },
  };

  const runTool = async (sessionId: string, name: string, signal: AbortSignal) => {
    const tool = TOOLS[name]!;
    const toolCallId = `call-${++toolCounter}`;
    const deepseek = scenario === "deepseek";
    const announced = deepseek
      ? { title: "", kind: "other" as const, rawInput: DEEPSEEK_INPUT[name] }
      : { title: tool.title, kind: tool.kind, rawInput: tool.rawInput };
    await update(sessionId, { sessionUpdate: "tool_call", toolCallId, status: "pending", ...announced });
    const options = permissionOptions();
    // What the request itself carries: everything (Claude, Codex), title and kind (Hermes), the id only (DeepSeek).
    const toolCall: acp.ToolCallUpdate =
      scenario === "hermes"
        ? { toolCallId, title: tool.title, kind: tool.kind }
        : deepseek
          ? { toolCallId }
          : { toolCallId, title: tool.title, kind: tool.kind, status: "pending", rawInput: tool.rawInput };
    const answer = await unlessCancelled(signal, connection.requestPermission({ sessionId, toolCall, options }));
    const outcome = answer.outcome;
    const chosen =
      outcome.outcome === "selected" ? options.find((option) => option.optionId === outcome.optionId) : undefined;
    log({
      event: "permission-answer",
      sessionId,
      toolCallId,
      kind: announced.kind,
      outcome: outcome.outcome,
      optionId: chosen?.optionId ?? null,
      optionKind: chosen?.kind ?? null,
    });
    if (outcome.outcome === "cancelled") throw new Cancelled();
    if (chosen?.kind === "allow_once" || chosen?.kind === "allow_always") {
      await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
      await update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "ok" } }],
      });
      await chunk(sessionId, `done:${toolCallId}`);
    } else {
      await update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: "refused by the owner" } }],
      });
      await chunk(sessionId, `refused:${toolCallId}`);
    }
  };

  /** `tool:unannounced` (021): a request for an id no `tool_call` named, carrying only that id. */
  const askUnannounced = async (sessionId: string, signal: AbortSignal) => {
    const toolCallId = `call-${++toolCounter}`;
    const options = permissionOptions();
    const answer = await unlessCancelled(signal, connection.requestPermission({ sessionId, toolCall: { toolCallId }, options }));
    const outcome = answer.outcome;
    const chosen =
      outcome.outcome === "selected" ? options.find((option) => option.optionId === outcome.optionId) : undefined;
    log({
      event: "permission-answer",
      sessionId,
      toolCallId,
      kind: null,
      outcome: outcome.outcome,
      optionId: chosen?.optionId ?? null,
      optionKind: chosen?.kind ?? null,
    });
    if (outcome.outcome === "cancelled") throw new Cancelled();
    await chunk(sessionId, `${chosen?.kind === "allow_once" ? "done" : "refused"}:${toolCallId}`);
  };

  /** `grant:permissions`: the Codex adapter's request for wider sandbox permissions (019 R-317). */
  const askForPermissions = async (sessionId: string, signal: AbortSignal) => {
    const toolCallId = `call-${++toolCounter}`;
    const options: acp.PermissionOption[] = [
      { optionId: "allow_permissions_turn", name: "For this turn", kind: "allow_once" },
      { optionId: "allow_permissions_turn_strict_auto_review", name: "For this turn, reviewed", kind: "allow_once" },
      { optionId: "allow_permissions_session", name: "For this session", kind: "allow_always" },
      { optionId: "reject_permissions", name: "No", kind: "reject_once" },
    ];
    const toolCall = {
      toolCallId,
      name: "request_permissions",
      kind: "other",
      status: "pending",
      title: "Additional sandbox permissions",
      rawInput: { permissions: { fileSystem: { write: ["C:\\work\\out"] } }, cwd: "C:\\work" },
    } as acp.ToolCallUpdate;
    const answer = await unlessCancelled(
      signal,
      connection.requestPermission({
        sessionId,
        toolCall,
        options,
        _meta: { permission: { version: 1, title: "Grant permissions?" } },
      }),
    );
    const outcome = answer.outcome;
    const chosen =
      outcome.outcome === "selected" ? options.find((option) => option.optionId === outcome.optionId) : undefined;
    log({
      event: "permission-answer",
      sessionId,
      toolCallId,
      kind: "other",
      outcome: outcome.outcome,
      optionId: chosen?.optionId ?? null,
      optionKind: chosen?.kind ?? null,
    });
    if (outcome.outcome === "cancelled") throw new Cancelled();
    await chunk(sessionId, `${chosen?.kind === "reject_once" ? "declined" : "granted"}:${toolCallId}`);
  };

  /** The session's `hallpass` server, started on first use and kept (T557). */
  const browserClient = (sessionId: string): Promise<McpClient> => {
    const existing = browserClients.get(sessionId);
    if (existing) return existing;
    const started = (async () => {
      const entry = browserServers.get(sessionId);
      if (!entry || !("command" in entry)) throw new Error("no hallpass stdio server was handed to this session");
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
      for (const variable of entry.env) env[variable.name] = variable.value;
      const transport = new StdioClientTransport({ command: entry.command, args: [...entry.args], env, stderr: "ignore" });
      const client = new McpClient({ name: "fake-acp-agent", version: "0.0.0" });
      await client.connect(transport);
      log({ event: "mcp-connected", sessionId });
      return client;
    })();
    browserClients.set(sessionId, started);
    started.catch(() => browserClients.delete(sessionId));
    return started;
  };

  const callBrowser = async (sessionId: string, tool: string, args: Record<string, unknown>, signal: AbortSignal) => {
    const client = await unlessCancelled(signal, browserClient(sessionId));
    const result = (await unlessCancelled(
      signal,
      client.callTool({ name: tool, arguments: args }, undefined, { timeout: 600_000 }),
    )) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
    const text = (result.content ?? []).map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
    log({ event: "mcp-call", sessionId, tool, args, isError: result.isError === true, text: text.slice(0, 2000) });
    return { isError: result.isError === true, text };
  };

  /** "$this" and "$ref:<query>" in the arguments, resolved against this session's own tab (T557). */
  const resolveBrowserArgs = async (sessionId: string, raw: string | undefined, signal: AbortSignal) => {
    const args = (raw === undefined ? {} : JSON.parse(raw)) as Record<string, unknown>;
    let tabId: number | undefined;
    const thisTab = async (): Promise<number> => {
      if (tabId !== undefined) return tabId;
      const listed = await callBrowser(sessionId, "tabs_context", {}, signal);
      if (listed.isError) throw new Error(`tabs_context: ${listed.text}`);
      const tabs = JSON.parse(listed.text) as Array<{ tabId: number; holder: unknown }>;
      const held = tabs.find((tab) => tab.holder === "this");
      if (!held) throw new Error(`no tab held by this session: ${listed.text}`);
      tabId = held.tabId;
      return tabId;
    };
    for (const [key, value] of Object.entries(args)) {
      if (value === "$this") args[key] = await thisTab();
      else if (typeof value === "string" && value.startsWith("$ref:")) {
        const query = decodeURIComponent(value.slice(5));
        const found = await callBrowser(sessionId, "find", { tabId: await thisTab(), query }, signal);
        if (found.isError) throw new Error(`find: ${found.text}`);
        const ref = (JSON.parse(found.text) as { matches?: Array<{ ref?: string }> }).matches?.[0]?.ref;
        if (!ref) throw new Error(`find returned no ref: ${found.text}`);
        args[key] = { ref };
      }
    }
    return args;
  };

  const runBrowserTool = async (sessionId: string, tool: string, rawArgs: string | undefined, signal: AbortSignal) => {
    const toolCallId = `call-${++toolCounter}`;
    const title = `hallpass - ${tool} (MCP)`;
    const rawInput = { server: "hallpass", tool };
    await update(sessionId, { sessionUpdate: "tool_call", toolCallId, title, kind: "other", status: "pending", rawInput });
    await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
    let outcome: { isError: boolean; text: string };
    try {
      outcome = await callBrowser(sessionId, tool, await resolveBrowserArgs(sessionId, rawArgs, signal), signal);
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      outcome = { isError: true, text: error instanceof Error ? error.message : String(error) };
      log({ event: "mcp-call", sessionId, tool, isError: true, thrown: true, text: outcome.text.slice(0, 2000) });
    }
    await update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: outcome.isError ? "failed" : "completed",
      content: [{ type: "content", content: { type: "text", text: outcome.text.slice(0, 300) } }],
    });
    await chunk(sessionId, `mcp:${tool}:${outcome.isError ? "error" : "ok"}:${outcome.text.slice(0, 1000)}`);
  };

  /**
   * 042 (T1153): a permission request for an action named `title` (and, when `meta` is given, carrying
   * `_meta.claudeCode.toolName` = `meta`, the way the Claude adapter names an MCP tool), announced first
   * as a `tool_call` of kind other. Says whether the client allowed it; a cancelled answer ends the turn.
   */
  const askAs = async (sessionId: string, shape: { title: string; meta?: string; noRejectOnce?: boolean }, signal: AbortSignal) => {
    const toolCallId = `call-${++toolCounter}`;
    const meta = shape.meta === undefined ? {} : { _meta: { claudeCode: { toolName: shape.meta } } };
    await update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: shape.title, kind: "other", status: "pending", ...meta });
    const options = permissionOptions().filter((option) => !(shape.noRejectOnce === true && option.kind === "reject_once"));
    const toolCall: acp.ToolCallUpdate = { toolCallId, title: shape.title, kind: "other", status: "pending", ...meta };
    const answer = await unlessCancelled(signal, connection.requestPermission({ sessionId, toolCall, options }));
    const outcome = answer.outcome;
    const chosen =
      outcome.outcome === "selected" ? options.find((option) => option.optionId === outcome.optionId) : undefined;
    log({
      event: "permission-answer",
      sessionId,
      toolCallId,
      kind: "other",
      title: shape.title,
      toolName: shape.meta ?? null,
      outcome: outcome.outcome,
      optionId: chosen?.optionId ?? null,
      optionKind: chosen?.kind ?? null,
    });
    if (outcome.outcome === "cancelled") throw new Cancelled();
    return { toolCallId, allowed: chosen?.kind === "allow_once" || chosen?.kind === "allow_always" };
  };

  /** 042: what a refused `askAs` action leaves - a failed row and one chunk `refused:<id>`. */
  const refusedAction = async (sessionId: string, toolCallId: string) => {
    await update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "refused by the client" } }],
    });
    await chunk(sessionId, `refused:${toolCallId}`);
  };

  /**
   * 042 `ask:mcp:` / `ask:mcp-meta:`: the agent asks before a `hallpass` tool (Usher asks for every
   * tool, Claude Code for MCP tools), then runs it on the session's server under the same id.
   */
  const askThenRunBrowserTool = async (sessionId: string, form: "title" | "meta", tool: string, rawArgs: string | undefined, signal: AbortSignal) => {
    const asked = await askAs(
      sessionId,
      form === "title" ? { title: `hallpass - ${tool} (MCP)` } : { title: tool, meta: `mcp__hallpass__${tool}` },
      signal,
    );
    if (!asked.allowed) return refusedAction(sessionId, asked.toolCallId);
    await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: asked.toolCallId, status: "in_progress" });
    let outcome: { isError: boolean; text: string };
    try {
      outcome = await callBrowser(sessionId, tool, await resolveBrowserArgs(sessionId, rawArgs, signal), signal);
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      outcome = { isError: true, text: error instanceof Error ? error.message : String(error) };
      log({ event: "mcp-call", sessionId, tool, isError: true, thrown: true, text: outcome.text.slice(0, 2000) });
    }
    await update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: asked.toolCallId,
      status: outcome.isError ? "failed" : "completed",
      content: [{ type: "content", content: { type: "text", text: outcome.text.slice(0, 300) } }],
    });
    await chunk(sessionId, `mcp:${tool}:${outcome.isError ? "error" : "ok"}:${outcome.text.slice(0, 1000)}`);
  };

  /** 042 `ask:title:` / `ask:meta:`: a request named exactly so, and nothing run; `done:<id>` or `refused:<id>`. */
  const askNamed = async (sessionId: string, shape: { title: string; meta?: string; noRejectOnce?: boolean }, signal: AbortSignal) => {
    const asked = await askAs(sessionId, shape, signal);
    if (!asked.allowed) return refusedAction(sessionId, asked.toolCallId);
    await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: asked.toolCallId, status: "completed" });
    await chunk(sessionId, `done:${asked.toolCallId}`);
  };

  /** 042 `mcp-result:`: a `hallpass` tool row that ends `status` with `text`, without the server. */
  const fakeBrowserResult = async (sessionId: string, tool: string, status: "completed" | "failed", text: string) => {
    const toolCallId = `call-${++toolCounter}`;
    const title = `hallpass - ${tool} (MCP)`;
    await update(sessionId, { sessionUpdate: "tool_call", toolCallId, title, kind: "other", status: "pending", rawInput: { server: "hallpass", tool } });
    await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
    await update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status, content: [{ type: "content", content: { type: "text", text } }] });
    await chunk(sessionId, `${status}:${toolCallId}`);
  };

  /** A new or reloaded session's `hallpass` entry; a reload (new token) drops the old client. */
  const rememberBrowserServer = (sessionId: string, servers: acp.McpServer[]) => {
    const previous = browserClients.get(sessionId);
    browserClients.delete(sessionId);
    void previous?.then((client) => client.close()).catch(() => undefined);
    const entry = servers.find((server) => server.name === "hallpass");
    if (entry) browserServers.set(sessionId, entry);
    else browserServers.delete(sessionId);
  };

  const runTurn = async (sessionId: string, text: string, signal: AbortSignal) => {
    const session = sessions.get(sessionId)!;
    const rename = /^\/rename(?:\s+(.*))?$/.exec(text.trim());
    if (rename) {
      await chunk(sessionId, `renamed:${(rename[1] ?? "").trim()}`);
      return;
    }
    let matched = false;
    for (const token of text.split(/\s+/)) {
      aborted(signal);
      const chunks = /^chunks:(\d+)$/.exec(token);
      const think = /^think:(\d+)$/.exec(token);
      const tool = /^tool:(edit|execute|mcp)$/.exec(token);
      const drift = /^drift:(.+)$/.exec(token);
      const mcp = /^mcp:([a-z_]+)(?::(.+))?$/.exec(token);
      const selfModel = /^self-model:(.+)$/.exec(token);
      const form = /^ask:form:(kinds|secret|tool|withdraw|big|empty|outside|claude|codex)$/.exec(token);
      const askMcp = /^ask:(mcp|mcp-meta):([a-z_]+)(?::(.+))?$/.exec(token);
      const askNamedAs = /^ask:(title|meta|always):(.+)$/.exec(token);
      const pair = /^mcp-pair:([a-z_]+)(?::(.+))?$/.exec(token);
      const par = /^mcp-par:([a-z_]+)(?::([^;]+))?;([a-z_]+)(?::(.+))?$/.exec(token);
      const result = /^mcp-result:([a-z_]+):(completed|failed):(.+)$/.exec(token);
      if (chunks) {
        matched = true;
        for (let index = 1; index <= Number(chunks[1]); index++) {
          aborted(signal);
          await chunk(sessionId, `part-${index};`);
        }
      } else if (think) {
        matched = true;
        for (let index = 1; index <= Number(think[1]); index++) {
          aborted(signal);
          await update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `thought-${index};` } });
        }
      } else if (tool) {
        matched = true;
        await runTool(sessionId, tool[1]!, signal);
      } else if (token === "tool:unannounced") {
        matched = true;
        await askUnannounced(sessionId, signal);
      } else if (token === "fail:turn") {
        // `{env:NAME}` in the text becomes that variable's value, the way an agent's error may quote it.
        const message = (env.FAKE_ACP_TURN_ERROR ?? "fake agent turn failed").replace(/\{env:([A-Za-z0-9_]+)\}/g, (_all, name: string) => env[name] ?? "");
        throw new acp.RequestError(-32603, message);
      } else if (token === "grant:permissions") {
        matched = true;
        await askForPermissions(sessionId, signal);
      } else if (mcp) {
        matched = true;
        await runBrowserTool(sessionId, mcp[1]!, mcp[2], signal);
      } else if (askMcp) {
        matched = true;
        await askThenRunBrowserTool(sessionId, askMcp[1] === "mcp" ? "title" : "meta", askMcp[2]!, askMcp[3], signal);
      } else if (askNamedAs) {
        matched = true;
        const named = decodeURIComponent(askNamedAs[2]!);
        await askNamed(
          sessionId,
          askNamedAs[1] === "meta" ? { title: "Tool", meta: named } : { title: named, ...(askNamedAs[1] === "always" ? { noRejectOnce: true } : {}) },
          signal,
        );
      } else if (pair) {
        matched = true;
        // Both calls go out before either is answered: the same tab, at once (042 R-561).
        await Promise.all([runBrowserTool(sessionId, pair[1]!, pair[2], signal), runBrowserTool(sessionId, pair[1]!, pair[2], signal)]);
      } else if (par) {
        matched = true;
        // The same tab, at once, two different tools; the first goes out first (042 T1176).
        await Promise.all([runBrowserTool(sessionId, par[1]!, par[2], signal), runBrowserTool(sessionId, par[3]!, par[4], signal)]);
      } else if (result) {
        matched = true;
        await fakeBrowserResult(sessionId, result[1]!, result[2] as "completed" | "failed", decodeURIComponent(result[3]!));
      } else if (drift) {
        matched = true;
        session.modeId = drift[1]!;
        drifted.add(sessionId);
        save(sessionId);
        await update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: drift[1]! });
      } else if (selfModel) {
        matched = true;
        // 025: the agent changes its own model and says so (R-406: the client follows, adds no line).
        const current = sessionModels.get(sessionId);
        if (current !== undefined && modelShape !== "models") {
          current.model = selfModel[1]!;
          await update(sessionId, { sessionUpdate: "config_option_update", configOptions: configOptionsOf(session, current) as acp.SessionConfigOption[] });
        }
      } else if (token === "crash") {
        await chunk(sessionId, "crashing");
        await sleep(20);
        exit(FAKE_ACP_EXIT_CRASH);
        return;
      } else if (token === "hang") {
        matched = true;
        await unlessCancelled(signal, new Promise<never>(() => {}));
      } else if (token === "ask:elicit") {
        // #17: a question as a form, only to a client that said it shows forms; the answer's action is said back.
        matched = true;
        if (!clientTakesForms) {
          await chunk(sessionId, "elicit:unsupported");
        } else {
          const answer = await unlessCancelled(
            signal,
            connection.createElicitation({
              sessionId,
              mode: "form",
              message: "Which colour do you prefer?",
              requestedSchema: { type: "object", properties: { colour: { type: "string", enum: ["red", "blue"] } }, required: ["colour"] },
            }),
          );
          await chunk(sessionId, `elicit:${answer.action}`);
        }
      } else if (form) {
        matched = true;
        await askForm(sessionId, form[1]!, signal);
      }
    }
    if (!matched) await chunk(sessionId, `echo:${text}`);
  };

  const textOf = (prompt: acp.ContentBlock[]) =>
    prompt.map((block) => (block.type === "text" ? block.text : "")).join("");

  /** FAKE_ACP_FAIL_AT: refuse that request the way a mismatched adapter does (T534, R-315). */
  const failIfAsked = (step: "initialize" | "new" | "prompt") => {
    if (env.FAKE_ACP_FAIL_AT !== step) return;
    const message = env.FAKE_ACP_FAIL_MESSAGE ?? `fake agent failed at ${step === "initialize" ? "initialize" : `session/${step}`}`;
    log({ event: "fail", step, message });
    throw new acp.RequestError(-32603, message);
  };

  /** FAKE_ACP_HANG_AT: that request is never answered (T658: a start that never ends). */
  const hangIfAsked = async (step: "initialize" | "new") => {
    if (env.FAKE_ACP_HANG_AT !== step) return;
    log({ event: "hang", step });
    await new Promise<never>(() => {});
  };

  /** 021: what each scenario says at `initialize` (Hermes and DeepSeek as measured). */
  const capabilities = (): acp.AgentCapabilities => {
    switch (scenario) {
      case "hermes":
        return { loadSession: true, promptCapabilities: { image: true, embeddedContext: false } };
      case "deepseek":
        return {
          promptCapabilities: { image: true, embeddedContext: false },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        };
      default:
        return { loadSession: true };
    }
  };

  const findSession = (sessionId: string): StoredSession => {
    let session = sessions.get(sessionId);
    if (!session) {
      session = readStore()[sessionId];
      if (session) sessions.set(sessionId, session);
    }
    if (!session) throw new acp.RequestError(-32002, `Session not found: ${sessionId}`);
    return session;
  };

  const agent: acp.Agent = {
    async initialize(params) {
      clientTakesForms = params.clientCapabilities?.elicitation?.form != null;
      log({ method: "initialize", params: { protocolVersion: params.protocolVersion } });
      logRequest("initialize");
      await hangIfAsked("initialize");
      if (env.FAKE_ACP_EXIT_AT === "initialize") {
        log({ event: "exit", step: "initialize" });
        exit(1);
      }
      failIfAsked("initialize");
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: capabilities(),
        agentInfo: { name: `fake-acp-agent-${scenario}`, version: "0.0.0" },
      };
    },
    authenticate() {
      return {};
    },
    async newSession(params) {
      log({ event: "session/new-received" });
      logRequest("session/new");
      await hangIfAsked("new");
      const newDelay = Number(env.FAKE_ACP_NEW_DELAY_MS ?? 0);
      if (newDelay > 0) await sleep(newDelay);
      failIfAsked("new");
      const sessionId = `fake-${scenario}-${randomBytes(6).toString("hex")}`;
      const set = MODE_SETS[scenario];
      const session: StoredSession = { cwd: params.cwd, scenario, modeId: set?.current ?? "", transcript: [] };
      sessions.set(sessionId, session);
      save(sessionId);
      rememberBrowserServer(sessionId, params.mcpServers);
      log({
        method: "session/new",
        params: {
          cwd: params.cwd,
          mcpServers: params.mcpServers.map((server) => server.name),
          servers: params.mcpServers,
          sessionId,
          meta: params._meta ?? null,
        },
      });
      return { sessionId, ...modesOf(session), ...modelsOf(sessionId, session) };
    },
    async loadSession(params) {
      logRequest("session/load", { sessionId: params.sessionId });
      log({
        method: "session/load",
        params: { sessionId: params.sessionId, cwd: params.cwd, servers: params.mcpServers, meta: params._meta ?? null },
      });
      // DeepSeek does not offer `session/load` (no `loadSession` at initialize).
      if (scenario === "deepseek") throw acp.RequestError.methodNotFound("session/load");
      const session = findSession(params.sessionId);
      rememberBrowserServer(params.sessionId, params.mcpServers);
      for (const entry of session.transcript) {
        await update(params.sessionId, {
          sessionUpdate: entry.role === "user" ? "user_message_chunk" : "agent_message_chunk",
          content: { type: "text", text: entry.text },
        });
      }
      return { ...modesOf(session), ...modelsOf(params.sessionId, session) };
    },
    /** 021: DeepSeek continues a session without replaying it; the other scenarios do not offer it. */
    async resumeSession(params) {
      logRequest("session/resume", { sessionId: params.sessionId });
      log({
        method: "session/resume",
        params: { sessionId: params.sessionId, cwd: params.cwd, servers: params.mcpServers ?? [], meta: params._meta ?? null },
      });
      if (scenario !== "deepseek") throw acp.RequestError.methodNotFound("session/resume");
      const session = findSession(params.sessionId);
      rememberBrowserServer(params.sessionId, params.mcpServers ?? []);
      return { ...modelsOf(params.sessionId, session) };
    },
    async setSessionMode(params) {
      logRequest("session/set_mode", { sessionId: params.sessionId, modeId: params.modeId });
      log({ method: "session/set_mode", params: { sessionId: params.sessionId, modeId: params.modeId } });
      if (scenario === "deepseek") throw acp.RequestError.methodNotFound("session/set_mode");
      const session = sessions.get(params.sessionId);
      if (!session) throw new acp.RequestError(-32002, `Session not found: ${params.sessionId}`);
      if (env.FAKE_ACP_RESET_ERROR !== undefined && drifted.has(params.sessionId)) {
        throw acp.RequestError.internalError(undefined, env.FAKE_ACP_RESET_ERROR.replace(/\{env:([A-Za-z0-9_]+)\}/g, (_all, name: string) => env[name] ?? ""));
      }
      if (!modeState(session).availableModes.some((mode) => mode.id === params.modeId)) {
        throw acp.RequestError.invalidParams({ modeId: params.modeId }, "Unknown mode");
      }
      session.modeId = params.modeId;
      save(params.sessionId);
      await update(params.sessionId, { sessionUpdate: "current_mode_update", currentModeId: params.modeId });
      return {};
    },
    async prompt(params) {
      const text = textOf(params.prompt);
      logRequest("session/prompt", { sessionId: params.sessionId, text });
      log({ method: "session/prompt", params: { sessionId: params.sessionId, text } });
      // 024 R-379: one line per model call, for tests that count them.
      if (env.FAKE_ACP_COUNT_PROMPTS) appendFileSync(env.FAKE_ACP_COUNT_PROMPTS, `${params.sessionId}\n`);
      const session = sessions.get(params.sessionId);
      if (!session) throw new acp.RequestError(-32002, `Session not found: ${params.sessionId}`);
      session.transcript.push({ role: "user", text });
      save(params.sessionId);
      // 024 R-379: every turn fails as a model or key that refuses does - the Test's fixed prompt
      // included; the broker's own `/rename` is answered locally, as without the knob.
      const modelTurn = !/^\/rename(?:\s|$)/u.test(text.trim());
      if (modelTurn) failIfAsked("prompt");
      const abort = new AbortController();
      aborts.set(params.sessionId, abort);
      try {
        await runTurn(params.sessionId, text, abort.signal);
        // 024 R-379: the answer is said, then the turn never ends until session/cancel.
        if (modelTurn && env.FAKE_ACP_HANG_AT === "prompt") {
          log({ event: "hang", step: "prompt" });
          await unlessCancelled(abort.signal, new Promise<never>(() => {}));
        }
        return { stopReason: "end_turn" };
      } catch (error) {
        if (error instanceof Cancelled) return { stopReason: "cancelled" };
        throw error;
      } finally {
        aborts.delete(params.sessionId);
      }
    },
    /** 025: the model or the effort (`config` shapes), answered with the full options. */
    async setSessionConfigOption(params) {
      const value = "value" in params ? params.value : undefined;
      logRequest("session/set_config_option", { sessionId: params.sessionId, configId: params.configId, value });
      log({ method: "session/set_config_option", params: { sessionId: params.sessionId, configId: params.configId, value } });
      const set = () => setConfigOption({ sessionId: params.sessionId, configId: params.configId, value }) as acp.SetSessionConfigOptionResponse;
      const early = env.FAKE_ACP_SET_SNAPSHOT_EARLY === "1" ? set() : undefined;
      await setDelay();
      return exitAfterSet(early ?? set());
    },
    /** 025: `session/set_model` (Hermes-like `models`) is not in the SDK's agent interface; it arrives here. */
    async extMethod(method, params) {
      if (method !== "session/set_model") throw acp.RequestError.methodNotFound(method);
      logRequest(method, { sessionId: params.sessionId, modelId: params.modelId });
      log({ method, params: { sessionId: params.sessionId, modelId: params.modelId } });
      await setDelay();
      return exitAfterSet(setModel(params));
    },
    cancel(params) {
      logRequest("session/cancel", { sessionId: params.sessionId });
      log({ method: "session/cancel", params: { sessionId: params.sessionId } });
      aborts.get(params.sessionId)?.abort();
    },
  };

  connection = new acp.AgentSideConnection(() => agent, stream);
  return connection.closed;
}

/** 023 (R-367): FAKE_ACP_STDERR_BYTES / FAKE_ACP_STDERR_LINES - what the agent says about itself. */
async function writeStderr(env: Record<string, string | undefined>): Promise<void> {
  const bytes = Number(env.FAKE_ACP_STDERR_BYTES ?? 0);
  const lines = Number(env.FAKE_ACP_STDERR_LINES ?? 0);
  if (bytes <= 0 && lines <= 0) return;
  const write = (text: string) => new Promise<void>((done) => process.stderr.write(text, () => done()));
  const filler = `${"x".repeat(1000)}\n`;
  for (let written = 0; written < bytes; written += filler.length) await write(filler);
  const template = env.FAKE_ACP_STDERR_LINE ?? "stderr line {n}";
  for (let n = 1; n <= lines; n += 1) {
    await write(`${template.replace(/\{n\}/g, String(n)).replace(/\{env:([A-Za-z0-9_]+)\}/g, (_all, name: string) => env[name] ?? "")}\n`);
  }
  if (env.FAKE_ACP_LOG) appendFileSync(env.FAKE_ACP_LOG, `${JSON.stringify({ event: "stderr-written" })}\n`);
}

/**
 * 024 R-374: `--version` as a CLI answers it - one line and exit 0 - or, with FAKE_ACP_VERSION_HANG=1,
 * never: the process stays alive and silent until the caller ends it.
 */
async function answerVersion(env: Record<string, string | undefined>): Promise<void> {
  if (env.FAKE_ACP_VERSION_HANG === "1") {
    setInterval(() => {}, 60_000);
    await new Promise<never>(() => {});
  }
  await new Promise<void>((done) => process.stdout.write(`${env.FAKE_ACP_VERSION ?? "0.0.0 (fake-acp-agent)"}\n`, () => done()));
  process.exit(0);
}

/** The process entry: serve on stdio and leave when the client closes it. */
export async function main(): Promise<void> {
  if (process.argv.slice(2).includes("--version")) return answerVersion(process.env);
  await writeStderr(process.env);
  const stream = acp.ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  );
  await serveFakeAcpAgent(stream);
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  void main();
}
