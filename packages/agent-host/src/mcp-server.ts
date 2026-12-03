import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  agentBrowserIdSchema,
  agentControlFrameSchema,
  agentNativeResponseSchema,
  conversationIdSchema,
  agentToolArgSchemas,
  agentUploadImageRequestSchema,
  defaultScreenshotFileName,
  AGENT_BROWSER_CHOICE_BOUND_MS,
  promptWaitingFrameSchema,
  promptRaisedFrameSchema,
  promptSettledFrameSchema,
  AGENT_015_REASON_OUTCOMES,
  AGENT_LINK_PROTOCOL,
  AGENT_TOOL_DESCRIPTORS,
  AGENT_UPLOAD_MAX_BASE64_CHARS,
  ATTENTION_SENTENCES,
  BROWSER_REFUSAL_HINTS,
  HELD_HINT,
  INTERRUPT_HINTS,
  PAIRING_DECLINED_MARKER,
  PAIRING_REFUSAL_HINTS,
  SITE_PLAN_FEATURE,
  SITE_PLAN_UNAVAILABLE,
  UPLOAD_HINTS,
  isRootDirectory,
  type AgentBrowserSummary,
  type AgentNativeResponse,
  type AgentToolName,
  type PromptRaisedFrame,
  type PromptWaitingFrame,
} from "@hallpass/contracts";
import { dialRelay, DIAL_RETRY_MS, type BridgeRecord, type RelayDial } from "./bridge-link.js";
import { IMPLEMENTED_AGENT_TOOL_NAMES, SERVER_NAME, SERVER_VERSION } from "./tool-offering.js";
import { ensurePrivateDirectory, HOST_FILE_MODE } from "./host-files.js";
import { agentIdFilePath, hostDataDirectory } from "./host-paths.js";
import { browserSummaries, listConnectedBrowsers, type ConnectedBrowser } from "./browser-directory.js";
import { readBrowserChoice, writeBrowserChoice } from "./browser-choice-store.js";
import {
  BROWSER_CHOICE_BOUND_ENV,
  BROWSER_CHOICE_HINTS,
  BROWSER_CHOICE_PROGRESS_MESSAGE,
  BROWSER_CHOICE_SLACK_MS,
  canShowBrowserChoice,
  requestBrowserChoice,
  type BrowserChoiceRequest,
  type ChoiceLink,
  type ChoiceLinkHandlers,
} from "./browser-choice-coordinator.js";
import { resolveBrowser, type BrowserResolution } from "./resolve-browser.js";
import { CallRouter, KEEP_ALIVE_CAP_MS } from "./router.js";
import { createScreenshotCache, SCREENSHOT_UPLOAD_SENTENCES } from "./screenshot-cache.js";
import { readUploadConfig, resolveUploadFiles, type UploadCandidate } from "./upload-policy.js";
import { preparePanelUpload } from "./panel-upload.js";
import { uploadStorePath } from "./upload-store.js";
import { createUploadConfigStore } from "./upload-config-store.js";
import { createTerminalConsent } from "./terminal-consent.js";

/**
 * The MCP server the agent (Claude Code) spawns and talks to over stdio (T012, R-102).
 *
 * It is the agent's side of the bridge. Chrome always spawns its *own* native-messaging host, so
 * this process cannot be the one Chrome talks to; it dials the relay Chrome spawned, on the port
 * that relay published in `bridge.json`, and keeps dialling while there is none (004/R-111). 003
 * had it the other way round - this process listened and wrote the record - which is why two agent
 * sessions could not run at once. The token comes from the relay's record and travels in `hello`:
 * it proves this process could read a file only this user can read, which is all a local link can
 * prove. It is not the pairing - the pairing is the owner's Accept in the side panel.
 *
 * Nothing page-derived is written to stderr. `stdout` belongs to the MCP transport alone; a stray
 * `console.log` here corrupts the JSON-RPC stream, which is why every diagnostic goes to stderr
 * through `log`.
 */

/**
 * The host's name, its version and the tools it offers live in `tool-offering.ts`: this file is an
 * entry point, so anything a test needs to read has to sit where importing it does not start a
 * server on stdio.
 */

/**
 * How long a tool call waits for the owner to answer a first-time pairing prompt.
 *
 * Well inside the client's own bounds, so the agent is told `denied`/`timed-out` in the contract's
 * own words rather than losing the request to a transport timeout it cannot interpret. This file
 * used to say the client's bound was 60 s; that is the MCP SDK's default, not Claude Code's.
 * Measured 2026-09-21 (011 research.md R-161): Claude Code's `MCP_TOOL_TIMEOUT` defaults to about
 * 28 hours of wall clock and its stdio idle bound is 30 minutes, so the two-minute closed-panel
 * wait of FR-148 is held on the call rather than answered early. The progress notifications below
 * are kept for a different reason than they were introduced for: they are the carrier of the
 * message that tells the person where to click (FR-146), and they keep the idle bound alive as a
 * side effect. Other clients are not documented here; the assumption that they tolerate two
 * minutes is recorded in the spec and checked by first use, not by us.
 */
export const PAIRING_TIMEOUT_MS = 45_000;

/**
 * The shortest bound FR-059 allows, held as a statement rather than as a clamp (004/T100).
 *
 * The spec promises the owner at least thirty seconds to answer, so this is what the shipped bound
 * above is measured against. It is deliberately not applied to the environment override: that
 * override exists so a test need not wait three quarters of a minute for a prompt nobody will
 * answer, and clamping it would make every such test that long. `pairing-timing.test.ts` fails if
 * the product's own bound is ever shortened past this.
 */
export const PAIRING_TIMEOUT_FLOOR_MS = 30_000;

/**
 * How often a call waiting on the owner's answer tells its client it is still waiting (R-112).
 *
 * MCP's progress notification is the standard way for a server to say "still working", and since
 * 011 it is also the only channel that reaches the person at the terminal while a card waits in a
 * side panel they have not opened. Without them the owner's reading time is spent inside a call
 * that says nothing at all (the owner's E2).
 */
export const PAIRING_PROGRESS_MS = 5_000;

/**
 * What a waiting call says when the owner can see the question (011 FR-151).
 *
 * Two fixed sentences, because a notification must carry nothing page-derived and nothing about
 * what the agent asked for: the card itself says which site and which action, and it is in front
 * of the owner. When it is *not* in front of them - no side panel is connected - the message is one
 * of the contract's `ATTENTION_SENTENCES` instead, which is the sentence that says where to click.
 */
export const PAIRING_PROGRESS_MESSAGE = "waiting for the owner to answer the pairing prompt";

export const PROMPT_PROGRESS_MESSAGE = "waiting for the owner to answer a question in the side panel";

/** How the progress cadence is shortened for a test, for the reason the bounds below are. */
export const PAIRING_PROGRESS_ENV = "HALLPASS_AGENT_PAIRING_PROGRESS_MS";

function pairingProgressMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env[PAIRING_PROGRESS_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : PAIRING_PROGRESS_MS;
}

/**
 * How the bound is overridden for a test that cannot wait 45 s for a prompt nobody answers.
 *
 * It is read from the environment rather than passed as an argument because the process an agent
 * spawns takes no arguments: a test drives the same entry point Claude Code does, so the only place
 * it can say "answer faster" is the environment it spawns the server in.
 */
export const PAIRING_TIMEOUT_ENV = "HALLPASS_AGENT_PAIRING_TIMEOUT_MS";

function pairingTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env[PAIRING_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : PAIRING_TIMEOUT_MS;
}

/**
 * The furthest a worker's tick may push the end of a pairing exchange (011 review L4).
 *
 * The router caps what a tick may add to a call for the reason this caps what it may add to an
 * exchange: every wait has to end, whatever the far side keeps saying. It is the router's own
 * number because it is the same promise about the same ticks - two minutes of closed-panel wait
 * plus a round trip - and a call parked on this exchange is held by that cap anyway.
 */
export function cappedPairingBoundMs(requestedMs: number): number {
  return Math.min(requestedMs, KEEP_ALIVE_CAP_MS);
}

/**
 * How the dial cadence is shortened for a test (004/R-111).
 *
 * The product's own is 5 s, which is right for an agent waiting on a browser that may not be
 * running yet and far too long for a test that starts its stand-in relay a moment after the server.
 * Read from the environment for the same reason the pairing bound is: the process an agent spawns
 * takes no arguments.
 */
export const DIAL_RETRY_ENV = "HALLPASS_AGENT_DIAL_RETRY_MS";

function dialRetryMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env[DIAL_RETRY_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DIAL_RETRY_MS;
}

/**
 * How long a call waits for its own session's link to attach before it gives up (004/T094b).
 *
 * The FR-057 recovery bound: a record on disk means a relay published a port, so a link *is*
 * coming - the dial loop is between attempts, or the browser is still starting - and FR-055 says a
 * session's first call succeeds whether or not anybody else is live. Failing the instant the link
 * is not up yet made that promise depend on the agent being slow enough to lose the race.
 */
export const ATTACH_TIMEOUT_MS = 10_000;

/**
 * How the attach bound is shortened for a test that must not wait ten seconds for a link nothing
 * is going to acknowledge. Read from the environment for the same reason the two bounds above are:
 * the process an agent spawns takes no arguments.
 */
export const ATTACH_TIMEOUT_ENV = "HALLPASS_AGENT_ATTACH_TIMEOUT_MS";

function attachTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env[ATTACH_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : ATTACH_TIMEOUT_MS;
}

/**
 * How the screenshot cache's two bounds are shortened for a test or a gate run (013/T341).
 *
 * The module's own constants are the product's - five minutes and eight mebibytes - and they stand
 * whenever these are unset. They are read here, at the one place that builds the cache, rather than
 * inside it: the cache is a pure module with an injected clock, and a module that read the
 * environment would be a second source of truth about the same two numbers.
 */
export const SCREENSHOT_RETENTION_ENV = "HALLPASS_SCREENSHOT_RETENTION_MS";
export const SCREENSHOT_BUDGET_ENV = "HALLPASS_SCREENSHOT_BUDGET_CHARS";

/**
 * How long a `file_upload` waits for the owner's answer about a directory (014 FR-193).
 *
 * The worker's own closed-panel bound is two minutes (`CLOSED_PANEL_TIMEOUT_MS`), and the question
 * is raised there, so this is that bound plus the margin a frame takes to travel: it exists to end
 * a call whose worker has stopped answering at all, not to end the *person's* thinking time. Under
 * it and the call answers twice; far over it and an agent is held by a browser that is gone.
 */
export const UPLOAD_CONSENT_BOUND_MS = 125_000;

/**
 * The gate's lever on the bound above (014, documented in the spec file header).
 *
 * A journey that proves "nobody answered" cannot wait two minutes for it, and the bound is the
 * product's own promise everywhere else. Same rule as every other override here: anything that is
 * not a positive finite number leaves the promise standing.
 */
export const UPLOAD_CONSENT_BOUND_ENV = "HALLPASS_UPLOAD_CONSENT_BOUND_MS";

/**
 * The override, or nothing at all. Exported so the fall-back is a tested rule (S2c review F3).
 *
 * Anything that is not a positive finite number - a word, a zero, a negative, an empty variable -
 * is `undefined` rather than itself, because each of those would otherwise reach the cache as a
 * bound: `Number("abc")` is `NaN`, and a retention of `NaN` expires every picture on the next
 * sweep while a retention of `0` keeps none at all. A shortened bound is a test's lever, and a
 * mistyped one has to leave the product's own promise standing.
 */
/** The longest label the `session-label` frame carries (016 contracts/session-label.md). */
export const SESSION_LABEL_MAX_CHARS = 64;

/**
 * The name a session's card is titled with, read from the folder it works in (016 FR-226, R-203).
 *
 * Only the last path segment - split on both separators, trimmed, at most 64 characters - because
 * the panel needs a project name and nothing about where it lives. No label for an empty segment, a
 * drive or filesystem root, or the home directory itself: a client started from any of those says
 * nothing about a project. The result is remote-bound text and is never passed to `log()`.
 */
export function sessionLabelFromPath(path: string, home: string = homedir()): string | undefined {
  const trimmed = path.trim();
  if (trimmed.length === 0 || isRootDirectory(trimmed)) {
    return undefined;
  }
  const normalise = (value: string): string => {
    const resolved = resolvePath(value).replace(/[\\/]+$/u, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  if (home.trim().length > 0 && normalise(trimmed) === normalise(home)) {
    return undefined;
  }
  const segment = trimmed
    .split(/[\\/]/u)
    .filter((part) => part.trim().length > 0)
    .at(-1)
    ?.trim();
  if (segment === undefined || /^[A-Za-z]:$/u.test(segment)) {
    return undefined;
  }
  // Cut by code point, so a cap that falls inside a surrogate pair drops the whole character.
  let label = "";
  for (const character of segment) {
    if (label.length + character.length > SESSION_LABEL_MAX_CHARS) {
      break;
    }
    label += character;
  }
  label = label.trim();
  return label.length === 0 ? undefined : label;
}

/**
 * The first `file://` root a client advertised that names a local path (016 R-203); `undefined`
 * when none does. A root whose URL is not a path this machine can name is skipped, not the end of
 * the search (T444 F4): the next root may well name the project.
 */
export function firstFileRoot(roots: ReadonlyArray<{ uri: string }>): string | undefined {
  for (const root of roots) {
    if (!root.uri.toLowerCase().startsWith("file:")) {
      continue;
    }
    try {
      return fileURLToPath(root.uri);
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * How long the host waits for a client's `roots/list` answer before labelling the session from its
 * working directory (016 R-203, T444). A client that advertises `roots` and never answers would
 * otherwise hold the label for the SDK's own 60 s; five is ample for a local client that answers.
 */
export const ROOTS_TIMEOUT_MS = 5_000;

/**
 * How the roots bound is shortened for a test that must not wait five seconds for an answer nobody
 * sends. Read from the environment for the same reason the bounds above are: the process an agent
 * spawns takes no arguments.
 */
export const ROOTS_TIMEOUT_ENV = "HALLPASS_AGENT_ROOTS_TIMEOUT_MS";

function rootsTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env[ROOTS_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : ROOTS_TIMEOUT_MS;
}

export function positiveEnv(name: string, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = Number(env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/** What the owner is told the connection came through; the panel shows it beside the agent's name. */
const AGENT_ORIGIN = "stdio:local";

/**
 * The six endings of a directory question (014/R-187 §1); the host maps each to an answer. And
 * `held` (034 FR-515): the session is held, so the worker asked nobody.
 */
type UploadConsentDecision = "once" | "always" | "deny" | "timed-out" | "interrupted" | "busy" | "held";

/**
 * How a directory question ended here, with what the worker said about it (S3 review F1).
 *
 * `hint` is the worker's own sentence for a card nobody could see, carried through to the answer
 * the agent reads: the two endings that are not the owner deciding are exactly the two where the
 * person at the terminal is the only one who can unstick the call. The two local endings -
 * no worker that could ask, and a link that went away - are words of this process alone.
 */
type UploadConsentAnswer = {
  decision: UploadConsentDecision | "unavailable" | "link-lost";
  hint?: string;
};

/**
 * What the one upload check made of a call (015 FR-211): the arguments that may cross the link, or
 * the answer that refuses it. `hint` is an `always` the host would not write down (014 FR-186).
 */
type PreparedUpload =
  | { ok: true; args: Record<string, unknown>; hint?: string }
  | { ok: false; response: AgentNativeResponse };

/**
 * What a batch whose upload step was refused adds for the agent (015 FR-210, FR-212).
 *
 * `laterCall` rides on an `unknown-image-id` refusal because the one id an agent can hold that this
 * host never issued, inside a batch, is the one it expects from a screenshot step *earlier in the
 * same batch* - which has not run when the steps are checked. `split` is the only next move for a
 * batch whose uploads, each within bounds, together outgrow the one frame the batch travels in.
 */
const BATCH_UPLOAD_HINTS = {
  laterCall: "A screenshot taken inside this batch can be uploaded in a later call.",
  split: "Split the uploads across calls.",
} as const;

/**
 * The shape a standalone `file_upload` is held to before the host ever sees it (015 S3 review F2).
 *
 * MCP validates a standalone call against the tool's own `inputShape` - the descriptor's, the very
 * map it was registered with - as a plain object, so a missing `ref` is refused and a stray key is
 * dropped. A batch step's arguments are an opaque record to that validation, so `prepareUpload`
 * applies the same map the same way: taken from the descriptor rather than written again, because a
 * second copy is what would let a step and a call be held to two shapes.
 */
const fileUploadInputSchema = z.object(
  (() => {
    const descriptor = AGENT_TOOL_DESCRIPTORS.find((candidate) => candidate.name === "file_upload");
    if (!descriptor) {
      throw new Error("the contract describes no file_upload tool");
    }
    return descriptor.inputShape;
  })(),
);

/** The two tools `prepareUpload` checks, as batch steps (015 FR-210). */
function isUploadStep(step: unknown): step is { tool: "file_upload" | "upload_image"; args: Record<string, unknown> } {
  const tool = typeof step === "object" && step !== null ? (step as { tool?: unknown }).tool : undefined;
  return tool === "file_upload" || tool === "upload_image";
}

/** The content a rewritten upload carries, in the unit the frame bound is written in. */
function uploadedChars(args: Record<string, unknown>): number {
  const files = Array.isArray(args.files) ? args.files : args.file === undefined ? [] : [args.file];
  return files.reduce<number>((sum, file) => {
    const bytes = (file as { bytesBase64?: unknown }).bytesBase64;
    return sum + (typeof bytes === "string" ? bytes.length : 0);
  }, 0);
}

/** The capability a worker advertises when it can raise the directory card (014/R-187 §1). */
const UPLOAD_CONSENT_FEATURE = "upload-consent";

/**
 * The capability a worker advertises when it takes `pair-withdraw` and a `pair-request` that names
 * its exchange (015 FR-219).
 *
 * A 0.7.0 worker parses `pair-request` strictly, so a `requestId` it has never heard of makes it
 * drop the whole request: no card, and the agent times out. That is the upgrade window - host
 * reinstalled, extension not reloaded yet - so the id is sent only to a worker that said so.
 */
const PAIR_WITHDRAW_FEATURE = "pair-withdraw";

/**
 * Which of the files on a card have a directory worth remembering (014 FR-194, S3 review F7).
 *
 * "These directories from now on" adds each file's own parent, and for a file sitting at `D:\` or
 * on a share root that parent is the whole drive or the whole share: one press, and everything on
 * it is uploadable without another question for as long as the row stands. That is not a directory
 * the owner can review on their panel in any useful sense, so it is not written - the files there
 * are uploaded the way "this time" uploads them, by path, for this call alone.
 *
 * Exported because it is the whole of the rule and this file is an entry point: a test that had to
 * prove it end-to-end would need a file at a real drive root, which Windows refuses to a process
 * that is not elevated.
 */
export function splitRememberableDirectories(files: readonly UploadCandidate[]): {
  remember: UploadCandidate[];
  onceOnly: UploadCandidate[];
} {
  const remember: UploadCandidate[] = [];
  const onceOnly: UploadCandidate[] = [];
  for (const file of files) {
    (isRootDirectory(file.directory) ? onceOnly : remember).push(file);
  }
  return { remember, onceOnly };
}

/**
 * What the agent is told when the owner's "from now on" could not be written (S3 review F2).
 *
 * The store's own refusal, verbatim beside the code: it names the directory the owner answered
 * about and what stopped it, and nowhere else in the product is that stated. The paths are the
 * owner's own and the agent named them in this very call, so nothing is disclosed that the reader
 * did not already have. Bounded at what `hint` carries, because a handful of long paths can outrun
 * it and a truncated sentence is a better answer than a frame that will not parse.
 */
function uploadNotRecordedHint(refused: readonly { candidate: string; reason: string }[]): string {
  const detail = refused.map(({ candidate, reason }) => `${candidate} (${reason})`).join("; ");
  return `The owner allowed it, but the host could not record: ${detail}. Nothing was uploaded and the allowed directories are unchanged.`.slice(
    0,
    400,
  );
}

/**
 * The contract's bound on an identity field (`agentControlFrameSchema`). Both the agent id and the
 * display name are clamped to it *before* a frame is built: a name longer than this is a frame the
 * worker would refuse whole, so the owner would never be asked to pair at all.
 */
const IDENTITY_MAX_CHARS = 128;

function clampIdentity(value: string, field: string): string {
  if (value.length <= IDENTITY_MAX_CHARS) {
    return value;
  }
  log("agent.pair.name-clamped", field);
  return value.slice(0, IDENTITY_MAX_CHARS);
}

/**
 * How the pairing exchange for this session ended.
 *
 * A link that went away is deliberately not folded into `denied`: the owner deciding no and the
 * link dropping while they were still deciding are different facts, and an agent told "denied" for
 * a relay that simply died would stop asking (FR-032 is about the owner's decision, not the
 * link's). Since 004/T099a a drop is not an ending at all - the link comes back on its own
 * (FR-057), the exchange is re-requested on the next attach and the waiting call settles on the
 * owner's real answer - so the only outcome a drop can still reach is `timed-out`: the bound passed
 * and nobody answered, which is the fact, and still not a decision the owner never made.
 *
 * 003 FR-032a splits the owner's no in two. `declined` answers the one exchange it settles and is
 * never stored as `pairing` - the next call asks again. `unpaired` is FR-032's sticky refusal, and
 * also what an unmarked refusal from an older extension is taken as. `denied` is left for the one
 * refusal that is neither: a call that found no exchange at all to wait on.
 */
type PairingOutcome = "paired" | "declined" | "unpaired" | "denied" | "timed-out" | "not-admitted";

function log(code: string, detail?: string): void {
  process.stderr.write(detail === undefined ? `${code}\n` : `${code} ${detail}\n`);
}

/**
 * 019 R-321, R-322, T552: the server the conversation broker starts for one side-panel
 * conversation, as its environment says. The broker sets all three; anything else is an ordinary
 * server and none of them is set.
 */
const PANEL_TOKEN_ENV = "HALLPASS_PANEL_TOKEN";
const PANEL_BROWSER_ENV = "HALLPASS_PANEL_BROWSER";
const PANEL_CONVERSATION_ENV = "HALLPASS_PANEL_CONVERSATION";
/**
 * 019 R-322, T566: optional, set by the broker only when the panel's entry could not take the name
 * `hallpass` (the owner's own Codex `hallpass` cannot be merged over) - the name it took instead.
 */
const PANEL_SERVER_NAME_ENV = "HALLPASS_PANEL_SERVER_NAME";

/** The contract's one line for a panel conversation's server (contracts/conversation-frames.md). */
const PANEL_INSTRUCTIONS =
  "You were started from the Hallpass side panel; the user's current tab is in your tab group.";

/**
 * 019 R-322, FR-305: the panel server's instructions; under another name than `hallpass`, a second
 * line tells the agent which of the two browser tool sets is its own.
 */
function panelInstructions(serverName: string | undefined): string {
  if (serverName === undefined || serverName === "hallpass") return PANEL_INSTRUCTIONS;
  return `${PANEL_INSTRUCTIONS}\nUse only the browser tools of the "${serverName}" server. A server named "hallpass" from your own settings is a separate connection to this browser: do not use it.`;
}

/** 019 R-321: what a panel server's agent is told when the worker does not admit it. */
const PANEL_NOT_ADMITTED_HINT =
  "The owner has not allowed the side-panel agent to use this browser, or has withdrawn that permission. Ask the user to turn on \"Side-panel agent may use this browser\" in the Hallpass side panel, then try again; do not try another browser.";

/** 019 R-321: a panel server's browser is the one the broker named; it cannot be changed or asked about. */
const PANEL_BROWSER_FIXED_HINT =
  "This conversation was started from the Hallpass side panel and uses that browser only.";

/**
 * 046 R-609: the reason a side-panel session's `file_upload` is refused for naming a path or a file
 * that is not one of the conversation's attachments; the contract's sentence rides as the hint.
 */
const PANEL_UPLOAD_REFUSED_REASON = "upload-not-attachment";
/**
 * 046 review N1: the reason a side-panel session's `file_upload` is refused for naming more bytes than
 * one call carries; the hint says the total and the bound. An outside session keeps its own answer.
 */
const PANEL_UPLOAD_TOO_LARGE_REASON = "upload-too-large";

type PanelIdentity = { token: string; browserId: string; conversationId: string; serverName?: string };

/**
 * 019 R-321, T552: the panel identity, read once at start.
 *
 * All three or none. Half a panel environment is refused - the server exits - rather than run as an
 * ordinary server, which would greet as the owner's own agent with the owner's pairing and so give a
 * panel conversation exactly the identity R-321 keeps it out of. The token is taken out of this
 * process's environment once read, and appears in no log line: what is logged names the variables,
 * never a value.
 */
function readPanelIdentity(): PanelIdentity | undefined {
  const token = process.env[PANEL_TOKEN_ENV];
  const browserId = process.env[PANEL_BROWSER_ENV];
  const conversationId = process.env[PANEL_CONVERSATION_ENV];
  delete process.env[PANEL_TOKEN_ENV];
  if (token === undefined && browserId === undefined && conversationId === undefined) return undefined;
  const wrong = [
    ...(token === undefined || token.length < 32 || token.length > 128 ? [PANEL_TOKEN_ENV] : []),
    ...(browserId === undefined || !agentBrowserIdSchema.safeParse(browserId).success ? [PANEL_BROWSER_ENV] : []),
    ...(conversationId === undefined || !conversationIdSchema.safeParse(conversationId).success ? [PANEL_CONVERSATION_ENV] : []),
  ];
  if (wrong.length > 0 || token === undefined || browserId === undefined || conversationId === undefined) {
    log("agent.panel.env-refused", wrong.join(","));
    throw new Error("agent.panel.env-refused");
  }
  log("agent.panel.mode");
  // A name outside the MCP name characters is not one the broker set: it is ignored, not echoed.
  const serverName = process.env[PANEL_SERVER_NAME_ENV];
  return {
    token,
    browserId,
    conversationId,
    ...(serverName !== undefined && /^[A-Za-z0-9_-]{1,64}$/u.test(serverName) ? { serverName } : {}),
  };
}

/**
 * The stable id for this machine's agent installation, created once and never rewritten: a new id
 * every session would ask the owner to pair again every session (SC-020).
 */
async function readOrCreateAgentId(): Promise<string> {
  const path = agentIdFilePath();
  try {
    const existing = (await readFile(path, "utf8")).trim();
    if (existing.length > 0) {
      return existing;
    }
  } catch {
    // No id yet; fall through and mint one.
  }
  const created = randomBytes(16).toString("hex");
  // Owner-only (security review 2026-11-05 S2): to the worker this id *is* the owner's pairing.
  await ensurePrivateDirectory(hostDataDirectory());
  await writeFile(path, `${created}\n`, { encoding: "utf8", mode: HOST_FILE_MODE });
  return created;
}

export type AgentMcpServer = {
  /** Ends the session: the worker is told, the link is dropped and stdio is closed. */
  close: () => Promise<void>;
};

export async function startAgentMcpServer(): Promise<AgentMcpServer> {
  /**
   * 019 R-321: a panel conversation's server greets as `panel:<conversationId>` and never under the
   * shared per-user id - it neither reads nor creates that id, so it can never present the owner's
   * own pairing, nor leave one behind for the owner's agent to inherit.
   */
  const panel = readPanelIdentity();
  const agentId = panel === undefined ? clampIdentity(await readOrCreateAgentId(), "agentId") : `panel:${panel.conversationId}`;
  const pairingBoundMs = pairingTimeoutMs();
  const pairingProgressEveryMs = pairingProgressMs();
  const attachBoundMs = attachTimeoutMs();
  /**
   * The agent session's id, minted once for the life of this process (003 D-M3-3).
   *
   * A session is one *agent* session, not one relay connection: Chrome's relay comes and goes -
   * every worker restart is a new one - while the agent keeps talking to this same server. Minting
   * it here is what lets a reconnect reconcile the tab group the session already owns instead of
   * stranding it behind an id nothing will ask for again.
   */
  const sessionId = randomBytes(16).toString("hex");

  /**
   * The screenshots this session may still put into a page (013 US3, R-177).
   *
   * One cache per session object, which here means one per process - and that is the whole of
   * FR-175's isolation: another agent's pictures are in another process's memory, and the panel has
   * no way to ask this one for anything. It survives a worker recycling for the same reason, and
   * dies with the session without anybody having to remember to end it.
   */
  const retentionOverrideMs = positiveEnv(SCREENSHOT_RETENTION_ENV);
  const budgetOverrideChars = positiveEnv(SCREENSHOT_BUDGET_ENV);
  const screenshots = createScreenshotCache({
    ...(retentionOverrideMs === undefined ? {} : { retentionMs: retentionOverrideMs }),
    ...(budgetOverrideChars === undefined ? {} : { budgetChars: budgetOverrideChars }),
  });

  /**
   * One browser's link and everything this session knows only about that browser (018 R-272,
   * FR-275, D-018-14).
   *
   * Until 018 these were singletons of the session, because a session had one browser. Each of them
   * is a statement about *one* browser - its owner's pairing answer, what its worker can be asked,
   * which run of it the pictures were taken under, which calls are on its socket - so carried over
   * to another browser a pairing given in Chrome would admit calls in Edge, which is exactly what
   * FR-275 forbids. A browser the session moves to therefore starts from nothing and asks for
   * pairing again. One object lives for as long as the session uses that browser, across its worker
   * recycling; it is closed when the session has moved off it and its calls are answered.
   */
  type BrowserLink = {
    readonly browser: AgentBrowserSummary;
    /** The dial loop towards this browser's relay; its target is this browser's entry alone (R-278). */
    dial: RelayDial | undefined;
    /** Whether this browser's relay has acknowledged the greeting on the current socket. */
    attached: boolean;
    /** Calls that arrived before this link was up, waiting to be told it is (T094b). */
    readonly attachWaiters: Set<() => void>;
    /**
     * This link's calls alone (R-272): a drop, the worker's `stop` and the backstop's `stop` reach the
     * calls this socket carried and no other, so a call is always ended on the browser it ran in.
     */
    readonly router: CallRouter;
    /** The directory questions this link is holding, by the call each belongs to (014 FR-193). */
    readonly uploadConsents: Map<string, (answer: UploadConsentAnswer) => void>;
    /**
     * The browser run the cache was filled under, and whether the link has dropped since it was last
     * confirmed (013/R-184, FR-168).
     *
     * The worker mints one id per browser start and keeps it in `chrome.storage.session`, so it
     * survives a worker recycling and dies with the browser; it arrives on every pairing answer.
     * These two fields are what turn that id into the retention rule: a run that came back the
     * same means only the port went away and the pictures stay, a run that changed means the browser
     * restarted and they go, and a worker that names no run at all leaves S1's answer standing - the
     * pictures go with the link - because nothing else can tell those two apart.
     */
    browserRun: string | undefined;
    linkDroppedSincePairing: boolean;
    /**
     * What the worker on the other end says it can be asked (014/R-187 §1).
     *
     * Read from every pairing answer, which the first call on every established link asks for and
     * waits on (004 FR-059a), so a browser that was upgraded - or downgraded - between two calls is
     * taken at its latest word before the call that could ask it anything. A
     * worker that advertises nothing is a 0.5.0 extension, and the host must not send it a frame it
     * would drop as unknown: the call would then hang on this side's bound for a question nobody was
     * ever asked.
     */
    workerFeatures: Set<string>;
    pairRequested: boolean;
    pairing: Promise<PairingOutcome> | undefined;
    settlePairing: ((outcome: PairingOutcome) => void) | undefined;
    /**
     * Whether the current exchange is still waiting for the worker's answer (004/T099a).
     *
     * A drop keeps a *pending* exchange - its promise, its bound and whoever is awaiting it - and
     * discards a settled one, so the next attach asks again instead of handing back an answer that
     * was given to a link that no longer exists.
     */
    pairingPending: boolean;
    /**
     * The bound the open pairing exchange is running on, and how to lengthen it (011 FR-148).
     *
     * The worker is the only party that knows whether a side panel is open, so it is the only one
     * that can say the owner needs two minutes rather than forty-five seconds. It says so in its
     * `prompt-waiting` ticks and this adopts the larger of the two - never the smaller, because a
     * bound the owner is already inside must not shrink under them (spec edge case).
     */
    pairingBoundNowMs: number;
    extendPairingBound: ((boundMs: number) => void) | undefined;
    /**
     * Whether the last tick for this session's pairing said no panel was connected (011 FR-146).
     *
     * It is what turns the eventual `timed-out` into an answer the agent can act on: "nobody
     * answered" plus the sentence that says the card was in a panel nobody had opened. Cleared with
     * every fresh exchange, so a later request that the owner *could* see is not hinted at.
     */
    pairingPanelClosed: boolean;
    /**
     * The id of the open pairing exchange, and the ids of the ones this session withdrew (015 FR-216,
     * FR-218, contracts/pairing-withdraw.md).
     *
     * Minted once per exchange - a re-send after a drop (T099a) is the same exchange and keeps it - so
     * the worker can echo it and this process can tell an answer to the card in front of the owner
     * from an answer to one it already stopped waiting on. Without it the owner's late "no" to a
     * withdrawn card settled the next call's fresh request, which they had not seen. The withdrawn
     * set is bounded because it only has to outlive the round trip of a card being taken down.
     */
    pairingRequestId: string | undefined;
    readonly withdrawnPairingRequests: Set<string>;
    /** The calls parked on this link's pairing exchange that asked to hear its ticks (011). */
    readonly pairingProgress: Set<ProgressTarget>;
    /** Calls committed to this link and not yet answered: a retiring link closes when none is left. */
    activeCalls: number;
    /**
     * The session has moved to another browser (018 R-272): no new call comes here, and the link is
     * closed once the calls it is carrying are answered - so they finish where they began (FR-276).
     */
    retiring: boolean;
    closed: boolean;
  };

  /**
   * The owner's upload directories, written when they answer "from now on" (014 FR-194).
   *
   * This is the only route by which this list grows, and this is the only place in the server that
   * touches the store - the relay does the listing and the revoking, because it is the process the
   * panel can reach. No MCP request handler reaches either (FR-195, asserted by T381): the call
   * that gets here is holding a file the *host* resolved, and it gets here only behind an answer
   * the owner gave in their own browser.
   */
  const uploadRoots = createUploadConfigStore();
  const uploadConsentBoundMs = positiveEnv(UPLOAD_CONSENT_BOUND_ENV) ?? UPLOAD_CONSENT_BOUND_MS;

  function settleUploadConsents(link: BrowserLink, decision: UploadConsentAnswer["decision"]): void {
    for (const settle of [...link.uploadConsents.values()]) {
      settle({ decision });
    }
  }

  /**
   * This session's links, by browser (018 R-272). At most one is not retiring, and it is the browser
   * the session resolved to; the others are draining calls they already carry.
   */
  const links = new Map<string, BrowserLink>();
  /**
   * Which browser's link carried each answer (018 T507 M1), read where a screenshot answer is
   * turned into a retained picture - after the call has left the routing that knew the link.
   */
  const answeredBy = new WeakMap<AgentNativeResponse, string>();
  /** Set once the session is ending; nothing opens or re-resolves a link after it. */
  let closing: Promise<void> | undefined;
  let displayName = "Unknown agent";
  let initialized = false;
  /**
   * This session's project name, once known (016 FR-226, R-203) - from the client's roots or the
   * working directory, derived at `initialized`. Never logged.
   */
  let sessionLabel: string | undefined;

  /**
   * Tells the worker the label on the current link (016 R-204): once per `hello-ack`, and once more
   * if the label became known only after the link was already up (the roots answer is async).
   */
  function sendSessionLabel(link: BrowserLink): void {
    if (sessionLabel === undefined || !link.attached || link.closed) {
      return;
    }
    link.dial?.send({ type: "session-label", sessionId, label: sessionLabel });
  }

  /**
   * Reads the label (016 R-203): the first `file://` root when the client advertises `roots`,
   * otherwise - or when that answer fails, names no folder, or does not come within
   * `ROOTS_TIMEOUT_MS` (T444) - the working directory.
   */
  function deriveSessionLabel(): void {
    const fromCwd = (): string | undefined => sessionLabelFromPath(process.cwd());
    if (server.server.getClientCapabilities()?.roots === undefined) {
      sessionLabel = fromCwd();
      return;
    }
    void server.server
      .listRoots(undefined, { timeout: rootsTimeoutMs() })
      .then(
        (answer) => {
          const root = firstFileRoot(answer.roots);
          return root === undefined ? fromCwd() : sessionLabelFromPath(root);
        },
        () => {
          log("agent.session.roots-unavailable");
          return fromCwd();
        },
      )
      .then((label) => {
        sessionLabel = label;
        for (const link of links.values()) sendSessionLabel(link);
      });
  }
  const WITHDRAWN_PAIRING_REQUESTS_KEPT = 32;

  /**
   * Tells the worker this session stopped waiting on an exchange (015 FR-216).
   *
   * Sent when the bound passes and when the session closes with one open; the worker takes the
   * session off the card and drops the card when nobody is left on it. Optional on the link
   * (FR-219): a worker that does not know the frame drops it and its own mirrored bound ends the
   * card, as in 0.7.0 - so a link that is down is no reason to hold anything here either.
   *
   * An exchange raised for a worker that never advertised `pair-withdraw` has no id (FR-219): it is
   * still withdrawn, naming none, and nothing is remembered for a late answer to be matched against -
   * that answer is handled as 0.7.0 handled it.
   */
  function withdrawPairing(link: BrowserLink, requestId: string | undefined): void {
    if (requestId !== undefined) {
      link.withdrawnPairingRequests.add(requestId);
      if (link.withdrawnPairingRequests.size > WITHDRAWN_PAIRING_REQUESTS_KEPT) {
        const [oldest] = link.withdrawnPairingRequests;
        link.withdrawnPairingRequests.delete(oldest!);
      }
    }
    const sent = link.dial?.send({
      type: "pair-withdraw",
      agentId,
      sessionId,
      ...(requestId === undefined ? {} : { requestId }),
    });
    // Said as it happened: a withdrawal the link could not carry told no card anything.
    log(sent ? "agent.pair.withdraw-sent" : "agent.pair.withdraw-unsent");
  }

  /** The router of one link: its frames go out on that link's socket and nowhere else (R-272). */
  function routerFor(link: () => BrowserLink): CallRouter {
    return new CallRouter({
      send: (frame) => {
        // `send` is false when the link went away between the check in `callTool` and here; the
        // router turns the throw into this call's own `bridge-lost`.
        if (!link().dial?.send(frame)) {
          throw new Error("bridge-lost");
        }
      },
      onTimeout: (callId) => {
        // 003 D-M3-1: the agent has its answer, so anything the worker is still holding for this call
        // is a question nobody is waiting on. A `stop` naming the call is how it is told - on the
        // link that carried the call, which is the only worker holding anything for it (018 R-272).
        log("agent.call.timed-out", callId);
        link().dial?.send({ type: "stop", sessionId, callId });
      },
    });
  }

  function resetPairing(link: BrowserLink): void {
    // A dropped link means the worker's answer can no longer arrive, so the next call on the new
    // link starts the pairing exchange again (004 FR-059a: the re-link itself asks nothing). The
    // *owner's* decision is durable in the extension, not here: a re-request for an already-paired
    // agent is answered immediately and never prompts.
    //
    // 004/T099a: an exchange the owner has not answered yet is *not* settled here. FR-057 brings
    // the link back without the owner doing anything, so the drop is an interruption, not an end -
    // the pending promise and its bound are kept, the next attach re-sends the waiting call's
    // request, and that call settles on the answer the owner is still about to give. Only the bound
    // passing with no attach ends it, as `timed-out`.
    link.pairRequested = false;
    if (!link.pairingPending) {
      link.pairing = undefined;
      link.settlePairing = undefined;
    }
  }

  /**
   * What the worker's pairing answer says about the retention (013/R-184, FR-168, gate finding F4).
   *
   * FR-168 asks for two things at once: the retention survives a worker recycling, and it ends when
   * the browser exits. S1 read both off the link dropping, which cannot be right - a recycled
   * service worker takes the native host down with it, so the two events look identical from here.
   * The browser run is the fact that separates them, and it arrives on the pairing answer - which,
   * since 004 FR-059a, the first call on each (re)established link asks for and waits on before it
   * can read the cache, because a drop discards the answer given on the old link.
   *
   * The rule, in the order the branches read: a worker that names no run leaves S1's answer
   * standing (a drop clears), because a mixed install must not silently start keeping pictures
   * across a browser restart; a first run recorded while the link has dropped is a run this process
   * cannot vouch for, so it clears once and records it; a run that came back unchanged keeps
   * everything, which is the recycling case; a run that changed clears, which is the browser having
   * exited. Nothing here clears merely because the port went away.
   */
  function noteBrowserRun(link: BrowserLink, reported: string | undefined): void {
    const dropped = link.linkDroppedSincePairing;
    link.linkDroppedSincePairing = false;
    if (reported === undefined) {
      if (!dropped) return;
      screenshots.clear();
      log("agent.screenshots.cleared", "link-dropped-no-run");
      return;
    }
    if (link.browserRun === undefined) {
      link.browserRun = reported;
      // The session's *first* answer arrives before any picture could have been taken - a
      // screenshot needs a paired session - so there is nothing to clear unless a drop came first.
      if (!dropped) return;
      screenshots.clear();
      log("agent.screenshots.cleared", "browser-run-unknown");
      return;
    }
    if (link.browserRun === reported) return;
    link.browserRun = reported;
    screenshots.clear();
    log("agent.screenshots.cleared", "browser-run-changed");
  }

  /**
   * The worker forgot this session (006 FR-087): the owner pressed Stop on its card. This process
   * is still paired and still on the link, so the way on is a new session under the same id - the
   * relay keys one socket to one id - which the worker takes on a fresh greeting. The pairing
   * exchange starts over with it, answered at once for an agent the owner still has paired, and
   * the call that found out is retried once. `false` when no link is up to greet on, or the
   * relay did not acknowledge inside the attach bound.
   */
  async function reopenSession(link: BrowserLink): Promise<boolean> {
    link.attached = false;
    link.pairRequested = false;
    link.pairingPending = false;
    link.pairing = undefined;
    link.settlePairing = undefined;
    /**
     * 013/R-180, site 1 of 2 as R-184 left them - the session itself ended: the worker forgot it
     * and the way on is a new one (this is not a port that dropped). A
     * picture the *previous* session took is not this one's to upload, and `unknown-image-id` is
     * the honest answer for it.
     */
    screenshots.clear();
    log("agent.session.reopening", sessionId);
    if (!link.dial?.greet()) {
      return false;
    }
    return waitForAttach(link);
  }

  function requestPairing(link: BrowserLink): void {
    if (link.pairRequested || !link.attached || !initialized || link.closed) {
      return;
    }
    /**
     * An exchange that already has an answer is not asked again (004/T100).
     *
     * A withdrawn request leaves `pairRequested` false so the *next* call raises it - which is what
     * FR-059 asks for - and the owner may answer the withdrawn prompt a moment later. That late
     * answer is settled here, in `pairing`, and re-requesting would replace it with a fresh promise
     * nothing has answered, turning the owner's yes back into a wait.
     */
    if (link.pairing && !link.pairingPending) {
      return;
    }
    link.pairRequested = true;
    // A re-request after a drop (T099a) reuses the exchange that is still open, so the promise the
    // waiting call holds is the one the owner's answer settles. A fresh promise here would leave
    // that call awaiting something nothing will ever resolve.
    if (!link.pairingPending) {
      link.pairingPending = true;
      // A new exchange starts on the product's own bound and with no knowledge of the panel; the
      // worker's ticks are what change either.
      link.pairingBoundNowMs = pairingBoundMs;
      link.pairingPanelClosed = false;
      // 015 FR-219: only a worker that advertised `pair-withdraw` is sent an id; for any other the
      // request stays the 0.7.0 shape its strict parse accepts. Decided per exchange, from the
      // features of the last answer, so a re-send after a drop (T099a) keeps what was decided.
      const requestId = link.workerFeatures.has(PAIR_WITHDRAW_FEATURE) ? randomBytes(16).toString("hex") : undefined;
      link.pairingRequestId = requestId;
      link.pairing = new Promise<PairingOutcome>((resolve) => {
        let done = false;
        const requestedAt = Date.now();
        const finish = (outcome: PairingOutcome): void => {
          if (done) return;
          done = true;
          link.pairingPending = false;
          link.extendPairingBound = undefined;
          clearTimeout(timer);
          resolve(outcome);
        };
        const expire = (): void => {
          finish("timed-out");
          /**
           * FR-059: the request is withdrawn when the bound passes with no answer.
           *
           * Without this the settled `timed-out` was the answer for the rest of the session - every
           * later call read it and the owner was never asked again, so an owner who was away from
           * their machine for one call had to restart the agent. Clearing the exchange makes the
           * next call raise the prompt afresh; an answer to the *withdrawn* prompt still arrives as
           * a `pair-result` and settles the session, which is why `requestPairing` refuses to
           * replace one.
           */
          link.pairing = undefined;
          link.pairRequested = false;
          link.settlePairing = undefined;
          log("agent.pair.withdrawn");
          // 015 FR-216: and the worker is told, so the card the agent was just answered about leaves
          // the owner's panel instead of waiting out the worker's own mirror of this bound.
          withdrawPairing(link, requestId);
        };
        let timer = setTimeout(expire, link.pairingBoundNowMs);
        (timer as { unref?: () => void }).unref?.();
        /**
         * 011 FR-148: the owner needs longer when the card is in a panel they have not opened.
         *
         * The exchange keeps its own start, so a tick arriving twenty seconds in lengthens the
         * wait to the worker's bound *from the moment the card was raised* rather than from now -
         * otherwise every tick would push the ending further away and the exchange would never end.
         */
        link.extendPairingBound = (requestedMs: number): void => {
          // Never past the ceiling (review L4): a worker with a stuck card, or a frame from
          // anywhere else, must not be able to park every call on this exchange indefinitely.
          const boundMs = cappedPairingBoundMs(requestedMs);
          if (done || boundMs <= link.pairingBoundNowMs) {
            return;
          }
          link.pairingBoundNowMs = boundMs;
          clearTimeout(timer);
          timer = setTimeout(expire, Math.max(0, requestedAt + boundMs - Date.now()));
          (timer as { unref?: () => void }).unref?.();
          log("agent.pair.bound-extended", String(boundMs));
        };
        link.settlePairing = finish;
      });
    }
    log("agent.pair.requested", agentId);
    link.dial?.send({
      type: "pair-request",
      agentId,
      displayName: clampIdentity(displayName, "displayName"),
      origin: AGENT_ORIGIN,
      sessionId,
      // 015 FR-216: the exchange's own id, which the worker echoes on its answer.
      ...(link.pairingRequestId === undefined ? {} : { requestId: link.pairingRequestId }),
    });
  }

  /**
   * Who a progress notification can be sent to, for the two things a call can be waiting on.
   *
   * A notification needs the client's own token, and MCP forbids reporting progress without one -
   * so a client that asked for no progress is simply absent from both of these. The call map is
   * keyed by `callId` because a tick names the call it is about; the pairing set is a set because
   * several calls can be parked on one pairing exchange and each is entitled to hear about it.
   */
  const callProgress = new Map<string, ProgressTarget>();

  function reportProgress(target: ProgressTarget, update: { progress: number; total: number; message: string }): void {
    void target.extra
      .sendNotification({ method: "notifications/progress", params: { progressToken: target.token, ...update } })
      // A client that closed its side mid-wait is not this call's failure to report.
      .catch(() => log("agent.progress.failed"));
  }

  /**
   * One question is still waiting, and the person may not be able to see it (011 R-162).
   *
   * Two things happen with one frame, because they are two halves of the same promise. The router
   * is told so its backstop steps out of the owner's way, and the client is told so the person at
   * the terminal learns - in the agent's own reply - that something is waiting and, when no panel
   * is connected, where to click. Pairing is the case with no call of its own: the tick lengthens
   * the exchange's bound instead, and every call parked on that exchange hears about it.
   */
  function onPromptWaiting(link: BrowserLink, frame: PromptWaitingFrame): void {
    if (frame.sessionId !== sessionId) {
      // The relay addresses a worker frame by its session and never broadcasts, so this is a frame
      // that should not have arrived. Acting on it would let one session hold another's call open.
      log("agent.waiting.other-session");
      return;
    }
    // This link's router only (018 R-272): a tick from one browser cannot hold open a call that
    // runs in another, because only the router that carried a call knows its id.
    link.router.noteWaiting(frame);
    // The worker starts ticking only for a question nobody can see (011 review M1, D-011-7), and
    // keeps ticking if the panel then comes back into sight - the keep-alive for the bound already
    // granted - with `panelConnected` true. That open-panel branch gets the neutral text: the wait,
    // and nothing about clicking anything.
    const message = frame.panelConnected
      ? frame.kind === "pairing"
        ? PAIRING_PROGRESS_MESSAGE
        : PROMPT_PROGRESS_MESSAGE
      : ATTENTION_SENTENCES[frame.kind === "pairing" ? "pairing" : "consent"];
    const update = { progress: frame.waitedMs, total: frame.boundMs, message };
    if (frame.callId !== undefined) {
      const target = callProgress.get(frame.callId);
      if (!target) {
        // The call was answered, or the backstop ended it, between the worker's tick and this.
        log("agent.waiting.unmatched");
        return;
      }
      reportProgress(target, update);
      return;
    }
    if (frame.kind !== "pairing") {
      // Only pairing has no call of its own. A consent tick that named none could not be attributed
      // to a caller at all, and guessing would report one call's wait on another's token.
      log("agent.waiting.no-call", frame.kind);
      return;
    }
    if (!frame.panelConnected) {
      link.pairingPanelClosed = true;
      link.extendPairingBound?.(frame.boundMs);
    }
    for (const target of link.pairingProgress) {
      reportProgress(target, update);
    }
  }

  /**
   * 031 R-450: a consent question was raised for one of this session's calls. The router counts it
   * as the first tick (R-453), and the client is asked the same question when it can be - but only
   * for a call this link is carrying, so a frame on one browser's link can never ask about, or
   * answer, a call running in another (018 R-272).
   */
  function onPromptRaised(link: BrowserLink, frame: PromptRaisedFrame): void {
    if (frame.sessionId !== sessionId) {
      log("agent.consent.other-session");
      return;
    }
    link.router.noteRaised(frame);
    if (callLinks.get(frame.callId) !== link) {
      // The call was answered, or the backstop ended it, between the worker's raise and this.
      log("agent.consent.unmatched");
      return;
    }
    void terminalConsent.raised(frame, {
      features: () => link.workerFeatures,
      send: (answer) => link.dial?.send(answer) ?? false,
    });
  }

  function onRelayFrame(link: BrowserLink, value: unknown): void {
    const waiting = promptWaitingFrameSchema.safeParse(value);
    if (waiting.success) {
      onPromptWaiting(link, waiting.data);
      return;
    }
    const raised = promptRaisedFrameSchema.safeParse(value);
    if (raised.success) {
      onPromptRaised(link, raised.data);
      return;
    }
    const settled = promptSettledFrameSchema.safeParse(value);
    if (settled.success) {
      // The question left pending (the card answered, the bound passed, the call stopped): the
      // client's request for it ends now, so a choice made there afterwards is never sent.
      terminalConsent.settled(settled.data);
      return;
    }
    const response = agentNativeResponseSchema.safeParse(value);
    if (response.success) {
      if (!link.router.settle(response.data)) {
        log("agent.call.unmatched");
      }
      return;
    }
    const control = agentControlFrameSchema.safeParse(value);
    if (!control.success) {
      log("agent.frame.rejected");
      return;
    }
    switch (control.data.type) {
      case "pair-result": {
        if (control.data.agentId !== agentId) {
          // The worker answers per agent, and one browser can hold several pairings. An answer
          // about somebody else - typically the owner unpairing a different agent - must not
          // settle this session's, or unpairing one agent would silently unpair them all.
          log("agent.pair.result-for-other-agent");
          return;
        }
        /**
         * 015 FR-218: an answer to a card this session already withdrew is not applied at all.
         *
         * It is the owner answering a question the agent had already been told nobody answered, and
         * applied it would settle whatever exchange is open now - a request they never saw. An
         * answer naming no request is a 0.7.0 worker's and is handled as 0.7.0 handled it (FR-219).
         */
        if (control.data.requestId !== undefined && link.withdrawnPairingRequests.has(control.data.requestId)) {
          log("agent.pair.late-ignored");
          return;
        }
        // 003 FR-032a: the owner's decline of this one request, as opposed to an unpair.
        const declined = !control.data.accepted && (control.data.features ?? []).includes(PAIRING_DECLINED_MARKER);
        log("agent.pair.answered", control.data.accepted ? "accepted" : declined ? "declined" : "unpaired");
        // Before the answer itself: the frame is also this worker's statement about which run of
        // the browser is on the other end of the link (R-184), and whether the pictures this
        // session is holding are still that browser's is a question about the run, not the answer.
        noteBrowserRun(link, control.data.browserRunId);
        // And what it can be asked beyond answering calls (014/R-187 §1). Taken from every answer,
        // not only the first: the browser on the other end can be upgraded under a live session.
        // The decline marker is about this one answer, not something the worker can be asked, so it
        // is not kept among the capabilities (FR-032a review F2).
        link.workerFeatures = new Set((control.data.features ?? []).filter((feature) => feature !== PAIRING_DECLINED_MARKER));
        /**
         * 019 R-321, T552: a panel server is never paired - the worker admits it on its token and
         * the panel consent, checked on every call - so a refusal is `not-admitted`, and it is not
         * kept: the calls waiting end with it, the exchange is cleared, and the next call asks again.
         * Kept, it would outlive what it was about - a relay restart revokes every token until the
         * broker re-issues them, and a withdrawal the owner reverses comes with a new token.
         */
        if (panel !== undefined && !control.data.accepted) {
          link.settlePairing?.("not-admitted");
          link.pairing = undefined;
          link.pairRequested = false;
          link.settlePairing = undefined;
          link.pairingPending = false;
          screenshots.clear();
          log("agent.panel.not-admitted");
          return;
        }
        if (declined) {
          /**
           * A decline answers the request it was raised for, and only that one (FR-032a).
           *
           * With no exchange open there is nothing for it to answer - the request it was raised
           * for was withdrawn at its bound (FR-059) and the agent already has its `timed-out` - so
           * it is dropped rather than stored: stored, it would refuse the *next* request before
           * the owner had seen it. With one open, the calls waiting on it end `declined` and the
           * exchange is cleared exactly as `expire` clears it, so the next call raises a fresh
           * card. Nothing is remembered and no cool-down applies.
           */
          if (!link.pairingPending) {
            log("agent.pair.decline-late");
            return;
          }
          link.settlePairing?.("declined");
          link.pairing = undefined;
          link.pairRequested = false;
          link.settlePairing = undefined;
          link.pairingPending = false;
          /**
           * 013/R-180 for a decline. A session reaches an open exchange holding pictures only by
           * having been paired, unpaired while its link was down (so the unpair never arrived),
           * and having re-raised the request after the re-link. The owner saying no to that
           * request is saying no to this session holding their screen; a never-paired session
           * has nothing to clear, so this costs nothing there.
           */
          screenshots.clear();
          return;
        }
        // An `unpair` while a session is open arrives as an unmarked refusal, which is what makes
        // unpairing effective immediately (FR-032): every later call reads this same settled answer.
        // An extension from before FR-032a marks nothing, and the spec says to read that as unpair.
        //
        // Both arms reassign `pairing`, not just the refusing one: the prompt's own bound may
        // already have fired, and the owner answering a minute later is still the owner answering.
        // Without the reassignment the settled `timed-out` would be the answer for the rest of the
        // session, which is a refusal the owner never made.
        if (control.data.accepted) {
          link.pairing = Promise.resolve<PairingOutcome>("paired");
          link.settlePairing?.("paired");
        } else {
          link.pairing = Promise.resolve<PairingOutcome>("unpaired");
          link.settlePairing?.("unpaired");
          /**
           * 013/R-180, site 2 of 2 - an unpair arrives as a refusal naming this agent, and takes
           * effect immediately (FR-032). The owner withdrawing the pairing withdraws what this
           * session is holding of their screen with it, so a later re-pair starts with nothing.
           */
          screenshots.clear();
        }
        link.settlePairing = undefined;
        link.pairingPending = false;
        return;
      }
      case "bridge-unavailable":
        log("agent.bridge.unavailable");
        link.router.failAll("failed", "bridge-unavailable");
        return;
      case "stop":
        log("agent.stop.received");
        link.router.failAll("stopped", "owner-stopped");
        return;
      /**
       * The owner's answer to a directory question (014/R-187 §1).
       *
       * It names the call it is about, exactly as a response frame does, because that is what the
       * relay routes it by and what this session matches it against: two calls can be holding two
       * questions, and an answer applied to the wrong one would upload a file nobody was shown.
       */
      case "upload-consent-result": {
        const settle = link.uploadConsents.get(control.data.callId);
        if (!settle) {
          // The bound fired, or the link dropped and the call was already answered. Nothing runs.
          log("agent.upload.consent-late");
          return;
        }
        log("agent.upload.consent", control.data.decision);
        settle({
          decision: control.data.decision,
          // Carried, never composed here: the sentence belongs to the end that knows whether the
          // card was raised into a panel nobody had open (011 FR-146).
          ...(control.data.hint === undefined ? {} : { hint: control.data.hint }),
        });
        return;
      }
      default:
        // `pair-request`, `unpair` and `hello` travel the other way; a worker sending one is not
        // speaking this protocol and is ignored rather than acted on.
        log("agent.frame.unexpected", control.data.type);
    }
  }

  /**
   * The server's half of the link (004/T094): dial the relay, greet it, and keep dialling.
   *
   * Started at `initialize` rather than at process start, because the greeting carries the name the
   * owner is asked about and that name is the MCP client's own - a dial made before the client
   * introduced itself would ask the owner to pair with "Unknown agent". Retrying is what makes a
   * browser restart cheap: Chrome respawns the relay, this loop finds the new record within one
   * cadence, and the session is re-attached without the agent restarting anything.
   *
   * 018: one link per browser the session uses, opened only for the browser it resolved to. Its dial
   * target is resolved again on every attempt (R-278 (2)) and is that browser's own directory entry
   * or nothing - never `bridge.json`, never another browser - so a relay this session did not
   * resolve to is never greeted and holds no session card for it.
   */
  function openLink(browser: AgentBrowserSummary): BrowserLink {
    const link: BrowserLink = {
      browser,
      dial: undefined,
      attached: false,
      attachWaiters: new Set(),
      router: routerFor(() => link),
      uploadConsents: new Map(),
      browserRun: undefined,
      linkDroppedSincePairing: false,
      workerFeatures: new Set(),
      pairRequested: false,
      pairing: undefined,
      settlePairing: undefined,
      pairingPending: false,
      pairingBoundNowMs: pairingBoundMs,
      extendPairingBound: undefined,
      pairingPanelClosed: false,
      pairingRequestId: undefined,
      withdrawnPairingRequests: new Set(),
      pairingProgress: new Set(),
      activeCalls: 0,
      retiring: false,
      closed: false,
    };
    links.set(browser.browserId, link);
    log("agent.browser.link-opened", browser.kind);
    link.dial = dialRelay({
      hello: {
        sessionId,
        agentId,
        displayName: clampIdentity(displayName, "displayName"),
        // 019 R-321: the panel conversation's token, in the greeting and nowhere else.
        ...(panel === undefined ? {} : { panelToken: panel.token }),
      },
      onFrame: (value) => onRelayFrame(link, value),
      target: () => dialTarget(link),
      onAttached(relayPid) {
        link.attached = true;
        log("agent.relay.attached", String(relayPid));
        // 016 R-204: the label follows every acknowledged greeting, a re-greeting included.
        sendSessionLabel(link);
        /**
         * 004 FR-059a: connecting asks the owner nothing - only a tool call raises a pairing request.
         *
         * The one request sent here is a call's own, carried over a drop (T099a): a call is still
         * waiting on an exchange the owner has not answered, and the new link is where their answer
         * will arrive. With no call waiting, nothing is sent; the next call raises the request, and
         * its answer - which names the browser run (R-184) and the worker's capabilities (R-187) -
         * arrives before that call does anything that depends on either.
         */
        if (link.pairingPending) {
          requestPairing(link);
        }
        for (const notify of [...link.attachWaiters]) {
          notify();
        }
      },
      onDetached() {
        link.attached = false;
        /**
         * A call already sent to the relay is answered honestly, not with `bridge-lost` (004/T162).
         *
         * `bridge-lost` is what a call is told when it never left this process - no record yet, or
         * the attach wait's own bound passed - and a retry there is safe because nothing happened.
         * A call already forwarded may have reached the worker, or even the page, before this
         * socket closed: the relay's own drain (`relay-mux.ts`, `native-host.ts`) makes that
         * increasingly rare, but a call the drain's bound still could not answer lands here, and a
         * blind retry risks doing whatever it asked for twice. `call-unconfirmed` says the outcome
         * is unknown instead of implying it is safe to redo, the same distinction the effect
         * verdicts draw with `target-unconfirmed`.
         */
        // 042 R-561: a call still waiting for its tab was never forwarded, so it is `bridge-lost`.
        link.router.failAll("failed", "call-unconfirmed", { outcome: "failed", reason: "bridge-lost" });
        /**
         * A question whose panel has gone (014 FR-193, S3 review the minor finding).
         *
         * The call holding it never crossed the link, so it is not in the router and nothing above
         * settles it: left alone it would sit out the whole consent bound for an answer that can no
         * longer arrive. The word is `bridge-lost`, the 004 vocabulary for "nothing left this
         * process and there is no link to carry it" - not `owner-interrupted`, which names a person
         * who did nothing here and reads to an agent as a decision rather than as a dropped socket.
         */
        settleUploadConsents(link, "link-lost");
        resetPairing(link);
        /**
         * 013/R-184 - the port going away is *not* the end of the retention (gate finding F4).
         *
         * R-180 cleared here, reading a dropped link as the browser having exited. A recycled
         * service worker kills the native host too, so that read forgot a picture FR-168 promises
         * to keep across exactly that recycling. What is recorded instead is that the link dropped:
         * the worker's next pairing answer names its browser run - asked for by the next call, which
         * waits on it before reading the cache (004 FR-059a) - and `noteBrowserRun` decides there
         * whether this is the same browser coming back or a new one.
         */
        link.linkDroppedSincePairing = true;
        log("agent.relay.detached");
      },
      retryMs: dialRetryMs(),
      log,
    });
    return link;
  }

  /**
   * Waits for this session's link to attach, bounded. `false` means the bound passed with no link.
   *
   * The wait is per call rather than a single shared promise because each call is answered in its
   * own right: one giving up must not settle the others' waits.
   */
  function waitForAttach(link: BrowserLink): Promise<boolean> {
    if (link.attached) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        link.attachWaiters.delete(notify);
        resolve(ok);
      };
      // Told on attach, and when the link is closed under the wait (018), which is not an attach.
      const notify = (): void => finish(link.attached && !link.closed);
      const timer = setTimeout(() => finish(false), attachBoundMs);
      (timer as { unref?: () => void }).unref?.();
      link.attachWaiters.add(notify);
    });
  }

  // 019 T552: a panel conversation's server says where it was started from; no other change.
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    panel === undefined ? undefined : { instructions: panelInstructions(panel.serverName) },
  );

  /**
   * 031 R-450..R-453: the client's half of a consent question. It asks only a client that advertised
   * form elicitation at initialize (R-451) and only for a worker that advertised `terminal-consent`
   * (R-459); the worker stays the judge of every answer it is sent.
   */
  const terminalConsent = createTerminalConsent({
    sessionId,
    server: server.server,
    agentLabel: () => (sessionLabel === undefined ? displayName : `${displayName} (${sessionLabel})`),
    log,
  });

  /**
   * The one tool of the spike. Its argument list is empty on purpose: it proves the whole path -
   * agent stdio, loopback link, native messaging, worker, and back - with nothing else in the way.
   */
  /**
   * Whether a worker result is a picture rather than data (003/T037).
   *
   * `screenshot` is the one tool whose answer is not JSON: MCP carries images as their own content
   * block, and an agent handed base64 inside a text block would have a string it cannot look at.
   * The shape is recognised structurally rather than by tool name so this stays one function - the
   * worker declares what it produced (`agentScreenshotResultSchema`) and the host carries it.
   */
  function imageBlock(result: unknown): { data: string; mimeType: string } | undefined {
    if (!result || typeof result !== "object") return undefined;
    const candidate = result as { data?: unknown; mimeType?: unknown };
    return typeof candidate.data === "string" && typeof candidate.mimeType === "string"
      ? { data: candidate.data, mimeType: candidate.mimeType }
      : undefined;
  }

  /** One answer shape for every tool: the result as JSON, or the outcome and its stable reason. */
  function toolReply(outcome: AgentNativeResponse): {
    isError?: true;
    content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  } {
    if (outcome.outcome === "ok") {
      const image = imageBlock(outcome.result);
      if (image) {
        // Whatever rode beside the picture - `cropped`, and since 008 the recording's frame count and
        // an open dialog (FR-101, FR-110) - travels as a text block after it. The S9 probe
        // (2026-09-19) found an agent could not see `recording` on a screenshot's answer because only
        // the image was sent; the bytes themselves stay out of the text.
        const { data: _data, mimeType: _mimeType, ...rest } = outcome.result as Record<string, unknown>;
        /**
         * 013 FR-167: the picture is retained here, where it is recognised, and the id rides back
         * with it.
         *
         * At the same one place for the same reason the image block is built at one place: the
         * `computer` tool's screenshot action answers the same shape, so an id minted per tool name
         * would be an id the position-aiming agent never gets. The sentence is on the answer whether
         * or not the agent was looking for it - a retained picture says how to use it, and one too
         * large to keep says so on the spot rather than on the next call.
         */
        // 018 T507 M1: tagged with the browser whose link answered - which, for a picture that
        // arrives after a `select_browser`, is the old one - so it can be uploaded only there.
        const issued = screenshots.issue(image.data, image.mimeType, answeredBy.get(outcome));
        const carried = {
          ...rest,
          imageId: issued.imageId,
          upload: issued.retained ? SCREENSHOT_UPLOAD_SENTENCES.retained : SCREENSHOT_UPLOAD_SENTENCES.oversize,
          // 014 FR-186: and whatever the worker had to say about the tab itself (below).
          ...(outcome.hint === undefined ? {} : { hint: outcome.hint }),
        };
        return {
          content: [
            { type: "image" as const, data: image.data, mimeType: image.mimeType },
            { type: "text" as const, text: JSON.stringify(carried) },
          ],
        };
      }
      /**
       * 014 FR-186: a `hint` on a call that *worked* still reaches the agent.
       *
       * Until now `hint` rode only on the error reply, which was enough for the one thing that
       * carried it (a question nobody answered, 011 FR-146) - that call never succeeds. The
       * transition notice is the opposite case: the click landed, the page then took the tab
       * somewhere nobody decided about, and the answer has to say so *and* report the click
       * honestly. It is merged into the result object rather than sent as a second text block,
       * because a second block would make the whole answer stop parsing as one JSON document for
       * every client that reads it as one. A list - the answer of `tabs_context`, which can say its
       * tab group is gone - has no object to merge into, so there the hint is a second text block,
       * `Hint: <sentence>`, and the first block stays exactly the list's own JSON document. With no
       * hint the answer is the one block it always was.
       */
      const result = outcome.result ?? [];
      const isObject = typeof result === "object" && result !== null && !Array.isArray(result);
      const merged = outcome.hint !== undefined && isObject;
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(merged ? { ...(result as Record<string, unknown>), hint: outcome.hint } : result),
          },
          ...(outcome.hint !== undefined && Array.isArray(result)
            ? [{ type: "text" as const, text: `Hint: ${outcome.hint}` }]
            : []),
        ],
      };
    }
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          // The outcome and the stable reason, never prose: the agent branches on these words. The
          // structured refusal rides beside them when the worker sent one (004/T105), because
          // `held-by-session` without the session it names is a refusal an agent can only repeat -
          // it is what tells "wait for that agent" from "claim it". Carried whole, never
          // reformatted: it is the contract's own shape and every field in it is a bounded code.
          // 011: `hint` rides here for the same reason, and is the one field of the three written
          // for a person rather than for the agent - it is the sentence the agent relays when a
          // question timed out in a side panel nobody had opened.
          text: JSON.stringify({
            outcome: outcome.outcome,
            reason: outcome.reason ?? "",
            ...(outcome.refusal === undefined ? {} : { refusal: outcome.refusal }),
            ...(outcome.hint === undefined ? {} : { hint: outcome.hint }),
          }),
        },
      ],
    };
  }

  server.registerTool(
    "tabs_context",
    {
      title: "List the agent session's tabs",
      // 042 R-563 (FR-608): the fields the rows really carry (`agentTabViewSchema`), and every tab in
      // the browser rather than only the session's (004 FR-057).
      description:
        "Lists every tab in the browser, as { tabId, url, title, active, windowId, holder }. holder is \"this\" " +
        "for a tab this session holds, \"none\" for a tab nobody holds, or { sessionId } of the session holding it. " +
        "A call for a tab that already has one in flight waits its turn; one still waiting after 60 s (for example " +
        "behind a consent card) is answered busy with reason queue-timeout.",
      inputSchema: {},
    },
    async (_args: Record<string, unknown>, extra: ToolCallExtra) =>
      toolReply(await callTool("tabs_context", {}, extra)),
  );

  /**
   * Every other tool, registered from the contract's own table (T029).
   *
   * Written once rather than once per tool, because the three things that must agree - the name the
   * router dispatches on, the arguments the worker will accept, and the prose the agent reads - all
   * come from the same row. A hand-written registration per tool is three places a new tool can be
   * half-added.
   */
  for (const descriptor of AGENT_TOOL_DESCRIPTORS) {
    if (!IMPLEMENTED_AGENT_TOOL_NAMES.has(descriptor.name)) {
      continue;
    }
    server.registerTool(
      descriptor.name,
      {
        title: descriptor.title,
        description: descriptor.description,
        inputSchema: descriptor.inputShape,
      },
      async (args: Record<string, unknown>, extra: ToolCallExtra) =>
        toolReply(await callTool(descriptor.name, args ?? {}, extra)),
    );
  }

  /**
   * The part of the MCP request context this server uses: who to report progress to (R-112).
   *
   * Narrowed to the two members rather than taken as the SDK's `RequestHandlerExtra`, so the
   * pairing wait is testable and readable without the whole request-handling surface in view. A
   * client that asked for no progress sends no token, and MCP forbids reporting progress without
   * one - so the absence of a token is the client saying "do not".
   */
  type ToolCallExtra = {
    _meta?: { progressToken?: string | number | undefined } | undefined;
    sendNotification: (notification: {
      method: "notifications/progress";
      params: { progressToken: string | number; progress: number; total?: number; message?: string };
    }) => Promise<void>;
  };

  /** One client that asked to be told about progress, and the token it asked to be told on. */
  type ProgressTarget = { extra: ToolCallExtra; token: string | number };

  /**
   * Waits for the owner's pairing answer, saying every five seconds that the wait is still on
   * (R-112, FR-059).
   *
   * The notifications are what the owner's reading time is spent *saying* rather than in silence.
   * R-161 measured what they are not: Claude Code's per-call bound is hours, not the 60 s this file
   * used to assume, so they are not what keeps the call alive - they are the carrier of the message
   * (011 FR-146), and since 011 that message is the sentence telling the person where to click when
   * the card is in a side panel nobody has opened. A client that ignores progress loses only the
   * message; the `timed-out` answer repeats it as a `hint`.
   */
  async function awaitPairing(link: BrowserLink, extra: ToolCallExtra | undefined): Promise<PairingOutcome> {
    /**
     * 004/T099a - this await outlives a dropped link on purpose. If the relay goes away while the
     * owner is deciding, the exchange is re-requested on the next attach and this promise settles
     * on their real answer; the agent is only told something went wrong if the pairing bound passes
     * with nobody answering at all.
     */
    const exchange = link.pairing ?? Promise.resolve<PairingOutcome>("denied");
    const progressToken = extra?._meta?.progressToken;
    if (!extra || progressToken === undefined) {
      return exchange;
    }
    const started = Date.now();
    const target: ProgressTarget = { extra, token: progressToken };
    // 011: the worker's pairing ticks are reported on this call's token too, for as long as it is
    // the one waiting on the exchange.
    link.pairingProgress.add(target);
    const ticker = setInterval(() => {
      reportProgress(target, {
        progress: Date.now() - started,
        // Both follow what the worker's ticks said about the panel: the bound it chose, and - while
        // nobody can see the card - the sentence that says how to open it. No page-derived text
        // ever reaches a notification.
        total: link.pairingBoundNowMs,
        message: link.pairingPanelClosed ? ATTENTION_SENTENCES.pairing : PAIRING_PROGRESS_MESSAGE,
      });
    }, pairingProgressEveryMs);
    (ticker as { unref?: () => void }).unref?.();
    try {
      return await exchange;
    } finally {
      clearInterval(ticker);
      link.pairingProgress.delete(target);
    }
  }

  /**
   * The browser this session is bound to, and since when it has been missing (018 D-018-12, R-278,
   * FR-277, D-018-8).
   *
   * Bound by the session's first forwarded call - or its pairing request, which is the first frame a
   * call sends - or by `select_browser`; never by a dial, so a session that has done nothing yet
   * follows the connected set and a second browser appearing makes it ask. Once bound, only that
   * browser may act for this session: absent, it is waited for within the attach bound (a worker
   * recycle retracts its record for a moment) and then refused, however many others are connected.
   * Nothing ever moves a session to another browser except the agent selecting one.
   */
  /**
   * 019 R-321, T552: a panel server is bound from the start to the browser whose broker started it,
   * so the remembered choice is never read (it is read only while unbound) and nothing but that
   * browser's own record is ever dialled; the browser tools below refuse to move it.
   */
  let bound: AgentBrowserSummary | undefined =
    panel === undefined ? undefined : { browserId: panel.browserId, name: "Browser", kind: "unknown" };
  let boundAbsentSinceMs: number | undefined;

  /**
   * Which browser issued each tab id this session was given (018 FR-276, R-272).
   *
   * Chrome's tab ids are small per-browser integers, so one number names different tabs in two
   * browsers. Filled from the answers that hand tab ids out (`tabs_context`, `tabs_create`,
   * `tabs_claim`); a call naming a tab that only another browser issued is refused before anything
   * is sent, rather than run against whatever tab carries that number here. Element refs ride on a
   * tab id, so they fall with it.
   */
  const issuedTabIds = new Map<string, Set<number>>();

  /** How often a call waiting for its bound browser to come back reads the directory again. */
  const RESOLVE_POLL_MS = 250;

  /** The directory, read once, with the bound browser's presence stamped from it (R-278). */
  async function resolveNow(): Promise<{ resolution: BrowserResolution; connected: ConnectedBrowser[] }> {
    const connected = await listConnectedBrowsers();
    // The remembered choice decides only for a session that is not bound (data-model "Resolution").
    const remembered = bound === undefined ? await readBrowserChoice(agentId) : undefined;
    noteBoundPresence(connected);
    const resolution = resolveBrowser({
      connected: browserSummaries(connected),
      boundBrowserId: bound?.browserId,
      boundBrowser: bound,
      boundAbsentSinceMs,
      attachGraceMs: attachBoundMs,
      rememberedBrowserId: remembered?.browserId,
      now: Date.now(),
    });
    return { resolution, connected };
  }

  /**
   * Stamps when the bound browser left the directory, and clears the stamp when it is back (FR-277).
   * The stamp is what turns "absent" into "absent beyond the attach bound"; every directory read
   * makes it, so the bound counts from when the browser went, not from when a call noticed.
   */
  function noteBoundPresence(connected: readonly ConnectedBrowser[]): void {
    if (bound === undefined) return;
    const boundId = bound.browserId;
    const here = connected.find((browser) => browser.browserId === boundId);
    if (here === undefined) {
      if (boundAbsentSinceMs === undefined) {
        boundAbsentSinceMs = Date.now();
        log("agent.browser.bound-absent");
      }
      return;
    }
    if (boundAbsentSinceMs !== undefined) {
      log("agent.browser.bound-back");
      boundAbsentSinceMs = undefined;
    }
    // The name the owner sees now, so a later refusal names the browser as it was last called.
    [bound] = browserSummaries([here]);
  }

  function summaryOf(connected: readonly ConnectedBrowser[], browserId: string): AgentBrowserSummary {
    const [summary] = browserSummaries(connected.filter((browser) => browser.browserId === browserId));
    return summary ?? { browserId, name: "Browser", kind: "unknown" };
  }

  /**
   * The browser a resolution named becomes the session's one live link: opened if there is none,
   * kept if it was draining, and every other link retired (R-272). A retired link takes no new call
   * and closes once the calls it carries are answered.
   */
  function adopt(browser: AgentBrowserSummary): BrowserLink {
    let link = links.get(browser.browserId);
    if (link === undefined || link.closed) {
      link = openLink(browser);
    } else if (link.retiring) {
      link.retiring = false;
      log("agent.browser.link-kept", browser.kind);
    }
    for (const other of [...links.values()]) {
      if (other !== link) retire(other);
    }
    return link;
  }

  function retire(link: BrowserLink): void {
    if (link.closed) return;
    link.retiring = true;
    closeIfDrained(link);
  }

  /**
   * Closes a retired link once nothing is running on it (R-272). The session's `stop` goes first, as
   * `close()` sends it, so that browser's worker ends the session there - its card and its tab group
   * - instead of reading the socket closing as a relay restart. A pairing card still open there is
   * withdrawn with it (015 FR-216).
   */
  function closeIfDrained(link: BrowserLink): void {
    if (!link.retiring || link.closed || link.activeCalls > 0) return;
    link.closed = true;
    if (links.get(link.browser.browserId) === link) links.delete(link.browser.browserId);
    if (link.pairingPending) withdrawPairing(link, link.pairingRequestId);
    link.dial?.send({ type: "stop", sessionId });
    void link.dial?.stop();
    // A call still waiting for this link to attach re-resolves rather than sitting out its bound.
    for (const notify of [...link.attachWaiters]) notify();
    log("agent.browser.link-closed", link.browser.kind);
  }

  /**
   * What one link may dial, resolved again on every attempt (018 R-278 (2)): its own browser's
   * directory entry, and only while that browser is still the session's resolution. A link the
   * session moved off - or, before binding, a browser that is no longer the answer - dials nothing.
   */
  async function dialTarget(link: BrowserLink): Promise<BridgeRecord | undefined> {
    if (link.closed || link.retiring) return undefined;
    const { resolution, connected } = await resolveNow();
    if (link.closed || link.retiring || resolution.kind !== "use" || resolution.browserId !== link.browser.browserId) {
      return undefined;
    }
    const entry = connected.find((browser) => browser.browserId === link.browser.browserId);
    return entry === undefined
      ? undefined
      : {
          port: entry.port,
          token: entry.token,
          relayPid: entry.relayPid,
          startedAt: entry.connectedSince,
          protocol: AGENT_LINK_PROTOCOL,
        };
  }

  /**
   * Resolution at `initialize` and whenever the connected set may have changed (018 R-278 (1)).
   *
   * With one browser and nothing remembered it dials that browser at once, as 0.10.0 did (SC-131).
   * Before the session is bound it follows the directory: a second browser appearing, or the
   * remembered browser changing, closes an idle link to a browser that is no longer the answer - it
   * carries nothing yet, so that only removes an idle session card there. Once bound it changes
   * nothing but the absence stamp: the bound link's own dial loop brings it back.
   */
  let supervising = false;
  let supervisor: ReturnType<typeof setInterval> | undefined;
  async function supervise(): Promise<void> {
    if (supervising || closing !== undefined || !initialized) return;
    supervising = true;
    try {
      const { resolution, connected } = await resolveNow();
      if (closing !== undefined) return;
      if (resolution.kind === "use") {
        adopt(summaryOf(connected, resolution.browserId));
      } else if (bound === undefined) {
        for (const link of [...links.values()]) retire(link);
      }
    } finally {
      supervising = false;
    }
  }

  /** The tab ids a call names: its own, and any a batch step names (refused there anyway). */
  function namedTabIds(args: Record<string, unknown>): number[] {
    const named = typeof args.tabId === "number" ? [args.tabId] : [];
    const steps: unknown[] = Array.isArray(args.steps) ? args.steps : [];
    for (const step of steps) {
      const stepArgs = typeof step === "object" && step !== null ? (step as { args?: unknown }).args : undefined;
      const tabId = typeof stepArgs === "object" && stepArgs !== null ? (stepArgs as { tabId?: unknown }).tabId : undefined;
      if (typeof tabId === "number") named.push(tabId);
    }
    return named;
  }

  /** FR-276: a tab id this browser never issued and another one did is not a tab here. */
  function issuedOnlyElsewhere(browserId: string, args: Record<string, unknown>): boolean {
    const here = issuedTabIds.get(browserId);
    return namedTabIds(args).some(
      (tabId) =>
        !(here?.has(tabId) ?? false) &&
        [...issuedTabIds].some(([issuer, ids]) => issuer !== browserId && ids.has(tabId)),
    );
  }

  /**
   * Records the tab ids an answer handed out, under the browser whose link carried it (FR-276).
   *
   * Every place a tab id reaches the agent (T507 m2): the tab tools' own answers, a `tabs_context`
   * step inside a batch (matched to its step by position, which is what `index` is), and the tabs an
   * effect saw open (`observed.newTabs`), standalone or as a batch step.
   */
  function recordIssuedTabIds(
    browserId: string,
    tool: AgentToolName,
    args: Record<string, unknown>,
    response: AgentNativeResponse,
  ): void {
    if (response.outcome !== "ok") {
      return;
    }
    const found: number[] = [];
    tabIdsIn(tool, response.result, found);
    if (tool === "browser_batch") {
      const steps: unknown[] = Array.isArray(args.steps) ? args.steps : [];
      const results = field(response.result, "results");
      for (const step of Array.isArray(results) ? results : []) {
        const index = field(step, "index");
        const stepTool = typeof index === "number" ? field(steps[index], "tool") : undefined;
        if (field(step, "outcome") === "ok" && typeof stepTool === "string") {
          tabIdsIn(stepTool, field(step, "result"), found);
        }
      }
    }
    if (found.length === 0) return;
    let ids = issuedTabIds.get(browserId);
    if (ids === undefined) {
      ids = new Set();
      issuedTabIds.set(browserId, ids);
    }
    for (const tabId of found) ids.add(tabId);
  }

  /** The tab ids one tool's result hands out: its tab rows, and the tabs an effect saw open. */
  function tabIdsIn(tool: string, result: unknown, found: number[]): void {
    const push = (row: unknown): void => {
      const tabId = field(row, "tabId");
      if (typeof tabId === "number") found.push(tabId);
    };
    if (tool === "tabs_context" || tool === "tabs_create" || tool === "tabs_claim") {
      const tabs = field(result, "tabs");
      for (const row of Array.isArray(result) ? result : Array.isArray(tabs) ? tabs : [result]) push(row);
    }
    const opened = field(field(result, "observed"), "newTabs");
    for (const row of Array.isArray(opened) ? opened : []) push(row);
  }

  function field(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  }

  /** FR-272's refusal: the connected list and the sentence that says to ask the person. */
  function browserNotChosen(callId: string, browsers: AgentBrowserSummary[]): AgentNativeResponse {
    return {
      callId,
      outcome: "denied",
      reason: "browser-not-chosen",
      refusal: { reason: "browser-not-chosen", browsers },
      hint: BROWSER_REFUSAL_HINTS.notChosen,
    };
  }

  type RoutedCall = { ok: true; link: BrowserLink } | { ok: false; response: AgentNativeResponse };

  /**
   * Where this call runs, decided before anything is sent anywhere (018 R-278 (3), FR-272, FR-276,
   * FR-277). Every refusal here returns before a link is even chosen, so it puts zero frames on any
   * browser's socket; a call that passes leaves bound to the browser it runs in (D-018-12).
   */
  async function routeCall(callId: string, args: Record<string, unknown>): Promise<RoutedCall> {
    let raced = 0;
    for (;;) {
      // A session that is ending opens no link: `close()` has already said `stop` on every one.
      if (closing !== undefined) {
        return { ok: false, response: { callId, outcome: "failed", reason: "server-closing" } };
      }
      const { resolution, connected } = await resolveNow();
      if (resolution.kind === "wait") {
        // FR-277: the bound browser is absent but may be a worker recycling; it is waited for, and
        // nothing else is tried meanwhile - the resolver ends this with a refusal at the bound.
        await new Promise((resume) => setTimeout(resume, RESOLVE_POLL_MS));
        continue;
      }
      if (resolution.kind === "refuse-not-chosen") {
        log("agent.browser.refused", "not-chosen");
        return { ok: false, response: browserNotChosen(callId, resolution.browsers) };
      }
      if (resolution.kind === "refuse-disconnected") {
        log("agent.browser.refused", "disconnected");
        return {
          ok: false,
          response: {
            callId,
            outcome: "denied",
            reason: "browser-disconnected",
            refusal: { reason: "browser-disconnected", browser: resolution.browser, browsers: resolution.browsers },
            hint: BROWSER_REFUSAL_HINTS.disconnected(resolution.browser.name),
          },
        };
      }
      if (resolution.kind === "none") {
        /**
         * Two different facts, and the agent acts on them differently (004/R-111).
         *
         * A browser in the directory means a relay published a port and this session is simply not on
         * it right now - the dial loop is between attempts - so the call waits for the link below.
         * Nothing in the directory and nothing bound means no relay is running at all: Chrome is not
         * up, or the host is not installed, nothing is coming, and that is `bridge-unavailable`.
         */
        return { ok: false, response: { callId, outcome: "failed", reason: "bridge-unavailable" } };
      }
      if (issuedOnlyElsewhere(resolution.browserId, args)) {
        // The worker's own word for a tab this session cannot reach, so the agent's next move is
        // the one it already knows: `tabs_context` in the browser it is on now.
        log("agent.browser.tab-from-other-browser");
        return { ok: false, response: { callId, outcome: "stale", reason: "tab-gone" } };
      }
      const link = adopt(summaryOf(connected, resolution.browserId));
      /**
       * 004/T094b - a browser in the directory means a link is on its way, so the call waits for it
       * instead of racing it. FR-055: a session's first call succeeds whether or not other sessions
       * are live, and the dial that would make it succeed is at most one cadence away. Only the bound
       * passing with no link is `bridge-lost`; a link that drops *after* this point is answered by the
       * router's `failAll`, which is the in-flight case and is unchanged.
       */
      const attached = await waitForAttach(link);
      /**
       * The session moved while this call waited - a select, or before binding a change in the
       * connected set - so the link it was about to use is no longer the answer: resolve again rather
       * than send anything on it. Bounded, because a resolution that never settles is a fault here.
       */
      if (link.closed || link.retiring || (bound !== undefined && bound.browserId !== link.browser.browserId)) {
        raced += 1;
        if (raced > 3) return { ok: false, response: { callId, outcome: "failed", reason: "bridge-lost" } };
        continue;
      }
      if (!attached) {
        return { ok: false, response: { callId, outcome: "failed", reason: "bridge-lost" } };
      }
      if (bound === undefined) {
        // D-018-12: this call is the session's first to send anything, so this browser is its own
        // for the rest of the session, a second one appearing included.
        [bound] = browserSummaries(connected.filter((browser) => browser.browserId === link.browser.browserId));
        bound ??= link.browser;
        boundAbsentSinceMs = undefined;
        log("agent.browser.bound", link.browser.kind);
      }
      return { ok: true, link };
    }
  }

  /**
   * `list_browsers` (018 FR-269): ids, names, kinds and "connected since", and which one is this
   * session's - by the same resolver a call will use, so `current` is never a different answer from
   * the one the next call gets. Nothing about tabs or pairings: it is answered without a pairing.
   */
  async function listBrowsers(): Promise<AgentNativeResponse> {
    const { resolution, connected } = await resolveNow();
    const current = resolution.kind === "use" ? resolution.browserId : undefined;
    return {
      callId: randomBytes(8).toString("hex"),
      outcome: "ok",
      result: {
        browsers: connected.map(({ browserId, name, kind, connectedSince }) => ({
          browserId,
          name,
          kind,
          connectedSince,
          current: browserId === current,
        })),
      },
    };
  }

  /**
   * `select_browser` (018 FR-270, FR-273, D-018-5, D-018-14): a connected browser becomes this
   * session's and the agent's remembered choice. Pairing is still asked in that browser by the next
   * call there - selecting is not consent. A browser that is not connected is refused with the list,
   * which is the agent's next question to the person.
   */
  async function selectBrowser(browserId: string): Promise<AgentNativeResponse> {
    const callId = randomBytes(8).toString("hex");
    const connected = await listConnectedBrowsers();
    // T507 m3: checked after the directory read, which is where `close()` can run meanwhile. A
    // session that is ending opens no link, as `routeCall` and `supervise` hold.
    if (closing !== undefined) {
      return { callId, outcome: "failed", reason: "server-closing" };
    }
    const chosen = connected.find((browser) => browser.browserId === browserId);
    if (chosen === undefined) {
      log("agent.browser.select-refused", String(connected.length));
      return browserNotChosen(callId, browserSummaries(connected));
    }
    const summary = summaryOf(connected, chosen.browserId);
    const previous = bound?.browserId ?? [...links.values()].find((link) => !link.retiring && !link.closed)?.browser.browserId;
    // D-018-12, D-018-14: selecting binds the session; the agent may move itself to a browser it is
    // paired in there - which the next call asks for, since this link starts with no pairing.
    bound = summary;
    boundAbsentSinceMs = undefined;
    if (previous !== undefined && previous !== summary.browserId) {
      /**
       * A switch (R-272). The pictures this session holds were taken in the other browser, and
       * `upload_image` would put one into a page here, where the owner never let it be taken.
       */
      screenshots.clear();
      log("agent.screenshots.cleared", "browser-switched");
    }
    // The old link drains: calls already on it finish there, then it closes (R-272, FR-276).
    adopt(summary);
    try {
      await writeBrowserChoice(agentId, chosen.browserId, new Date());
    } catch {
      // The session's selection stands; only the next session's memory of it is lost, and an
      // unwritable choice must not turn a selection the person asked for into a refusal.
      log("agent.browser.choice-unsaved");
    }
    log("agent.browser.selected", chosen.kind);
    return { callId, outcome: "ok", result: summary };
  }

  /**
   * The in-browser choice's bound (018 FR-274): what the worker's card is given, and - plus the
   * slack - how long this call waits. This tool never crosses the router, so the flat per-call
   * backstop (`agentCallBoundMs`, 30 s) is not on its path: this is its own backstop, sized to the
   * two minutes the owner is promised rather than to a worker call.
   */
  const browserChoiceBoundMs = positiveEnv(BROWSER_CHOICE_BOUND_ENV) ?? AGENT_BROWSER_CHOICE_BOUND_MS;
  /** Numbers the derived session ids, so a superseded request's links never share an id with the next one's. */
  let browserChoiceOrdinal = 0;
  /** This session's open choice, if any: one at a time, and a newer request supersedes it. */
  let activeChoice: BrowserChoiceRequest | undefined;

  /**
   * One choose-only link (018 R-279): its own dial, to this one browser's record, greeting with the
   * derived id and `intent: "choose"`, so the worker raises the card and creates no session card,
   * and the relay does not replace the session's own link - which a `hello` under the session's id
   * would do. Never redialled after it drops: a drop counts as that browser not answering.
   */
  function openChoiceLink(browser: ConnectedBrowser, linkSessionId: string, handlers: ChoiceLinkHandlers): ChoiceLink {
    const record: BridgeRecord = {
      port: browser.port,
      token: browser.token,
      relayPid: browser.relayPid,
      startedAt: browser.connectedSince,
      protocol: AGENT_LINK_PROTOCOL,
    };
    let stopped = false;
    const dial = dialRelay({
      hello: { sessionId: linkSessionId, agentId, displayName: clampIdentity(displayName, "displayName"), intent: "choose" },
      onFrame: (value) => handlers.onFrame(value),
      target: async () => (stopped ? undefined : record),
      onAttached: () => handlers.onAttached(),
      onDetached: () => handlers.onDetached(),
      retryMs: dialRetryMs(),
      log,
    });
    return {
      send: (frame) => dial.send(frame),
      close() {
        stopped = true;
        // Closing the socket ends this link's session at the relay (`session-ended`), which is what
        // takes down a card the worker still shows.
        void dial.stop();
      },
    };
  }

  /**
   * `request_browser_choice` (018 FR-274, R-273): "Use this browser for <agent>?" in every connected
   * browser that can show it. The first confirm selects that browser exactly as `select_browser`
   * does - binding, remembered choice, adopted link - and every other card is withdrawn; decline
   * everywhere, or the bound, answers `{ chosen: false }` and changes nothing.
   */
  async function requestChoice(extra?: ToolCallExtra): Promise<AgentNativeResponse> {
    const callId = randomBytes(8).toString("hex");
    const connected = await listConnectedBrowsers();
    if (closing !== undefined) {
      return { callId, outcome: "failed", reason: "server-closing" };
    }
    // A second request of the same session replaces the first: its cards come down before new ones go up.
    activeChoice?.supersede();
    // R-279: from the record's `features` (the worker's ack), so a new host beside an old extension
    // skips that browser instead of greeting its relay with a field it would refuse.
    const capable = connected.filter(canShowBrowserChoice);
    if (capable.length === 0) {
      log("agent.browser-choice.none-capable", String(connected.length));
      return { callId, outcome: "ok", result: { chosen: false }, hint: BROWSER_CHOICE_HINTS.noneCapable };
    }
    browserChoiceOrdinal += 1;
    const linkSessionId = `${sessionId}~choose~${browserChoiceOrdinal}`;
    const byId = new Map(capable.map((browser) => [browser.browserId, browser]));
    const waitMs = browserChoiceBoundMs + BROWSER_CHOICE_SLACK_MS;
    const request = requestBrowserChoice({
      browsers: browserSummaries(capable),
      linkSessionId,
      requestId: randomBytes(16).toString("hex"),
      agentName: clampIdentity(displayName, "displayName"),
      boundMs: browserChoiceBoundMs,
      waitMs,
      // A browser whose relay never acknowledges within the attach bound is not answering.
      attachWaitMs: attachBoundMs,
      open: (browser, handlers) => openChoiceLink(byId.get(browser.browserId)!, linkSessionId, handlers),
      log,
    });
    activeChoice = request;
    /**
     * Progress while the owner decides, as `awaitPairing` reports it (R-112, 011): same cadence, and
     * only for a client that sent a token - MCP forbids progress without one. A client whose request
     * timeout restarts on progress (the SDK's default is 60 s) is otherwise cut off inside the two
     * minutes the owner is given.
     */
    const progressToken = extra?._meta?.progressToken;
    const started = Date.now();
    const ticker =
      extra === undefined || progressToken === undefined
        ? undefined
        : setInterval(() => {
            reportProgress(
              { extra, token: progressToken },
              {
                progress: Date.now() - started,
                total: waitMs,
                // As pairing's ticks switch to its sentence once the panel is known closed: read
                // live, so the first tick after a worker's closed-panel tick already says where to click.
                message: request.panelClosed() ? ATTENTION_SENTENCES.choice : BROWSER_CHOICE_PROGRESS_MESSAGE,
              },
            );
          }, pairingProgressEveryMs);
    (ticker as { unref?: () => void } | undefined)?.unref?.();
    let outcome: Awaited<BrowserChoiceRequest["result"]>;
    try {
      outcome = await request.result;
    } finally {
      clearInterval(ticker);
    }
    if (activeChoice === request) activeChoice = undefined;
    if (outcome.kind !== "confirmed") {
      // US3 AS4 (T515 m3): the card waited behind a closed panel, so the agent is told how the owner
      // opens it - as an unanswered pairing is. The sentence is the choice's own (contracts
      // `ATTENTION_SENTENCES.choice`: it names no consent card and no one browser), the same one its
      // ticks were shown as.
      return {
        callId,
        outcome: "ok",
        result: { chosen: false },
        ...(outcome.panelClosed ? { hint: ATTENTION_SENTENCES.choice } : {}),
      };
    }
    // The owner's confirm is a selection; `selectBrowser` re-reads the directory, so a browser that
    // left in the meantime is refused with the list rather than bound in its absence.
    return { ...(await selectBrowser(outcome.browser.browserId)), callId };
  }

  async function callTool(
    tool: AgentToolName,
    args: Record<string, unknown>,
    extra?: ToolCallExtra,
  ): Promise<AgentNativeResponse> {
    // 018 R-273: answered here, before `placeCall` - no link, no pairing, no browser refusal. They
    // are how an agent gets out of "several browsers, none chosen", so nothing may stand in front.
    if (tool === "list_browsers") {
      return listBrowsers();
    }
    // 019 R-321: a panel server neither writes a remembered choice nor raises a choice card.
    if (panel !== undefined && (tool === "select_browser" || tool === "request_browser_choice")) {
      log("agent.panel.browser-fixed");
      return {
        callId: randomBytes(8).toString("hex"),
        outcome: "denied",
        reason: "panel-browser-fixed",
        hint: PANEL_BROWSER_FIXED_HINT,
      };
    }
    if (tool === "select_browser") {
      return selectBrowser(typeof args.browserId === "string" ? args.browserId : "");
    }
    if (tool === "request_browser_choice") {
      return requestChoice(extra);
    }
    const first = await routeAndPlace(tool, args, extra);
    // Not on a browser the session has moved off (018 R-272): re-greeting it would register the
    // session there again, and the retry would run in the selected browser anyway.
    if (first.response.reason !== "session-ended" || first.link === undefined || first.link.retiring || first.link.closed) {
      return first.response;
    }
    // Once, never a loop: a worker that says it again after a fresh greeting is answered as it said.
    // On the link whose worker forgot the session, which is the only one it is news to.
    if (!(await reopenSession(first.link))) {
      return first.response;
    }
    return (await routeAndPlace(tool, args, extra)).response;
  }

  /**
   * Asks the owner about files outside their allowed directories, and waits (014 FR-193, R-187 §2).
   *
   * The only frame this process sends *during* a call that has not been made. It goes to the worker
   * because the panel is the only place the owner can be asked, and it carries paths because the
   * question is about their own files - those paths go nowhere else: not to a page, not into a log,
   * not into the answer the agent reads.
   *
   * `unavailable` is a worker that never advertised the capability. It is checked rather than
   * discovered, because an unknown frame type is *dropped* on both sides of this link: asking a
   * worker that cannot answer would hold the call for the whole bound and then refuse it anyway.
   */
  function askUploadConsent(callId: string, files: readonly UploadCandidate[]): Promise<UploadConsentAnswer> {
    // 018 R-272: asked in the browser this call runs in - its worker's features, its panel - and in
    // no other. A call with no link is one that never got that far, so nothing can carry the question.
    const link = callLinks.get(callId);
    if (link === undefined) {
      return Promise.resolve({ decision: "link-lost" });
    }
    if (!link.workerFeatures.has(UPLOAD_CONSENT_FEATURE)) {
      log("agent.upload.consent-unsupported");
      return Promise.resolve({ decision: "unavailable" });
    }
    if (!link.dial?.send({ type: "upload-consent-request", sessionId, callId, files: [...files] })) {
      return Promise.resolve({ decision: "link-lost" });
    }
    log("agent.upload.consent-asked", String(files.length));
    return new Promise<UploadConsentAnswer>((resolve) => {
      const finish = (answer: UploadConsentAnswer): void => {
        clearTimeout(timer);
        link.uploadConsents.delete(callId);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        log("agent.upload.consent-bound");
        // The host's own backstop, which fires only when the *worker* never answered: there is no
        // panel to have been closed that this end knows about, so there is no sentence to repeat.
        finish({ decision: "timed-out" });
      }, uploadConsentBoundMs);
      (timer as { unref?: () => void }).unref?.();
      link.uploadConsents.set(callId, finish);
    });
  }

  /**
   * The one check between an agent-shaped upload and the link (015 FR-211, contracts/batch-upload.md).
   *
   * Everything that decides which of the owner's files - or which of this session's pictures - may
   * reach a page sits in this one function, so a standalone call and a batch step cannot be checked
   * two ways: a second copy is what would let the two drift apart (the contract suite asserts there
   * is none). `response` is the standalone answer, word for word; `hint` is the one thing a call that
   * then *succeeds* still has to be told (014 FR-186, S3 review F7).
   *
   * 046 R-609: for a side-panel session (`panel`), `file_upload` takes a path of its own at the top
   * of its branch - bare attachment names, resolved only in the conversation's upload store - and
   * never reaches the upload directories, the directory question or the list below. `upload_image`
   * is the same for both: it reaches no local file.
   */
  async function prepareUpload(
    callId: string,
    tool: "file_upload" | "upload_image",
    args: Record<string, unknown>,
  ): Promise<PreparedUpload> {
    const refuse = (response: AgentNativeResponse): PreparedUpload => ({ ok: false, response });
    /** An `always` the host would not write down (a disk or share root): said beside the result. */
    let uploadHint: string | undefined;
    /**
     * The one tool whose arguments change on this side of the link (US7, FR-051).
     *
     * The agent names paths because it is asking for the owner's own files; the browser is handed
     * bytes because it has no business resolving a path and no way to read one. This process - the
     * owner's own, started by their own agent - is where that translation happens, behind the
     * allowed-roots rule, and a path outside them is refused here, before it is opened and before
     * anything crosses to the browser.
     */
    if (tool === "file_upload") {
      /**
       * The standalone call's own shape, first (015 S3 review F2).
       *
       * A no-op for a standalone call, which MCP has already held to it. For a batch step it is what
       * refuses a step with no target - or with bytes instead of paths - before anything crosses,
       * rather than leaving the worker to refuse it after the steps before it have run; and what
       * drops a stray key exactly as MCP drops one, so no field the agent wrote reaches the worker
       * unless the standalone call could have carried it too.
       */
      const request = fileUploadInputSchema.safeParse(args);
      if (!request.success) {
        log("agent.upload.refused", "invalid-arguments");
        return refuse({ callId, outcome: "failed", reason: "invalid-arguments" });
      }
      args = request.data;
      const paths = request.data.paths as string[];
      /**
       * 046 R-609 (FR-664 - FR-666, contracts/panel-file-upload.md): a side-panel conversation's
       * agent uploads only the owner's own attachments of that conversation, by the names it was
       * told, from the conversation's upload store - and returns here, before anything below. So a
       * page that talks it into naming a file finds no upload directory read, no directory question
       * and no list written, whatever the site's mode: none of that is on this path.
       *
       * A store that cannot be named for the conversation holds nothing (the id is the broker's and
       * always one segment, so this is fail-closed against a bug, not a case). Every refusal is
       * `denied` with its sentence as the hint: the contract's two, and (046 review N1) too large as
       * `upload-too-large` naming the total and the bound. The diagnostic carries the reason only.
       */
      if (panel !== undefined) {
        let store: string | undefined;
        try {
          store = uploadStorePath(hostDataDirectory(), panel.conversationId);
        } catch {
          store = undefined;
        }
        const prepared = await preparePanelUpload({ paths, store });
        if (!prepared.ok) {
          log("agent.upload.panel-refused", prepared.reason);
          return refuse({
            callId,
            outcome: "denied",
            reason: prepared.reason === "too-large" ? PANEL_UPLOAD_TOO_LARGE_REASON : PANEL_UPLOAD_REFUSED_REASON,
            hint: prepared.text,
          });
        }
        const { paths: _named, ...kept } = args;
        return { ok: true, args: { ...kept, files: prepared.files } };
      }
      let resolved = await resolveUploadFiles(paths, await readUploadConfig());
      /**
       * The one refusal the owner can overturn (014 FR-193, contracts/upload-directory.md).
       *
       * Every other code is final and is answered as 0.5.0 answered it. This one becomes a question
       * on the owner's panel - the paths are shown to them and to nobody else - and the call waits
       * here, before anything has crossed the link, which is what lets a "once" upload proceed
       * without the list ever having grown.
       */
      if (!resolved.ok && resolved.code === "outside-roots") {
        const answer = await askUploadConsent(callId, resolved.outside);
        const decision = answer.decision;
        if (decision === "deny") {
          log("agent.upload.refused", "declined");
          return refuse({ callId, outcome: "denied", reason: "upload-declined" });
        }
        if (decision === "timed-out") {
          log("agent.upload.refused", "not-answered");
          return refuse({
            callId,
            outcome: "denied",
            reason: "upload-not-answered",
            // 011 FR-146, as every other unanswered question carries it: nobody answered *because
            // the card was in a panel nobody had opened*, and that is the one case the person can
            // do something about. The worker is the end that knows, so it is the end that says so.
            ...(answer.hint === undefined ? {} : { hint: answer.hint }),
          });
        }
        if (decision === "interrupted") {
          // Nothing was delivered: the call never left this process, so there is one honest hint.
          return refuse({
            callId,
            outcome: "stopped",
            reason: "owner-interrupted",
            hint: INTERRUPT_HINTS.nothingDelivered,
          });
        }
        if (decision === "held") {
          /**
           * 034 FR-515: the owner pressed Stop on the page, so the worker raised no card. The same
           * answer the worker gives every other call of a held session, word for word - and given
           * here, before a file is opened or a directory written.
           */
          log("agent.upload.consent-held");
          return refuse({ callId, outcome: "stopped", reason: "owner-held", hint: HELD_HINT });
        }
        if (decision === "busy") {
          /**
           * The owner was already being asked something else (S3 review F3).
           *
           * The card was never raised, so nothing was interrupted and nothing was declined: the
           * worker holds one question at a time and two sessions can meet on one owner. It is
           * the word every other tool of this product answers that situation with, and the one
           * an agent already knows means "make the call again in a moment".
           */
          log("agent.upload.consent-busy");
          return refuse({ callId, outcome: "busy", reason: "prompt-pending" });
        }
        if (decision === "link-lost") {
          // The link went away between the resolution and the question. Nothing was asked and
          // nothing was sent, which is what `bridge-lost` already says everywhere else here.
          log("agent.upload.consent-unsent");
          return refuse({ callId, outcome: "failed", reason: "bridge-lost" });
        }
        if (decision === "unavailable") {
          // No worker that could ask, so 0.5.0's refusal stands - in the word that says *why* the
          // owner was not asked, which is the one thing they can do something about (FR-195).
          log("agent.upload.refused", resolved.code);
          return refuse({ callId, outcome: "denied", reason: "upload-outside-allowed-directories" });
        }
        const outside = resolved.outside;
        if (decision === "always") {
          /**
           * Not every parent is a directory (S3 review F7).
           *
           * A file at `D:\` or on a share root has the whole drive or the whole share for a
           * parent, and remembering that would answer every future question about everything on
           * it. Those files are uploaded the way "this time" uploads them - by path, for this
           * call - and the agent is told why, in the sentence both ends share.
           */
          const { remember, onceOnly } = splitRememberableDirectories(outside);
          if (onceOnly.length > 0) {
            log("agent.upload.root-directory", String(onceOnly.length));
            uploadHint = UPLOAD_HINTS.rootNotRemembered;
          }
          // Written before the upload proceeds, and the re-resolution below reads the file back:
          // what the owner is promised is that the list they saw is the list the host will use.
          const change =
            remember.length > 0
              ? await uploadRoots.add(remember.map((file) => file.directory))
              : { written: true, refused: [] };
          /**
           * Nothing written and nothing refused is a list that already held every directory (security
           * review 2026-11-05 C1): another session's "always" landed while this card stood. The list
           * is what the owner was promised, so the upload goes ahead; only a refusal is a failure.
           */
          if (!change.written && change.refused.length > 0) {
            /**
             * The owner said yes and the file would not take it (S3 review F2).
             *
             * Answered in its own word rather than falling through to the roots refusal below:
             * that one means this browser cannot ask the question at all, and telling an agent
             * to have the owner reinstall an extension - over a config file that could not be
             * renamed over - sends the person to fix the one thing that was working. The store's
             * own refusal is the only statement of *why*, so it rides along as the hint.
             */
            log("agent.upload.roots-unchanged");
            return refuse({
              callId,
              outcome: "denied",
              reason: "upload-directory-not-recorded",
              hint: uploadNotRecordedHint(change.refused),
            });
          }
          resolved = await resolveUploadFiles(
            paths,
            await readUploadConfig(),
            // The files on a root the list will never carry are admitted by name for this call,
            // exactly as "this time" admits them (S3 review F7).
            onceOnly.length === 0 ? undefined : { allowFiles: onceOnly.map((file) => file.path) },
          );
        } else {
          // "These files, this once": exactly the paths on the card, for this call and no other.
          resolved = await resolveUploadFiles(paths, await readUploadConfig(), {
            allowFiles: outside.map((file) => file.path),
          });
        }
      }
      if (!resolved.ok) {
        // The code, never the path: the log says which rule refused, not what the owner has on disk.
        log("agent.upload.refused", resolved.code);
        return refuse({
          callId,
          outcome: "denied",
          // A file still outside the list after the owner said yes is a list that could not be
          // written; the word stays the one that means "not in the allowed directories".
          reason: resolved.code === "outside-roots" ? "upload-outside-allowed-directories" : resolved.reason,
        });
      }
      const { paths: _dropped, ...rest } = args;
      return {
        ok: true,
        args: { ...rest, files: resolved.files },
        ...(uploadHint === undefined ? {} : { hint: uploadHint }),
      };
    }
    /**
     * The other tool whose arguments change on this side of the link (013 US1, FR-169, FR-172).
     *
     * `file_upload`'s shape exactly, with the disk swapped for this session's own memory: the agent
     * names a picture it was handed, the browser is handed bytes, and the id does not exist on the
     * far side. Both of FR-172's refusals are decided here, before the call crosses - so a picture
     * the host cannot resolve never raises a consent card and never touches a page.
     */
    const request = agentUploadImageRequestSchema.safeParse(args);
    if (!request.success) {
      // The MCP input schema cannot carry "exactly one of ref / coordinate", nor the file-name
      // rule, so this is where both become a refusal - and the kind, never the arguments, is what
      // the log gets.
      log("agent.upload-image.refused", "invalid-arguments");
      return refuse({ callId, outcome: "failed", reason: "invalid-arguments" });
    }
    const { imageId, ref, coordinate, filename, tabId: target } = request.data;
    // 018 T507 M1: asked for by the browser this call runs in; a picture another browser took is an
    // id never issued here. No link at all names no browser, which no tagged picture matches.
    const held = screenshots.take(imageId, callLinks.get(callId)?.browser.browserId ?? "");
    if (held.kind === "unknown") {
      log("agent.upload-image.refused", "unknown-image-id");
      return refuse({
        callId,
        outcome: "denied",
        // Two different facts for two different next moves: this session never gave out that id,
        // so quoting it again - or waiting - will not help.
        reason: "unknown-image-id; take a new screenshot and quote its imageId",
      });
    }
    if (held.kind === "gone") {
      log("agent.upload-image.refused", held.why);
      return refuse({
        callId,
        outcome: "denied",
        reason: `image-no-longer-available (${held.why}); take a new screenshot`,
      });
    }
    return {
      ok: true,
      args: {
        tabId: target,
        target: ref === undefined ? { coordinate } : { ref },
        // An unnamed picture is named after the type of the bytes it is (R-281); a name the agent
        // gave is kept as written.
        file: {
          name: filename ?? defaultScreenshotFileName(held.file.type),
          type: held.file.type,
          bytesBase64: held.file.bytesBase64,
        },
      },
    };
  }

  /**
   * A batch's upload steps, put through `prepareUpload` before the batch crosses (015 FR-210 -
   * FR-214, contracts/batch-upload.md, R-200).
   *
   * The standalone check itself, not a copy of it: each upload step in step order, each awaited
   * before the next - one question at a time, all of them before the first step runs, so a "no"
   * refuses a batch nothing of which has happened (D-015-5). The first refusal answers the batch in
   * the standalone words with the step named, and nothing is sent.
   *
   * Every question is raised under the batch's own call id, which is what an interrupt, a stop and
   * the waiting ticks name (FR-214). So an interrupt while a step's question stands is answered
   * exactly as a standalone one - `owner-interrupted` with "nothing delivered", which is true of the
   * whole batch: it has not left this process - and it carries its step like every other refusal
   * here, because the rule that names the step does not pick and choose.
   *
   * An `always` for one step is written before the next is resolved (R-200 §3): that is the owner's
   * own decision taking effect, so a later step in the directory they just allowed is not asked.
   */
  async function prepareBatchUploads(callId: string, args: Record<string, unknown>): Promise<PreparedUpload> {
    const rawSteps: unknown[] = Array.isArray(args.steps) ? args.steps : [];
    if (!rawSteps.some(isUploadStep)) {
      // Nothing to check: the batch crosses exactly as the agent wrote it, as it always has.
      return { ok: true, args };
    }
    if (!agentToolArgSchemas.browser_batch.safeParse(args).success) {
      // The MCP input schema already holds a batch to this shape; this is the backstop for the one
      // thing a malformed batch would otherwise do here - carry its paths across unread (FR-213).
      log("agent.batch.refused", "invalid-arguments");
      return { ok: false, response: { callId, outcome: "failed", reason: "invalid-arguments" } };
    }
    const tabId = args.tabId as number;
    const steps: unknown[] = [];
    let hint: string | undefined;
    let totalChars = 0;
    for (const [index, step] of rawSteps.entries()) {
      if (!isUploadStep(step)) {
        steps.push(step);
        continue;
      }
      // Checked on the batch's tab, which is the tab the worker will parse it with, and handed back
      // without it: a step that names a tab is one the contract refuses (agentBatchStepSchema).
      const prepared = await prepareUpload(callId, step.tool, { ...step.args, tabId });
      if (!prepared.ok) {
        const { response } = prepared;
        log("agent.batch.upload-refused", String(index + 1));
        const neverIssued = step.tool === "upload_image" && response.reason?.startsWith("unknown-image-id") === true;
        return {
          ok: false,
          response: {
            ...response,
            reason: `step ${index + 1}: ${response.reason ?? ""}`,
            ...(neverIssued
              ? {
                  hint:
                    response.hint === undefined
                      ? BATCH_UPLOAD_HINTS.laterCall
                      : `${response.hint} ${BATCH_UPLOAD_HINTS.laterCall}`,
                }
              : {}),
          },
        };
      }
      const { tabId: _batchTab, ...stepArgs } = prepared.args;
      totalChars += uploadedChars(stepArgs);
      hint ??= prepared.hint;
      steps.push({ ...step, args: stepArgs });
    }
    /**
     * One frame carries the whole batch, and the per-call bound exists because of that frame
     * (R-200 §4). Checked after every step, because only then is the content known - so an owner
     * may have been asked, and an `always` written, for a batch refused here; that is their own
     * decision about a directory, and it stands.
     */
    if (totalChars > AGENT_UPLOAD_MAX_BASE64_CHARS) {
      log("agent.batch.refused", "batch-upload-too-large");
      return {
        ok: false,
        response: {
          callId,
          outcome: AGENT_015_REASON_OUTCOMES["batch-upload-too-large"],
          reason: "batch-upload-too-large",
          hint: BATCH_UPLOAD_HINTS.split,
        },
      };
    }
    return { ok: true, args: { ...args, steps }, ...(hint === undefined ? {} : { hint }) };
  }

  /**
   * The link each call in progress runs on, by call id (018 R-272) - the key every frame about a
   * call already carries - so the upload question, like the call itself, goes to that browser alone.
   */
  const callLinks = new Map<string, BrowserLink>();

  /**
   * The routing of the call before this one (FR-043, T513).
   *
   * Routing reads the directory, and two reads started together can finish in either order - so a
   * call routed on its own read could reach the router ahead of one the agent sent before it, and
   * of two calls on one tab the *first* was told `busy` while the second ran. Each call is routed
   * once the one before it has been, which keeps them in the order they arrived, as 0.10.0 placed
   * them. Only the routing waits: a call held by the owner (pairing, a directory question) holds
   * nothing up behind it.
   */
  let routingTail: Promise<unknown> = Promise.resolve();

  /**
   * One call: routed to its browser first (018 R-278 (3)), then placed on that browser's link alone.
   * The link is returned so a `session-ended` is reopened where it was said.
   */
  async function routeAndPlace(
    tool: AgentToolName,
    args: Record<string, unknown>,
    extra?: ToolCallExtra,
  ): Promise<{ response: AgentNativeResponse; link?: BrowserLink }> {
    const callId = randomBytes(8).toString("hex");
    const routing = routingTail.then(() => routeCall(callId, args));
    routingTail = routing.catch(() => undefined);
    const routed = await routing;
    if (!routed.ok) {
      return { response: routed.response };
    }
    const { link } = routed;
    // Counted until answered, so a switch away from this browser closes the link only after this
    // call has finished on it (R-272).
    link.activeCalls += 1;
    callLinks.set(callId, link);
    try {
      const response = await placeCall(link, callId, tool, args, extra);
      recordIssuedTabIds(link.browser.browserId, tool, args, response);
      answeredBy.set(response, link.browser.browserId);
      return { response, link };
    } finally {
      callLinks.delete(callId);
      // 031 R-453: a client question about a call that has its answer is a question about nothing.
      terminalConsent.callEnded(callId);
      link.activeCalls -= 1;
      closeIfDrained(link);
    }
  }

  async function placeCall(
    link: BrowserLink,
    callId: string,
    tool: AgentToolName,
    args: Record<string, unknown>,
    extra?: ToolCallExtra,
  ): Promise<AgentNativeResponse> {
    // The one place a pairing request is raised (004 FR-059a): the first call of a session, the
    // first after a link dropped (which discarded the answer given on the old one), and the next
    // after the bound withdrew one (FR-059) - the owner was away for the last call, not for the
    // session. A no-op while an exchange is open or answered. Every call waits on the answer below
    // before it touches anything the answer decides: the screenshot cache (R-184) and what the
    // worker can be asked (R-187). 018 FR-275: the exchange is this browser's own; a pairing given
    // in another browser answers nothing here.
    requestPairing(link);
    const pairingOutcome = await awaitPairing(link, extra);
    if (pairingOutcome === "not-admitted") {
      // 019 R-321: a panel server's refusal, in its own words - it was never paired.
      return { callId, outcome: "denied", reason: "not-admitted", hint: PANEL_NOT_ADMITTED_HINT };
    }
    if (pairingOutcome !== "paired") {
      return {
        callId,
        outcome: pairingOutcome === "timed-out" ? "timed-out" : "denied",
        // FR-059's own words for the two facts: nobody answered, or the owner said no.
        reason: pairingOutcome === "timed-out" ? "not-paired: no answer" : "not-paired",
        // 011 FR-146: nobody answered *because the card was in a panel nobody had opened*, which
        // is the one case where there is something the person can do about it.
        ...(pairingOutcome === "timed-out" && link.pairingPanelClosed ? { hint: ATTENTION_SENTENCES.pairing } : {}),
        // 003 FR-032a: the same `not-paired`, and what the agent may do next - which for a
        // decline and an unpair are opposite instructions.
        ...(pairingOutcome === "declined" ? { hint: PAIRING_REFUSAL_HINTS.declined } : {}),
        ...(pairingOutcome === "unpaired" ? { hint: PAIRING_REFUSAL_HINTS.unpaired } : {}),
      };
    }
    /**
     * 011: this call is reachable by a progress notification for as long as it is outstanding.
     *
     * Registered for every call, not only the ones that end up waiting on the owner, because which
     * ones those are is decided in the worker - a click on an `ask` site raises a card, the same
     * click on a `skip-checks` site does not - and the frame that says so names the call by id.
     *
     * Before the `file_upload` branch, not after it (S3 review F1): the directory question waits
     * *here*, in this process, before the call has crossed the link - so a token registered on the
     * way out would be registered after the one wait it was needed for had already ended, and every
     * tick about it would arrive at a call this map had never heard of. The `finally` below covers
     * the whole of the call, which is the whole of the time a tick can be about it.
     */
    const progressToken = extra?._meta?.progressToken;
    if (extra && progressToken !== undefined) {
      callProgress.set(callId, { extra, token: progressToken });
    }
    try {
      /**
       * What this call has to tell the agent beside its own result (014 FR-186, S3 review F7).
       *
       * One slot, filled before the call crosses the link and merged into the answer afterwards:
       * the only thing that fills it today is an `always` the host would not write down, and that
       * is a fact about a call that then *succeeds* - so it cannot ride on a refusal.
       */
      let uploadHint: string | undefined;
      /**
       * 017 FR-265, R-251: the tool is listed before pairing says which extension answers, so a
       * worker that never advertised `site-plan` is answered here - checked rather than discovered,
       * as `askUploadConsent` checks `upload-consent` - and is sent nothing: no card, no grant.
       */
      if (tool === "propose_sites" && !link.workerFeatures.has(SITE_PLAN_FEATURE)) {
        log("agent.site-plan.unsupported");
        return { callId, outcome: "unavailable", ...SITE_PLAN_UNAVAILABLE };
      }
      if (tool === "file_upload" || tool === "upload_image") {
        const prepared = await prepareUpload(callId, tool, args);
        if (!prepared.ok) {
          return prepared.response;
        }
        args = prepared.args;
        uploadHint = prepared.hint;
      }
      // 015 FR-210: a batch's upload steps get the same check, before the batch crosses the link.
      if (tool === "browser_batch") {
        const prepared = await prepareBatchUploads(callId, args);
        if (!prepared.ok) {
          return prepared.response;
        }
        args = prepared.args;
        uploadHint = prepared.hint;
      }
      // The tab travels as a field of the frame as well as inside the arguments, because it is what
      // the router's one-call-per-tab rule is keyed by (FR-043). A tool that names no tab concerns no
      // page and does not contend with anything.
      const tabId = typeof args.tabId === "number" ? args.tabId : undefined;
      const response = await link.router.call({
        callId,
        // 004 S1: every call frame names its session now, so the relay can route several servers'
        // calls through one worker. The session id is the one the server already minted at
        // `initialize`; S1 is the slice that makes the relay and the worker act on it.
        sessionId,
        tool,
        ...(tabId === undefined ? {} : { tabId }),
        args,
      });
      log("agent.call.completed", response.outcome);
      // The worker's own hint wins: it is about what happened to the *page*, and this one is about
      // what this process did not write down (S3 review F7).
      return uploadHint === undefined || response.hint !== undefined ? response : { ...response, hint: uploadHint };
    } finally {
      callProgress.delete(callId);
    }
  }

  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    displayName = client?.name ?? displayName;
    initialized = true;
    log("agent.mcp.initialized", displayName);
    deriveSessionLabel();
    // The link is dialled now, because the greeting carries the client's name; the owner is asked
    // nothing until a tool call needs the pairing (004 FR-059a). 018 R-278 (1): dialled only to the
    // browser this session resolves to, and resolved again on the dial cadence until it is bound.
    void supervise();
    supervisor = setInterval(() => void supervise(), dialRetryMs());
    (supervisor as { unref?: () => void }).unref?.();
  };

  await server.connect(new StdioServerTransport());

  return {
    close(): Promise<void> {
      // Every exit path leads here - stdin closing, a signal, a test - and the announcement below
      // must be made once. A second caller waits on the first rather than sending a second `stop`.
      closing ??= (async () => {
        clearInterval(supervisor);
        // 018 FR-274: an open in-browser choice ends with the session; its cards are withdrawn.
        activeChoice?.supersede();
        terminalConsent.closeAll();
        for (const link of links.values()) link.router.failAll("failed", "server-closing");
        for (const link of [...links.values()]) {
          link.closed = true;
          /**
           * The one frame that says the *agent session* is over (M4 Part A).
           *
           * The worker cannot infer it: a socket closing is what a relay restart looks like too,
           * and treating that as the end would strand the session's tab group behind an id the
           * reconnect still uses. So the process that knows - this one - says so, and only then
           * lets the link go. `close()` waits for the socket, so the frame is not lost to the exit.
           *
           * 015 FR-216: an exchange still open is withdrawn first, so the card leaves the panel with
           * the session rather than outliving the agent that raised it.
           */
          if (link.pairingPending) {
            withdrawPairing(link, link.pairingRequestId);
          }
          link.dial?.send({ type: "stop", sessionId });
          await link.dial?.stop();
        }
        await server.close();
      })();
      return closing;
    },
  };
}

const running = await startAgentMcpServer();

/**
 * `stdin` closing is how an MCP client says the session is over. The worker is told before the link
 * goes, so it releases this session's tabs instead of waiting out a relay that never comes back.
 */
process.stdin.on("close", () => {
  void running.close().finally(() => process.exit(0));
});

/**
 * The other way an agent ends a session: the owner interrupts the terminal it is running in.
 *
 * Windows delivers `SIGINT` to a process with a console and `SIGBREAK` on a close; neither runs the
 * shutdown above by itself, so without these the session would end with no `stop` frame and the
 * worker would keep the group marked "Agent" for an agent that is gone.
 */
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) {
  process.on(signal, () => {
    void running.close().finally(() => process.exit(0));
  });
}
