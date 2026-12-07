import {
  AGENT_ACTIVITY_KEPT,
  AGENT_EFFECT_TOOL_NAMES,
  AGENT_SESSION_COLOURS,
  AGENT_SESSION_GRANTS_SHOWN,
  HELD_HINT,
  INTERRUPT_HINTS,
  isRootDirectory,
  type AgentActivityItem,
  type AgentBridgeDiagnostics,
  type AgentNotice,
  type AgentNativeRequest,
  type AgentNativeResponse,
  type AgentPanelMessage,
  type AgentPanelState,
  type ConversationPanelCommand,
  type ConversationPanelState,
  type AgentPanelTab,
  type AgentToolName,
  type SiteMode,
} from "@hallpass/contracts";
import { activateWorkspace } from "../chrome-adapters/action-entry.js";
import { setAttention } from "../chrome-adapters/action-badge.js";
import { downloadFile, watchDownloadChanged, watchDownloadCreated } from "../chrome-adapters/downloads.js";
import { createOffscreenAdapter } from "../chrome-adapters/offscreen.js";
import { injectAgentContent } from "../chrome-adapters/scripting.js";
import { getTabLoadState, getTabSnapshot, queryTabSnapshots, watchTabUpdates } from "../chrome-adapters/tabs.js";
import { getWindowFacts, setWindowState } from "../chrome-adapters/windows.js";
import { reportTestDiagnostic } from "../diagnostics.js";
import {
  connectAgentNativeHost,
  createAgentBridge,
  type AgentBridge,
  type AgentBridgeStatus,
  type AgentPortLike,
} from "./agent-bridge.js";
import { createAgentTabManager, type AgentTab, type AgentTabManager } from "./agent-tab-manager.js";
import { createDownloadObserver, downloadSourceOrigin, type DownloadHolder } from "./download-observer.js";
import { createGroupPresenter } from "./group-presenter.js";
import { createActivityWatch } from "./agent-activity-watch.js";
import {
  createPairingController,
  readPairingState,
  watchPairingState,
  writePairingState,
  type PairingController,
  type PairingState,
  type PairingWaitingTick,
} from "./pairing-controller.js";
import { createSiteModeStore, defaultSiteModeStoreDeps, siteOfUrl, type SiteModeStore } from "./site-mode-store.js";
import { chromeTransitionStore } from "./transition-store.js";
import {
  applyTransition,
  beginTransitionState,
  clearPending,
  hintWithTransitionNotice,
  noteKnownOrigin,
  type TransitionLookups,
} from "./agent-tools/transitions.js";
import { createAgentBatch } from "./agent-tools/batch.js";
import {
  createAgentSessionContext,
  type AgentSessionContext,
  type AgentSessionContexts,
} from "./agent-tools/context.js";
import { createAgentDiagnostics } from "./agent-tools/diagnostics.js";
import { createAgentDialogs } from "./agent-tools/dialogs.js";
import { createAgentDownloadTools } from "./agent-tools/downloads.js";
import { IDLE_DETACH_ALARM, createInputAttachments, enableFocusEmulation } from "./agent-tools/input.js";
import {
  createAgentIndicator,
  isAgentAnnounceMessage,
  type IndicatorMessage,
  type PillKind,
  type PillMode,
} from "./agent-tools/indicator.js";
import { createHoldStore, type SessionHold } from "./hold-store.js";
import { createPillEdgeStore, isPillEdge, type PillEdge } from "./pill-edge-store.js";
import { createAgentEffects } from "./agent-tools/effects.js";
import { createAgentPageBindings } from "./agent-tools/page-binding.js";
import { createStatedPlans } from "./agent-tools/plans.js";
import {
  createAgentPromptController,
  noAnswerResponse,
  type AgentPromptController,
  type PromptEnding,
  type PromptWaitingTick,
} from "./agent-tools/prompts.js";
import { summariseToolCall } from "./agent-tools/summaries.js";
import {
  BROKER_GREETING_WINDOW_MS,
  createConversationRelay,
  type ConversationLinkFrame,
  type SettingsBrokerCommand,
  type SettingsReplyTarget,
} from "./conversation-relay.js";
import { removeRetiredAgentChoices } from "./retired-choices.js";
import { createPanelConsentStore } from "./panel-consent.js";
import { createPanelTokens, isPanelAgentId, panelAgentId } from "./panel-sessions.js";
import { createAgentReads } from "./agent-tools/reads.js";
import { createAgentRecordingTools } from "./agent-tools/recording.js";
import { createActionContext } from "./recording/action-context.js";
import { describeAction } from "./recording/action-label.js";
import { captureFrame } from "./recording/frame-capture.js";
import { createPanelPageGuard } from "./panel-page-guard.js";
import { createRecorder, sessionRecordingStore, type AgentRecorder } from "./recording/recorder.js";
import { createWindowRestorer, sessionWindowRestoreStore } from "./window-restore.js";
import { createViewportEmulation, sessionViewportStore } from "./viewport-emulation.js";
import { sessionBrowserRun } from "./browser-run.js";
import { localBrowserIdentity } from "./browser-identity.js";
import { createBrowserChoiceController, type BrowserChoiceWaitingTick } from "./browser-choice-controller.js";
import { normalizeBrowserName } from "../browser-name.js";
import { defaultBrowserNames } from "@hallpass/domain";
import { createAgentStopSignals, STEP_SEPARATOR, type AgentToolRequest } from "./agent-tools/stop.js";
import { pointerCaption, type PointerStepMessage } from "./agent-tools/pointer-captions.js";
import { createAgentTabTools } from "./agent-tools/tabs.js";
import { createAgentUpload } from "./agent-tools/upload.js";
import { createAgentWait } from "./agent-tools/wait.js";
import { createAgentSitePlanRunner, type AgentSitePlanApproval } from "./agent-tools/site-plan.js";
import { createSitePlanStore, SITE_PLAN_NOT_RECORDED, type SessionSitePlan } from "./site-plan-store.js";
import { AGENT_SESSION_GRANT_READ_BOUND_MS, createSessionGrantStore } from "./session-grant-store.js";
import {
  diagnosticsGrantsFrom,
  pageActionGrantsFrom,
  scriptsGrantsFrom,
  type DiagnosticsGrants,
  type PageActionGrants,
  type ScriptsGrants,
} from "./agent-tools/page-action-grants.js";
import { createScreenshotSpaceStore } from "./screenshot-space-store.js";
import { shownText } from "./shown-text.js";

/**
 * The agent path's composition root (003/T013, T018).
 *
 * It exists so `index.ts` can start the bridge without knowing what the bridge is made of, and so
 * the agent path is reachable from exactly one place: the `agent` build. The remote path of 001/002
 * is untouched by anything here.
 *
 * The order of authority is the point of this file: the transport decides nothing, the pairing
 * controller decides who may call, and the tab manager decides which tabs a call may name. A tool
 * request passes all three before it is answered.
 */

/**
 * The alarm that retries a connection the worker could not make (FR-033).
 *
 * An MV3 worker is torn down between events, so a `setTimeout` retry dies with it and the bridge
 * would stay down until something else happened to wake the worker. An alarm both survives the
 * teardown and wakes the worker to run the retry, which is the whole reason the `alarms` permission
 * is in the agent profile.
 *
 * It is the *backstop* and nothing more (004/T096a, evidence G2). An alarm cannot fire inside
 * FR-057's ten seconds - a minute is Chrome's floor - so the awake worker's fast re-open in
 * `agent-bridge.ts` is what restores a link, and this is what covers the stretch in which there is
 * no worker to run that timer.
 */
export const AGENT_RETRY_ALARM = "hallpass-bridge-retry";

/** The retry's cadence; the bridge's own fast re-open in an awake worker is what meets FR-057. */
export const AGENT_RETRY_PERIOD_MINUTES = 1;

/**
 * The alarm that keeps the worker alive while the link is up (004/T169).
 *
 * A worker holding an open native port but exchanging nothing on it is idle as far as MV3 is
 * concerned, and thirty quiet seconds evict it - which is exactly the shape of an owner reading a
 * pairing prompt, or of a call held for their answer. Chrome then closes the native port, the host
 * exits with it, the pending prompt is dropped (`onStatusChange` below, by design), and the agent's
 * server re-dials a fresh relay and asks all over again. Measured in the attach-mode family: the
 * relay pid changing in the middle of a twenty-second wait, in the server's own log.
 *
 * A repeating alarm is the one event a worker can give itself: each firing resets the idle clock.
 * Both reference extensions keep their worker alive this way, at Chrome's half-minute floor (the
 * minimum since Chrome 120); so does this one, for as long as the link is up. When it is not, the
 * retry alarm above takes over, so the two never run together.
 */
export const AGENT_HEARTBEAT_ALARM = "hallpass-bridge-heartbeat";

/** Chrome's floor for a repeating alarm, and the cadence both references use. */
export const AGENT_HEARTBEAT_PERIOD_MINUTES = 0.5;

/**
 * The alarm that closes the 15 s reconciliation window after a relay started (004 US2).
 *
 * An alarm rather than a `setTimeout` for the same reason the retry is one: the window is fifteen
 * seconds of an agent doing nothing, which is exactly when MV3 evicts the worker, and a timer would
 * go with it - leaving every session of the *previous* relay marked on the owner's tab strip for
 * ever. The alarm wakes a fresh worker instead, and the fresh worker reads `chrome.storage.session`
 * rather than its own memory, so it can finish a window it did not start.
 */
export const AGENT_RECONCILE_ALARM = "hallpass-reconcile";

/** R-111's bound. Chrome may fire an alarm late, which delays the release and never skips it. */
export const AGENT_RECONCILE_SECONDS = 15;

/**
 * How long an `always` waits for the host to place the call it answered (014 FR-194).
 *
 * The host writes the directory down after it has the answer and only then places the call, so the
 * call arriving is the proof the write happened and is when the list is asked for. A host that
 * could not write never places it; after this bound the list is asked for anyway, read after the
 * host's attempt, so the panel can say what never reached it (S3 review F2). The write is one
 * atomic temp-and-rename, milliseconds, so the bound is generous rather than tight.
 */
export const UPLOAD_ROOTS_RECORD_WAIT_MS = 3_000;

/**
 * What a *trusted* click on the in-page indicator's control produces (004/T108, FR-062, R-117).
 *
 * The page half is in `content-runtime/indicator.ts`; this is the only shape the worker answers.
 * `tabId` is never how the worker learns which tab sent it - Chrome's own `sender.tab` says that -
 * and a body that names a different tab is refused rather than corrected (see `focusMainTab`).
 */
type FocusMainMessage = { type: "ui.agent.focus-main"; tabId?: number };

function isFocusMainMessage(message: unknown): message is FocusMainMessage {
  if (!message || typeof message !== "object") return false;
  const candidate = message as Partial<FocusMainMessage>;
  if (candidate.type !== "ui.agent.focus-main") return false;
  return candidate.tabId === undefined || typeof candidate.tabId === "number";
}

/**
 * 034 R-517 (contracts/pill-messages.md): a trusted press on the pill's Stop or Resume. The body is
 * the type and nothing else - no session, no tab - so the worker decides everything from Chrome's
 * own attribution of the sender (R-522).
 */
type PillPressType = "ui.agent.pill-stop" | "ui.agent.pill-resume" | "ui.agent.pill-hold";

/** 045 R-601: the answer to a press; `outcome: "nothing"` is a Stop that found the session idle. */
type PillPressAnswer = { accepted: boolean; outcome?: "nothing" };

/** Whether the listener answers this message at all: the three press types (045 adds the hold), whatever else they carry. */
function isPillPressType(message: unknown): message is { type: PillPressType } {
  if (!message || typeof message !== "object") return false;
  const type = (message as { type?: unknown }).type;
  return type === "ui.agent.pill-stop" || type === "ui.agent.pill-resume" || type === "ui.agent.pill-hold";
}

/**
 * 035 R-529 (contracts/pill-messages.md): a trusted press on the pill's move control. The body names
 * the edge the control shows and nothing else; the tab is only ever Chrome's `sender.tab.id`.
 */
type PillMovePress = { type: "ui.agent.pill-move"; to: PillEdge };

function isPillMoveType(message: unknown): message is { type: "ui.agent.pill-move" } {
  return !!message && typeof message === "object" && (message as { type?: unknown }).type === "ui.agent.pill-move";
}

/** 035 R-527: a trusted press on the pill's "Open side panel"; the body is the type and nothing else. */
function isPillOpenType(message: unknown): message is { type: "ui.agent.pill-open-panel" } {
  return !!message && typeof message === "object" && (message as { type?: unknown }).type === "ui.agent.pill-open-panel";
}

/** What the worker is told about the sender of a content-script message; Chrome fills it in. */
type ContentMessageSender = { id?: string | undefined; tab?: { id?: number | undefined } | undefined };

/**
 * Where the last few native-port drops are kept, with Chrome's reason for each (004/T169).
 *
 * `chrome.storage.session`, for the two readers that need it: the attach-mode gate, which reads
 * the worker's storage over its socket when a journey fails, and a fresh worker after an eviction,
 * which still finds what its predecessor saw. The agent build prints no diagnostics, so without
 * this a port that closes while its host is alive - measured, 1 in 3 family runs - has no witness.
 */
export const AGENT_BRIDGE_DISCONNECTS_KEY = "agentBridgeDisconnects";

/** How many drops are kept; a link that flaps for an hour must not fill the session area. */
export const AGENT_BRIDGE_DISCONNECTS_KEPT = 5;

/**
 * One drop as the ring keeps it. `worker` names the worker *instance* that saw it and `relay` the
 * host pid that instance had last been greeted by: two instances alive at once - each opening its
 * own host, each host superseding the other's - is the shape the family's reds have (T169), and only
 * an instance id in the record can tell it from one instance dropping and re-opening.
 */
export type AgentBridgeDisconnect = { at: string; reason?: string; worker?: string; relay?: number };

/** This worker instance's name for the ring above; a fresh worker gets a fresh one. */
const WORKER_INSTANCE_ID = `w-${Math.random().toString(36).slice(2, 8)}`;

/** The pid of the relay that last greeted this instance, for the ring. */
let lastRelayPid: number | undefined;

/** Where that relay said its record is (006 FR-082), when it said; kept exactly as `lastRelayPid` is. */
let lastRecordPath: string | undefined;

/**
 * The greetings ring (T169): `{ at, worker, relay, record? }` for the last few `relay-started`
 * frames - `record` being the path the relay named, present only when the greeting carried one.
 */
export const AGENT_BRIDGE_GREETINGS_KEY = "agentBridgeGreetings";

/** One writer at a time: two drops in quick succession must not read the same ring and lose one. */
let bridgeDisconnectWrites: Promise<void> = Promise.resolve();

/**
 * Queues one ring write behind the previous. The stored chain is the *settled* one (review B121
 * #2): a write that rejects still rejects for its own caller, but the next write starts from a
 * resolved link rather than inheriting the rejection and never running.
 */
function queueRingWrite(work: () => Promise<void>): Promise<void> {
  const next = bridgeDisconnectWrites.then(work);
  bridgeDisconnectWrites = next.catch(() => undefined);
  return next;
}

function recordBridgeGreeting(relayPid: number, recordPath: string | undefined): Promise<void> {
  const at = new Date().toISOString();
  return queueRingWrite(async () => {
    const area = typeof chrome !== "undefined" ? chrome.storage?.session : undefined;
    if (!area) return;
    const raw = (await area.get([AGENT_BRIDGE_GREETINGS_KEY])) as Record<string, unknown>;
    const kept = Array.isArray(raw[AGENT_BRIDGE_GREETINGS_KEY]) ? (raw[AGENT_BRIDGE_GREETINGS_KEY] as unknown[]) : [];
    const entry = { at, worker: WORKER_INSTANCE_ID, relay: relayPid, ...(recordPath === undefined ? {} : { record: recordPath }) };
    await area.set({ [AGENT_BRIDGE_GREETINGS_KEY]: [...kept, entry].slice(-AGENT_BRIDGE_DISCONNECTS_KEPT) });
  });
}

function recordBridgeDisconnect(reason: string | undefined): Promise<void> {
  const at = new Date().toISOString();
  return queueRingWrite(async () => {
    const area = typeof chrome !== "undefined" ? chrome.storage?.session : undefined;
    if (!area) return;
    const raw = (await area.get([AGENT_BRIDGE_DISCONNECTS_KEY])) as Record<string, unknown>;
    const kept = Array.isArray(raw[AGENT_BRIDGE_DISCONNECTS_KEY])
      ? (raw[AGENT_BRIDGE_DISCONNECTS_KEY] as AgentBridgeDisconnect[])
      : [];
    const entry: AgentBridgeDisconnect = {
      at,
      ...(reason === undefined ? {} : { reason }),
      worker: WORKER_INSTANCE_ID,
      ...(lastRelayPid === undefined ? {} : { relay: lastRelayPid }),
    };
    await area.set({ [AGENT_BRIDGE_DISCONNECTS_KEY]: [...kept, entry].slice(-AGENT_BRIDGE_DISCONNECTS_KEPT) });
  });
}

/**
 * Where the host's `mcp-server.js` is (047 FR-693, R-618): the last location a relay reported, in
 * `chrome.storage.local` so it outlives the browser. The one fact the panel needs to print the exact
 * command that registers the server with an agent; this worker cannot see the host's folder itself.
 */
export const AGENT_MCP_SERVER_PATH_KEY = "agentMcpServerPath";

/** The write in flight, so a diagnostics read right after a greeting sees the value it carried. */
let mcpServerPathWrite: Promise<void> = Promise.resolve();

function rememberMcpServerPath(path: string): Promise<void> {
  const area = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!area) return Promise.resolve();
  const next = mcpServerPathWrite.then(() => area.set({ [AGENT_MCP_SERVER_PATH_KEY]: path }));
  mcpServerPathWrite = next.catch(() => reportTestDiagnostic("agent.bridge.mcp-path-write-failed"));
  return mcpServerPathWrite;
}

async function readMcpServerPath(): Promise<string | undefined> {
  await mcpServerPathWrite;
  const area = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
  if (!area) return undefined;
  const raw = (await area.get([AGENT_MCP_SERVER_PATH_KEY]).catch(() => ({}))) as Record<string, unknown>;
  const value = raw[AGENT_MCP_SERVER_PATH_KEY];
  // Bounded as the contract is: a stored value that would not parse is not projected.
  return typeof value === "string" && value.length > 0 && value.length <= 4096 ? value : undefined;
}

/**
 * The bridge facts the not-connected page folds away (006 FR-082), read from the rings above rather
 * than from this instance's memory alone: a fresh worker after an eviction has no `lastRelayPid`,
 * but the greeting its predecessor recorded is still in the session area. The record path comes
 * the same way: the relay writes it in the host data directory the worker cannot see, and names it
 * in its greeting, so it is absent only while no greeting has carried one.
 */
async function readBridgeDiagnostics(): Promise<AgentBridgeDiagnostics> {
  const area = typeof chrome !== "undefined" ? chrome.storage?.session : undefined;
  const raw = area ? ((await area.get([AGENT_BRIDGE_GREETINGS_KEY, AGENT_BRIDGE_DISCONNECTS_KEY])) as Record<string, unknown>) : {};
  const greetings = Array.isArray(raw[AGENT_BRIDGE_GREETINGS_KEY])
    ? (raw[AGENT_BRIDGE_GREETINGS_KEY] as Array<{ relay?: number; record?: string }>)
    : [];
  const drops = Array.isArray(raw[AGENT_BRIDGE_DISCONNECTS_KEY]) ? (raw[AGENT_BRIDGE_DISCONNECTS_KEY] as AgentBridgeDisconnect[]) : [];
  const relayPid = lastRelayPid ?? greetings.at(-1)?.relay;
  const recordPath = lastRecordPath ?? greetings.at(-1)?.record;
  const mcpServerPath = await readMcpServerPath();
  const last = drops.at(-1);
  return {
    ...(relayPid === undefined ? {} : { relayPid }),
    ...(recordPath === undefined ? {} : { recordPath }),
    ...(mcpServerPath === undefined ? {} : { mcpServerPath }),
    ...(last === undefined ? {} : { lastDisconnect: { at: last.at, ...(last.reason === undefined ? {} : { reason: last.reason }) } }),
  };
}

/**
 * The host of a held tab's url, for the session card; `undefined` for a url with none (a blank tab)
 * or one that is not a web page at all - `chrome://extensions` parses to a hostname, and it is not
 * a site the agent is on.
 */
/**
 * Whether an origin names a page on the web (014 FR-185, T369 review F8).
 *
 * `chrome://settings` and `chrome-extension://<id>` are origins in the browser's own URL parser,
 * and they are not sites: nothing the owner sets a mode for, nothing an agent is asked to act on.
 * The check is on the scheme rather than on a list of hosts, because that is the actual line.
 */
function isWebOrigin(origin: string): boolean {
  try {
    const { protocol } = new URL(origin);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function hostOfUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.hostname === "" ? undefined : parsed.hostname;
  } catch {
    return undefined;
  }
}

export type AgentRuntimeOptions = {
  /** Injected by tests; the real one opens the native port. */
  connectNative?: () => AgentPortLike | undefined;
  /** Injected by tests; the real one records to the offscreen document (008/T219). */
  recorder?: AgentRecorder;
  /** Injected by tests; the real one reads `chrome.runtime.lastError` inside the listener (T169). */
  disconnectReason?: () => string | undefined;
  onStatusChange?: (status: AgentBridgeStatus) => void;
  onPairingChange?: (state: PairingState) => void;
  /**
   * Injected by tests; the real one marks the toolbar icon (011 FR-152). Only the derivation below
   * decides when it is called, and it is called only when the answer changes.
   */
  setAttention?: (on: boolean) => void;
  /**
   * 019 T527: where the broker's `conversation-*` frames go once they are known to be the broker's.
   * Nothing consumes them before S5; injected by tests, which is how the filtering is observable.
   */
  onConversationFrame?: (frame: ConversationLinkFrame) => void;
  /**
   * 033 T984: injected by tests; the real one sends the step to the tab's top frame. Never awaited:
   * the caption is a mark on the page, and a page that rejects it or never answers costs the call
   * nothing (R-491).
   */
  sendPointerStep?: (tabId: number, step: PointerStepMessage) => Promise<unknown> | void;
  /** #85: injected by tests; how long a session-grant read may take before it covers nothing. */
  sessionGrantReadBoundMs?: number;
};

/**
 * Whether the toolbar icon should be marked (011 data-model "Attention state", FR-152).
 *
 * Derived, never stored: the badge is a picture of two facts the worker already holds, and a
 * remembered badge is how a worker that was evicted mid-question comes back with a mark on an icon
 * nothing is waiting behind. Both kinds of question count - a pairing card and a consent card are
 * the same situation to the person.
 *
 * 031 D-031-6, FR-473, R-454: whenever a question is pending, whoever can see a panel. A visible
 * panel used to switch the mark off; but "visible" is a panel in the focused window, not the
 * owner's eyes on it, and the owner may be answering in the terminal. `panelConnected` stays in
 * the input because the callers have it, and it no longer decides anything here.
 */
export function deriveAttention(input: {
  pairingPending: boolean;
  promptPending: boolean;
  panelConnected: boolean;
}): boolean {
  return input.pairingPending || input.promptPending;
}

/**
 * What the runtime needs of the panel port: is anybody looking, and tell me when that changes.
 *
 * "Looking" is a panel in the window the owner last focused, not any panel anywhere (fix
 * 2026-09-23, panel in another window): a panel open in another window left the badge off and the
 * card on the 45 s bound while the owner saw nothing. The panel port works that out; the runtime,
 * the pairing controller and the prompt controller only read the answer.
 */
export type AgentPanelPresence = {
  isVisible: () => boolean;
  onPresenceChange: (listener: (visible: boolean) => void) => void;
};

/** 017 R-246: defined beside its one consumer, the `propose_sites` runner. */
export type { AgentSitePlanApproval } from "./agent-tools/site-plan.js";

/**
 * The session site plan, as the runner and the panel commands reach it (017 R-246, R-248).
 *
 * The only writer of the worker's plan store. Its end paths - session end, unpair - are the
 * runtime's own and are not exposed: nothing outside the runtime ends a plan except the owner's
 * withdraw.
 */
export type AgentSitePlans = {
  /** The owner approved these origins for the session: replaces its plan (FR-260), then notifies. */
  approve(sessionId: string, origins: readonly string[]): Promise<AgentSitePlanApproval>;
  /** The owner's "withdraw site plan" (FR-259): the session's plan goes at once, then notifies. */
  withdraw(sessionId: string): Promise<void>;
  /** The session's active plan, for marking already-approved origins on a new proposal (FR-260). */
  forSession(sessionId: string): Promise<SessionSitePlan | undefined>;
};

export type AgentRuntime = {
  bridge: AgentBridge;
  /** 017: the session site plan's approvals and withdrawals (see `AgentSitePlans`). */
  sitePlans: AgentSitePlans;
  pairing: PairingController;
  tabs: AgentTabManager;
  /** The owner's per-site decisions; the panel reads and writes them through this runtime. */
  siteModes: SiteModeStore;
  /** The live `ask` prompt, which the panel shows and answers (FR-042). */
  prompts: AgentPromptController;
  status: () => AgentBridgeStatus;
  /** Everything the side panel is told, assembled in one place so the panel reads one picture. */
  projection: () => Promise<AgentPanelState>;
  /** Opens the port and arms the retry alarm listener. */
  start: () => void;
  /** The panel's Connect: try again now rather than at the next alarm. */
  connect: () => void;
  /** The panel's Unpair: forget the agent and tell any open session at once (FR-032). */
  unpair: (agentId: string) => Promise<void>;
  /** The panel's per-site list: set one site's mode. Never the diagnostics grant, which has its own. */
  setSiteMode: (site: string, mode: SiteMode) => Promise<void>;
  /** The site list's revoke (006 FR-086): forget the site's record, so the default applies again. */
  clearSiteMode: (site: string) => Promise<void>;
  /**
   * The remembered-decisions revoke (014 FR-191, FR-192): forget one ordered pair of origins.
   *
   * It takes effect at the next transition in any session, and deliberately not sooner: a session
   * that was told 繼續 keeps that answer until it ends, because the owner answered it about that
   * session's work and taking it back mid-work would refuse a call they already allowed.
   */
  clearTransition: (from: string, to: string) => Promise<void>;
  /**
   * The directory row's revoke (014 FR-192): ask the host to forget one upload directory.
   *
   * The row does not go here. Only the host can write the list, so the row goes when the host says
   * it is gone - and while it has not said so the press is remembered and made again on the next
   * link, which is what FR-192 means by a host that cannot be reached.
   */
  clearUploadRoot: (root: string) => Promise<void>;
  /**
   * The panel's rename of this browser (018 FR-268). Control characters stripped, trimmed, 1-40
   * characters or refused; stored, then sent to the relay. The owner's path only - no agent tool
   * reaches it. 024: settles with what became of it - stored and sent, refused as no name at all, or
   * not stored - so the settings page can say so; the panel ignores it and re-reads the picture.
   */
  renameBrowser: (name: string) => Promise<"renamed" | "name-refused" | "failed">;
  /**
   * The owner's answer on the "Use this browser?" card (018 FR-274): sent back on the choose link
   * once. False, and nothing sent, for a request that was withdrawn, expired or never raised.
   */
  decideBrowserChoice: (requestId: string, confirm: boolean) => boolean;
  /**
   * The session card's Stop (006 FR-087): the session ends the way a relay-named stop ends it, and
   * its in-flight `wait` or batch answers `owner-stopped` through the stops registry it is watching.
   */
  stopSessionFromOwner: (sessionId: string) => Promise<void>;
  /**
   * The session card's 中斷 (014 FR-178, FR-179): end the calls, keep the session.
   *
   * Synchronous and total by construction. It flags what is in flight and withdraws the question a
   * call may be parked on, and there is nothing to await because nothing is released - no lease,
   * no attachment, no recording, no decision. It answers how many calls it reached, so the panel
   * can say "nothing was running" without asking a second question.
   */
  interruptSession: (sessionId: string) => { interrupted: number };
  /**
   * 034 R-521: the session card's Resume - the page-Stop hold is lifted and the next call runs. A
   * session that is not held, or that this worker does not know, changes nothing.
   */
  resumeSession: (sessionId: string) => Promise<void>;
  /**
   * The session card's Release tabs (006 FR-087): every tab the session holds goes back to the owner
   * the way `tabs_release` hands one back, and the session stays live and paired.
   */
  releaseSessionTabs: (sessionId: string) => Promise<void>;
  /**
   * The panel's diagnostics control (US6, FR-049).
   *
   * Revoking is more than a stored `false`: every tab attached under that grant is detached, so
   * Chrome stops telling the owner this extension is debugging their browser the moment they say
   * so, rather than at the next call that happens to notice.
   */
  setDiagnostics: (site: string, granted: boolean) => Promise<void>;
  /** Fires whenever anything in `projection()` may have changed, so the panel can re-read it. */
  subscribe: (listener: () => void) => void;
  /**
   * Hands the runtime the panel port's presence (011 R-163).
   *
   * It arrives afterwards rather than as an option because the panel port is built *from* the
   * runtime: the composition root makes both and introduces them. Until it is called the worker
   * assumes no panel, which is the truth for a worker Chrome has just woken.
   */
  bindPanelPresence: (presence: AgentPanelPresence) => void;
  /**
   * 019 T547: the Conversation tab's side of the worker. `command` takes one `ui.conversation.*`
   * command a panel document sent (validated at the panel port) on to the broker; `onPanelMessage`
   * is how the panel port hears the results, events and pages it fans out to every document.
   */
  conversation: {
    /**
     * 024 R-373: also a settings page's broker command (`page` given), whose answers go to that page
     * alone. The consent command takes the same path from either port.
     */
    command: (command: ConversationPanelCommand | SettingsBrokerCommand, page?: SettingsReplyTarget) => void;
    onPanelMessage: (listener: (message: AgentPanelMessage) => void) => void;
  };
};

function scheduleRetryAlarm(): void {
  chrome.alarms?.create(AGENT_RETRY_ALARM, { periodInMinutes: AGENT_RETRY_PERIOD_MINUTES });
}

function clearRetryAlarm(): void {
  void chrome.alarms?.clear(AGENT_RETRY_ALARM);
}

function scheduleHeartbeatAlarm(): void {
  chrome.alarms?.create(AGENT_HEARTBEAT_ALARM, { periodInMinutes: AGENT_HEARTBEAT_PERIOD_MINUTES });
}

function clearHeartbeatAlarm(): void {
  void chrome.alarms?.clear(AGENT_HEARTBEAT_ALARM);
}

function scheduleReconcileAlarm(): void {
  // Read through globalThis: the reconciliation window is armed at the end of the tab manager's
  // queue, which since 016 (identity fill, colour counter, re-presenting held groups) can settle
  // after a test tore its `chrome` stub down. In the extension `chrome` always exists.
  globalThis.chrome?.alarms?.create(AGENT_RECONCILE_ALARM, { delayInMinutes: AGENT_RECONCILE_SECONDS / 60 });
}

/**
 * The extension owns every alarm in its profile; one with a name we no longer register is left
 * over from an earlier version (0.2.0 used other names). Cleared once on start.
 */
async function clearLegacyAlarms(): Promise<void> {
  const known = new Set([AGENT_RETRY_ALARM, AGENT_HEARTBEAT_ALARM, AGENT_RECONCILE_ALARM, IDLE_DETACH_ALARM]);
  const all = (await chrome.alarms?.getAll?.()) ?? [];
  for (const alarm of all) {
    if (!known.has(alarm.name)) await chrome.alarms?.clear(alarm.name);
  }
}

export function composeAgentRuntime(options: AgentRuntimeOptions = {}): AgentRuntime {
  void clearLegacyAlarms();
  const listeners: Array<() => void> = [];
  function notify(): void {
    for (const listener of listeners) listener();
  }

  /**
   * When each agent's pairing request reached this worker (006 FR-085), keyed by agent because the
   * prompt is (one prompt per agent, every session of it joins). The panel orders the questions it
   * holds by this and by the prompt controller's own stamp. Kept here rather than in the pairing
   * state because it is a fact about the projection, not about the owner's durable decision.
   */
  const pairingRequestedAt = new Map<string, string>();

  /**
   * The three inputs of the attention derivation (011 data-model), each read where it is known.
   *
   * `panelPresence` is undefined until the composition root introduces the panel port, which in
   * production is before `start()` (`agent-entry.ts`) - so the default governs test compositions
   * alone, and there it says "somebody is looking": a suite that says nothing about panels means
   * the bounds it was written under, which are the open-panel ones (011 review). It is the same
   * assumption `prompts.ts` and `pairing-controller.ts` make when they are handed no presence at
   * all. The pairing half is mirrored here rather than awaited from `pairing.state()` because the
   * derivation runs inside a panel connect and a prompt raise, where an await would leave the badge
   * trailing the thing it describes.
   */
  let panelPresence: AgentPanelPresence | undefined;
  let pairingPending = false;
  /** What the icon was last told. `undefined` until the first derivation, which always speaks. */
  let attention: boolean | undefined;
  const markAttention = options.setAttention ?? setAttention;
  // Named for the field it fills (`panelConnected` in the ticks and the derivation), but it is the
  // panel port's *visible*: a panel in the focused window (fix 2026-09-23, panel in another window).
  const panelConnected = (): boolean => panelPresence?.isVisible() ?? true;

  function refreshAttention(): void {
    const next = deriveAttention({
      pairingPending,
      // 018 FR-274: the choice card is a question like any other to the person behind the icon.
      promptPending: prompts.currentSession() !== undefined || choices.current() !== undefined,
      panelConnected: panelConnected(),
    });
    // Only on a change: the derivation runs on every prompt, every pairing event and every panel
    // connect, and four `chrome.action` calls for a picture that did not move are noise in the
    // browser the owner is working in.
    if (attention === next) return;
    attention = next;
    markAttention(next);
  }

  /** One "still waiting", addressed and put on the wire (011 FR-148). */
  function sendWaiting(tick: PromptWaitingTick | PairingWaitingTick | BrowserChoiceWaitingTick): void {
    bridge.sendWaiting({
      type: "prompt-waiting",
      sessionId: tick.sessionId,
      ...("callId" in tick ? { callId: tick.callId } : {}),
      kind: tick.kind,
      panelConnected: tick.panelConnected,
      waitedMs: tick.waitedMs,
      boundMs: tick.boundMs,
    });
  }

  const pairing = createPairingController({
    read: readPairingState,
    write: writePairingState,
    watch: watchPairingState,
    now: () => new Date().toISOString(),
    panelPresence: panelConnected,
    onWaiting: sendWaiting,
    // A session joining (or leaving) a card already on screen changes only its count (item 2).
    onWaitersChange: notify,
    onChange(state) {
      // Whatever is not the prompt on screen is over: answered, ignored, abandoned or unpaired.
      for (const agentId of [...pairingRequestedAt.keys()]) {
        if (agentId !== state.pending?.agentId) pairingRequestedAt.delete(agentId);
      }
      pairingPending = state.pending !== undefined;
      refreshAttention();
      options.onPairingChange?.(state);
      notify();
    },
  });
  /**
   * The owner's browser decides the language; the worker has no other opinion about it. The pill
   * and the pointer's captions (033 D-033-3) both speak it.
   */
  const ownerLocale = (): string => chrome.i18n?.getUILanguage?.() ?? "en-US";
  /**
   * The in-page indicator, sent (004/T107b, FR-062).
   *
   * Addressed to the top frame of the tab: the declared content script runs in every frame, and an
   * indicator per iframe would be several badges on one page. The answer's value is never read - a
   * content script that does not answer resolves `sendMessage` with `undefined` (004/T107a) - but a
   * rejection is: it means the tab has no content script at all (open since before the extension
   * was reloaded), and the indicator injects one for a raise.
   */
  /** 035 R-528: the owner's edge for the pill; the composer below waits for its first load. */
  const pillEdge = createPillEdgeStore();
  const indicator = createAgentIndicator({
    pillEdge,
    send: async (tabId, message: IndicatorMessage) => {
      await chrome.tabs?.sendMessage?.(tabId, message, { frameId: 0 });
    },
    inject: injectAgentContent,
    reportDiagnostic: reportTestDiagnostic,
    holderOf: async (tabId) => (await tabs.leases()).find((lease) => lease.tabId === tabId)?.sessionId,
    locale: ownerLocale,
    // 045 R-599: acting, idle or held, from the activity watcher; and whose session it is, for the menu.
    modeOf: (sessionId) => pillModeOf(sessionId),
    kindOf: (sessionId) => pillKindOf(sessionId),
    tabsOf: async (sessionId) =>
      (await tabs.leases()).filter((lease) => lease.sessionId === sessionId).map((lease) => lease.tabId),
  });
  const tabs = createAgentTabManager({
    onTabJoined: (sessionId, tabId) => indicator.raise(tabId, sessionId),
    onTabLeft: (sessionId, tabId) => {
      indicator.lower(tabId);
      // The window that tab was in may now hold none of this session's (008/FR-119). Not awaited:
      // the manager is inside its own queue here, and the restorer asks it questions of its own.
      void windowRestorer.onTabLeft(sessionId).catch(() => reportTestDiagnostic("agent.window.restore-failed"));
    },
    // Taken back by the owner rather than released by a tool (review S2-F1): the same release, once.
    onTabTakenBack: (_sessionId, tabId) => {
      bindings.invalidate(tabId);
      releaseTabState(tabId);
    },
    // The session's download records go with its tabs (005/FR-080): the ring is kept per session
    // and there is no session left for it to be about.
    onSessionEnded: (sessionId) => {
      // 016 R-207: first, and synchronously - the manager withdraws the group's marking right after
      // this returns, and nothing the presenter still had pending may be written over it.
      groups.end(sessionId);
      void downloads.discard(sessionId).catch(() => reportTestDiagnostic("agent.downloads.discard-failed"));
    },
    // 016 FR-238, FR-240: the presenter titles a new group from the session's state, in its colour.
    presentGroup: (sessionId, groupId, colour) => groups.present(sessionId, groupId, colour),
    onGroupLeft: (sessionId) => groups.end(sessionId),
  });
  /**
   * The browser's downloads, attributed by who holds a tab when each begins (005/R-123). Composed
   * beside the tab manager because that is the only question it asks - and it asks it of the
   * leases, at the moment of creation, never later.
   */
  const downloads = createDownloadObserver({
    onCreated: watchDownloadCreated,
    onChanged: watchDownloadChanged,
    // #36: each holder with the origins its tabs are on or are moving to, read at the moment of creation.
    holders: async (): Promise<DownloadHolder[]> => {
      const bySession = new Map<string, Set<string>>();
      for (const lease of await tabs.leases()) {
        const origins = bySession.get(lease.sessionId) ?? new Set<string>();
        bySession.set(lease.sessionId, origins);
        const address = await getTabLoadState(lease.tabId);
        for (const origin of [downloadSourceOrigin(address?.url), downloadSourceOrigin(address?.pendingUrl)]) {
          if (origin !== undefined) origins.add(origin);
        }
      }
      return [...bySession].map(([sessionId, origins]) => ({ sessionId, origins: [...origins] }));
    },
    ...(typeof chrome !== "undefined" && chrome.runtime?.id ? { ownOrigin: `chrome-extension://${chrome.runtime.id}` } : {}),
    reportDiagnostic: reportTestDiagnostic,
  });
  /**
   * 019 R-328, T556: a mode remembered from a card names the kind of session that raised it, read
   * from the live session here rather than from anything the runner or the agent says.
   */
  const siteModes = createSiteModeStore({
    ...defaultSiteModeStoreDeps,
    authorOf: (sessionId) => {
      const live = sessions.get(sessionId);
      if (live === undefined) return undefined;
      return live.kind === "panel" ? "panel-agent" : "external-agent";
    },
  });
  const prompts = createAgentPromptController({
    onChange() {
      // A question raised or ended is half of what the icon shows (011 FR-152); the other half is
      // whether anybody has a panel open to see it.
      refreshAttention();
      // And the bell on its session's group (016 FR-238): raised, or taken down for the next state.
      groups.refreshAll();
      notify();
    },
    reportDiagnostic: reportTestDiagnostic,
    panelPresence: panelConnected,
    onWaiting: sendWaiting,
    // 031 R-452: the same question, put to the agent's own client too - and its end, so the client
    // stops asking. Never for a panel conversation: its MCP client is the agent itself, and the
    // owner is already in the panel (FR-467).
    onRaised(question) {
      if (!outsideSession(question.sessionId)) return;
      raisedToClient.add(question.promptId);
      bridge.sendPromptRaised({
        type: "prompt-raised",
        sessionId: question.sessionId,
        callId: question.callId,
        promptId: question.promptId,
        kind: question.kind,
        site: question.site,
        // 032 R-485: a move names where it came from, a site plan every site it asks about.
        ...(question.from === undefined ? {} : { from: question.from }),
        ...(question.sites === undefined ? {} : { sites: [...question.sites] }),
        action: question.action,
        choices: [...question.choices],
        boundMs: question.boundMs,
      });
    },
    // 032 R-488, FR-494: one line on the session's card for every question the owner answered or
    // that ran out its own time. The card keeps the latest 20 (`noteActivity`), as for every kind.
    onConcluded(conclusion) {
      noteActivity(conclusion.sessionId, {
        at: Date.now(),
        kind: "consent",
        // The schema bounds a site at 256; an origin is not meant to be longer, and one that is
        // must not make the whole projection unparseable.
        site: conclusion.site.slice(0, 256),
        question: conclusion.question,
        channel: conclusion.channel,
        answer: conclusion.answer,
      });
    },
    onSettled(settlement) {
      if (!raisedToClient.delete(settlement.promptId)) return;
      bridge.sendPromptSettled({
        type: "prompt-settled",
        sessionId: settlement.sessionId,
        callId: settlement.callId,
        promptId: settlement.promptId,
        answeredFrom: settlement.answeredFrom,
      });
    },
  });
  /** 031: the questions this worker put to an agent's client, so only those are said to have ended. */
  const raisedToClient = new Set<string>();
  /** 031 FR-467: a live session greeted by an outside agent - never a panel conversation. */
  function outsideSession(sessionId: string): boolean {
    const live = sessions.get(sessionId);
    return live !== undefined && live.kind !== "panel";
  }
  /**
   * 018 FR-274, R-273: the "Use this browser?" card, beside the pairing card rather than in the
   * prompt slot - it holds no tool call, so it never makes another question `busy`; the panel puts
   * it in the one question place by `raisedAt` (R-247).
   */
  const choices = createBrowserChoiceController({
    send: (sessionId, requestId, decision) => bridge.sendBrowserChoiceResult(sessionId, requestId, decision),
    onChange() {
      refreshAttention();
      notify();
    },
    panelPresence: panelConnected,
    onWaiting: sendWaiting,
    reportDiagnostic: reportTestDiagnostic,
  });
  /**
   * The choose-only links (`hello.intent: "choose"`, R-279) this worker has been greeted by. Not
   * sessions: nothing is registered, persisted or grouped for them; membership only lets the link
   * carry choice frames, and goes when the link ends or the relay does.
   */
  const chooseLinks = new Set<string>();
  /**
   * 019 R-312, T527: the conversation broker's session for this relay run - not an agent session:
   * no card, no record, no tab group, no pairing. `conversation-*` frames pass from it alone.
   */
  const panelMessageListeners: Array<(message: AgentPanelMessage) => void> = [];
  /**
   * 019 R-321, T553: the panel conversations' tokens (memory only) and the owner's one-time consent
   * (FR-299, D-019-11). Together they are the whole of a panel session's admission; `agentPairings`
   * is never read or written for one.
   */
  const panelTokens = createPanelTokens();
  const panelConsent = createPanelConsentStore();
  /** 028 FR-437: the browser's own operating system, asked once; side-panel conversations are Windows-only for now. */
  let platformOs: string | undefined;
  // Optional chaining: a runtime under test has no `chrome.runtime`, and is treated as Windows.
  void Promise.resolve(globalThis.chrome?.runtime?.getPlatformInfo?.())
    .then((info) => {
      platformOs = info?.os;
      if (platformOs !== undefined && platformOs !== "win") notify();
    })
    .catch(() => undefined);
  const conversations = createConversationRelay({
    platformUnsupported: () => platformOs !== undefined && platformOs !== "win",
    deliver: (frame) => options.onConversationFrame?.(frame),
    reportDiagnostic: reportTestDiagnostic,
    // T547: commands out on the native link, everything the broker says out to every panel.
    sendFrame: (frame) => bridge.sendConversationCommand(frame),
    // 023 T717 (R-365): the word that a conversation's browser server greeted.
    sendAttached: (frame) => bridge.sendConversationCommand(frame),
    toPanels: (message) => {
      for (const listener of panelMessageListeners) listener(message);
    },
    changed: () => notify(),
    // T553: only the broker session's frames reach here (the relay drops anyone else's).
    onBrowserToken: ({ conversationId, token, startTabId }) => {
      panelTokens.set(conversationId, token, startTabId);
      reportTestDiagnostic(token === null ? "agent.panel.token-revoked" : "agent.panel.token-issued");
      // 045 R-600: which session the conversation is may have moved with its token.
      activityWatch.conversationChanged(conversationId);
      notify();
    },
    // 045 R-600: a conversation's turn started or ended; its session's page card may change.
    onConversationState: (conversationId) => activityWatch.conversationChanged(conversationId),
  });
  /**
   * 019 T572 (architecture S1): the panel tokens across a relay restart. The broker re-attaches a
   * second or more after a new relay starts, and the panel conversations' mcp-servers redial faster;
   * revoking every token at the relay's greeting refused them as not-admitted, and the agent told the
   * owner they had not allowed it. So the tokens wait out the broker's greeting window: the broker
   * that issued them greeting again keeps them (it sends its live ones again, each replacing), a
   * different broker greeting ends them at once (they were another broker's runs), and no broker
   * within the window ends them when it closes. A broker leaving and a withdrawal still revoke at once.
   */
  let relayRun = 0;
  /** The broker whose tokens are being held over a relay restart; undefined when none are. */
  let tokensHeldFrom: string | undefined;
  function holdPanelTokens(from: string | undefined): void {
    const run = ++relayRun;
    // A second relay start inside the window finds no broker attached; the tokens are still the
    // first one's, and the new window covers them.
    tokensHeldFrom = from ?? tokensHeldFrom;
    const timer = setTimeout(() => {
      if (run !== relayRun || conversations.current() !== undefined) return;
      tokensHeldFrom = undefined;
      panelTokens.revokeAll();
      reportTestDiagnostic("agent.panel.tokens-expired");
      notify();
    }, BROKER_GREETING_WINDOW_MS) as unknown as { unref?: () => void };
    timer.unref?.();
  }
  /**
   * A broker greeted: tokens held for another broker are not this one's. And (T572) it hears the
   * owner's panel consent as this worker records it - the same command the switch sends - since a
   * switch pressed while no broker was attached reached the worker only, and the broker's own record
   * would otherwise keep the old answer. The answer is read after the await, so a press made
   * meanwhile is the one sent; an unknown answer (none given, or unreadable) is not sent.
   */
  function brokerGreeted(sessionId: string): void {
    if (tokensHeldFrom !== undefined && tokensHeldFrom !== sessionId) panelTokens.revokeAll();
    tokensHeldFrom = undefined;
    void panelConsent
      .read()
      .then(() => {
        const answer = panelConsent.current();
        if (answer === "unknown" || !conversations.isBroker(sessionId)) return;
        conversations.command({ type: "ui.conversation.consent", payload: { granted: answer === "granted" } });
      })
      .catch(() => reportTestDiagnostic("agent.panel.consent-sync-failed"));
  }
  const bindings = createAgentPageBindings();
  /**
   * The two pieces of state a call can outlive a round trip with (US5): the batch the owner
   * approved for a site, and the calls that are watching for the owner's Stop.
   */
  const plans = createStatedPlans();
  const stops = createAgentStopSignals();
  /**
   * The sites the owner approved for each session (017 R-246): `chrome.storage.session`, looked up
   * on every call by the store itself - never `{ session: undefined }`, which would be a store that
   * writes nowhere. Its writes are serialised inside it; this runtime is its only writer.
   */
  const sitePlanStore = createSitePlanStore();
  /**
   * 031 R-456: the owner's "This session" answers, one entry per site and kind, in
   * `chrome.storage.session` like the site plans and cleared on the same end paths. This runtime is
   * its only writer.
   */
  const sessionGrantStore = createSessionGrantStore();
  const sessionGrantReadBoundMs = options.sessionGrantReadBoundMs ?? AGENT_SESSION_GRANT_READ_BOUND_MS;
  /**
   * 034 R-513: the sessions the owner stopped from a page, and since when.
   *
   * The memory mirror is what every call is checked against - synchronously, so a hold set by a
   * press is in force before anything that press interrupts can unwind. The store under it is what
   * outlives this worker: `start()` loads it into the mirror once, and every call waits for that
   * load, so a session that greets a restarted worker is refused from its very first call. A hold
   * set or deleted while the load is still reading is not overwritten by what the load finds.
   *
   * A load that fails leaves the store not loaded (review N1): the next call, greeting, press or
   * question tries it again before it is decided, and only a try that fails as well lets that one
   * through unheld, with the diagnostic. Nothing is loaded before `start()`.
   */
  const holdStore = createHoldStore();
  const holds = new Map<string, SessionHold>();
  const holdsChangedBeforeLoad = new Set<string>();
  /**
   * 034 R-514 (review round 4): whether each session's first greeting to this worker carried a panel
   * token, for the greetings that came before the holds were loaded - so a hold the load finds that
   * was set while its session was not known is settled by that first greeting, exactly as a greeting
   * after the load settles it (`settleHold`). Only the first is kept; emptied by the load that
   * succeeds.
   */
  const greetedBeforeLoad = new Map<string, { withToken: boolean }>();
  let holdsLoadStarted = false;
  let holdsLoadDone = false;
  /** Whether a try has failed: until one does, nothing can have been drawn without the holds. */
  let holdsLoadFailed = false;
  let holdsLoading: Promise<void> | undefined;
  function holdsLoaded(): Promise<void> {
    if (!holdsLoadStarted || holdsLoadDone) return Promise.resolve();
    holdsLoading ??= holdStore
      .load()
      .then(
        (loaded) => {
          const found: string[] = [];
          for (const [sessionId, hold] of Object.entries(loaded)) {
            if (holdsChangedBeforeLoad.has(sessionId)) continue;
            holds.set(sessionId, hold);
            found.push(sessionId);
          }
          holdsLoadDone = true;
          holdsChangedBeforeLoad.clear();
          const greeted = new Map(greetedBeforeLoad);
          greetedBeforeLoad.clear();
          for (const sessionId of found) {
            const first = greeted.get(sessionId);
            if (first !== undefined) settleHold(sessionId, first.withToken);
          }
          if (found.length === 0) return;
          /**
           * Review round 2 (G4): a load that succeeds after earlier tries failed may find pills that
           * were drawn working meanwhile - a tab adopted, a page that announced itself - so each
           * session it found held has its pills drawn held, as the Stop that set the hold drew them.
           */
          if (holdsLoadFailed) {
            for (const sessionId of found) {
              void indicator.raiseSession(sessionId).catch(() => reportTestDiagnostic("agent.pill.raise-failed"));
            }
          }
          // Review round 3 (H2): the read is done and the holds are in; a subscriber that throws
          // being told so is its own diagnostic, never a failed load.
          try {
            notify();
          } catch {
            reportTestDiagnostic("agent.hold.notify-failed");
          }
        },
        // Only the read itself failing is a failed load.
        () => {
          holdsLoadFailed = true;
          reportTestDiagnostic("agent.hold.load-failed");
        },
      )
      .finally(() => {
        holdsLoading = undefined;
      });
    return holdsLoading;
  }
  function setHold(sessionId: string, hold: SessionHold): void {
    holds.set(sessionId, hold);
    if (!holdsLoadDone) holdsChangedBeforeLoad.add(sessionId);
  }
  /**
   * 034 R-514, FR-519 (review round 4): what a session's first greeting to this worker does to its
   * hold. Decided from the hold's own record - whether the worker that handled the Stop had the
   * session registered - and never from what greetings carry, which a link client writes itself.
   *
   * A hold set knowingly (`sessionKnown`) is never dropped by a greeting. One set while the session
   * was not known - a restarted worker that found a leased tab and no session to read the kind from
   * - is settled by the session's first greeting since: a token greeting says it is a conversation,
   * which is never held, so the hold goes and the pills follow; a plain greeting says it is an outside
   * agent, so the hold becomes one set knowingly, written down so no later greeting - to this worker
   * or the next - lets it go.
   */
  function settleHold(sessionId: string, greetedWithToken: boolean): void {
    const hold = holds.get(sessionId);
    if (hold === undefined || hold.sessionKnown) return;
    if (greetedWithToken) {
      void deleteHolds([sessionId])
        .then(() => indicator.raiseSession(sessionId))
        .catch(() => reportTestDiagnostic("agent.hold.conversation-drop-failed"));
      return;
    }
    const known: SessionHold = { ...hold, sessionKnown: true };
    setHold(sessionId, known);
    void holdStore.set(sessionId, known).catch(() => reportTestDiagnostic("agent.hold.record-failed"));
  }
  /** The mirror at once, the store after it; a store that cannot be written is only a diagnostic. */
  async function deleteHolds(sessionIds: readonly string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      holds.delete(sessionId);
      if (!holdsLoadDone) holdsChangedBeforeLoad.add(sessionId);
    }
    await holdStore.deleteMany(sessionIds).catch(() => reportTestDiagnostic("agent.hold.delete-failed"));
  }
  /** 034 R-512: what a held session's call is answered, whatever the tool; nothing else runs. */
  function heldAnswer(request: AgentNativeRequest): AgentNativeResponse | undefined {
    if (!holds.has(request.sessionId)) return undefined;
    return { callId: request.callId, outcome: "stopped", reason: "owner-held", hint: HELD_HINT };
  }
  /** 045 R-599: the card a session's tabs show - held (the 034 hold mirror), else acting or idle. */
  function pillModeOf(sessionId: string): PillMode {
    return activityWatch.modeOf(sessionId);
  }
  /** 045 R-599: a side-panel conversation's session, or an outside agent's (any session not known as one). */
  function pillKindOf(sessionId: string): PillKind {
    return sessions.get(sessionId)?.kind === "panel" ? "panel" : "outside";
  }
  /**
   * One session-storage read, bounded (#85, #103): a read that throws, or has not settled within the
   * bound, answers `fallback` - for a coverage read, covers nothing, so the owner is asked - and
   * reports `diagnostic` either way. The timer goes when the read settles first; a read that settles
   * after the bound finds nobody listening.
   */
  function boundedRead<T>(read: () => Promise<T>, fallback: T, diagnostic: string): Promise<T> {
    return new Promise<T>((resolve) => {
      let done = false;
      const finish = (value: T, failed: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (failed) reportTestDiagnostic(diagnostic);
        resolve(value);
      };
      const timer = setTimeout(() => finish(fallback, true), sessionGrantReadBoundMs);
      // `read` may throw synchronously as well as reject.
      Promise.resolve()
        .then(read)
        .then(
          (value) => finish(value, false),
          () => finish(fallback, true),
        );
    });
  }
  const boundedCoverageRead = (read: () => Promise<boolean>, diagnostic: string): Promise<boolean> =>
    boundedRead(read, false, diagnostic);
  const boundedGrantRead = (read: () => Promise<boolean>): Promise<boolean> =>
    boundedCoverageRead(read, "agent.session-grant.read-failed");
  /**
   * The runners' view of it: a session this worker does not know holds nothing and is granted
   * nothing, a grant recorded for another agent under the same session id covers nothing, and a
   * grant that cannot be read covers nothing.
   * The write is queued in the same tick as the liveness check, so a session's end - whose second
   * clear runs after `sessions.delete` - always lands after it (the 017 R-246 ordering).
   */
  const sessionGrants: PageActionGrants = (() => {
    const view = pageActionGrantsFrom(sessionGrantStore, (sessionId) => sessions.get(sessionId)?.agentId);
    return {
      covers: (sessionId, site) => boundedGrantRead(() => view.covers(sessionId, site)),
      async add(sessionId, site, source) {
        await view.add(sessionId, site, source);
        notify();
      },
    };
  })();
  /**
   * 031 R-460: the same store's `diagnostics` grants, for the diagnostics runner, under the same
   * rules. Cleared with the page-actions ones: the end paths clear a session's whole record.
   */
  const diagnosticsSessionGrants: DiagnosticsGrants = (() => {
    const view = diagnosticsGrantsFrom(sessionGrantStore, (sessionId) => sessions.get(sessionId)?.agentId);
    return {
      covers: (sessionId, site) => boundedGrantRead(() => view.covers(sessionId, site)),
      async add(sessionId, site, source) {
        await view.add(sessionId, site, source);
        notify();
      },
    };
  })();
  /**
   * 043 R-583: the same store's `scripts` grants - "This session" for page JavaScript on a loopback
   * site - for the `evaluate` effect question, under the same rules and cleared with the others.
   */
  const scriptsSessionGrants: ScriptsGrants = (() => {
    const view = scriptsGrantsFrom(sessionGrantStore, (sessionId) => sessions.get(sessionId)?.agentId);
    return {
      covers: (sessionId, site) => boundedGrantRead(() => view.covers(sessionId, site)),
      async add(sessionId, site, source) {
        await view.add(sessionId, site, source);
        notify();
      },
    };
  })();
  /** A session's grants are over (it ended, or its agent was unpaired). Never throws. */
  async function endSessionGrants(sessionIds: readonly string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      await sessionGrantStore.clearSession(sessionId).catch(() => reportTestDiagnostic("agent.session-grant.clear-failed"));
    }
  }
  /**
   * Each tab's latest whole-viewport picture space (012 change log 2026-10-17, R-280): written by
   * the two screenshots, read by every runner that takes a point, so a point read off a fitted
   * picture lands where it was read. `chrome.storage.session`, so an eviction between the picture
   * and the click does not put the click back in the wrong pixels; this runtime is its only writer.
   */
  const screenshotSpaces = createScreenshotSpaceStore();
  /**
   * The gate's input (017 R-245): does *this session's* plan name the site the runner is about to
   * decide on - the tab's current top-level origin, as `siteOfUrl` keys the site modes. A plan
   * that cannot be read covers nothing.
   *
   * And was it approved for the agent this session belongs to *now* (017 review M1): a known id can
   * be re-announced by another paired agent, and after a worker restart any paired agent's greeting
   * with a stored id creates the session under its own agent. A session the worker does not know
   * belongs to nobody, and nobody's plan covers it.
   */
  async function sitePlanCovers(sessionId: string, site: string): Promise<boolean> {
    const agentId = sessions.get(sessionId)?.agentId;
    if (agentId === undefined) return false;
    return boundedCoverageRead(() => sitePlanStore.covers(sessionId, site, agentId), "agent.site-plan.read-failed");
  }
  /**
   * The plan as the panel and the next proposal see it (017 review M1, FR-259/FR-260): the same
   * agent check `sitePlanCovers` makes, so a card never shows - and a replacing proposal never
   * marks as already approved - a plan the gate would not honour. Withdraw and the clears read
   * the store raw: a plan stored for another agent must still be removable.
   */
  async function planOf(sessionId: string): Promise<Awaited<ReturnType<typeof sitePlanStore.forSession>>> {
    const agentId = sessions.get(sessionId)?.agentId;
    if (agentId === undefined) return undefined;
    // #103: a read that never settles is no plan, as for `sitePlanCovers`; callers keep their own catch.
    const plan = await boundedRead(() => sitePlanStore.forSession(sessionId), undefined, "agent.site-plan.read-failed");
    return plan?.agentId === agentId ? plan : undefined;
  }
  /** A session's plan is over (it ended, or its agent was unpaired). Never throws: ending goes on. */
  async function endSitePlans(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    try {
      await sitePlanStore.clearMany(sessionIds);
    } catch {
      reportTestDiagnostic("agent.site-plan.clear-failed");
    }
  }
  /**
   * What each session's tab group says it is doing (016 FR-238 - FR-240, R-207): told by the stop
   * registry when a session's call count moves, and by the prompt controller (above) when a
   * question is raised or ended. The question is the one on screen: one is up at a time.
   */
  const groups = createGroupPresenter({
    inFlight: (sessionId) => stops.inFlight(sessionId),
    waiting: (sessionId) => prompts.currentSession() === sessionId,
    reportFailure: reportTestDiagnostic,
  });
  stops.onChange((sessionId) => groups.refresh(sessionId));

  /**
   * Where each held tab has been, and where it has gone without anybody deciding (014 US2, R-186).
   *
   * Every write goes through one queue, and that is load-bearing rather than tidy. The arrival is
   * heard on `tabs.onUpdated`, which fires while a `navigate` is still running and while a call is
   * being answered; three of those handlers read the same stored map, change one entry and write
   * it back. Serialised, "the navigate registered its expectation before the commit was recorded"
   * and "the commit was recorded before the navigate released it" are facts about the order the
   * jobs were queued in, which is the order the browser told us about them.
   */
  const transitionStore = chromeTransitionStore();
  let transitionQueue: Promise<unknown> = Promise.resolve();
  function queueTransition<T>(job: () => Promise<T>): Promise<T> {
    const next = transitionQueue.then(job, job);
    // The queue must survive one job's failure: a storage write that threw is not a reason to stop
    // hearing about every later navigation.
    transitionQueue = next.catch(() => undefined);
    return next;
  }

  function transitionLookups(sessionId: string): TransitionLookups {
    return {
      siteMode: async (origin) => (await siteModes.get(origin)).mode,
      /**
       * Rule (d), both halves, remembered one first (FR-188, FR-190).
       *
       * The persisted record is asked about first because asking *is* the touch: the panel's "last
       * used" is what makes a row reviewable a month later, and a session that had also been told
       * 繼續 would otherwise leave the owner's row looking unused while it was being used all day.
       */
      allowedPair: async (from, to) =>
        (await transitionStore.touch(from, to)) || (await transitionStore.allowsForSession(sessionId, from, to)),
      loopbackExempt: () => transitionStore.loopbackExempt(),
    };
  }

  /**
   * One arrival, from the browser's own signal (FR-185).
   *
   * A tab nobody holds is nobody's business: the owner browsing their own tabs raises nothing, and
   * neither does another extension's. The lease is the authority on "is this a session's tab",
   * exactly as it is for every other question this worker asks about a tab.
   */
  async function noteTabArrival(tabId: number, url: string | undefined): Promise<void> {
    const to = url === undefined ? undefined : siteOfUrl(url);
    // Web pages only (T369 review F8). Chrome gives its own pages and this extension's a perfectly
    // real origin, and neither is a site: not one the owner holds a decision about, not one an
    // agent can be asked to act on, and a pending question about one would hold the session's next
    // call behind a card nobody could answer usefully. The same line `hostOfUrl` draws.
    if (to === undefined || !isWebOrigin(to)) return;
    const holder = (await tabs.leases()).find((lease) => lease.tabId === tabId)?.sessionId;
    if (holder === undefined) return;
    const before = (await transitionStore.stateOf(holder, tabId)) ?? beginTransitionState(undefined);
    const { state, rule } = await applyTransition(before, to, transitionLookups(holder));
    await transitionStore.save(holder, tabId, state);
    if (rule === "pending" && before.pending?.to !== to) {
      // Where a gate and a puzzled owner's log can read it; the owner is asked by the next call.
      reportTestDiagnostic(`agent.transition.pending ${tabId}`);
    }
  }

  /** What a tab the session has just taken is already on: known, and nothing to answer for. */
  async function seedTransitionKnown(sessionId: string, tabId: number, requested?: string): Promise<void> {
    const snapshot = await getTabSnapshot(tabId).catch(() => undefined);
    let state = beginTransitionState(undefined);
    // Both, because a tab created with a url answers before it has committed on one: the requested
    // origin is where it is going, and the snapshot is where it is.
    for (const url of [requested, snapshot?.url]) {
      const origin = url === undefined ? undefined : siteOfUrl(url);
      if (origin !== undefined) state = noteKnownOrigin(state, origin);
    }
    await transitionStore.save(sessionId, tabId, state);
  }

  /**
   * The question standing for one tab, as every reader of it asks (T369 review F1, F4).
   *
   * Two things are decided here rather than at each call site. It goes through the same queue every
   * write goes through (T369 review F4), so an arrival the browser has already reported but whose
   * job has not run yet is *seen*: read beside the queue instead, the check answered from the state
   * the job was about to replace, and the call FR-187 exists to hold went through on a tab that had
   * moved. And a store that will not answer means "no question" (F1): FR-187 asks the owner about a
   * move this worker knows of, and a worker that knows of none must let the call through exactly as
   * it would have - the failure is said out loud rather than turned into a refusal the agent cannot
   * act on.
   */
  async function pendingTransitionOf(sessionId: string, tabId: number): Promise<{ from: string; to: string } | undefined> {
    try {
      return await queueTransition(async () => (await transitionStore.stateOf(sessionId, tabId))?.pending);
    } catch {
      reportTestDiagnostic("agent.transition.check-failed");
      return undefined;
    }
  }

  /**
   * One live agent session as this worker knows it (data-model AgentSession).
   *
   * `context` is per session on purpose: the channel nonce and the runtime epoch are the binding
   * between this worker and the pages one session is driving, so a second session that reused them
   * would be able to speak into the first's conversation, and a rebuild would invalidate every ref
   * the first session holds for an event it never saw.
   */
  type LiveSession = {
    agentId: string;
    agentName: string;
    lastHelloAt: string;
    lastActivityAt: string;
    /**
     * 019 R-321, T553: a session whose greeting carried a panel token. Decided by the greeting
     * alone - a panel session is admitted by its token and the panel consent and never by a
     * pairing, and an external one never by a token, whatever agent id either names.
     */
    kind?: "panel";
  };
  const sessions = new Map<string, LiveSession>();
  /**
   * 019 R-321: the token each panel session greeted with, kept beside the session rather than on it
   * so nothing that copies a session record can carry it anywhere. Memory only; read per call, so a
   * token revoked a moment ago refuses the very next call.
   */
  const panelTokenOf = new Map<string, string>();
  /** 045 R-600: the conversation a live side-panel session belongs to, through the token it greeted with. */
  function conversationOfSession(sessionId: string): string | undefined {
    if (sessions.get(sessionId)?.kind !== "panel") return undefined;
    const token = panelTokenOf.get(sessionId);
    return token === undefined ? undefined : panelTokens.conversationOf(token);
  }
  /**
   * 045 R-599, R-600: what each session's page card says it is doing, redrawn on every tab it holds when
   * that changes. Told by the stop registry (a call's count moved) and the conversation relay (a
   * conversation's state moved); the relay knows no sessions and the watcher knows neither side, so the
   * mapping between a conversation and its session is made here, from the panel tokens.
   */
  const activityWatch = createActivityWatch({
    inFlight: (sessionId) => stops.inFlight(sessionId),
    held: (sessionId) => holds.has(sessionId),
    conversationOf: conversationOfSession,
    conversationState: (conversationId) => conversations.conversationState(conversationId),
    sessionsOf: (conversationId) =>
      [...panelTokenOf.keys()].filter((sessionId) => conversationOfSession(sessionId) === conversationId),
    raise: (sessionId) =>
      void indicator.raiseSession(sessionId).catch(() => reportTestDiagnostic("agent.pill.raise-failed")),
  });
  stops.onChange((sessionId) => activityWatch.callsChanged(sessionId));
  /**
   * Sessions being ended because another agent greeted under their id (security review 2026-11-05
   * S15). The old record stays until `releaseSession` is done with it, and the relay does not wait
   * for that, so without this a call in the gap would run with the old agent's authority. Kept beside
   * the record because the session cards spread it. Cleared where the record is deleted and nowhere
   * else: a release that failed leaves the record standing, and it must stay refused.
   */
  const replacedSessions = new Set<string>();

  /**
   * 019 R-321, T553: whether a panel session may act - the panel consent is granted, its token is
   * live, and the token was issued for the conversation its agent id names. Nothing else admits one.
   */
  async function panelAdmitted(sessionId: string, session: LiveSession): Promise<boolean> {
    const token = panelTokenOf.get(sessionId);
    if (token === undefined) return false;
    const conversationId = panelTokens.conversationOf(token);
    if (conversationId === undefined || session.agentId !== panelAgentId(conversationId)) return false;
    return (await panelConsent.read()) === "granted";
  }

  /**
   * Whether a live session may act now: its pairing for an external session, its token and the
   * panel consent for a panel one (019 R-321). Checked per call, so an unpair or a withdrawal bites
   * the very next call (SC-026, FR-309).
   */
  async function admitted(sessionId: string, session: LiveSession): Promise<boolean> {
    if (session.kind === "panel") return panelAdmitted(sessionId, session);
    if (isPanelAgentId(session.agentId)) return false;
    return pairing.isPaired(session.agentId);
  }

  /**
   * 042 FR-610, R-569: the one place a side-panel session is kept off local-file and browser-internal
   * pages - at the dispatch point (every call and every batch step) and around each recording frame.
   * Decided by the session record's kind, which only a panel token sets, or by a panel agent id on a
   * record that lost its kind (review round 1: fail closed, as `admitted` does); an outside session
   * never reaches it. The guard keeps the answer once it was yes.
   */
  const panelPages = createPanelPageGuard({
    isPanelSession: (sessionId) => {
      const session = sessions.get(sessionId);
      return session !== undefined && (session.kind === "panel" || isPanelAgentId(session.agentId));
    },
    tabUrl: async (tabId) => (await getTabSnapshot(tabId))?.url,
    mainTabId: (sessionId) => tabs.mainTabId(sessionId),
  });

  /**
   * One fabricated binding per session (D-M3-2), kept by session id rather than in a variable the
   * last caller re-points (004/T103a).
   *
   * A runner reaches a binding only through the id its own call carries, so a call that resumes
   * after an await cannot pick up whichever session spoke while it was gone. The entry is minted on
   * the session's greeting and dropped when the session ends, which is what keeps a new session
   * from inheriting a previous one's channel nonce.
   */
  const contexts = new Map<string, AgentSessionContext>();
  function contextFor(session: string): AgentSessionContext {
    const known = contexts.get(session);
    if (known) return known;
    const minted = createAgentSessionContext(session);
    contexts.set(session, minted);
    return minted;
  }
  const toolContexts: AgentSessionContexts = {
    forCall: (session, callId) => contextFor(session).forCall(callId),
  };

  /**
   * The windows this worker owes the owner a state back (008/US4, FR-118): written by the one tool
   * that un-maximises one, read at every release. `chrome.storage.session`, because the worker that
   * resized is usually not the worker that restores.
   */
  const windowRestores = sessionWindowRestoreStore();
  /**
   * Everything a tab handed back to the owner takes with it besides the lease: one path for a
   * `tabs_release`, a close, and a tab the owner took back by moving it out of the session's group
   * (004 change log 2026-10-11, review S2-F1).
   */
  function releaseTabState(tabId: number): void {
    // The lease is over, so every holder is: the diagnostics buffers go with their grant, and the
    // attachment an effect made for this tab goes with the tab (004/T121, R-113).
    void diagnostics.release(tabId).catch(() => undefined);
    // And what this session knew about where that tab had been (014 data-model): the owner has
    // their tab back, and its history with an agent is not something to keep a record of.
    void queueTransition(() => transitionStore.forgetTab(tabId));
    void attachments
      .release(tabId)
      // And the size this session laid the page out at (012/S2c F5) - *after* the release, never
      // beside it: the release hook reads that very record to know what to clear, so a record
      // forgotten first would leave the page emulated on a tab the owner has back. What this
      // catches is the tab that was closed rather than handed back, where there is nothing to
      // clear and the record would otherwise outlive the tab id Chrome will hand out again.
      .then(() => viewportEmulation.forget(tabId))
      .catch(() => undefined);
    // And what a read said about that tab's refs (008/T221): a handle means nothing without the
    // document that minted it, and this worker has no business remembering either.
    actions.forget(tabId);
    // Nor what the page had open on it (008/T226): a dialog on a tab nobody holds is the owner's
    // own browsing, and a `force` policy that outlived the lease would be worse than stale.
    dialogs.forget(tabId);
  }
  const tabTools = createAgentTabTools({
    context: toolContexts,
    tabs,
    bindings,
    // What `resize_window` had to un-maximise, so the release can give it back (008/FR-118).
    windowRestores,
    // A resize changes every tab's frame in that window, so their picture spaces go (R-280).
    screenshotSpaces,
    /**
     * The emulated viewport `viewport` puts on a tab (012/US1, FR-156).
     *
     * Delegated rather than passed, as the dialogs are below: the module needs the attachment,
     * which is made further down this same function, and a tool call cannot happen before both
     * exist. Nothing else on the release paths changes - the module's own `onBeforeRelease` hook
     * is what clears the emulation, wherever the release came from.
     */
    viewport: {
      set: (sessionId, tabId, size) => viewportEmulation.set(sessionId, tabId, size),
      reset: (sessionId, tabId) => viewportEmulation.reset(sessionId, tabId),
    },
    onTabsChanged: notify,
    // A tab that moved may be on a site the diagnostics grant does not cover, and a tab that is
    // gone cannot be debugged at all. Both are announced here rather than discovered at the next
    // call, because what they end is an attachment the owner can see in their own browser.
    onTabNavigated: (tabId) => void diagnostics.refresh(tabId).catch(() => undefined),
    /**
     * Where a `navigate` is taking the tab, for as long as it is taking it (014 rule (e)).
     *
     * The tool announces it rather than the runtime inferring it, because only the tool knows what
     * the call asked for: the arrival signal says where a tab is and never who sent it there.
     */
    transitions: {
      expectNavigate: (sessionId, tabId, url) =>
        queueTransition(async () => {
          const origin = siteOfUrl(url);
          if (origin === undefined) return;
          const state = (await transitionStore.stateOf(sessionId, tabId)) ?? beginTransitionState(undefined);
          await transitionStore.save(sessionId, tabId, { ...state, expectedNavigate: origin });
        }),
      endNavigate: (sessionId, tabId) =>
        queueTransition(async () => {
          const state = await transitionStore.stateOf(sessionId, tabId);
          if (state?.expectedNavigate === undefined) return;
          const { expectedNavigate: _expected, ...rest } = state;
          await transitionStore.save(sessionId, tabId, rest);
        }),
    },
    onTabReleased: releaseTabState,
    // A navigation to a url the browser downloads ends on the record that appears for it (005/US2).
    downloads: {
      list: (session) => downloads.list(session),
      expect: (session, origin, untilMs) => downloads.expect(session, origin, untilMs),
    },
    // 008/FR-115: a page with unsaved work is not left unless the owner said so. The policy is
    // armed per call by the dialogs module, and `force` is decided by the site's own mode.
    dialogs: { beginUnload: (tabId, policy) => dialogs.beginUnload(tabId, policy) },
    // 031 slice C P1: held for the navigation, so the "leave site?" it raises is heard (R-466).
    holdAttachment: (tabId) => attachments.hold(tabId),
    siteModes,
    prompts,
    statedPlan: (site) => plans.get(site),
    onAdmitted: (site, step) => plans.admit(site, step),
    reportDiagnostic: reportTestDiagnostic,
  });

  const reads = createAgentReads({
    context: toolContexts,
    bindings,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    // What a read said about each ref, kept for the label a later recorded action carries (FR-106):
    // the page decides what is redacted, and this is the only moment the worker is told.
    onNodesRead: (tabId, nodes) => actions.noteNodes(tabId, nodes),
    /**
     * What a screenshot is a picture of, when a session emulated the tab (012/T311, FR-158).
     *
     * Reading the record is all this is: no attachment is made for it, because a read attaches no
     * debugger - and on a tab that *is* emulated the attachment the emulation holds is already
     * there, which is what `sendOverAttachment` photographs through (R-166: `captureVisibleTab`
     * would hand back a picture of the window instead of the viewport that was asked about).
     */
    currentViewport: (tabId) => viewportEmulation.current(tabId),
    sendOverAttachment: (tabId, method, params) => attachments.send(tabId, method, params),
    // And the attachment itself when an eviction took this worker's record of it (012/S2c F2): the
    // holder claimed is the emulation's own, which is the one that is already owed to this tab.
    ensureAttached: (tabId) => attachments.acquire(tabId, "viewport"),
    // 031/T940: the screenshot tool photographs an active tab through the attachment without bringing
    // it forward, held for the call like every effect (R-466).
    holdAttachment: (tabId) => attachments.hold(tabId),
    screenshotSpaces,
    reportDiagnostic: reportTestDiagnostic,
  });

  /**
   * The one debugger attachment per held tab, made here rather than inside a runner (004/T121).
   *
   * Both uses share it - input delivers through it, diagnostics listen through it - and it is
   * created where the *lease* lives, because that is what its lifetime follows: a tab released, a
   * tab closed, a session ended or an agent unpaired takes it down, whichever of the two asked for
   * it. Owned by a runner it would only ever be let go of by that runner's own rules.
   */
  const attachments = createInputAttachments({
    reportDiagnostic: reportTestDiagnostic,
    // #60 item 2: the idle countdown's wake, so an eviction during it cannot leave the tab attached.
    // Through globalThis, as the reconcile alarm: a countdown can settle after a test's stub went.
    alarms: {
      create: (name, info) => globalThis.chrome?.alarms?.create(name, info),
      clear: (name) => globalThis.chrome?.alarms?.clear(name),
    },
  });

  /**
   * What each session's card remembers having happened, and the one thing it is being told
   * (008/FR-113, FR-114). Worker memory, newest first and bounded: a card is a card, not a log.
   */
  const activity = new Map<string, AgentActivityItem[]>();
  const notices = new Map<string, AgentNotice>();
  function noteActivity(sessionId: string, item: AgentActivityItem): void {
    activity.set(sessionId, [item, ...(activity.get(sessionId) ?? [])].slice(0, AGENT_ACTIVITY_KEPT));
    notify();
  }

  /**
   * The windows `resize_window` un-maximised, and giving them back (008/US4, FR-118..FR-120).
   *
   * Composed here because the question it asks at a release - "does this session still have a tab
   * in that window" - is one only the leases can answer, and because the card's line about it is
   * this file's `noteActivity`. The records themselves live in `chrome.storage.session`, so a
   * worker evicted between the resize and the release still finds what it owes.
   */
  const windowRestorer = createWindowRestorer({
    store: windowRestores,
    getWindow: getWindowFacts,
    setWindowState,
    windowsHeldBy: async (sessionId) => {
      const held = (await tabs.leases()).filter((lease) => lease.sessionId === sessionId);
      const windows = await Promise.all(held.map(async (lease) => (await getTabSnapshot(lease.tabId))?.windowId));
      return windows.filter((windowId): windowId is number => windowId !== undefined);
    },
    // The worker sends the state word, never a sentence: the panel writes what the owner reads.
    onRestored: (sessionId, state) =>
      noteActivity(sessionId, { at: Date.now(), kind: "restore", outcome: "restored", message: state }),
    reportDiagnostic: reportTestDiagnostic,
  });

  /**
   * The size a session laid a page out at, and giving it back (012/US1, FR-156, FR-159, R-166).
   *
   * Composed beside the window restorer because it is the same kind of debt - something this
   * worker did to the owner's browser for the agent's convenience, owed back the moment the
   * session lets the tab go - and because the card's line about it is this file's `noteActivity`.
   * The difference is where the giving back happens: a window is restored by the runtime at each
   * release site, while an emulation has to be cleared *over the attachment* before it is detached
   * (R-166 measured that a detach leaves the page emulated), so the two hooks below are registered
   * once here and the five release paths stay exactly as they were.
   */
  const viewportEmulation = createViewportEmulation({
    store: sessionViewportStore(),
    attachments,
    // The worker sends the pieces - an outcome and a size - and the panel writes the sentence.
    onActivity: (sessionId, outcome, size) =>
      noteActivity(sessionId, {
        at: Date.now(),
        kind: "viewport",
        outcome,
        ...(size === undefined ? {} : { message: `${size.width}x${size.height}` }),
      }),
    // A set, reset or release changes the frame the tab's latest picture was measured against
    // (R-280 follow-up): that picture's coordinate space goes, so no stale ratio is applied.
    onFrameChanged: (tabId) => screenshotSpaces.remember(tabId, undefined),
    reportDiagnostic: reportTestDiagnostic,
  });
  // R-167: Chrome keeps both the emulation and the attachment across an MV3 eviction, and what the
  // worker loses is its own map. The next acquire re-applies what the record says; the release
  // clears it while there is still an attachment to send the clear over.
  attachments.onAttached((tabId) => viewportEmulation.onAttached(tabId));
  attachments.onBeforeRelease((tabId) => viewportEmulation.onBeforeRelease(tabId));
  // 031/T943, R-465: the page is told it has focus on every attachment, including each re-attach
  // after an idle release - which is why it rides the per-attach hook and not a call site.
  attachments.onAttached((tabId) => enableFocusEmulation(attachments, tabId, reportTestDiagnostic));

  /**
   * The dialogs the page opens (008/US3, R-138..R-140).
   *
   * Composed here because it needs two things no runner holds: the shared attachment - it answers
   * dialogs over the same debugger every effect is delivered through - and the tab leases, which
   * are what say whose card a dialog the agent never asked for is logged on.
   */
  const dialogs = createAgentDialogs({
    send: (tabId, method, params) => attachments.send(tabId, method, params),
    // 031 slice C I1: an open dialog and a `dialog` call each hold the tab against the idle release.
    hold: (tabId) => attachments.hold(tabId),
    siteModes,
    prompts,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    // The browser's own record of the tab, never a page binding: a tab with a dialog open answers
    // no content message at all, so binding it would wait for the page this call is unblocking.
    siteOfTab: async (tabId) => {
      const tab = await getTabSnapshot(tabId);
      return tab === undefined ? undefined : siteOfUrl(tab.url);
    },
    holderOf: async (tabId) => (await tabs.leases()).find((lease) => lease.tabId === tabId)?.sessionId,
    onActivity: noteActivity,
    onNotice: (sessionId, notice) => {
      notices.set(sessionId, notice);
      notify();
    },
    statedPlan: (site) => plans.get(site),
    onAdmitted: (site, step) => plans.admit(site, step),
    // 017 FR-254: accepting a dialog on a site this session's plan names is a covered page action.
    sitePlanCovers,
    // 031 R-457: and so it is on a site the session holds a page-actions grant for.
    sessionGrants,
    reportDiagnostic: reportTestDiagnostic,
  });
  /**
   * The debugger fan-out, in one line (R-138, D-008-5): the page-events domain has exactly one
   * consumer in this worker, and its own switch keeps exactly two events. Nothing else in this file
   * subscribes to it; the only other subscriber in the worker is 003's diagnostics, which keeps
   * `Runtime`, `Log` and `Network` traffic under the owner's per-site grant and no `Page` event at
   * all. `dialog-wiring.test.ts` counts both on a composed runtime, so a third cannot appear quietly.
   */
  attachments.onEvent((tabId, method, params) => dialogs.onDebuggerEvent(tabId, method, params));
  /**
   * And the other end of that wire: what was heard on an attachment does not outlive it (T230, S4
   * review). Chrome detaches on its own when the tab closes or the owner dismisses the debugging
   * bar, and the `javascriptDialogClosed` that would have cleared the record never arrives - so the
   * next session to adopt that tab would meet a dialog nobody can answer and every tool blocked.
   */
  attachments.onDetach((tabId) => dialogs.forget(tabId));

  /**
   * The recording side of the worker (008/US1, R-132..R-134, R-137).
   *
   * `actions` is the scratch pad the label needs and the dispatch point does not have - where an
   * effect landed, and what the last read said about the element it landed on. The recorder itself
   * holds no frame: each one goes straight to the offscreen document, which is why a worker eviction
   * mid-recording loses nothing (D-008-2).
   */
  const actions = createActionContext();

  /**
   * Which calls have put something into a page (014 FR-181, R-185 §2).
   *
   * The same moment the recording's scratch pad is written - the runner measured its target and is
   * about to dispatch the gesture or the keys - kept as its own fact because it answers a different
   * question and must survive being read. The recording's note is *taken* by the decorator that
   * draws the ring; this one is read when an interrupt arrives, which may be before or after that,
   * and reading a record that had been consumed would say "nothing was delivered" about a page
   * that had already been typed into. Dropped when the call answers, either way.
   */
  const inputDelivered = new Set<string>();
  const recorder: AgentRecorder =
    options.recorder ??
    createRecorder({
      offscreen: createOffscreenAdapter(),
      capture: (tabId, lastViewport, sessionId) => {
        const take = () => captureFrame(tabId, { attachments, ...(lastViewport === undefined ? {} : { lastViewport }) });
        // 042 FR-610: a frame is taken after its call answered, so the dispatch check does not cover it.
        return panelPages.applies(sessionId)
          ? panelPages.capture(tabId, take, { ok: false, reason: "capture-failed" } as const)
          : take();
      },
      downloads: { download: downloadFile, onChanged: watchDownloadChanged },
      store: sessionRecordingStore(),
      clock: { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
      // The manifest's own name and version, read at run time (FR-105): a watermark that named a
      // version this build is not would be a picture that lies about what produced it.
      watermark: () => {
        const manifest = chrome.runtime?.getManifest?.();
        return manifest ? `${manifest.name} ${manifest.version}` : "Hallpass";
      },
      reportDiagnostic: reportTestDiagnostic,
    });

  const effects = createAgentEffects({
    // Read through, never captured: the host names the session at `pair-request`, which is after
    // this runtime is composed, and a snapshot taken here would be the placeholder for ever.
    context: toolContexts,
    siteModes,
    bindings,
    prompts,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    // The session's `mainTabId` follows what it is actually driving (004/T103a): a session that
    // claimed a tab rather than creating one would otherwise leave the indicator's control pointing
    // at whichever tab it happened to open first.
    onEffect: (session, tabId) => {
      // The card's "newest activity first" (006 R-127) reads this; a greeting sets it too.
      const live = sessions.get(session);
      if (live) live.lastActivityAt = new Date().toISOString();
      void tabs.touch(session, tabId).catch(() => undefined);
    },
    // `follow-a-plan` in one line: what the owner approved for this site, and the count that keeps
    // each approved step from being admitted twice. A batch is the only thing that states one.
    statedPlan: (site) => plans.get(site),
    onAdmitted: (site, step) => plans.admit(site, step),
    /**
     * 017 R-245: the session's approved site plan, asked on every gated effect - ref and coordinate
     * alike, standalone or as a batch step, since a batch step is dispatched here like any call.
     * `evaluate`, the uploads and a forced leave are decided by runners that are not handed it.
     */
    sitePlanCovers,
    // 031 R-456: the session's page-actions grants, under exactly the same rule - and not handed to
    // those other runners either, so they keep asking under a grant (R-457).
    sessionGrants,
    // The two halves of 008/US3 an effect owns: what the owner just consented to on this tab, and
    // what the page put on the screen because of it (R-139, FR-111).
    onApproved: (tabId, tool) => dialogs.noteApprovedEffect(tabId, tool),
    currentDialog: (tabId) => dialogs.current(tabId),
    attachments,
    // The same record the `screenshot` tool reads (012/T311): `computer`'s own picture and the crop
    // the owner is shown are of the emulated viewport when there is one, not of the window.
    currentViewport: (tabId) => viewportEmulation.current(tabId),
    // The same per-tab picture space the `screenshot` tool writes (R-280): every point is mapped
    // through it once, and `computer`'s own screenshot writes it too.
    screenshotSpaces,
    // Where the gesture actually landed, for the ring a recorded frame draws (008/R-136). The
    // coordinate is the runner's own measurement of the target's box; the decorator that builds the
    // label has no way to compute it and must not guess one.
    onDelivered: (callId, delivery) => {
      actions.noteDelivery(callId, delivery);
      // 014 FR-181: the same moment, read for a different question - was anything put into
      // the page before the owner interrupted this step.
      inputDelivered.add(callId);
    },
    // 015/T405, T406 (FR-200): what a press started. Without it a press can report neither the
    // downloads it began nor, honestly, that nothing happened in its window.
    // FR-077, #36 follow-up: and the window in which a file the page made, naming no origin, is
    // this session's - the length of its own page action.
    downloads: {
      createdSince: (session, sinceMs) => downloads.createdSince(session, sinceMs),
      actingOnPage: (session, untilMs) => downloads.actingOnPage(session, untilMs),
    },
    reportDiagnostic: reportTestDiagnostic,
  });

  const diagnostics = createAgentDiagnostics({
    context: toolContexts,
    siteModes,
    prompts,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    // `evaluate` is gated exactly as an effect is, so it reads the same approved plan a batch states.
    statedPlan: (site) => plans.get(site),
    onAdmitted: (site, step) => plans.admit(site, step),
    attachments,
    // 031 R-460, R-461: the diagnostics question's This session and Always on this site.
    diagnosticsGrants: diagnosticsSessionGrants,
    // 043 R-584, R-585: the evaluate effect question's This session on a loopback site.
    scriptsGrants: scriptsSessionGrants,
    async grantDiagnostics(site) {
      await siteModes.set(site, { diagnosticsGranted: true });
      notify();
    },
    reportDiagnostic: reportTestDiagnostic,
  });

  const upload = createAgentUpload({
    context: toolContexts,
    siteModes,
    bindings,
    prompts,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    statedPlan: (site) => plans.get(site),
    onAdmitted: (site, step) => plans.admit(site, step),
    screenshotSpaces,
    // The frame a drop point's picture was of, read the way the pictures read it (R-282).
    currentViewport: (tabId) => viewportEmulation.current(tabId),
    // 030 (FR-455): the same debugger the effects use, so a drop point is walked to the frame under
    // it before the gate. Without it every drop would be asked about as an unknown site.
    attachments,
    reportDiagnostic: reportTestDiagnostic,
  });

  const waiting = createAgentWait({
    context: toolContexts,
    bindings,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    stops,
    downloads,
    // Why a page-condition wait can end early (008/FR-111): a dialog is holding the page still.
    currentDialog: (tabId) => dialogs.current(tabId),
    reportDiagnostic: reportTestDiagnostic,
  });

  const downloadTools = createAgentDownloadTools({ list: (session) => downloads.list(session) });

  /**
   * One call to the runner that owns it. A batch's steps come back through this same function, so a
   * step is answered by exactly the code path it would have taken had the agent sent it alone -
   * which is what makes the per-step gate of FR-047 a fact about the wiring rather than a promise.
   */
  /**
   * The tools a dialog does not block (FR-111, as the S4 review amended it).
   *
   * `dialog` is the way out of it; `tabs_context`, `downloads_context` and `wait` read the *browser*
   * - which tabs there are, which downloads happened, how long to wait - and never the page a
   * dialog is holding still. `tabs_release` is the other way out: the agent may decline to answer a
   * dialog at all and hand the tab back, with the dialog on it, to the owner whose browser it is.
   * And `tabs_create` and `gif_recorder` name no tab: a call that carries its session's tab only
   * because every call does is not a call about the blocked page. Everything else, read or effect,
   * would be asking a renderer that will not answer until a button is pressed.
   */
  const DIALOG_PASS_THROUGH = new Set<AgentToolName>([
    "dialog",
    "tabs_context",
    "downloads_context",
    "wait",
    "tabs_release",
    "tabs_create",
    "gif_recorder",
  ]);

  /**
   * The block, answered before the call is routed anywhere (FR-111, R-139).
   *
   * Both references let the command run into a generic timeout and then tell the agent the renderer
   * "may be frozen" (design-notes §3) - true of a dialog, of a crash and of a slow page alike.
   * This is the whole of the difference: the answer is immediate, it names the dialog, and it
   * carries the page's own words, so the agent's next call is `dialog` rather than the same call
   * again. `busy` is the outcome because that is this contract's word for a tab that is occupied
   * right now and will not be in a moment - the same word a second effect gets while a prompt is up.
   */
  function blockedByDialog(request: AgentNativeRequest): AgentNativeResponse | undefined {
    if (DIALOG_PASS_THROUGH.has(request.tool)) return undefined;
    const named = (request.args as { tabId?: unknown }).tabId;
    const tabId = typeof named === "number" ? named : request.tabId;
    if (tabId === undefined) return undefined;
    const dialog = dialogs.current(tabId);
    if (!dialog) return undefined;
    return {
      callId: request.callId,
      outcome: "busy",
      reason: "blocked-by-dialog",
      refusal: { reason: "blocked-by-dialog", dialog },
    };
  }

  /**
   * The calls that are not about a tab, however their arguments read (014 FR-187, R-186 §3).
   *
   * Four of them name no tab at all - listing the browser's tabs, opening one, taking one, the
   * recorder and the downloads list - and holding those behind a card about some *other* tab would
   * leave a session unable to do the one thing that gets it out of the situation. `browser_batch`
   * is here for a different reason: it does name a tab, and it decides for itself, step by step
   * (`batch.ts`), because a card raised in the middle of an approved sequence is a question about
   * step four rather than about the session's work.
   *
   * And two that name the tab and are *leaving* it (owner's ruling, 2026-09-22): closing the tab
   * and handing it back do nothing on the site nobody decided about - they are the same act as the
   * `navigate` elsewhere that FR-188 already admits. Holding them would mean an agent that met an
   * undecided site could not let go of the tab until somebody answered a card, which is a worse
   * answer to "I should not be here" than simply going.
   */
  const TRANSITION_PASS_THROUGH = new Set<AgentToolName>([
    "tabs_context",
    "tabs_create",
    "tabs_claim",
    "gif_recorder",
    "downloads_context",
    "browser_batch",
    "tabs_close",
    "tabs_release",
  ]);

  /**
   * How many times one call may ask about a tab that keeps moving (T369 follow-up).
   *
   * Three because each round is a card a person reads and answers; a page that commits again every
   * time one is answered would otherwise hold both of them in a loop with no end.
   */
  const TRANSITION_ASK_ROUNDS = 3;

  /** What the agent is told when the page moved the tab under every question (T369 follow-up). */
  const TRANSITION_KEPT_MOVING_HINT =
    "The tab kept moving while the owner was asked; nothing ran, and nobody declined it. " +
    "Read the page or navigate somewhere this session has already decided about, then re-run it.";

  /** The tab a call *names*; a tab it merely carries as its session's is not what it is about. */
  function namedTabOf(request: AgentNativeRequest): number | undefined {
    const named = (request.args as { tabId?: unknown }).tabId;
    return typeof named === "number" ? named : undefined;
  }

  /**
   * Tells the page what the agent is about to do (033 FR-499, FR-510, R-491, D-033-4).
   *
   * Here, at the one point every call meets - a top-level call from any agent, a side-panel
   * conversation's, and each step of a `browser_batch` - rather than in each runner. Only a tab this
   * session holds is told: a caption on a page the agent was refused is a mark nobody should see.
   * The send is fire-and-forget and swallowed; nothing about the call depends on the page hearing it.
   */
  async function showPointerStep(
    request: AgentToolRequest,
  ): Promise<{ tabId: number; step: PointerStepMessage } | undefined> {
    try {
      const tabId = namedTabOf(request) ?? request.tabId;
      if (tabId === undefined) return undefined;
      const caption = pointerCaption(request.tool, request.args, ownerLocale());
      if (!caption) return undefined;
      if (!(await holdsTab(request.sessionId, tabId))) return undefined;
      const step: PointerStepMessage = { type: "pointer-step", ...caption };
      deliverPointerStep(tabId, step, false);
      return { tabId, step };
    } catch {
      // A mark on the page is never a reason for the call to fail.
      return undefined;
    }
  }

  async function holdsTab(sessionId: string, tabId: number): Promise<boolean> {
    return (await tabs.leases()).some((lease) => lease.tabId === tabId && lease.sessionId === sessionId);
  }

  /**
   * One send to the tab's top frame, fire-and-forget. With `inject`, a page that has no content script
   * to hear it is given the declared one (the indicator's own send-or-inject path, `indicator.raise`)
   * and the step is sent once more; the announcement that script makes is answered by the indicator as
   * ever, and nothing here loops.
   */
  function deliverPointerStep(tabId: number, step: PointerStepMessage, inject: boolean): void {
    const sent = options.sendPointerStep
      ? options.sendPointerStep(tabId, step)
      : chrome.tabs?.sendMessage?.(tabId, step, { frameId: 0 });
    void Promise.resolve(sent).catch(() => {
      if (!inject) return undefined;
      return injectAgentContent(tabId)
        .then(() => deliverPointerStep(tabId, step, false))
        .catch(() => undefined);
    });
  }

  /**
   * The pointer and its caption leave the tab's top frame (the page's own `cursor` hide). Fire-and-forget
   * and swallowed: a page with no content script has no pointer to take away.
   */
  function hidePointer(tabId: number): void {
    const hide: { type: "cursor"; hide: true } = { type: "cursor", hide: true };
    void Promise.resolve(chrome.tabs?.sendMessage?.(tabId, hide, { frameId: 0 })).catch(() => undefined);
  }

  /**
   * A `rest` step is sent again after its call (033 live run 2026-11-13).
   *
   * The step goes out before the runner acts, so a `navigate` that replaces the document sends it to
   * the document being left, and the new one shows no pointer and no caption. Sent again once the call
   * has finished it reaches the tab's new top document, where "Opening {host}" is to stay (US2). The
   * lease is read again: a call that released or lost the tab leaves nothing to mark. Same-document
   * rest calls (`evaluate`, `form_input`, ...) get the same second send, which puts the pointer at the
   * same rest spot with the same words.
   */
  async function replayRestStep(request: AgentToolRequest, shown: { tabId: number; step: PointerStepMessage }): Promise<void> {
    try {
      if (shown.step.mode !== "rest") return;
      if (!(await holdsTab(request.sessionId, shown.tabId))) return;
      // 045 #100: read after the lease, because the owner's Stop can land in that read; a held
      // session's pointer was taken off its pages and stays off until the next call's step.
      if (holds.has(request.sessionId)) return;
      deliverPointerStep(shown.tabId, shown.step, true);
    } catch {
      // As for the first send: never a reason for the call to fail.
    }
  }

  /**
   * The owner's question about where the tab went, asked before the call runs (FR-187).
   *
   * Answered here rather than in each runner because the claim is "any tool, reads included": a
   * read passes no gate of its own, so the only place every call meets is the dispatch point. The
   * call is answered with a refusal, or this returns `undefined` and the call proceeds exactly as
   * it would have - nothing about the tool's own decisions changes.
   */
  async function heldByTransition(request: AgentToolRequest): Promise<AgentNativeResponse | undefined> {
    if (TRANSITION_PASS_THROUGH.has(request.tool)) return undefined;
    // A batch step is its batch's business (above): the batch stops before it rather than asking.
    if (request.callId.includes(STEP_SEPARATOR)) return undefined;
    const tabId = namedTabOf(request);
    if (tabId === undefined) return undefined;
    const { callId } = request;
    /**
     * One call, asked as many times as the tab has moved, and no more (T369 follow-up).
     *
     * The owner's yes is spent on the pair it named (F3), so a tab that committed again while the
     * card stood leaves this call facing a destination nobody has decided about - and running it
     * there is the very thing FR-187 exists to prevent. So it asks again, about where the tab
     * actually is. The bound is three because each round is a question a person has to read: a
     * page that commits every time one is answered would otherwise walk them through an unbounded
     * sequence of cards for a single call.
     */
    for (let round = 0; round < TRANSITION_ASK_ROUNDS; round += 1) {
      const pending = await pendingTransitionOf(request.sessionId, tabId);
      if (pending === undefined) return undefined;
      /**
       * The way out, admitted without a card (FR-188): a `navigate` somewhere other than where the
       * tab ended up is the session *leaving*, and holding it would be asking the owner's
       * permission to stop doing the thing they have not agreed to.
       */
      if (request.tool === "navigate") {
        const url = (request.args as { url?: unknown }).url;
        const asked = typeof url === "string" ? siteOfUrl(url) : undefined;
        if (asked !== undefined && asked !== pending.to) return undefined;
      }
      const answer = await prompts.ask({
        callId,
        hostCallId: request.hostCallId,
        // The check runs on after an interrupt won the race above it; its card must not (F2).
        stopped: request.stopped,
        sessionId: request.sessionId,
        // The card is about the destination, which is the site the call would act on.
        site: pending.to,
        tool: request.tool,
        kind: "transition",
        transition: { from: pending.from, to: pending.to },
        argsSummary: summariseToolCall(request.tool, request.args as Record<string, unknown>),
      });
      if (answer.decision === "busy") return { callId, outcome: "busy", reason: "prompt-pending" };
      // 011 FR-146, as for a consent card: nothing ran, and the person is told where to click.
      if (answer.decision === "timed-out") return noAnswerResponse(callId, answer);
      if (answer.decision === "stopped") return { callId, outcome: "stopped", reason: "owner-stopped" };
      if (answer.decision === "interrupted") return { callId, outcome: "stopped", reason: "owner-interrupted" };
      if (answer.decision === "released") {
        return { callId, outcome: "denied", reason: "not-yours", refusal: { reason: "not-yours" } };
      }
      if (answer.decision === "deny") {
        // FR-188: this call is refused and nothing else is. The question stays pending, so the next
        // call on this tab asks again - and the answer carries the notice, added below as it is to
        // every answer about a tab that has moved.
        return { callId, outcome: "denied", reason: "site-transition-declined" };
      }
      const applied = await queueTransition(async () => {
        const state = await transitionStore.stateOf(request.sessionId, tabId);
        /**
         * The answer applies to the move it was asked about, and to no other (T369 review F3).
         *
         * Applied to whatever is pending *now*, the owner's yes about B would admit C - a site
         * they were never shown, on a click that did not mention it. So nothing is recorded, and
         * the round above asks about where the tab has actually gone.
         */
        if (state?.pending?.to !== pending.to) {
          reportTestDiagnostic(`agent.transition.moved-on ${tabId}`);
          return false;
        }
        await transitionStore.save(request.sessionId, tabId, clearPending(state));
        await transitionStore.allowForSession(request.sessionId, pending.from, pending.to);
        // FR-188's second half, and the only way this list ever grows (FR-191).
        if (answer.rememberTransition) await transitionStore.remember(pending.from, pending.to);
        return true;
      });
      notify();
      if (applied) return undefined;
    }
    /**
     * Three rounds, and the tab is still somewhere nobody has decided about.
     *
     * Refused in the word a declined transition already has - the agent branches on `reason`, and
     * a new one here would be a vocabulary change for a case that is a page misbehaving - with a
     * hint that says what actually happened, because "declined" on its own would tell the agent
     * the owner said no, which they did not. The question stays pending: the call may be sent
     * again, and it will ask about wherever the tab has settled.
     */
    reportTestDiagnostic(`agent.transition.kept-moving ${tabId}`);
    return {
      callId,
      outcome: "denied",
      reason: "site-transition-declined",
      hint: TRANSITION_KEPT_MOVING_HINT,
    };
  }

  /**
   * What the call the tab moved during adds to its own answer (FR-186).
   *
   * Its outcome is untouched: the click landed or it did not, and saying otherwise because the page
   * then went somewhere would be the dishonest answer this feature exists to avoid. The notice
   * rides in `hint` because the response frame is strict (R-187 §6), and it is appended to a hint
   * the runner already wrote rather than replacing it - the runner's sentence is about the call,
   * and this one is about the tab.
   */
  async function withTransitionNotice(
    request: AgentNativeRequest,
    response: AgentNativeResponse,
  ): Promise<AgentNativeResponse> {
    const tabId = namedTabOf(request);
    if (tabId === undefined) return response;
    const pending = await pendingTransitionOf(request.sessionId, tabId);
    if (pending === undefined) return response;
    // The field is bounded at 400 characters; a runner's own sentence is never dropped for this,
    // and the bound is applied by the one helper the batch's own step hint uses (T369 review F7).
    const hint = hintWithTransitionNotice(pending.from, pending.to, response.hint);
    return hint === undefined || hint === response.hint ? response : { ...response, hint };
  }

  /** A tab the session has just taken is on an origin it knows about (FR-185's "already knew"). */
  async function seedAfterTabTool(request: AgentNativeRequest, response: AgentNativeResponse): Promise<void> {
    if (response.outcome !== "ok") return;
    if (request.tool !== "tabs_create" && request.tool !== "tabs_claim") return;
    const tabId = (response.result as { tabId?: number } | undefined)?.tabId ?? namedTabOf(request);
    if (tabId === undefined) return;
    const requested = (request.args as { url?: unknown }).url;
    await queueTransition(() =>
      seedTransitionKnown(request.sessionId, tabId, typeof requested === "string" ? requested : undefined),
    );
  }

  /**
   * One call, raced against the owner's 中斷 (014 FR-179, FR-180, R-185 §2).
   *
   * The stop flag is a thing runners read at their own checkpoints, and that is right for the
   * owner's Stop: a step that already reached the page must still report what the page did. It
   * cannot answer within a second, though - a `wait` sits a whole poll between reads and a runner
   * parked on a page that never replies has no checkpoint at all - so this seam answers the call
   * itself and lets the runner run on into nothing (FR-182).
   *
   * `browser_batch` is deliberately not raced here. Its answer is the one that has something more
   * to say - which steps ran, which one was interrupted, which never started (FR-180) - and its
   * current step *is* raced, one level down, so the bound is met by the step and the batch composes
   * the honest report a moment later.
   */
  /**
   * The answer the owner's 中斷 gives a call, wherever in its life it landed (FR-180, FR-181).
   *
   * One function because there is more than one place the race can be won now, and the two honest
   * sentences must not drift apart between them: the choice is made by the one fact that separates
   * them - whether anything of this call had already reached the page.
   */
  function interruptedAnswer(callId: string): AgentNativeResponse {
    return {
      callId,
      outcome: "stopped",
      reason: "owner-interrupted",
      hint: inputDelivered.has(callId) ? INTERRUPT_HINTS.mayHaveTakenEffect : INTERRUPT_HINTS.nothingDelivered,
    };
  }

  async function dispatchTool(request: AgentToolRequest): Promise<AgentNativeResponse> {
    /**
     * 042 FR-610, R-569: a side-panel session's call that would reach, capture, read or act on a
     * page that is not a web page is refused here, before anything else - the dialog check below
     * carries a dialog's text, the transition check and the gate can raise a card, and this refusal
     * is absolute. Every batch step comes through here too, each when it runs. Only for a panel
     * session, and decided synchronously, so an outside session's call does not wait on one await.
     */
    // Decided once, here, and kept for the check after the call (review round 1): a session record
    // deleted or re-greeted while the call runs cannot turn a panel call into an outside one.
    const panelPagesApply = panelPages.applies(request.sessionId);
    if (panelPagesApply) {
      const refused = await panelPages.before(request);
      if (refused) return refused;
    }
    // Before routing, deliberately: a runner reached at all is a runner that has already begun
    // asking the page something, and this is the one state in which nothing on that tab can answer.
    const blocked = blockedByDialog(request);
    if (blocked) return blocked;
    const { callId } = request;
    const handle = stops.begin(callId, request.sessionId);
    /**
     * The card's 中斷 turns on here and off again below (FR-178).
     *
     * It is told at the two moments the answer changes - a call began, a call ended - rather than
     * polled, because the panel holds a picture and re-reads it when the worker says something
     * moved. With no panel connected the publish is a no-op, so an agent working alone pays
     * nothing for a control nobody is looking at.
     */
    notify();
    /**
     * The registration ends on every route out of this function, including the ones nobody planned
     * (T369 review F1).
     *
     * `end()` used to be written once per branch, and the branches that were missing it were the
     * failures: a runner that rejected and the transition check's own storage read. A registration
     * left behind is not untidiness - it is what the panel counts for its 中斷 control and what the
     * next press reports having ended, so the owner would be told a call nobody was waiting for was
     * running, and then that they stopped it.
     *
     * The one route that must *not* end here is the interrupt: the runner is still running, and its
     * own late answer ends the registration then (FR-182).
     */
    let runnerLeftRunning = false;
    /** The handle, as the runners and the transition check read it (T369 review F2). */
    const watched: AgentToolRequest = { ...request, stopped: handle.stopped };
    const interruption = Symbol("interrupted");
    try {
      /**
       * 014 FR-187: before the runner, and after `begin()` so the owner's 中斷 reaches the card.
       *
       * A call held here has not started: nothing has been asked of the page, so a decline costs
       * the agent this call and nothing else, and the tab is still the session's either way.
       *
       * Raced like the runner below it (T369 review F2): this check is a storage read, and a read
       * on a worker that has just woken is not instant. Outside the race it would be a stretch of
       * the call's life in which 中斷 does nothing at all, which is exactly what FR-179's bound is
       * about. The check runs on into nothing, and its own card is refused at the raise.
       */
      const held = await Promise.race([
        heldByTransition(watched),
        handle.interrupted().then(() => interruption),
      ]);
      if (held === interruption) return interruptedAnswer(callId);
      if (held) return await withTransitionNotice(request, held as AgentNativeResponse);
      // 033 R-491: after the transition check (a held call has not started) and before the runner.
      const shown = await showPointerStep(watched);
      /**
       * 034 SC-225 (review P1): the pointer step's lease read is outside the race above, so an
       * interrupt - or the page's Stop, which interrupts and holds - can land in it. Read once more,
       * synchronously before the runner starts: a call ended there never reaches the page.
       *
       * The hold is read as well as the handle (review round 2, G3) because a call can be held
       * without its handle ever being flagged: a batch's step registers its own handle when it is
       * dispatched here, and the batch registers its own only after its ownership and site reads,
       * so a Stop landing in those reads flags neither. Each step passes this check, and the batch
       * stops at the first step answered `owner-interrupted` and composes the report of which
       * steps never ran (FR-180) - which is why the batch call itself is not answered here.
       */
      if (request.tool !== "browser_batch" && (handle.stopped() || holds.has(request.sessionId))) {
        return handle.reason() === "owner-stopped"
          ? { callId, outcome: "stopped", reason: "owner-stopped" }
          : interruptedAnswer(callId);
      }
      const running = runTool(watched);
      if (request.tool === "browser_batch") {
        // 042 FR-610 (review round 1, AR-I1): no check after a batch. Every step came back through
        // this function and was bracketed on its own; a refusal here would replace the batch's
        // report of which steps ran (FR-047) with one sentence about none of them.
        return await withTransitionNotice(request, await recordAfter(request, await running));
      }
      const raced = await Promise.race([running, handle.interrupted().then(() => interruption)]);
      if (raced !== interruption) {
        /**
         * 042 FR-610: read after the call, so with the check before it the tab's address is known on
         * both sides of everything the runner did. A call that left its tab off the web (a history
         * step back to a local file) answers the refusal instead, and nothing of it goes back. Only
         * for a panel session, so an outside session's answer is not held for an await.
         */
        if (panelPagesApply) {
          const checked = await panelPages.after(request, raced as AgentNativeResponse);
          if (checked !== raced) return checked;
        }
        // #92: a panel agent's tab list names a local or browser page's tab without its address or title.
        const finished = panelPagesApply ? panelPages.hideLocalTabs(request, raced as AgentNativeResponse) : (raced as AgentNativeResponse);
        // Before the recording frame and the rest: a navigation's new document should show the pointer
        // as soon as the call ends (033 US2). Not awaited past the lease read; it never fails the call.
        if (shown) await replayRestStep(watched, shown);
        const answered = await recordAfter(request, finished as AgentNativeResponse);
        // A tab the session has just taken is known to be where it is, before its next call can
        // mistake that for a move (FR-185).
        await seedAfterTabTool(request, answered);
        return await withTransitionNotice(request, answered);
      }
      /**
       * The owner won the race. What the runner eventually answers is not an answer to anything:
       * the host has been told this call is over, and a second frame under the same id would settle
       * a call that is already settled. It is named where a gate can read it and dropped (FR-182),
       * and the registration ends then rather than now, because until the runner returns it is
       * still running - and nothing here interrupts it, which is the whole difference from a Stop.
       */
      runnerLeftRunning = true;
      void running
        .catch(() => undefined)
        .finally(() => {
          reportTestDiagnostic(`agent.call.late-result ${callId}`);
          handle.end();
          inputDelivered.delete(callId);
          notify();
        });
      return interruptedAnswer(callId);
    } finally {
      if (!runnerLeftRunning) {
        handle.end();
        inputDelivered.delete(callId);
        notify();
      }
    }
  }

  /**
   * The tools whose answer a recording adds a frame for (FR-101, R-132).
   *
   * The effect list plus the four that change what the page shows without being effects and the one
   * that takes a picture on purpose. Reads are deliberately absent: a recording of a session's work
   * should show what it *did*, and a frame per read would be a film of a page nobody touched.
   */
  const RECORDED_TOOLS = new Set<string>([
    ...AGENT_EFFECT_TOOL_NAMES,
    "navigate",
    "screenshot",
    "file_upload",
    "upload_image",
    "resize_window",
    "dialog",
    // 014/FR-196: a page laid out at a size the session chose looks, on film, like a page that
    // narrowed by itself. The size is the action, so the frame is taken like any other.
    "viewport",
  ] satisfies AgentToolName[]);

  /** The tab a recorded call was about; the session's own main tab when the call names none. */
  async function recordedTabOf(request: AgentNativeRequest): Promise<number | undefined> {
    const named = (request.args as { tabId?: unknown }).tabId;
    if (typeof named === "number") return named;
    if (request.tabId !== undefined) return request.tabId;
    return tabs.mainTabId(request.sessionId);
  }

  /**
   * One line on the card for a file the session put into one of the owner's pages (013/FR-174,
   * 014/FR-196).
   *
   * Here rather than inside the upload runner for the same reason the restore's line is here: the
   * activity list is this file's, and a runner that wrote to it would need the map passed in. Only
   * an `ok` answer earns a line - a refused or stale call changed nothing on the page, and a card
   * entry for it would be a fact about nothing.
   *
   * 013 gave the line to `upload_image` alone and left the parity to the owner; 014 takes the
   * decision (FR-196). Both tools put a file into a page the owner is watching, so both leave a
   * trace - and for `file_upload` the delivery is always `input`, because setting files on an input
   * named by `ref` is the only thing it does.
   *
   * The pieces, never a sentence: the site the tab is on and the delivery the *page* reported. A
   * tab whose site cannot be named still gets the line, with the site left out, because what
   * happened to the page happened either way.
   */
  async function noteUpload(request: AgentToolRequest, response: AgentNativeResponse): Promise<void> {
    if (response.outcome !== "ok") return;
    const delivery =
      request.tool === "file_upload"
        ? "input"
        : (response.result as { delivery?: unknown } | undefined)?.delivery;
    if (delivery !== "input" && delivery !== "drop") return;
    const tabId = await recordedTabOf(request);
    const tab = tabId === undefined ? undefined : await getTabSnapshot(tabId);
    const site = tab === undefined ? undefined : siteOfUrl(tab.url);
    noteActivity(request.sessionId, {
      at: Date.now(),
      kind: "upload",
      outcome: "delivered",
      ...(site === undefined ? {} : { site }),
      message: delivery,
    });
  }

  /** The ref a call names, whichever of the two spellings it uses. */
  function refOf(args: Record<string, unknown>): string | undefined {
    const target = args["target"] as { ref?: unknown } | undefined;
    if (target && typeof target.ref === "string") return target.ref;
    return typeof args["ref"] === "string" ? (args["ref"] as string) : undefined;
  }

  /**
   * One frame per recorded action, taken after the action's own answer is in hand (R-132).
   *
   * Everything about this is deliberately downstream of the answer. A refused call changed nothing,
   * so it gets no frame; a failed capture changes no answer, because FR-101 says the recording is
   * never the reason a tool call reports differently. The state rides back on the answer either way
   * once a recording exists, which is how an agent learns it has hit the 200-frame cap without
   * asking - `full` is on every later answer of that session (FR-102).
   */
  async function recordAfter(
    request: AgentNativeRequest,
    response: AgentNativeResponse,
  ): Promise<AgentNativeResponse> {
    if (!RECORDED_TOOLS.has(request.tool)) return response;
    let state = await recorder.stateOf(request.sessionId);
    if (state.state === "none") return response;
    if (state.state === "recording" && response.outcome === "ok") {
      const tabId = await recordedTabOf(request);
      if (tabId !== undefined) {
        const args = request.args as Record<string, unknown>;
        const facts = actions.factsFor(tabId, refOf(args));
        const delivery = actions.takeDelivery(request.callId);
        state = await recorder.noteAction(
          request.sessionId,
          tabId,
          describeAction({
            tool: request.tool,
            args,
            ...(facts === undefined ? {} : { target: facts }),
            ...(delivery ?? {}),
          }),
        );
        // The card's recording line follows the count (FR-109); the panel re-reads the picture.
        notify();
      }
    }
    // Spread into the result the contract already makes room for; an answer with no result object
    // of its own is left exactly as its runner wrote it.
    if (response.outcome !== "ok" || typeof response.result !== "object" || response.result === null) {
      return response;
    }
    return { ...response, result: { ...(response.result as Record<string, unknown>), recording: state } };
  }

  async function runTool(request: AgentToolRequest): Promise<AgentNativeResponse> {
    if (tabTools.handles(request.tool)) {
      return tabTools.run(request);
    }
    if (reads.handles(request.tool)) {
      return reads.run(request);
    }
    if (waiting.handles(request.tool)) {
      return waiting.run(request);
    }
    if (dialogs.handles(request.tool)) {
      return dialogs.run(request);
    }
    if (effects.handles(request.tool)) {
      return effects.run(request);
    }
    if (batch.handles(request.tool)) {
      return batch.run(request);
    }
    if (diagnostics.handles(request.tool)) {
      return diagnostics.run(request);
    }
    if (upload.handles(request.tool)) {
      const answered = await upload.run(request);
      await noteUpload(request, answered);
      return answered;
    }
    if (downloadTools.handles(request.tool)) {
      return downloadTools.run(request);
    }
    if (sitePlanRunner.handles(request.tool)) {
      return sitePlanRunner.run(request);
    }
    if (recordingTools.handles(request.tool)) {
      const answered = await recordingTools.run(request);
      // start/stop/export/clear all move the card's recording line (FR-109); the panel re-reads it.
      notify();
      return answered;
    }
    // Every other name in the closed tool list belongs to a later slice. Saying so is the only
    // honest answer: an `ok` here would be a result claiming an effect nothing carried out.
    return { callId: request.callId, outcome: "failed", reason: "tool-not-implemented" };
  }

  const recordingTools = createAgentRecordingTools({
    recorder,
    // `start` photographs the page the session is working on; the tool names no tab of its own.
    mainTabId: (sessionId) => tabs.mainTabId(sessionId),
  });

  /** 017 FR-263: one line on the session's card per change of its plan; the count, never the sites. */
  function noteSitePlan(sessionId: string, outcome: "approved" | "replaced" | "withdrawn" | "ended", count: number): void {
    noteActivity(sessionId, { at: Date.now(), kind: "site-plan", outcome, message: String(count) });
  }

  /**
   * The owner approved these origins for the session (017 R-246, FR-260): the one writer of a plan,
   * reached only from the owner's answer on the card (the runner) and from the runtime's own API.
   *
   * Checked against the live session and its pairing: an approval for a session that is over would
   * sit in storage for whoever greets next under that id (a fresh greeting after an owner Stop
   * reuses it), and one for an unpaired agent would come back with the pairing.
   */
  async function approveSitePlan(sessionId: string, origins: readonly string[]): Promise<AgentSitePlanApproval> {
    const refusal = async (): Promise<AgentSitePlanApproval | undefined> => {
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, reason: "session-ended" };
      // 019 R-321: a panel session's plan stands on its admission, as an external one's on its pairing.
      if (!(await admitted(sessionId, live))) return { ok: false, reason: "not-paired" };
      return undefined;
    };
    const before = await refusal();
    if (before) return before;
    // Read before the write, so the card's line says whether this replaced a plan (FR-263).
    const earlier = await planOf(sessionId).catch(() => undefined);
    // `refusal` has just seen the session live; its agent is what an unpair clears the plan by.
    const agentId = sessions.get(sessionId)?.agentId ?? "";
    try {
      await sitePlanStore.set(sessionId, origins, agentId);
    } catch (error) {
      reportTestDiagnostic(
        error instanceof Error && error.message === SITE_PLAN_NOT_RECORDED
          ? "agent.site-plan.no-storage"
          : "agent.site-plan.write-failed",
      );
      return { ok: false, reason: "site-plan-not-recorded" };
    }
    /**
     * And again once written, because the session can end - or its agent be unpaired - while the
     * check above was still reading, and its clear be queued before this write. Whatever ends after
     * this second check queues its clear behind the write that has already landed.
     */
    const after = await refusal();
    if (after) {
      await endSitePlans([sessionId]);
      return after;
    }
    noteSitePlan(sessionId, earlier === undefined ? "approved" : "replaced", origins.length);
    notify();
    return { ok: true };
  }

  /** `propose_sites` (017 R-248): not a batch step, and the only runner that answers `declined`. */
  const sitePlanRunner = createAgentSitePlanRunner({
    prompts,
    activePlan: async (sessionId) => (await planOf(sessionId))?.origins,
    approve: approveSitePlan,
  });

  const batch = createAgentBatch({
    siteModes,
    plans,
    prompts,
    stops,
    tabOwnership: (session, tabId) => tabs.ownership(session, tabId),
    async siteOfTab(session, tabId, callId) {
      // The same binding every step will use, so the site the owner is asked about is the site the
      // gate will decide on. A tab that cannot be bound - a blank one a `navigate` step is about to
      // fix - has no site, and the batch states no plan for it.
      const bound = await bindings.bind(tabId, toolContexts.forCall(session, callId));
      return bound.ok ? bound.binding.site : undefined;
    },
    dispatch: dispatchTool,
    // 014 FR-187: the batch asks this before every step, and stops rather than raising a card.
    pendingTransition: (sessionId, tabId) => pendingTransitionOf(sessionId, tabId),
    // 017 D-017-9: a `follow-a-plan` site this session's plan covers raises no batch plan card.
    sitePlanCovers,
    // 031 R-456: nor does one it holds a page-actions grant for.
    sessionGrants,
    reportDiagnostic: reportTestDiagnostic,
  });

  async function handleToolCall(request: AgentNativeRequest): Promise<AgentNativeResponse> {
    const { callId } = request;
    // An `always` answered for this very call: the host placed it, so it has written (FR-194).
    settleUploadRecord(callId);
    // 034 R-513: the holds a previous worker left are in the mirror before any call is answered.
    await holdsLoaded();
    /**
     * The call names its session, and that is the session it is answered as (004 US2).
     *
     * 003 read "the" connected agent because there was only one. With several live, a call
     * attributed to whichever session paired most recently would answer one agent out of another
     * agent's tab group - which is the ownership check reading the wrong side of the question.
     */
    const session = sessions.get(request.sessionId);
    if (!session || replacedSessions.has(request.sessionId)) {
      /**
       * A session this worker does not have (006 FR-087, S1 review). The owner's Stop forgets the
       * session while the host behind it is still attached and still paired, so its next call
       * lands here - and `not-paired` would tell that host the owner refused it, which is a word it
       * keeps for the rest of its life. `session-ended` is the fact, and the host's cue to greet
       * again as a new session rather than restart.
       */
      return { callId, outcome: "denied", reason: "session-ended" };
    }
    /**
     * 034 R-512, FR-515: the owner stopped this session from a page. Before admission, the panel's
     * start-tab claim and the dispatch point, so no pointer step, dialog probe, runner or page
     * message happens for it - every tool, reads included, until the owner resumes.
     */
    const held = heldAnswer(request);
    if (held) return held;
    if (!(await admitted(request.sessionId, session))) {
      // Checked per call rather than remembered from the pairing: unpairing has to bite the very
      // next call of a session that is already open (SC-026), and a cached "yes" would let it not.
      // 019 R-321: a panel session is refused in its own word - it was never paired, and an agent
      // told `not-paired` would be told to reconnect a server it did not start.
      return { callId, outcome: "denied", reason: session.kind === "panel" ? "not-admitted" : "not-paired" };
    }
    if (session.kind === "panel") {
      /**
       * 019 FR-306, R-321, T554: the tab the owner was viewing when they sent the message joins the
       * panel session's group on its first browser call of the turn - the claim path, without a
       * card, because the owner sent the message from that tab. Handed out once per turn; a tab
       * another session holds is not taken (the claim refuses it), and any other tab is the agent's
       * own `tabs_claim`.
       */
      const token = panelTokenOf.get(request.sessionId);
      const conversationId = token === undefined ? undefined : panelTokens.conversationOf(token);
      const startTabId = conversationId === undefined ? undefined : panelTokens.takeStartTab(conversationId);
      if (startTabId !== undefined) {
        const claimed = await tabs.claim(request.sessionId, startTabId).catch(() => undefined);
        reportTestDiagnostic(claimed?.ok === true ? "agent.panel.start-tab" : "agent.panel.start-tab-refused");
        if (claimed?.ok === true) notify();
      }
    }
    // The card's "newest activity first" (006 R-127) reads this: any call of the session is its
    // activity, not only the effects that also move its main tab.
    session.lastActivityAt = new Date().toISOString();
    // Nothing is re-pointed here: the call names its session, and every runner reads that id off
    // the request it was handed. A batch's steps carry it too, so a step that resumes after an
    // await is still answered as the session that sent it (004/T103a).
    //
    // 034 R-515: and once more, synchronously before the dispatch point registers the call: a Stop
    // pressed while this call was inside its admission check found nothing in flight to interrupt,
    // so the hold it set is the only thing that can still keep this call from running.
    return heldAnswer(request) ?? dispatchTool(request);
  }

  /**
   * One session is over: forget it, withdraw its group's marking, and let go of everything it was
   * holding - and nothing anybody else is (004 US2).
   *
   * The debugger attachments are released by tab rather than wholesale, because `releaseAll` would
   * detach the tabs of every other live session too. The tabs themselves stay open: the owner may
   * still be reading them, and closing a window because an agent exited is not a thing the owner
   * asked for.
   */
  async function releaseSession(ending: string, questions: PromptEnding = "timed-out"): Promise<void> {
    /**
     * Its own questions, and nobody else's (004/T103a): another session's owner may be sitting in
     * front of a prompt that is perfectly alive. Settled first, so a call parked on a question is
     * answered in the word the ending deserves before the session it belongs to is gone.
     *
     * A directory question is never `timed-out` (S3 review, the minor finding). The default word
     * for a session simply ending is "nobody answered", which is right for a card whose call has
     * nowhere to be answered anyway - but this one's call is in the *host*, which reads that word
     * as `upload-not-answered` and tells the agent the owner ran out of time. Nothing was decided
     * and nothing refused it: that is `interrupted`, whatever ended the session.
     */
    const standing = prompts.currentSession() === ending ? prompts.current() : undefined;
    prompts.cancelSession(ending, standing?.kind === "upload-directory" ? "interrupted" : questions);
    // 017 FR-258: the site plan ends with the session, whatever ended it - and first, so nothing
    // this session still has in flight while the rest is let go is admitted by it.
    await endSitePlans([ending]);
    // 031 R-456: and the session's grants, on the same path and for the same reason.
    await endSessionGrants([ending]);
    // And the batch plans it stated (S6): the batch's own `finally` is not reached by a session that
    // ended mid-batch, and a plan that outlived its session would be standing consent nobody gave.
    plans.clearSession(ending);
    // And everything it knew about where its tabs had been, and every pair it was told 繼續 about
    // (014 data-model): 繼續 was an answer about *this* session's work, and the session is over.
    await queueTransition(() => transitionStore.forgetSession(ending)).catch(() => undefined);
    // And its half of a pairing card, if it was waiting on one (011 review M2): the card stays up
    // for the sessions that are still there, and this one stops being told about it.
    pairing.sessionEnded(ending);
    /**
     * The recording goes to disk *before* the tabs do (FR-108, R-137).
     *
     * `download-observer.ts` attributes a download to whoever held a tab when the browser created
     * it, so an export run after `endSession` below would belong to nobody and the session's own
     * `downloads_context` would never list the file it just wrote. A recording of no frames is
     * dropped inside `exportIfFrames`, and a failed export never stops a session from ending.
     */
    await recorder.exportIfFrames(ending).catch(() => reportTestDiagnostic("agent.recording.export-failed"));
    // And the owner's windows go back before the tabs do (FR-119), for the ordinary reason: after
    // `endSession` this session holds nothing, and the hook that watches tabs leave would be asking
    // about a session that no longer exists. Awaited, so the record is gone before that hook runs.
    await windowRestorer.restoreFor(ending).catch(() => reportTestDiagnostic("agent.window.restore-failed"));
    const held = await tabs.context(ending);
    for (const tab of held.tabs) {
      await diagnostics.release(tab.tabId).catch(() => undefined);
      await attachments.release(tab.tabId).catch(() => undefined);
      // Exactly what a `tabs_release` does for one tab (008/T230): the dialog this session heard is
      // a fact about an attachment that is now gone, and the tab stays open for whoever takes it.
      dialogs.forget(tab.tabId);
    }
    await tabs.endSession(ending);
    sessions.delete(ending);
    replacedSessions.delete(ending);
    // 034 R-514: the hold lives exactly as long as its session - and goes only once the session is
    // gone, so a call in the release's own gap is still refused as held rather than run.
    await deleteHolds([ending]);
    // 019 R-321: and the token it greeted with, which only a fresh greeting can present again.
    panelTokenOf.delete(ending);
    // 045 R-600: and its page card's linger, which would otherwise redraw tabs it no longer holds.
    activityWatch.end(ending);
    /**
     * And once more now that the session is gone, which no approval can get past: one that was
     * checked while the session was still live and queued its write behind the clear above lands
     * before this one, and one checked from here on is refused as `session-ended` (017 R-246).
     */
    await endSitePlans([ending]);
    // 031 R-456: the same second clear for a grant whose write was queued while the session lived.
    await endSessionGrants([ending]);
    // The binding goes with the session: a later session reusing the id would otherwise inherit its
    // channel nonce and speak into a conversation it never had.
    contexts.delete(ending);
    // And so does its card's own memory (008 FR-113): there is no card left for it to be about.
    activity.delete(ending);
    notices.delete(ending);
    notify();
  }

  /**
   * 019 FR-299, FR-309, D-019-11, T555: the owner's answer to "Side-panel agent may use this
   * browser" - the first-use card's Download, or the switch in Connections & sites.
   *
   * The worker's record changes before anything is awaited, so admission follows it from the next
   * call. A withdrawal then revokes every panel token and runs, for every panel session, the teardown
   * an unpair runs and more - its calls stopped, the host told at once with an unpair-shaped refusal,
   * then everything it held let go (questions, site plan, debugger, tab group, window state). The
   * broker revokes the same tokens on its side and never sends them again (T558), so a granted
   * consent does not revive a still-running agent: only a new agent run, with a new token, gets
   * browser access, and the consent says no until the owner answers. External sessions and
   * pairings are never touched.
   */
  async function answerPanelConsent(granted: boolean): Promise<void> {
    const written = panelConsent.write(granted);
    if (!granted) {
      // T579: for good - the broker may re-send them when it greets anew, before it hears this.
      panelTokens.revokeAllForGood();
      for (const [sessionId, session] of [...sessions]) {
        if (session.kind !== "panel") continue;
        stops.stopSession(sessionId);
        bridge.notifyUnpaired(session.agentId, sessionId);
        await releaseSession(sessionId, "stopped").catch(() => reportTestDiagnostic("agent.session.end-failed"));
      }
    }
    notify();
    await written.catch(() => reportTestDiagnostic("agent.panel.consent-unsaved"));
  }

  /**
   * The projection's conversation part (019 T547), with the consent as the worker records it
   * (T553): the owner's answer here wins over the broker's last overview, so the switch shows a
   * withdrawal at once. With no answer recorded here, the broker's word is shown - except a
   * "granted" this worker never heard, which would hide the first-use card while admitting nothing:
   * the owner is asked again, and that answer lands here too.
   */
  async function conversationProjection(): Promise<ConversationPanelState> {
    const part = conversations.panelState(bridge.status() === "connected");
    const own = await panelConsent.read();
    if (own !== "unknown") return { ...part, consent: own };
    return part.consent === "granted" ? { ...part, consent: "unknown" } : part;
  }

  /**
   * The indicator's control, answered (004/T108, FR-062): the session working in *this* tab brings
   * its main tab forward, at once, without the owner going looking for it.
   *
   * Two facts decide it, and the message is not either of them. The sender is the extension's own
   * content script - `sender.id` is Chrome's attribution and a page cannot forge it - and the tab
   * it came from, which is `sender.tab`, has a live lease. The lease *is* the session: nothing here
   * reads the tab group, because the group is the visible marking and the owner can drag a tab into
   * or out of it.
   *
   * A `tabId` in the body is therefore never the tab that is acted on. A body naming another tab is
   * refused whole rather than quietly ignored, so that one session's page cannot use the control to
   * steer the owner anywhere at all - not to another session's tab, and not to its own either.
   */
  async function focusMainTab(message: unknown, sender: ContentMessageSender): Promise<void> {
    if (!isFocusMainMessage(message)) return;
    if (!sender.id || sender.id !== chrome.runtime?.id) return;
    const from = sender.tab?.id;
    if (from === undefined) return;
    // The body may only ever agree with Chrome. Anything else is a message about a tab this page
    // is not in, which is not a question this control is allowed to ask.
    if (message.tabId !== undefined && message.tabId !== from) return;
    const lease = (await tabs.leases()).find((held) => held.tabId === from);
    // Nobody holds the sending tab: there is no session behind this click, so there is no main tab
    // it could be about. The indicator should not be on that page in the first place.
    if (!lease) return;
    const main = await tabs.mainTabId(lease.sessionId);
    if (main === undefined) return;
    const tab = await chrome.tabs.update(main, { active: true });
    const windowId = tab?.windowId;
    // The tab is only forward if its window is: a session working in a background window would
    // otherwise activate a tab the owner cannot see (FR-062).
    if (windowId !== undefined) await chrome.windows?.update(windowId, { focused: true });
  }

  /**
   * A content script announced itself (004/T107b): a page loaded, and it wants to know whether the
   * tab it is in is held.
   *
   * The answer goes back as an ordinary `indicator` message rather than as a reply on this port,
   * which is what keeps the listener above free to return `false`. Every announcement is answered,
   * including from a tab nobody holds - that answer is "no indicator", and it is what makes a page
   * that kept an indicator across a release (or across a worker eviction) drop it.
   */
  async function announced(message: unknown, sender: ContentMessageSender): Promise<void> {
    if (!isAgentAnnounceMessage(message)) return;
    // Chrome's own attribution of the sender, exactly as the focus-main path reads it: a page
    // cannot forge `sender.id`, and a message from anywhere else is not this extension's.
    if (!sender.id || sender.id !== chrome.runtime?.id) return;
    const from = sender.tab?.id;
    if (from === undefined) return;
    // 034 US3.4: a page reloaded right after a worker restart is answered from the loaded holds.
    await holdsLoaded();
    await indicator.answerAnnouncement(from);
  }

  /**
   * 034 R-515, R-517, R-522: the owner pressed Stop or Resume on the pill in a page.
   *
   * The same two facts as `focusMainTab` decide whose press it is, and the message is neither of
   * them: `sender.id` says it is this extension's content script, `sender.tab.id` is the only tab it
   * can be about, and the lease on that tab is the only session it can reach. A body with anything
   * beside its type is refused whole - a page has nothing to say about which session it stops.
   *
   * Answers whether the press was taken: the pill shows its not-delivered words only when no answer
   * comes at all, so `false` is for a press that was not this worker's to act on.
   */
  async function pillPressed(message: unknown, sender: ContentMessageSender): Promise<PillPressAnswer> {
    const refused = { accepted: false } as const;
    if (!isPillPressType(message) || Object.keys(message).length !== 1) return refused;
    if (!sender.id || sender.id !== chrome.runtime?.id) return refused;
    const from = sender.tab?.id;
    if (from === undefined) return refused;
    const lease = (await tabs.leases()).find((held) => held.tabId === from);
    if (!lease) return refused;
    await holdsLoaded();
    const { sessionId } = lease;
    if (message.type === "ui.agent.pill-resume") {
      // Not held (already resumed, or a conversation's pill): nothing to lift, and nothing wrong.
      await resumeSession(sessionId);
      return { accepted: true };
    }
    const panel = sessions.get(sessionId)?.kind === "panel";
    // 045 R-601, FR-652: "Stop this agent" is the hold path, idle or acting - for an outside agent only.
    if (message.type === "ui.agent.pill-hold") return panel ? refused : { accepted: await holdFromPill(sessionId, from) };
    // 045 R-601, FR-651: Stop re-derives the mode on arrival; a session that turned idle has nothing to stop.
    if (!holds.has(sessionId) && activityWatch.modeOf(sessionId) === "idle") return { accepted: true, outcome: "nothing" };
    if (panel) return { accepted: stopPanelConversation(sessionId) };
    return { accepted: await holdFromPill(sessionId, from) };
  }

  /** 034 R-515: the owner's hold from the page, pressed on tab `from` (unchanged by 045, only routed to). */
  async function holdFromPill(sessionId: string, from: number): Promise<boolean> {
    /**
     * A second Stop, from any of the session's tabs, keeps the first hold - its time, its tab, its
     * line on the card - and only draws the held pill again (review N2): a page still showing Stop is
     * why the owner pressed it twice.
     */
    if (holds.has(sessionId)) {
      await indicator.raiseSession(sessionId).catch(() => reportTestDiagnostic("agent.pill.raise-failed"));
      return true;
    }
    /**
     * Whether this worker has met the session is the owner's side of the record (review round 4): a
     * greeting may drop only a hold set while it had not, and only the session's first one since.
     */
    const hold: SessionHold = { at: new Date().toISOString(), tabId: from, sessionKnown: sessions.has(sessionId) };
    /**
     * The order is the claim (R-515). The hold first, in memory and synchronously, so a call the
     * agent sends while its in-flight ones unwind is refused rather than dispatched; then those calls
     * end exactly as the card's 中斷 ends them - `owner-interrupted`, the question withdrawn with no
     * decision, the site's mode untouched - and only then the slower work: the store, the pills, the
     * pointer, the panel.
     */
    setHold(sessionId, hold);
    stops.interruptSession(sessionId);
    prompts.cancelSession(sessionId, "interrupted");
    noteActivity(sessionId, { at: Date.now(), kind: "hold", outcome: "held" });
    await holdStore.set(sessionId, hold).catch(() => reportTestDiagnostic("agent.hold.record-failed"));
    /**
     * From here the press has been taken (review N2): the session is held and its calls are refused,
     * so a pill or pointer that cannot be redrawn is a diagnostic - answering "not taken" would show
     * the owner the not-delivered words for a Stop that worked.
     */
    try {
      await indicator.raiseSession(sessionId);
      // 045 change log (#98, #99), superseding 034 R-519: the card says Stopped once and the pointer
      // says nothing. It is taken off each held page with the existing `cursor` hide, which also forgets
      // any words a running step left (an empty-words rest step would keep them), so nothing is left
      // to linger after Resume. Resume sends nothing; the next call's step draws the pointer again.
      for (const held of await tabs.leases()) {
        if (held.sessionId === sessionId) hidePointer(held.tabId);
      }
    } catch {
      reportTestDiagnostic("agent.pill.raise-failed");
    }
    notify();
    return true;
  }

  /**
   * 035 R-529, FR-527, FR-533: the owner pressed the pill's move control.
   *
   * The edge is the owner's setting for the browser, not a session's, so no lease is needed: a press
   * from any tab of this extension's own content script is taken, and the tab is only ever Chrome's
   * `sender.tab.id` (a body naming anything beside the edge is refused whole). The body names the edge
   * the control shows rather than asking for a toggle, because while the pill has stepped aside its
   * control names the edge it is not at, and that edge is what the owner chose.
   *
   * Answers whether the edge was stored; the redraw of the held tabs is the caller's, after the answer.
   */
  async function pillMoved(message: unknown, sender: ContentMessageSender): Promise<boolean> {
    if (!isPillMoveType(message) || Object.keys(message).length !== 2) return false;
    const to = (message as Partial<PillMovePress>).to;
    if (!isPillEdge(to)) return false;
    if (!sender.id || sender.id !== chrome.runtime?.id) return false;
    if (typeof sender.tab?.id !== "number") return false;
    await pillEdge.set(to);
    return true;
  }

  /** 035 R-529: every tab every session holds draws its pill again, at the owner's edge now. */
  async function redrawPills(): Promise<void> {
    // The held/working state of each pill comes from the hold mirror (034 R-518).
    await holdsLoaded();
    for (const lease of await tabs.leases()) indicator.raise(lease.tabId, lease.sessionId);
  }

  /**
   * 035 R-527, FR-531, FR-532: the owner pressed the pill's "Open side panel".
   *
   * Everything before the open is synchronous. The browser accepts `sidePanel.open()` only while the
   * press's user gesture is live, and one `await` spends it (measured, R-527) - so no lease lookup, no
   * hold read, no storage read comes first, and this function is entered from the listener with
   * nothing awaited before it. `activateWorkspace` issues the open before its own first suspension,
   * and is what the toolbar icon and Alt+A call, so it is the same panel. Opening grants nothing
   * (FR-532), so a tab no session holds may open it too.
   *
   * Answers whether the open went through; any refusal or rejection is `false`.
   */
  async function pillOpened(message: unknown, sender: ContentMessageSender): Promise<boolean> {
    if (!isPillOpenType(message) || Object.keys(message).length !== 1) return false;
    if (!sender.id || sender.id !== chrome.runtime?.id) return false;
    const from = sender.tab?.id;
    if (typeof from !== "number") return false;
    try {
      await activateWorkspace(from);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 034 R-520, FR-519: Stop on a side-panel conversation's pill is the conversation's own Stop.
   *
   * No hold: the broker ends the turn, and the next message may use the browser again. The browser
   * step in flight ends at once rather than when the broker's cancel reaches the agent. Nothing is
   * done when the conversation cannot be reached - no broker on this relay run, or a token that maps
   * to no conversation - and the press is answered as not taken.
   */
  function stopPanelConversation(sessionId: string): boolean {
    const token = panelTokenOf.get(sessionId);
    const conversationId = token === undefined ? undefined : panelTokens.conversationOf(token);
    if (conversationId === undefined || conversations.current() === undefined) return false;
    stops.interruptSession(sessionId);
    prompts.cancelSession(sessionId, "interrupted");
    conversations.command({ type: "ui.conversation.stop", payload: { conversationId } });
    notify();
    return true;
  }

  /**
   * 034 R-514, R-521: the hold is lifted - from the pill or the session card. A session that is not
   * held, or that this worker does not know, changes nothing. The calls refused while it was held
   * stay answered; nothing is replayed.
   */
  async function resumeSession(sessionId: string): Promise<void> {
    await holdsLoaded();
    if (!holds.has(sessionId)) return;
    await deleteHolds([sessionId]);
    noteActivity(sessionId, { at: Date.now(), kind: "resume", outcome: "resumed" });
    await indicator.raiseSession(sessionId);
    notify();
  }

  /** This worker's view of which browser run it belongs to (013/R-184); read once, on first ask. */
  const browserRun = sessionBrowserRun();
  /** Who this browser is (018 R-268): one instance, so the id is read or minted once per worker. */
  const browserIdentity = localBrowserIdentity();
  /**
   * The relay's last word on the other browsers (018 `browser-peers`), for the panel's row. In
   * memory only and dropped with the link: a count nobody has confirmed since is not one to show.
   */
  let browserPeers: { others: number; defaultName: string } | undefined;

  /**
   * The owner's upload directories, as the relay last reported them (014 FR-194).
   *
   * In memory and nowhere else: the file is the host's, this is a picture of it, and a copy that
   * outlived the link would show the owner a list nobody had confirmed. `undefined` until a relay
   * answers - which an old relay never does - so the panel can tell "no directories" from "nobody
   * has told me".
   */
  let uploadRoots: { roots: string[]; path: string; malformed?: boolean; preserved?: string } | undefined;
  /**
   * Revokes the relay has not confirmed; re-sent on every fresh link until it does (FR-192).
   *
   * Kept in `chrome.storage.session` as well as here (review 2026-11-05 C7): the owner presses
   * "forget this directory" while the link is down, the worker is evicted before the next relay
   * greets, and a set held in memory alone forgot the press - the host kept the directory and the
   * row came back with nothing said. Session storage dies with the browser, as the press should.
   */
  const uploadRootsToRemove = new Set<string>();
  const UPLOAD_REVOKES_KEY = "agentUploadRootRevokes";
  const revokeArea = (): { get(keys: string[]): Promise<Record<string, unknown>>; set(values: Record<string, unknown>): Promise<void> } | undefined =>
    typeof chrome !== "undefined" ? chrome.storage?.session : undefined;
  async function loadPendingRevokes(): Promise<void> {
    const raw = await revokeArea()?.get([UPLOAD_REVOKES_KEY]).catch(() => undefined);
    const stored = raw?.[UPLOAD_REVOKES_KEY];
    if (Array.isArray(stored)) for (const root of stored) if (typeof root === "string") uploadRootsToRemove.add(root);
  }
  function savePendingRevokes(): void {
    void revokeArea()?.set({ [UPLOAD_REVOKES_KEY]: [...uploadRootsToRemove] }).catch(() => undefined);
  }
  /**
   * The owner's "from now on" answers, and which of them the host's list did not come back with
   * (S3 review F2).
   *
   * Two sets rather than a flag, because the two states are different questions: one is waiting for
   * the list that follows every answer, and the other is a directory that list arrived without -
   * which is the panel's notice. It is the only place the owner's answer and the host's file are
   * both known, and it holds nothing across a worker eviction on purpose: the file is the truth,
   * and a remembered complaint about a write that may have succeeded since would be furniture.
   */
  const uploadRootsAnswered = new Set<string>();
  const uploadRootsNotRecorded = new Set<string>();
  /**
   * The `always` answers whose host call has not arrived yet, by that call's id.
   *
   * The list is asked for when it does (or when {@link UPLOAD_ROOTS_RECORD_WAIT_MS} passes without
   * it), and only then do its directories join `uploadRootsAnswered`: a listing that arrives before
   * the host has written was read before the write, and is no verdict on the answer.
   */
  const uploadRecordsAwaited = new Map<string, { directories: string[]; timer: ReturnType<typeof setTimeout> }>();

  function settleUploadRecord(callId: string): void {
    const awaited = uploadRecordsAwaited.get(callId);
    if (awaited === undefined) return;
    uploadRecordsAwaited.delete(callId);
    clearTimeout(awaited.timer);
    for (const directory of awaited.directories) uploadRootsAnswered.add(directory);
    bridge.requestUploadRoots();
    notify();
  }

  /**
   * Which site a directory question belongs to (014/R-187 §3).
   *
   * The request names a session and not a tab - the paths are the host's business and the tab is
   * not part of the question - but a card belongs to a session's work, and the panel says whose.
   * So it is the session's own tab: the active one it holds, or the first, which for a
   * `file_upload` is the tab the call was about.
   */
  async function siteOfSession(sessionId: string): Promise<string | undefined> {
    const held = (await tabs.leases()).filter((lease) => lease.sessionId === sessionId);
    let fallback: string | undefined;
    for (const lease of held) {
      const tab = await getTabSnapshot(lease.tabId);
      const site = tab === undefined ? undefined : siteOfUrl(tab.url);
      if (site === undefined) continue;
      if (tab?.active === true) return site;
      fallback ??= site;
    }
    return fallback;
  }

  /**
   * The owner's answer to one file the host is holding (014 FR-193, R-187 §3).
   *
   * The card is an ordinary `ask`, which is what gives it 011's bounds, its waiting ticks and its
   * badge for a panel nobody has open - the person is being asked about their own disk and there is
   * no reason for that question to behave differently from every other. Its endings become six of
   * the answer frame's seven words (`once`, `always`, `deny`, `timed-out`, `busy`, `interrupted`);
   * the seventh, `held` (034 FR-515), is answered without a card. The list is asked for again
   * afterwards because an answer may have changed it.
   */
  async function askUploadDirectory(request: {
    sessionId: string;
    callId: string;
    files: Array<{ path: string; directory: string }>;
  }): Promise<void> {
    /**
     * 034 FR-515 (review I2): the host asks before the call crosses, so the hold has not refused
     * that call yet - and a card about the owner's disk is the last thing a session they stopped
     * should raise. Answered at once, in its own word, which the host refuses as `owner-held`.
     */
    await holdsLoaded();
    if (holds.has(request.sessionId)) {
      bridge.sendUploadConsentResult(request.callId, "held");
      return;
    }
    const site = await siteOfSession(request.sessionId);
    /**
     * Again after the site's lookup (review round 2, G1): a Stop pressed during that await set the
     * hold after the check above and withdrew only a card already standing, so this one would be
     * raised for a session the owner just stopped. Nothing awaits between here and `prompts.ask`.
     */
    if (holds.has(request.sessionId)) {
      bridge.sendUploadConsentResult(request.callId, "held");
      return;
    }
    if (site === undefined) {
      /**
       * No tab, so no session's work this could belong to (S3 review F3).
       *
       * Not asked, and not declined either: `deny` is the owner's word for "no", and this is a
       * card that was never raised - nobody saw a path, nobody pressed anything. `interrupted` is
       * the ending that says exactly that, and the host turns it into the stop that refused
       * nothing, which an agent may simply make again once the session holds a tab.
       */
      reportTestDiagnostic("agent.upload.consent-no-site");
      bridge.sendUploadConsentResult(request.callId, "interrupted");
      return;
    }
    const answer = await prompts.ask({
      callId: request.callId,
      sessionId: request.sessionId,
      site,
      tool: "file_upload",
      kind: "upload-directory",
      files: request.files,
      // How many, never which, in the card's one line - the paths themselves are the card's body,
      // shown in full because that is the decision (FR-193).
      argsSummary: summariseToolCall("file_upload", { files: request.files }),
    });
    const decision =
      answer.decision === "allow"
        ? answer.rememberDirectory
          ? "always"
          : "once"
        : answer.decision === "deny"
          ? "deny"
          : answer.decision === "timed-out"
            ? "timed-out"
            : answer.decision === "busy"
              ? // S3 review F3: the owner is already answering something else, so this card was
                // never raised. Its own word, because the host has one - `prompt-pending`, which
                // every other tool of this product answers that situation with - and calling it an
                // interrupt would tell the agent the owner ended a step they never saw.
                "busy"
              : // `stopped`, `released` and `interrupted` are the same fact to the host: nothing was
                // decided and the call is over. `interrupted` is the word for it, and the host turns
                // it into the stop that says nothing refused the call (FR-179).
                "interrupted";
    // 011 FR-146 (S3 review F1): the sentence that says where to click, on the one ending that has
    // one. It is the controller's, set when the card was raised into a panel nobody had open, and
    // the host puts it on the answer the agent reads - dropping it here left the person with a
    // refusal and no way to learn what would have prevented it.
    const hint = answer.decision === "timed-out" ? answer.hint : undefined;
    if (decision === "always") {
      // What the owner has just been promised (S3 review F2): the list asked for once the host has
      // written is the one that says whether the host kept it.
      const directories: string[] = [];
      for (const file of request.files) {
        // Except a drive or a share root, which the host refuses to remember and uploads once
        // instead (S3 review F7): a list without it is not a write that failed. The rule is the
        // contract's, read here rather than restated, so the two ends cannot drift.
        if (isRootDirectory(file.directory)) continue;
        directories.push(file.directory);
        uploadRootsNotRecorded.delete(file.directory);
      }
      const previous = uploadRecordsAwaited.get(request.callId);
      if (previous !== undefined) clearTimeout(previous.timer);
      uploadRecordsAwaited.set(request.callId, {
        directories,
        timer: setTimeout(() => settleUploadRecord(request.callId), UPLOAD_ROOTS_RECORD_WAIT_MS),
      });
      bridge.sendUploadConsentResult(request.callId, decision, hint);
      // Not the list yet: the host writes only after this answer reaches it, and places the call
      // only after writing - so the call arriving is when the list is worth reading (FR-194).
      notify();
      return;
    }
    bridge.sendUploadConsentResult(request.callId, decision, hint);
    // Nothing this answer did can have changed the file, but another session may have.
    bridge.requestUploadRoots();
    notify();
  }

  /**
   * "This browser" for the panel (018 FR-268, FR-279): the owner's name or the default, and how
   * many other browsers the relay counted. Before the relay has reported peers the default is this
   * browser's kind alone and the others are not claimed (0, so the panel shows no others row).
   * Absent when there is no identity to name - no storage, or a read that failed.
   */
  async function browserProjection(): Promise<Pick<AgentPanelState, "browser">> {
    const identity = await browserIdentity.read().catch(() => {
      reportTestDiagnostic("agent.browser.identity-unreadable");
      return undefined;
    });
    if (identity === undefined) return {};
    const defaultName =
      browserPeers?.defaultName ??
      defaultBrowserNames([{ browserId: identity.browserId, kind: identity.kind, startedAt: "" }]).get(identity.browserId) ??
      "Browser";
    return {
      browser: {
        name: identity.name ?? defaultName,
        defaultName,
        kind: identity.kind,
        others: browserPeers?.others ?? 0,
      },
    };
  }

  const bridge = createAgentBridge({
    connectNative: options.connectNative ?? connectAgentNativeHost,
    ...(options.disconnectReason === undefined ? {} : { disconnectReason: options.disconnectReason }),
    onDisconnected(reason) {
      void recordBridgeDisconnect(reason).catch(() => reportTestDiagnostic("agent.bridge.disconnect-record-failed"));
    },
    /**
     * A session announced itself (004/T099i): the relay forwarded its greeting.
     *
     * This is the whole of session liveness. It used to happen inside `decidePairing`, which only
     * ran because a server sends a `pair-request` on every attach - so the registry and the 15 s
     * reconciliation depended on pairing cadence, and S2 is the slice that changes pairing.
     *
     * The host's id is adopted as-is. A relay that reconnected during one agent session repeats the
     * same id, so an id this worker already knows is a *reconnect*: keep its group, its tabs and
     * its binding, and only note that it is alive. An id it has not seen is a new session beside
     * the ones already running, never in place of them (D-M3-3).
     */
    onSessionAnnounced(announcement) {
      if (announcement.intent === "choose") {
        // 018 R-273, R-279: a choose-only link, not a session - no card, no record, no tab group,
        // no reconciliation entry. It may only carry choice frames from here on.
        chooseLinks.add(announcement.sessionId);
        return;
      }
      if (announcement.role === "broker") {
        // 019 R-312: the relay checked the broker's secret; the worker keeps one per relay run.
        if (conversations.announce(announcement.sessionId)) brokerGreeted(announcement.sessionId);
        return;
      }
      if (conversations.isBroker(announcement.sessionId)) {
        // The relay refuses this already; an ordinary greeting never takes the broker's id here either.
        reportTestDiagnostic("agent.conversation.broker-session-taken");
        return;
      }
      // 034 review N1: a hold read that failed at start is tried again, so the greeting's first call
      // is decided against what the previous worker left rather than against nothing.
      void holdsLoaded();
      const known = sessions.get(announcement.sessionId);
      const helloAt = new Date().toISOString();
      /**
       * 019 R-321, T553: a greeting with a panel token is a panel session whether or not the token
       * is live - an unknown one is refused as `not-admitted`, never downgraded to an external
       * pairing - and one without a token is external whatever its agent id says. Decided afresh on
       * every greeting; the token stays in memory beside the session, never in its record.
       */
      const kind = announcement.panelToken === undefined ? undefined : ("panel" as const);
      if (announcement.panelToken === undefined) panelTokenOf.delete(announcement.sessionId);
      else panelTokenOf.set(announcement.sessionId, announcement.panelToken);
      if (kind !== undefined) {
        const conversationId = panelTokens.conversationOf(announcement.panelToken!);
        reportTestDiagnostic(conversationId === undefined ? "agent.panel.token-unknown" : "agent.panel.session");
        // 023 T717 (R-365, FR-364): the conversation's own `hallpass` server took the browser tools -
        // the broker is told once per run, which is how it knows the agent did not skip them.
        if (conversationId !== undefined && announcement.agentId === panelAgentId(conversationId)) {
          conversations.browserAttached(conversationId, announcement.panelToken!);
        }
      }
      if (known && known.agentId !== announcement.agentId) {
        /**
         * A known session id greeting under another agent (security review 2026-11-05 S15). A
         * session is one agent's: its leases, its tab group, its standing with the owner. Taking the
         * new agent id onto the old record would hand all of that to whoever presents the id - which
         * S2 discloses to other sessions through `holder`. The old session is ended as the relay
         * would end it, and the greeting then registers a fresh session for the agent it names,
         * which holds nothing and pairs on its own.
         */
        reportTestDiagnostic("agent.session.agent-changed");
        replacedSessions.add(announcement.sessionId);
        void releaseSession(announcement.sessionId, "interrupted")
          .catch(() => reportTestDiagnostic("agent.session.end-failed"))
          .finally(() => {
            if (sessions.has(announcement.sessionId)) return;
            contextFor(announcement.sessionId);
            sessions.set(announcement.sessionId, {
              agentId: announcement.agentId,
              agentName: shownText(announcement.displayName),
              lastHelloAt: helloAt,
              lastActivityAt: helloAt,
              ...(kind === undefined ? {} : { kind }),
            });
            void tabs.announce(announcement.sessionId, helloAt).catch(() => undefined);
            notify();
          });
        return;
      }
      /**
       * 034 FR-519 (review I1, round 4): a conversation is never held, and a press that reached a
       * restarted worker before this greeting held what it could not tell was one. Whether this
       * greeting may settle the hold is the hold's own record (`settleHold`), never this greeting's
       * fields. A hold not loaded yet is settled by the load, from the first greeting noted here.
       */
      if (holds.has(announcement.sessionId)) settleHold(announcement.sessionId, kind !== undefined);
      else if (!holdsLoadDone && !greetedBeforeLoad.has(announcement.sessionId)) {
        greetedBeforeLoad.set(announcement.sessionId, { withToken: kind !== undefined });
      }
      if (known) {
        known.lastHelloAt = helloAt;
        known.lastActivityAt = helloAt;
        known.agentName = shownText(announcement.displayName);
        if (kind === undefined) delete known.kind;
        else known.kind = kind;
      } else {
        contextFor(announcement.sessionId);
        sessions.set(announcement.sessionId, {
          agentId: announcement.agentId,
          agentName: shownText(announcement.displayName),
          lastHelloAt: helloAt,
          lastActivityAt: helloAt,
          ...(kind === undefined ? {} : { kind }),
        });
      }
      // Written where an evicted worker will find it: the reconciliation's alarm may fire in a
      // worker that never saw this greeting.
      void tabs.announce(announcement.sessionId, helloAt).catch(() => undefined);
      notify();
    },
    /** 019 R-323: a conversation frame, accepted only from this relay run's broker session. */
    onConversationFrame(frame) {
      conversations.receive(frame);
    },
    /**
     * The folder a session's host reported (016 FR-226, R-204), kept on the session's persisted
     * record so the card still names it after a worker restart. A label for a session this worker
     * does not have is somebody else's, and is dropped. Neither the label nor the id is logged.
     */
    onSessionLabel({ sessionId, label }) {
      if (!sessions.has(sessionId)) {
        reportTestDiagnostic("agent.session.label-unknown");
        return;
      }
      void tabs
        .setLabel(sessionId, label)
        .then((stored) => {
          if (stored) notify();
        })
        .catch(() => reportTestDiagnostic("agent.session.label-failed"));
    },
    async decidePairing(request) {
      /**
       * 019 R-321, T553: a panel session is answered here and never by the pairing controller - a
       * synthetic accepted result when its token and the panel consent admit it, an unmarked refusal
       * (`not-admitted` at the host) when not. Nothing is read from or written to `agentPairings`,
       * and no card is raised. An external session naming a panel agent id is refused the same way:
       * that namespace is never offered to the owner as an agent to pair.
       */
      const asking = sessions.get(request.sessionId);
      if (asking?.kind === "panel") {
        return (await panelAdmitted(request.sessionId, asking)) ? "accepted" : "unpaired";
      }
      if (isPanelAgentId(request.agentId)) {
        reportTestDiagnostic("agent.panel.external-panel-id");
        return "unpaired";
      }
      // Pairing, and only pairing (004/T099i). The session behind this request announced itself on
      // its greeting; what is left here is the owner's question about the agent.
      if (!pairingRequestedAt.has(request.agentId)) pairingRequestedAt.set(request.agentId, new Date().toISOString());
      return pairing.decidePairing({
        agentId: request.agentId,
        displayName: request.displayName,
        origin: request.origin,
        // Who is waiting, for the ticks alone (011): the card is about an agent, but the frame the
        // relay routes is addressed to a session, and this is the session that raised the card.
        sessionId: request.sessionId,
        // The host's id for this exchange (015 FR-218), kept beside the waiting session so a
        // withdrawal of an earlier question cannot take down the one being asked now.
        ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
      });
    },
    /**
     * The host stopped waiting for this session's answer (015 FR-216, FR-217). The worker's own
     * expiry, run now instead of at its mirrored bound: the card, the panel and the icon follow it
     * exactly as they follow the clock, so there is no second path to keep in step.
     */
    onPairWithdraw({ agentId, sessionId, requestId }) {
      pairing.withdraw(agentId, sessionId, requestId);
    },
    /**
     * 018 FR-274: "Use this browser for <agent>?". Only on a link that greeted as a choose link: an
     * ordinary session, or one this worker never heard, cannot raise it. The name is the agent's
     * own and is shown as inert text.
     */
    onBrowserChoiceRequest(request) {
      if (!chooseLinks.has(request.sessionId)) {
        reportTestDiagnostic("agent.browser-choice.not-a-choose-link");
        return;
      }
      choices.raise(request);
    },
    onBrowserChoiceWithdraw({ sessionId, requestId }) {
      choices.withdraw(sessionId, requestId);
    },
    // 017 R-248, R-251: `propose_sites` is dispatched to `sitePlanRunner` above, so the host may send it.
    sitePlans: true,
    /**
     * 031 R-452, FR-468: the owner's answer in the agent's client. It settles only a question of the
     * session the frame names, from an outside agent, that this worker put to that client; the
     * controller refuses anything else (late, another session's, a choice not offered) and logs it.
     */
    onPromptAnswer({ sessionId, callId, promptId, choice }) {
      if (!outsideSession(sessionId)) {
        reportTestDiagnostic("agent.prompt.other-session");
        return;
      }
      prompts.decideByCall(callId, promptId, choice, "client", sessionId);
    },
    /**
     * Which run of the browser is answering (013/R-184, FR-168).
     *
     * One instance for this worker, so the id is read or minted once and the same one travels on
     * every pairing answer; it lives in `chrome.storage.session`, which is what makes it survive a
     * recycling of this worker and end when the browser does. The host compares it to decide
     * whether the screenshots it is holding for this session are still this browser's.
     */
    browserRunId: () => browserRun.id(),
    /** 018 R-268, R-276: the identity on every ack, and its re-mint on a conflict. */
    browserIdentity: {
      read: () => browserIdentity.read(),
      async remint() {
        const reminted = await browserIdentity.remint();
        notify();
        return reminted;
      },
    },
    onBrowserPeers(peers) {
      browserPeers = peers;
      notify();
    },
    callTool: handleToolCall,
    onStop(frame) {
      if (frame.callId !== undefined) {
        // The host's per-call backstop (D-M3-1). The session is still running; only this one call
        // is over - and if it was a batch or a wait, it is still walking steps or watching a page,
        // so it is told to stop as well as being abandoned (FR-046, FR-048). A question the owner
        // is looking at goes down with it, and a question raised by a *different* call does not
        // (B5): that call has not been given up on and its answer still has somewhere to go.
        prompts.cancel(frame.callId);
        stops.stop(frame.callId);
        return;
      }
      // No call named: the MCP session itself has ended (M4 Part A). This is the only event that
      // releases the session's tabs - a relay dropping is not it, because one agent session
      // outlives any number of relay connections (D-M3-3). A `stop` for some *other* session is
      // ignored rather than applied to this one.
      if (frame.sessionId === undefined) {
        // The owner stopped everything, which is the widest reading of Stop and the safe one when
        // they have just asked for it (003). Every live session goes, not the one that happens to
        // have called most recently - and so does every question and every call in flight.
        prompts.cancel();
        stops.stop();
        void diagnostics.releaseAll().catch(() => undefined);
        void attachments.releaseAll().catch(() => undefined);
        for (const ending of [...sessions.keys()]) {
          void releaseSession(ending).catch(() => reportTestDiagnostic("agent.session.end-failed"));
        }
        return;
      }
      // A `stop` naming a session this worker does not have is about somebody else's work.
      if (!sessions.has(frame.sessionId)) {
        reportTestDiagnostic("agent.stop.other-session");
        return;
      }
      // This session's calls, and only this session's (004/T105a). The unnamed stop above is the
      // owner's; a named one is one agent's session ending, and another agent's batch is still its
      // own work. Its questions go the same way, inside `releaseSession`.
      stops.stopSession(frame.sessionId);
      // Nothing this session attached may outlive it: the session ending is the last moment the
      // owner's grant could still be said to cover a debugger this worker opened.
      void releaseSession(frame.sessionId).catch(() =>
        reportTestDiagnostic("agent.session.end-failed"),
      );
    },
    onSessionEnded(ended) {
      // The relay saw one server's socket close. That server's session is over and no other is:
      // 003 released "the" session here, which with several live released the wrong agent's tabs.
      if (chooseLinks.delete(ended)) {
        // 018: a choose link ending takes its card with it; there was no session to release.
        choices.endSession(ended);
        return;
      }
      // 019: the broker's link ending; there was no agent session to release. The tokens it issued
      // die with it (R-321): its agents' servers are refused from the next call.
      if (conversations.ended(ended)) {
        panelTokens.revokeAll();
        return;
      }
      if (!sessions.has(ended)) {
        reportTestDiagnostic("agent.session.end-unknown");
        return;
      }
      void releaseSession(ended).catch(() => reportTestDiagnostic("agent.session.end-failed"));
    },
    onRelayStarted(relayPid, recordPath, mcpServerPath) {
      lastRelayPid = relayPid;
      // 047 R-618: kept only when the greeting named one, as the record path above; an older helper
      // must not blank the location its successor reported.
      if (mcpServerPath !== undefined) void rememberMcpServerPath(mcpServerPath);
      // Kept only when the greeting named one: a relay from before the field must not blank a
      // path its predecessor gave, which is still where the record is.
      if (recordPath !== undefined) lastRecordPath = recordPath;
      // 018 (T515 m2): a fresh relay carries no choose links by construction. A same-browser
      // handoff keeps the status "connected" and the superseded relay sends no session-ended, so
      // its links and their card end here; a press now could reach nobody.
      if (chooseLinks.size > 0 || choices.current() !== undefined) {
        chooseLinks.clear();
        choices.clear();
        notify();
      }
      // 019 R-312: one broker per relay run; this run's broker greets this relay afresh. 019 R-321,
      // T572: its tokens are held for the greeting window, not revoked here (`holdPanelTokens`).
      const tokensFrom = conversations.current();
      conversations.relayStarted();
      holdPanelTokens(tokensFrom);
      // The greeting side of the T169 ring: which worker instance was greeted by which host. Two
      // instance ids greeted inside one test is the two-instances shape; one id with a new host
      // pid is a drop and re-open.
      void recordBridgeGreeting(relayPid, recordPath).catch(() => reportTestDiagnostic("agent.bridge.greeting-record-failed"));
      /**
       * A relay announced itself on a freshly opened port. Every session this worker still holds
       * has to greet that relay again inside the bound; the ones that do not are released.
       *
       * The window is opened in storage rather than in memory, and closed by an alarm, so the whole
       * of it survives the worker being evicted in the middle - which is the likeliest thing to
       * happen during fifteen seconds in which no agent is calling anything.
       */
      void tabs
        .beginReconciliation(new Date().toISOString())
        .then(scheduleReconcileAlarm, () => reportTestDiagnostic("agent.reconcile.arm-failed"));
      /**
       * The list, on every link (014 FR-194, R-187 §4).
       *
       * Asked for here rather than once at startup because the relay is what answers it, and a new
       * relay is a new process that has just read the file: this is the moment the panel's rows can
       * be made true again. A relay from before the feature drops the request and the rows stay
       * absent, which is exactly what an old host should look like.
       */
      bridge.requestUploadRoots();
      // And the revokes it never confirmed (FR-192): the press is made again, not forgotten - read
      // back from session storage first, for a worker that was not the one that heard the press (C7).
      void loadPendingRevokes().then(() => {
        for (const root of uploadRootsToRemove) bridge.removeUploadRoot(root);
      });
    },
    /**
     * The host is holding a `file_upload` about a file outside the owner's directories (FR-193).
     *
     * Raised as a card and answered on the link; nothing is awaited by the caller, because the
     * frame handler must not be held for the two minutes a person may take. The answer's own frame
     * is what the host is waiting on.
     */
    onUploadConsentRequest(request) {
      void askUploadDirectory(request).catch(() => {
        reportTestDiagnostic("agent.upload.consent-failed");
        // A question that could not be raised is not an answer the owner gave: the host is told
        // nothing was decided, which it reads as the stop that refused nothing.
        bridge.sendUploadConsentResult(request.callId, "interrupted");
      });
    },
    onUploadRoots(listing) {
      uploadRoots = listing;
      // A revoke the relay has now confirmed is no longer pending; one still on the list is, and
      // is asked for again on the next link.
      let confirmed = false;
      for (const root of [...uploadRootsToRemove]) {
        if (!listing.roots.includes(root)) {
          uploadRootsToRemove.delete(root);
          confirmed = true;
        }
      }
      if (confirmed) savePendingRevokes();
      /**
       * And the other direction (S3 review F2): a "from now on" the list did not come back with.
       *
       * This listing is the answer to the request made right after the owner answered, so a
       * directory missing from it is a write that did not happen - the one thing the panel can say
       * about it and the agent's `upload-directory-not-recorded` cannot say to the owner. A later
       * listing that does carry it clears the notice, because the file is what is true.
       */
      for (const directory of [...uploadRootsAnswered]) {
        uploadRootsAnswered.delete(directory);
        if (!listing.roots.includes(directory)) uploadRootsNotRecorded.add(directory);
      }
      for (const directory of [...uploadRootsNotRecorded]) {
        if (listing.roots.includes(directory)) uploadRootsNotRecorded.delete(directory);
      }
      notify();
    },
    scheduleRetry: scheduleRetryAlarm,
    onStatusChange(status) {
      if (status === "connected") {
        clearRetryAlarm();
        scheduleHeartbeatAlarm();
      } else {
        clearHeartbeatAlarm();
        // The link is gone, so the connection that raised a pairing prompt is gone with it. The
        // prompt is dropped before the panel is told anything, so the owner is never shown an
        // Accept button whose answer could reach nobody. The same is true of a question about an
        // effect (B3): the call that raised it cannot be answered any more, so an Allow pressed
        // afterwards would run an effect for nobody. Both questions end here.
        prompts.cancel();
        void pairing.abandonPending();
        // 018: the relay that counted the other browsers is gone; the next one counts again.
        browserPeers = undefined;
        // And the choose links it carried, with their cards: a press now could reach nobody.
        chooseLinks.clear();
        choices.clear();
      }
      options.onStatusChange?.(status);
      notify();
    },
    reportDiagnostic: reportTestDiagnostic,
  });

  return {
    bridge,
    pairing,
    tabs,
    siteModes,
    prompts,
    sitePlans: {
      approve: approveSitePlan,
      async withdraw(sessionId) {
        const active = await sitePlanStore.forSession(sessionId).catch(() => undefined);
        await sitePlanStore.clear(sessionId);
        // FR-263: one line for a plan that was there; a withdraw of nothing says nothing.
        if (active !== undefined && sessions.has(sessionId)) {
          noteSitePlan(sessionId, "withdrawn", active.origins.length);
        }
        notify();
      },
      forSession: (sessionId) => sitePlanStore.forSession(sessionId),
    },
    status: () => bridge.status(),
    async projection(): Promise<AgentPanelState> {
      const state = await pairing.state();
      // A session appears only for an agent that is *currently* paired and connected: an entry for
      // one the owner just unpaired would show tabs nobody may still drive.
      const live: Array<{
        sessionId: string;
        agentId: string;
        agentName: string;
        tabs: AgentTab[];
        lastActivityAt: string;
        label?: string;
        conversationId?: string;
        startedAt?: string;
        colour?: (typeof AGENT_SESSION_COLOURS)[number];
        sitePlan?: { origins: string[] };
        grants?: Array<{ site: string; kind: "page-actions" | "diagnostics" | "scripts"; source: "client" | "browser" }>;
        site?: string;
      }> = [];
      for (const [id, session] of sessions) {
        // 019 R-321: and a panel session only while it is admitted.
        if (!(await admitted(id, session))) continue;
        // 016 FR-226 - FR-228, R-205: who the card is about, read from the persisted record so it
        // is the same after a worker restart. A session with no record yet shows none of it.
        const identity = await tabs.identity(id).catch(() => undefined);
        // 017 FR-259: the plan the card shows is the one the gate reads, from the same store.
        const sitePlan = await planOf(id).catch(() => undefined);
        // 031 FR-475, R-458: and the grants it shows are the ones the gate reads, with their source -
        // for this session's agent only, as the gate reads them.
        const grants = (await sessionGrantStore.list(id, session.agentId).catch(() => []))
          .slice(0, AGENT_SESSION_GRANTS_SHOWN)
          .map((grant) => ({ site: grant.site, kind: grant.kind, source: grant.source }));
        const sessionTabs = (await tabs.context(id)).tabs;
        /**
         * 024 FR-393 (frames.md "Session card: `site`"): the site the session is acting on - its main
         * tab's (the tab it last opened, claimed or acted on) canonical origin, as the site modes key
         * it - for the card's link to that site's permissions. A web page only: a tab on another
         * scheme has no permissions to manage.
         */
        const mainTabId = await tabs.mainTabId(id).catch(() => undefined);
        const mainUrl = sessionTabs.find((tab) => tab.tabId === mainTabId)?.url;
        const actingOn = mainUrl === undefined ? undefined : siteOfUrl(mainUrl);
        // 045 R-605: a side-panel session's card is titled from its conversation, never from a folder label.
        const conversationId = conversationOfSession(id);
        live.push({
          sessionId: id,
          agentId: session.agentId,
          // The greeting's name, not the pairing record's: one agent id is shared by every MCP
          // client on the machine, and the record names whichever client paired first.
          agentName: session.agentName,
          tabs: sessionTabs,
          lastActivityAt: session.lastActivityAt,
          ...(actingOn === undefined || !isWebOrigin(actingOn) ? {} : { site: actingOn }),
          ...(conversationId === undefined ? {} : { conversationId }),
          ...(identity === undefined
            ? {}
            : {
                ...(identity.label === undefined || session.kind === "panel" ? {} : { label: identity.label }),
                startedAt: identity.firstSeenAt,
                colour: AGENT_SESSION_COLOURS[identity.colourIndex % AGENT_SESSION_COLOURS.length],
              }),
          ...(sitePlan === undefined || sitePlan.origins.length === 0
            ? {}
            : { sitePlan: { origins: sitePlan.origins } }),
          ...(grants.length === 0 ? {} : { grants }),
        });
      }
      /**
       * The browser's tabs, with who holds each (004/T109a, FR-060).
       *
       * Beside the per-session lists rather than inside them: a session's list answers "what is
       * this agent working on", and this answers "who has my tabs" - including the two cases a
       * session's own list cannot contain, a tab nobody holds and one another session does. Built
       * from the browser's tab records and the lease store, never from a document: the panel is
       * held to the same rule `tabs_context` is, because listing takes no lease.
       */
      const [snapshots, leases] = await Promise.all([queryTabSnapshots(), tabs.leases()]);
      const holders = new Map(leases.map((lease) => [lease.tabId, lease.sessionId]));
      const browserTabs: AgentPanelTab[] = snapshots.map((tab) => {
        const holder = holders.get(tab.id);
        return {
          tabId: tab.id,
          url: tab.url,
          title: tab.title,
          active: tab.active,
          windowId: tab.windowId,
          holder: holder === undefined ? "none" : { sessionId: holder },
        };
      });
      const prompt = prompts.current();
      const plan = prompts.currentPlan();
      // 017 R-247: the site-plan proposal awaiting the owner, present only while it is asked.
      const sitePlanQuestion = prompts.currentSitePlan();
      // 018 FR-274: the earliest "Use this browser?" request still standing.
      const browserChoice = choices.current();
      /**
       * The sites the owner has decided about, plus the ones the session's tabs are actually on.
       *
       * Both halves are needed and neither is enough. Without the stored half the owner could not
       * see a decision they made yesterday; without the live half they could not make a *first*
       * decision at all - a site enters the store only when it has a mode, so a list of stored sites
       * alone would never contain the page the agent is about to act on. An undecided site appears
       * here at its default, `ask`, which is exactly what it is under.
       */
      const decided = await siteModes.list();
      const known = new Set(decided.map((record) => record.site));
      const visible = [...decided];
      for (const session of live) {
        for (const tab of session.tabs) {
          const site = siteOfUrl(tab.url);
          if (site && !known.has(site)) {
            known.add(site);
            visible.push({ site, mode: "ask", diagnosticsGranted: false });
          }
        }
      }
      /**
       * What each card says (006 R-127): the *sites* a session is on - host names, deduped, never
       * a title, because a title is the page's word and the panel shows nothing a page authored -
       * and whether it is the one the owner is being asked about right now.
       */
      const waitingOn = prompts.currentSession();
      // The recording line each card shows (008 FR-109): read from the session area, so a card is
      // right about a recording a previous worker started.
      const recordings = await recorder.listStates().catch(() => ({}) as Awaited<ReturnType<typeof recorder.listStates>>);
      const cards = live.map((session) => {
        const recording = recordings[session.sessionId];
        const inFlight = stops.inFlight(session.sessionId);
        return {
          ...session,
          sites: [
            ...new Set(session.tabs.map((tab) => hostOfUrl(tab.url)).filter((host): host is string => host !== undefined)),
          ],
          // 016 FR-230: waiting on the owner wins; otherwise working exactly while a call is in
          // flight, and idle when none is - a card that said "working" of an empty session
          // invited an interrupt that had nothing to interrupt.
          state:
            session.sessionId === waitingOn
              ? ("waiting" as const)
              : inFlight > 0
                ? ("working" as const)
                : ("idle" as const),
          // What the card's 中斷 control is enabled by (014 FR-178), read from the registry that
          // would answer the press - never a second tally that could disagree with it.
          inFlight,
          // 034 R-521: stopped from the page, and since when; absent while not held.
          ...(holds.has(session.sessionId) ? { heldAt: holds.get(session.sessionId)!.at } : {}),
          ...(recording === undefined ? {} : { recording }),
          // What happened on this session's tabs while the owner may have been looking elsewhere
          // (008 FR-113), and the one thing the panel is telling them without asking (FR-114).
          ...(activity.has(session.sessionId) ? { activity: activity.get(session.sessionId) } : {}),
          ...(notices.has(session.sessionId) ? { notice: notices.get(session.sessionId) } : {}),
        };
      });
      const agentName = state.paired[0]?.displayName;
      const requestedAt = state.pending ? pairingRequestedAt.get(state.pending.agentId) : undefined;
      // Zero only in the moment between the card being raised and its first session joining it.
      const waitingSessions = state.pending ? pairing.waitingSessions(state.pending.agentId) : 0;
      return {
        ...(state.pending
          ? {
              pending: {
                ...state.pending,
                ...(requestedAt === undefined ? {} : { requestedAt }),
                ...(waitingSessions === 0 ? {} : { waitingSessions }),
              },
            }
          : {}),
        paired: state.paired,
        sessions: cards,
        tabs: browserTabs,
        sites: visible,
        ...(prompt ? { prompt } : {}),
        ...(plan ? { plan } : {}),
        ...(sitePlanQuestion ? { sitePlan: sitePlanQuestion } : {}),
        ...(browserChoice ? { browserChoice } : {}),
        ...(await browserProjection()),
        bridge: bridge.status(),
        ...(agentName === undefined ? {} : { agentName }),
        // The owner's remembered moves (014 FR-191), for the site list's own section. Always
        // present, empty included: this worker knows the answer, and "none" is a fact.
        transitions: await transitionStore.allowances(),
        // The host's own list, when a relay has said what it is (014 FR-194). Absent means nobody
        // has told this worker - an old relay, or a link that has not answered yet - which the
        // panel shows as no section at all rather than as an empty one.
        ...(uploadRoots === undefined
          ? {}
          : {
              uploadRoots: {
                ...uploadRoots,
                // S3 review F2: beside the list, what the owner allowed and the host did not keep.
                // Bounded as the contract bounds it; a notice is a sentence, not a second list.
                ...(uploadRootsNotRecorded.size === 0
                  ? {}
                  : { notRecorded: [...uploadRootsNotRecorded].slice(0, 16) }),
              },
            }),
        diagnostics: await readBridgeDiagnostics(),
        // 019 T547: always present - unavailable, with its reason, while no broker is attached.
        conversation: await conversationProjection(),
      };
    },
    conversation: {
      command(command, page) {
        if (command.type === "ui.conversation.consent") {
          // 019 FR-309, T555: the worker's own record first, so admission follows the owner's
          // answer before the broker has heard it; a withdrawal tears every panel session down.
          // 024 R-373: the same path whether the panel's switch or the settings page's sent it.
          void answerPanelConsent(command.payload.granted).catch(() => reportTestDiagnostic("agent.panel.consent-failed"));
        }
        conversations.command(command, page);
      },
      onPanelMessage: (listener) => void panelMessageListeners.push(listener),
    },
    bindPanelPresence(presence: AgentPanelPresence): void {
      panelPresence = presence;
      // A panel opening is an answer arriving at a question the person could not see, and a panel
      // closing can leave one standing that nobody can. Both change what the icon should say - and
      // so does the owner moving to or from the window a panel is in (fix 2026-09-23).
      // And the questions themselves (D-011-7): one that goes out of sight while it waits is from
      // then on one raised with nobody looking - ticks, and the two-minute bound from its raise.
      presence.onPresenceChange(() => {
        pairing.panelPresenceChanged();
        prompts.panelPresenceChanged();
        choices.panelPresenceChanged();
        refreshAttention();
      });
    },
    start(): void {
      // 044 R-592: the stored agent choices went with the choice; removed at every start, a no-op once they are.
      void removeRetiredAgentChoices().catch(() => reportTestDiagnostic("agent.choices.remove-failed"));
      // 034 R-513: the holds a previous worker set, read once; every call and announcement waits for
      // it, and a read that failed is tried again by the next of them (review N1).
      holdsLoadStarted = true;
      void holdsLoaded();
      // 011 FR-152: once, on wake, before anything else can raise a question. A worker Chrome
      // evicted mid-question comes back with the browser still showing its badge, and nothing else
      // in the life of this worker would ever clear it - the question it was about is gone.
      refreshAttention();
      // Before anything connects: a debugger this extension left attached across a worker eviction
      // is let go of, and every later navigation - including the ones no tool of ours started -
      // becomes something the grant can be re-checked against (C1).
      void diagnostics.start().catch(() => reportTestDiagnostic("agent.diagnostics.start-failed"));
      /**
       * 014 FR-185: every tab change in this browser, for as long as this worker lives.
       *
       * Subscribed once and here, beside the diagnostics grant's own subscription and for the same
       * reason: the moves that matter most are the ones no tool of ours made - a redirect, a form
       * submit, the owner typing a url - and `tabs.onUpdated` is the only signal this extension has
       * for them without a new permission (R-186). A tab no session holds falls out inside.
       */
      watchTabUpdates((tabId, update) => {
        void queueTransition(() => noteTabArrival(tabId, update.url)).catch(() =>
          reportTestDiagnostic("agent.transition.note-failed"),
        );
      });
      // 004/T099l: a group still titled as ours (016 FR-241: "Agent", or "Hallpass" with or without
      // its prefix) from a browser restart or an extension reload belongs to no session this worker
      // can reach, and the owner reads it as an agent driving their tabs. Nothing else in the life
      // of a worker gets the chance to answer for it.
      void tabs
        .sweepOrphanedGroups()
        .catch(() => reportTestDiagnostic("agent.groups.sweep-failed"));
      // 016 R-207: and the groups live sessions still hold are handed to this worker's presenter,
      // which remembers nothing from the last one. Queued after the sweep by the manager.
      void tabs
        .presentHeldGroups()
        .catch(() => reportTestDiagnostic("agent.groups.present-failed"));
      // Subscribed at worker start for the reason the message listener below is: a download that
      // begins after an eviction is delivered to the worker Chrome wakes for it, and a listener
      // added any later than this would not be there (005/FR-077).
      downloads.start();
      /**
       * Registered at worker start rather than when a tab is claimed: MV3 evicts the worker between
       * events, and a listener added later would not exist in the worker Chrome wakes to deliver
       * the owner's click.
       *
       * `false` is returned deliberately - this message is not answered, and a listener that
       * claimed it would answer asynchronously is what makes `sendMessage` hang (004/T107a). The two
       * pill presses are the exception (034 R-517): they are always answered, so `true` is honest.
       */
      chrome.runtime?.onMessage?.addListener(
        (message: unknown, sender: ContentMessageSender, sendResponse?: (reply: unknown) => void) => {
          /**
           * 035 R-527: the open press is handled first and with nothing awaited before it - the call
           * below reaches `chrome.sidePanel.open` inside this listener call, which is the only moment
           * the browser still counts the press as a user gesture. Always answered, so `true`.
           */
          if (isPillOpenType(message)) {
            void pillOpened(message, sender)
              .catch(() => {
                reportTestDiagnostic("agent.pill.open-failed");
                return false;
              })
              .then((opened) => sendResponse?.({ opened }));
            return true;
          }
          /**
           * 035 R-529: the move press is answered too (the pill resends at 1 s and gives up at 2 s, as
           * for 034's presses); an accepted one redraws every held tab after the answer is sent.
           */
          if (isPillMoveType(message)) {
            void pillMoved(message, sender)
              .catch(() => {
                reportTestDiagnostic("agent.pill.move-failed");
                return false;
              })
              .then((accepted) => {
                sendResponse?.({ accepted });
                if (accepted) void redrawPills().catch(() => reportTestDiagnostic("agent.pill.raise-failed"));
              });
            return true;
          }
          /**
           * 034 R-517: the two pill presses are the only content messages answered on the port - the
           * pill shows its not-delivered words when no answer comes - so `true` keeps the channel open
           * for them, and for nothing else. A press that fails inside is answered as not taken.
           */
          if (isPillPressType(message)) {
            void pillPressed(message, sender)
              .catch((): PillPressAnswer => {
                reportTestDiagnostic("agent.pill.press-failed");
                return { accepted: false };
              })
              .then((answer) => sendResponse?.(answer));
            return true;
          }
          // The one listener, deliberately: a second one for the announcement would be a second
          // thing returning `false` about every message the first one already saw (004/T107a). Both
          // messages are answered the same way - by what the worker *does*, never through the port -
          // so `false` stays honest and no sender is left waiting on a reply that never comes.
          void announced(message, sender).catch(() =>
            reportTestDiagnostic("agent.indicator.announce-failed"),
          );
          void focusMainTab(message, sender).catch(() =>
            reportTestDiagnostic("agent.focus-main.failed"),
          );
          return false;
        },
      );
      // A heartbeat a predecessor left armed (evicted while connected) would otherwise keep firing
      // beside the retry alarm in an instance that never reaches `connected` (review B121 #5); the
      // link's own `connected` re-arms it.
      clearHeartbeatAlarm();
      chrome.alarms?.onAlarm.addListener((alarm) => {
        if (alarm.name === AGENT_RETRY_ALARM && bridge.status() !== "connected") {
          bridge.connect();
        }
        // The heartbeat's work is done by firing at all; what it checks is the same thing the
        // references check on theirs - that the link it exists to protect is still there.
        if (alarm.name === AGENT_HEARTBEAT_ALARM && bridge.status() !== "connected") {
          bridge.connect();
        }
        if (alarm.name === IDLE_DETACH_ALARM) {
          // #60 item 2. In a worker the alarm woke, `diagnostics.start()` above is what lets go of
          // the attachment it has no record of; in a live one, the countdowns it knows are honoured.
          void attachments.idleAlarm().catch(() => reportTestDiagnostic("agent.attachment.idle-alarm-failed"));
        }
        if (alarm.name === AGENT_RECONCILE_ALARM) {
          // The bound is up. Whatever did not greet the relay that is running now is released, and
          // the answer comes from storage so a worker that was evicted mid-window can still give it.
          void tabs
            .reconcile()
            .then(async (stale) => {
              for (const ending of stale) await releaseSession(ending);
            })
            .catch(() => reportTestDiagnostic("agent.reconcile-failed"));
        }
      });
      bridge.connect();
    },
    connect(): void {
      bridge.connect();
    },
    async unpair(agentId: string): Promise<void> {
      await pairing.unpair(agentId);
      /**
       * 017 FR-258, R-246: a site plan is an authorization, and it must not outlive the pairing that
       * carried it - so every session of this agent loses its plan now, not when it ends. After the
       * unpair above, an approval for any of them is refused as `not-paired`.
       *
       * Cleared by the agent id each plan records, as well as by the sessions in memory: a worker
       * that restarted knows no session until it greets again, and a plan left behind for one of
       * those would come back, still approved, when it re-paired.
       */
      const mine = [...sessions].filter(([, session]) => session.agentId === agentId).map(([id]) => id);
      /**
       * And a proposal one of them is still waiting on (017 review m1): the card would ask the owner
       * to approve sites for an agent they have just unpaired. Taken down as `stopped` - the owner
       * acted, and nothing was decided - so its call is answered and nothing is granted.
       */
      const proposing = prompts.currentSitePlan()?.sessionId;
      if (proposing !== undefined && mine.includes(proposing)) prompts.cancelSession(proposing, "stopped");
      const ending: Array<[string, number]> = [];
      for (const sessionId of mine) {
        const active = await sitePlanStore.forSession(sessionId).catch(() => undefined);
        if (active !== undefined) ending.push([sessionId, active.origins.length]);
      }
      await endSitePlans(mine);
      await sitePlanStore.clearAgent(agentId).catch(() => reportTestDiagnostic("agent.site-plan.clear-failed"));
      // 031 R-456: a session grant is an authorization too, and goes the same two ways.
      await endSessionGrants(mine);
      // 034 R-514: and a page-Stop hold, which lives no longer than the pairing behind it.
      await deleteHolds(mine);
      await sessionGrantStore.clearAgent(agentId).catch(() => reportTestDiagnostic("agent.session-grant.clear-failed"));
      // FR-263: the end of each active plan, on the card the session keeps if it is paired again.
      for (const [sessionId, count] of ending) noteSitePlan(sessionId, "ended", count);
      // The badge goes when the permission does (FR-062): the session may still hold its leases
      // until it ends, but an unpaired agent can do nothing in those tabs, and a page still saying
      // an agent is working in it would be telling the owner something that is no longer true.
      //
      // Read from the leases rather than from the session's tab list (004/T111b): the lease is the
      // only authority the sender recognises - it is what `answerAnnouncement` asks - so the tabs
      // told here are exactly the tabs that would be told anything else.
      const held = await tabs.leases();
      for (const [live, session] of sessions) {
        if (session.agentId !== agentId) continue;
        for (const lease of held) {
          if (lease.sessionId !== live) continue;
          indicator.lower(lease.tabId);
          // And the debugger with it (004/T121): an unpaired agent may deliver nothing, so a tab
          // left attached would only be Chrome telling the owner it is being controlled by nobody.
          void attachments.release(lease.tabId).catch(() => undefined);
        }
      }
      // Only the agent on the wire right now is told. The frame carries the id either way, but a
      // decline sent down a link belonging to a *different* agent is an answer that session never
      // asked for, and the host would read it as its own (M2 review A1).
      for (const [live, session] of sessions) {
        if (session.agentId === agentId) {
          bridge.notifyUnpaired(agentId, live);
        }
      }
    },
    async setSiteMode(site: string, mode: SiteMode): Promise<void> {
      // 019 R-328, T556: the owner's own change, from the site list.
      await siteModes.set(site, { mode, changedBy: "owner" });
      notify();
    },
    async clearSiteMode(site: string): Promise<void> {
      // The whole record, diagnostics grant included: a revoked site is one the owner has decided
      // nothing about, and a debugger attached under the old grant has no grant left to sit on.
      await diagnostics.revoke(site);
      await siteModes.clear(site);
      // 032 R-487 (FR-490..FR-493): and every live session's admissions there - its "this session"
      // grants, the site in its plan, its allowed moves into it - so its next call there asks again.
      // The owner's "always" moves are their own rows and stay; a question already up stays theirs.
      // All three are attempted even if one fails (032 review N1): a storage write that throws for
      // one must not leave the others' admissions standing; the first failure is still reported.
      const removals = await Promise.allSettled([
        sessionGrantStore.forgetSite(site),
        sitePlanStore.forgetSite(site),
        queueTransition(() => transitionStore.forgetSessionPairsTo(site)),
      ]);
      notify();
      const failed = removals.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed !== undefined) throw failed.reason;
    },
    /**
     * 014 FR-192: the row is gone and the next such move asks again, in every session.
     *
     * Only the persisted record: a session that was told 繼續 keeps that answer until it ends, by
     * design (contracts/transitions.md) - the owner allowed that session's work, and refusing its
     * next call would be taking back a yes they gave to something that is still going on.
     */
    async clearTransition(from: string, to: string): Promise<void> {
      await queueTransition(() => transitionStore.forget(from, to));
      notify();
    },
    async renameBrowser(raw: string): Promise<"renamed" | "name-refused" | "failed"> {
      // 018 T501: the worker is the authority on the name - the panel's command only bounds its
      // length - so what is stored and sent always fits the relay's schema.
      const name = normalizeBrowserName(raw);
      if (name === undefined) {
        reportTestDiagnostic("agent.browser.rename-refused");
        return "name-refused";
      }
      const renamed = await browserIdentity.rename(name).catch(() => undefined);
      if (renamed === undefined) {
        reportTestDiagnostic("agent.browser.rename-failed");
        return "failed";
      }
      // Lost with no link, which costs nothing: the next ack carries the stored name.
      bridge.sendBrowserName(name);
      notify();
      return "renamed";
    },
    decideBrowserChoice(requestId: string, confirm: boolean): boolean {
      return choices.decide(requestId, confirm);
    },
    async clearUploadRoot(root: string): Promise<void> {
      // Remembered before it is sent: a link that drops in this moment is exactly the case the
      // re-send on the next `relay-ack` exists for (FR-192).
      uploadRootsToRemove.add(root);
      savePendingRevokes();
      bridge.removeUploadRoot(root);
      notify();
      await Promise.resolve();
    },
    async stopSessionFromOwner(sessionId: string): Promise<void> {
      if (!sessions.has(sessionId)) {
        reportTestDiagnostic("agent.stop.other-session");
        return;
      }
      // The same two steps a relay-named stop takes (`onStop` above), in the same order: the calls
      // in flight are flagged first so a `wait` between polls answers `owner-stopped` rather than
      // `not-paired`, and then the session goes with its group marking and its questions - a call
      // parked on one of those answers `owner-stopped` too (FR-087).
      stops.stopSession(sessionId);
      try {
        await releaseSession(sessionId, "stopped");
      } catch {
        // The panel's command is not rejected over a storage write: whatever was released stays
        // released, the panel re-reads the picture, and the failure is said where a gate reads it.
        reportTestDiagnostic("agent.session.end-failed");
        notify();
      }
    },
    resumeSession,
    interruptSession(sessionId: string): { interrupted: number } {
      if (!sessions.has(sessionId)) {
        reportTestDiagnostic("agent.interrupt.other-session");
        return { interrupted: 0 };
      }
      /**
       * Two things end, and nothing else happens (FR-179).
       *
       * The calls in flight are flagged first, so the dispatcher's race resolves before the card
       * comes down and the parked call is answered once, by the seam that owns its answer. Then
       * the question itself: a card the owner interrupted is withdrawn with no decision recorded -
       * `interrupted` is not a quiet decline, and the site it was about keeps whatever mode it had.
       *
       * What is deliberately absent is the whole requirement: no `releaseSession`, no lease
       * handed back, no debugger detached, no group unmarked, no recording exported, no viewport
       * cleared. The session is exactly as it was, minus the step the owner ended.
       */
      const interrupted = stops.interruptSession(sessionId);
      prompts.cancelSession(sessionId, "interrupted");
      if (interrupted.interrupted > 0) {
        // FR-182: one line on the card, so the owner reads afterwards what they did. Nothing is
        // noted for a press that ended nothing - the panel tells them that in the moment instead.
        noteActivity(sessionId, { at: Date.now(), kind: "interrupt", outcome: "interrupted" });
      }
      notify();
      return interrupted;
    },
    async releaseSessionTabs(sessionId: string): Promise<void> {
      if (!sessions.has(sessionId)) return;
      // The session's question, if one is up, is about a tab that is the owner's from here on: the
      // parked call is refused as any unheld tab is, and the card stops saying "waiting for you".
      prompts.cancelSession(sessionId, "released");
      // The same order as a session ending (FR-108): a session handing back every tab it holds has
      // nothing left to record, and the file has to be written while the lease still attributes it.
      await recorder.exportIfFrames(sessionId).catch(() => reportTestDiagnostic("agent.recording.export-failed"));
      const held = await tabs.context(sessionId);
      for (const tab of held.tabs) {
        // Exactly what `tabs_release` does for one tab (agent-tools/tabs.ts): the lease goes, the
        // page binding with it, and the debugger and diagnostics attached to that tab are let go.
        // One tab failing does not strand the rest; the failure is reported and the next is tried.
        try {
          await tabs.release(sessionId, tab.tabId);
          bindings.invalidate(tab.tabId);
          await diagnostics.release(tab.tabId).catch(() => undefined);
          await attachments.release(tab.tabId).catch(() => undefined);
          dialogs.forget(tab.tabId);
          // And where the session had seen that tab go (014 data-model, T369 review F6): the same
          // record `tabs_release` drops. Chrome hands the same tab ids out again, so one left
          // behind is a question waiting to be asked about the owner's own browsing.
          await queueTransition(() => transitionStore.forgetTab(tab.tabId));
        } catch {
          reportTestDiagnostic("agent.release.tab-failed");
        }
      }
      notify();
    },
    async setDiagnostics(site: string, granted: boolean): Promise<void> {
      await siteModes.set(site, { diagnosticsGranted: granted });
      if (!granted) await diagnostics.revoke(site);
      notify();
    },
    subscribe(listener: () => void): void {
      listeners.push(listener);
    },
  };
}
