import {
  AGENT_015_REASON_OUTCOMES,
  AGENT_CALL_TIMEOUT_MS,
  AGENT_CALL_TIMEOUT_SLACK_MS,
  agentToolArgSchemas,
  DEFAULT_BOUNDS,
  isAgentEffectTool,
  type AgentEffectObservation,
  type AgentEffectVerdict,
  type AgentNativeResponse,
  type AgentToolName,
  type CurrentDialog,
  type RuntimeAction,
} from "@hallpass/contracts";
import { createAllFramesCallMemo, type AllFramesCallMemo } from "../../chrome-adapters/all-frames.js";
import type { captureTab, CaptureDeps, CaptureFrame, CaptureRegion } from "../../chrome-adapters/capture.js";
import { readFrameFocus } from "../../chrome-adapters/frame-focus.js";
import type { probeFrameSender } from "../../chrome-adapters/frame-sender.js";
import { readMainWorldMarks } from "../../chrome-adapters/main-world-marks.js";
import {
  clearFrameNonce,
  enumerateFrameOffsets,
  enumerateTabFrames,
  writeFrameNonce,
} from "../../chrome-adapters/scripting.js";
import type { queryTabSnapshots } from "../../chrome-adapters/tabs.js";
import {
  collectFromActiveTab,
  executeOnActiveTab,
  probeActiveTab,
  resolveHandleOnTab,
} from "../content-broker.js";
import type { DownloadObserver } from "../download-observer.js";
import { verifyPageEffect } from "../effect-verification.js";
import { isPageDeadline, pageFailureCode, type PageExecutionOutcome } from "../page-ports.js";
import type { SiteModeStore } from "../site-mode-store.js";
import type { AgentSessionContexts, AgentToolContext } from "./context.js";
import { decideGate, type StatedPlan } from "./gate.js";
import {
  createKeyboardInput,
  createPointerInput,
  inputUnavailable,
  isInputDispatchDeadline,
  type AgentInputAttachments,
  type AttachmentCallHold,
  type AttachmentOutcome,
  type AgentKeyboardInput,
  type AgentPointerInput,
  type CursorSender,
  type InputBudget,
  type PointerButton,
} from "./input.js";
import { sameDecidingSite, type DecidingSite, type ViewportPoint } from "./frame-site.js";
import {
  askAndApplyConsent,
  createFocusSiteOf,
  createFrameSiteOf,
  createPointSiteOf,
  decidedByTopDocument,
  frameAnswerSite,
  frameMovedAnswer,
  frameMovedResponse,
  gateSiteOf,
  promptFrameOf,
} from "./frame-consent.js";
import {
  createFrameOffsets,
  createHybridFrameOffsets,
  tabFrames,
  type FrameEnumerator,
  type FrameOffsetMeasurement,
  type FrameOffsets,
} from "./frames.js";
import {
  cropAround,
  deliverPosition,
  insideViewport,
  measureViewport,
  outsideViewport,
  positionOf,
  type PositionPoint,
  type Viewport,
} from "./computer.js";
import { bindingFailureResponse, INPUT_NOT_ANSWERED_HINT, type AgentPageBinding, type AgentPageBindings } from "./page-binding.js";
import {
  captureFrameFacts,
  photographTab,
  screenshotTooLarge,
  windowMinimizedAnswer,
  type PhotographDeps,
} from "./photograph.js";
import {
  carriesPoint,
  spaceOfPicture,
  toViewportArgs,
  viewportChangedReason,
  type ScreenshotSpace,
  type ScreenshotSpaces,
} from "./coordinate-space.js";
import type { AgentPromptController } from "./prompts.js";
import {
  discoverRefFrame,
  findOnTab,
  readRefDescription,
  resolveRef,
  type AgentTarget,
  type RefDescription,
  type RefFrame,
} from "./refs.js";
import { shownText } from "../shown-text.js";
import { TARGET_UNREADABLE, targetRoleOf } from "../../target-role.js";
import type { AgentToolRequest } from "./stop.js";
import { summariseToolCall } from "./summaries.js";
import { ownershipRefusal, type TabOwnershipLookup } from "./ownership.js";
import { withMarksHidden, type MarksSender } from "./capture-marks.js";
import { pageActionsCovered, recordSessionGrant, type PageActionGrants } from "./page-action-grants.js";
import {
  FrameMovedBeforeDispatch,
  isFrameMovedBeforeDispatch,
  isSiteMovedBeforeDispatch,
  readTabAddress,
  siteMovedAnswer,
  stillOnOrigin,
  type ReadTabAddress,
} from "./site-recheck.js";

/**
 * The effect tools (003/T028, FR-040..FR-043).
 *
 * One order, for every effect, and it is the order the guarantees depend on:
 *
 *   own the tab → bind the page → read the site's mode → gate → resolve refs → execute → verify
 *
 * The gate is before the refs on purpose. Resolving a point mints a handle, which is a read of the
 * page; doing it before the owner has consented would mean an `ask` the owner denied had already
 * touched the document. And verification is after the effect, always, because FR-040's rule is that
 * an `ok` names something that was *observed* - the executor's evidence plus a re-probe of the tab
 * the effect ran on.
 *
 * `find` is here too and is deliberately not gated: it reads, and reading is ungated by design.
 *
 * Acting by position (004/T139) keeps that order and adds one step in front of the gate rather than
 * beside it: a coordinate has to be checked against the tab's own viewport before anybody is asked
 * about it, because a point past the edge is refused with the size and the owner should never be
 * shown a question about an effect that was never going to be delivered.
 *
 * A confirmation carries the frame's identity, never the tab's (004/T155). `frameId`,
 * `documentEpoch` and `canonicalOrigin` belong to the document that claimed the ref - asking the top
 * document about a claim a nested or cross-origin frame made is not a staleness check, it is asking
 * the wrong document and reporting its mismatch as one. This has shipped wrong three times running:
 * the click confirmation before B69 (epoch) and B72 (origin), then `type`'s own focus confirmation
 * here. Every confirmer takes the frame's identity as optional fields for exactly this reason - fill
 * them in from `TargetRect.frame` whenever one exists, and default to the binding's own only when it
 * does not; never reach past a present `TargetRect.frame` for the binding's identity instead.
 */

export type AgentEffectDeps = {
  context: AgentSessionContexts;
  siteModes: SiteModeStore;
  bindings: AgentPageBindings;
  prompts: AgentPromptController;
  /** FR-034: the session's own tabs, and nothing else. */
  tabOwnership: TabOwnershipLookup;
  /**
   * The shared debugger attachment every pointer gesture is delivered over (004/T121, R-113).
   *
   * Required rather than optional: an effects runner with no attachment could only deliver the
   * page-level events this slice replaces, and a quiet fallback to them is exactly the input the
   * page can tell apart from a person's.
   */
  attachments: AgentInputAttachments;
  /** Where the page is told the pointer is; absent means the ordinary content-script channel. */
  cursor?: CursorSender;
  /**
   * Where the page is told to hide and show its marks around the `computer` screenshot (033/T997);
   * the content channel to the top frame by default.
   */
  marks?: MarksSender;
  /** Where an element is, in its own frame's viewport. The frame offsets are T124/T125. */
  locate?: TargetLocator;
  /**
   * Whether a delivered point actually resolves to the target it was computed from (004/T128).
   * Asked only after delivery, and only of the click family: a coordinate is this worker's own
   * arithmetic on a rect the page reported, and the rect can be wrong in ways nothing else here
   * catches - the point still needs to be verified, at the frame that owns the element, the same
   * way `elementFromPoint` already resolves a point target before the gate (`refs.ts`).
   */
  confirm?: TargetConfirmer;
  /**
   * Whether a key press's target kept focus (004/T128, B65). Asked only of a key press that named
   * a target - the ref that was clicked before the keys were delivered - the same way `confirm`
   * above is asked only of the click family.
   */
  confirmFocus?: FocusConfirmer;
  /** The session's StatedPlan for `follow-a-plan`; a `browser_batch` the owner approved states one. */
  /**
   * The tab this session just acted in (004/T103a). The tab manager keeps it as the session's
   * `mainTabId`, which is what the indicator's control focuses - so it has to follow the effects,
   * not only the tabs the session created.
   */
  onEffect?: (sessionId: string, tabId: number) => void;
  /**
   * Where the gesture landed, in page coordinates (008/T221, FR-105).
   *
   * Only this runner knows: the coordinate is its own arithmetic on the box the page reported for
   * the target, and it is gone the moment the delivery returns. The recording's ring is drawn from
   * it; nothing here changes because nobody is listening.
   */
  onDelivered?: (
    callId: string,
    delivery: { point?: { x: number; y: number }; from?: { x: number; y: number }; to?: { x: number; y: number } },
  ) => void;
  /**
   * The effect the owner's consent has just covered on this tab (008/T226, data-model
   * LastApprovedEffect, R-139).
   *
   * Told at the moment the gate admits or the owner allows, not when the effect lands: the page can
   * open its confirm while the click is still being delivered, and the question the chaining rule
   * asks is "did the owner approve something here a moment ago", not "did it finish". Read by
   * nothing but `dialogs.ts`.
   */
  onApproved?: (tabId: number, tool: AgentToolName) => void;
  /**
   * The dialog open on a tab right now (008/T226, FR-111).
   *
   * An effect asks for one reason only: the page may have opened a dialog *because of* the effect,
   * in which case the verify step is asking a renderer that will not answer. The dialog then rides
   * back on this call's own answer, which is what tells the agent what its click actually did.
   */
  currentDialog?: (tabId: number) => CurrentDialog | undefined;
  statedPlan?: (site: string) => StatedPlan | undefined;
  /**
   * Told which step of the plan was just admitted, so the plan advances past it.
   *
   * The gate reads the plan and never writes it - a decision function that moved its own input
   * would admit a step differently depending on when it was asked - so advancing is the caller's,
   * and it happens at admission rather than after the effect: the owner approved one occurrence of
   * that step, and a step whose effect failed has still been used up.
   */
  onAdmitted?: (site: string, step: number) => void;
  /**
   * Whether the calling session's approved site plan names `site` (017 R-245): the gate's input,
   * asked with the same site the mode was read for - the binding's, i.e. the tab's current
   * top-level origin. Absent is "not covered", which is every answer the gate gave before 017.
   */
  sitePlanCovers?: (sessionId: string, site: string) => Promise<boolean>;
  /**
   * 031 R-456: the session's page-actions grants. Covered = site plan covers OR grant covers, and an
   * Allow the owner gave with `session` writes one for the site the gate decided. Absent: no grants.
   */
  sessionGrants?: PageActionGrants;
  /**
   * Photographing the tab (004/T139, US7, FR-069).
   *
   * An effect runner had no use for a camera until `computer` arrived, and it now has two: the
   * tool's own `screenshot` action, and the crop the owner is shown around a point they are being
   * asked about. Both go through the same lookup the `screenshot` tool uses (`photograph.ts`), so
   * the owner's window is put back the same way whichever tool took the picture.
   */
  capture?: typeof captureTab;
  captureDeps?: CaptureDeps;
  listTabs?: typeof queryTabSnapshots;
  /**
   * The emulated size a session gave this tab, when it gave it one (012/T311, FR-158, R-166).
   *
   * Both pictures this runner takes need it for the same reason the `screenshot` tool does: under
   * an emulated viewport `captureVisibleTab` photographs the *window*, so a `computer screenshot`
   * and the crop the owner is shown would be pictures of something other than the page the agent
   * is working on. The command travels over `attachments`, which this runner already has - the
   * emulation is holding that attachment open for exactly as long as it lasts.
   */
  currentViewport?: (tabId: number) => Promise<CaptureFrame | undefined>;
  /**
   * Each tab's latest whole-viewport picture space (012 change log 2026-10-17, R-280).
   *
   * Read once per call to map the agent's points into the frame's pixels (`toViewportArgs`), and
   * written by `computer`'s own `screenshot`. Absent, every point passes through as it always has.
   */
  screenshotSpaces?: ScreenshotSpaces;
  /**
   * How `computer`'s `wait` waits.
   *
   * Injected for the same reason every other clock in this worker is: a test should not have to
   * spend the time the agent asked for in order to check that it was asked for.
   */
  sleep?: (ms: number) => Promise<void>;
  execute?: typeof executeOnActiveTab;
  probe?: typeof probeActiveTab;
  /** How an out-of-process frame's session is confirmed for a claimed ref (004/T129, B75). */
  writeFrameNonce?: typeof writeFrameNonce;
  /** How the correlation nonce's tell is removed after the round trip (004/T149). */
  clearFrameNonce?: typeof clearFrameNonce;
  /**
   * Which frame holds a named ref, asked before the gate and without scrolling (030 R-443, T892).
   *
   * The same "collect rooted at the ref" question `wait` and `file_upload` already ask
   * (`discoverRefFrame`, the default), which never scrolls. `undefined` is the top document: a page
   * of one document, or one where no frame claimed the ref - the delivery claim after the gate is
   * then held to the top document too, so a frame that stayed quiet here cannot take the gesture.
   */
  claimRefFrame?: (context: AgentToolContext, binding: AgentPageBinding, ref: string) => Promise<RefFrame | undefined>;
  /**
   * What a ref is, for the consent card that names it (006 FR-085, change log 2026-11-21):
   * `readRefDescription` by default. Asked only once the gate has decided to ask the owner.
   */
  readRefDescription?: typeof readRefDescription;
  /** How long that read may take before the card says it cannot tell (`TARGET_READ_BOUND_MS`). */
  targetReadMs?: number;
  /** The browser's sender for one message from a claimed frame (030 R-440, T891); the adapter by default. */
  probeFrameSender?: typeof probeFrameSender;
  /**
   * Every frame's main-world value of the coordinate walk's nonce, with the browser's frame and
   * document ids (030 R-442 as settled by T886, `resolvePointSite`); the adapter by default.
   */
  readFrameMarks?: typeof readMainWorldMarks;
  /**
   * Every frame's answer to "which of your child frames holds your focus", with the browser's frame
   * and document ids (030 T908, `resolveFocusSite`): how keys sent with no target find the frame
   * that decides them. The all-frames read by default.
   */
  readFrameFocus?: typeof readFrameFocus;
  /**
   * This runner's calls' memory of a timed-out all-frames lookup (#70), consulted only by the
   * lookups the runner makes for a call - every other caller on the tab is untouched. A fresh one by
   * default; injected so a test's own locator can look up under the same memory.
   */
  allFramesMemo?: AllFramesCallMemo;
  /** How long a navigation started by an effect is given to unload the old document. */
  settleMs?: number;
  reportDiagnostic?: (code: string) => void;
  /**
   * Tabs as the browser creates them (015/T406, FR-200). A press listens for the length of its
   * settle wait and keeps only the tabs whose opener is the tab it pressed in. Defaults to
   * `chrome.tabs.onCreated`; injected so a test can open a tab at the moment it chooses.
   */
  watchTabCreated?: (listener: (tab: CreatedTabEvent) => void) => () => void;
  /**
   * A tab's address as the browser has it now - committed, or pending while it has not committed
   * (015/T406). `undefined` when the tab cannot be read; the observation then omits the address
   * rather than guessing it. Defaults to `chrome.tabs.get`.
   */
  tabUrl?: (tabId: number) => Promise<string | undefined>;
  /**
   * Where a tab is and where it is going, read once immediately before a gesture's first event and
   * before a picture (014 change log 2026-10-11). Defaults to `chrome.tabs.get`.
   */
  tabAddress?: ReadTabAddress;
  /**
   * The session's download records started since a moment (015/T405, T406). Absent means this
   * runner cannot see downloads, and a press reports none - never "none happened" on its behalf:
   * without it `observedForMs` would claim a silence nobody observed, so it is wired wherever the
   * observer exists.
   */
  downloads?: Pick<DownloadObserver, "createdSince"> & Partial<Pick<DownloadObserver, "actingOnPage">>;
  /** The clock a press's window is measured by; injected with the rest of the browser. */
  now?: () => number;
};

/** What `tabs.onCreated` says about a tab, as far as a press needs it (015/T406). */
export type CreatedTabEvent = {
  id?: number | undefined;
  openerTabId?: number | undefined;
  url?: string | undefined;
  pendingUrl?: string | undefined;
};

export type AgentEffectRunner = {
  /** Whether this runner answers the tool at all; the dispatch table asks before routing. */
  handles(tool: AgentToolName): boolean;
  run(request: AgentToolRequest): Promise<AgentNativeResponse>;
};

/** How a call ends the download observer's window for its own page action (FR-077, #36 follow-up). */
type PageActionWindow = { close?: (() => void) | undefined };

/** How a call ends its all-frames lookup memory on its tab (#70, `AllFramesCallMemo.open`). */
type AllFramesCallWindow = { close?: (() => void) | undefined };

/** The holds one call has taken on the tab's attachment (031/T945, R-466); ended when it answers. */
type CallHolds = AttachmentCallHold[];

/** The 002 settle window, reused: the same page needs the same time whoever asked. */
const DEFAULT_SETTLE_MS = 400;

/**
 * How often an effect in flight looks at this worker's own dialog map (008/FR-111).
 *
 * Fine enough that a confirm raised inside a click is noticed while the verification is still its
 * first round trip, and coarse enough to be nothing at all on a page that opens no dialog. It asks
 * a map in this worker's memory, never the page.
 */
const DIALOG_RACE_POLL_MS = 25;

/**
 * One tool call's input budget, all its `Input.*` dispatches together (015 review F4).
 *
 * The host gives a call whose arguments state no duration `AGENT_CALL_TIMEOUT_MS` (30 s) and then
 * answers `timed-out / no-answer` itself (contracts `agentCallBoundMs`, host `CallRouter`); a
 * `browser_batch` is given the sum of its steps' own bounds, so a step - which reaches this runner
 * as a call of its own - gets the same 30 s, and the budget is per call and per step alike. The
 * budget ends `AGENT_CALL_TIMEOUT_SLACK_MS` (5 s) before that, measured from when this runner
 * received the call: room for the verification and the answer's trip back after the last dispatch.
 *
 * It only ever fires on slow dispatches: the longest input a call may carry is 2,000 typed
 * characters (contracts `maxTextEntryChars`), 4,004 key events with `replace`, so spending 25 s on
 * it takes a renderer averaging over 6 ms per event - and 30 s of it was already the host's no-answer.
 */
const INPUT_CALL_BUDGET_MS = AGENT_CALL_TIMEOUT_MS - AGENT_CALL_TIMEOUT_SLACK_MS;

/**
 * What the first dispatch of a call is always given, however much of the budget went before it.
 *
 * A consent prompt can hold a call for its one 120 s bound (031 D-031-6, `CLOSED_PANEL_TIMEOUT_MS`,
 * the host extending its own wait meanwhile), and resolving the target may take a content deadline or
 * two. Input that reaches the renderer at all is then bounded from its first dispatch by this much,
 * and is never "spent" before anything was sent - an input that never left is not one that "may have
 * taken effect". It is the room the host's 30 s leaves past the budget's own end, not a promise to
 * answer first: an owner who answers late in the prompt's bound, plus resolving the target and the
 * cursor's arrival (up to 420 ms), can put the first dispatch past `receivedAt` + 25 s, and a renderer
 * that then hangs may still meet the host's `timed-out / no-answer` - the answer every call gave
 * before F4, not a new one. The same holds for the in-page effects bounded the same way.
 */
const INPUT_BUDGET_FLOOR_MS = 5_000;

/** An in-page effect's share of the call's budget (015 change log 2026-10-18). */
type InPageBudget = {
  /** False from the moment the budget answered the agent; the delivery stops at its next step. */
  live: () => boolean;
  /** That moment, in epoch milliseconds, for the action frame to carry. */
  deadlineAt: number;
};

type EffectPlan = {
  capability: RuntimeAction;
  args: Record<string, unknown>;
  /** How many times to deliver it; only `key` repeats, and it is bounded by the contract. */
  repeat: number;
};

function answer(
  callId: string,
  outcome: AgentNativeResponse["outcome"],
  reason?: string,
  refusal?: AgentNativeResponse["refusal"],
): AgentNativeResponse {
  return { callId, outcome, ...(reason === undefined ? {} : { reason }), ...(refusal === undefined ? {} : { refusal }) };
}

/**
 * What an agent is told when a click or drag target could not be located (017 follow-up, probe S17).
 *
 * A bare `target-not-located` left the agent guessing coordinates; this names the two moves that
 * actually get a target. Fixed text - nothing from the page is ever put in a hint of this kind.
 */
export const TARGET_NOT_LOCATED_HINT =
  "Nothing could be located there. Take a screenshot to see the page, or use find or read_page to get a ref and act on the ref instead of guessing coordinates.";

/** The `target-not-located` answer with its hint; every place that cannot locate a target uses it. */
function targetNotLocatedAnswer(callId: string): AgentNativeResponse {
  return { ...answer(callId, "failed", "target-not-located"), hint: TARGET_NOT_LOCATED_HINT };
}

/**
 * A ref whose element has genuinely left the document (004/T136): a different next move from
 * `target-not-located` ("I could not find that anywhere") - this one means "your ref is dead, read
 * the page again" - so it carries the schema's own `stale-reference` refusal, like its `stale-*`
 * siblings carry theirs.
 */
function staleReferenceAnswer(callId: string): AgentNativeResponse {
  return answer(callId, "stale", "stale-reference", { reason: "stale-reference" });
}

/**
 * Maps the executor's evidence arm onto the observation the agent is given.
 *
 * The verdict is an input rather than a footnote (003/B2): a navigation the effect started
 * asynchronously is invisible to the executor and visible only to the probe that followed it, so
 * `documentChanged` is the *or* of the two. Reporting the executor's own `false` there would tell
 * the agent its refs survived an effect that killed every one of them.
 */
function observationOf(
  outcome: Extract<PageExecutionOutcome, { ok: true }>,
  verdict: AgentEffectVerdict,
): AgentEffectObservation | undefined {
  const effect = outcome.effect;
  if (
    effect !== "activated" &&
    effect !== "context-activated" &&
    effect !== "double-activated" &&
    effect !== "triple-activated" &&
    effect !== "hovered" &&
    effect !== "dragged" &&
    effect !== "text-entered" &&
    effect !== "key-pressed" &&
    effect !== "scrolled" &&
    effect !== "value-set"
  ) {
    return undefined;
  }
  return {
    effect,
    documentChanged: outcome.documentChanged === true || verdict === "document-changed",
    verified: verdict === "verified",
    verdict,
    ...(outcome.clicks === undefined ? {} : { clicks: outcome.clicks }),
    ...(outcome.charactersChanged === undefined ? {} : { charactersChanged: outcome.charactersChanged }),
    ...(outcome.focusRetained === undefined ? {} : { focusRetained: outcome.focusRetained }),
    ...(outcome.targetVisible === undefined ? {} : { targetVisible: outcome.targetVisible }),
    ...(outcome.moved === undefined ? {} : { moved: outcome.moved }),
    ...(outcome.valueMatched === undefined ? {} : { valueMatched: outcome.valueMatched }),
    ...(outcome.scrollTop === undefined ? {} : { scrollTop: outcome.scrollTop }),
    ...(outcome.targetVisibility === undefined ? {} : { targetVisibility: outcome.targetVisibility }),
    ...(outcome.key === undefined ? {} : { key: outcome.key }),
  };
}

/**
 * What one press left behind in its settle wait, before the verdict says whether the document moved
 * (015/T406, contracts/press-outcomes.md, data-model "Press observation").
 */
type PressFacts = {
  /** The pressed tab's address at the end of the wait, when it could be read and fits the bound. */
  url?: string;
  newTabs: Array<{ tabId: number; url: string; held: false }>;
  downloads: Array<{ id: number; filename: string; url: string; state: string }>;
  /** Whether downloads were watched at all; without the observer nothing may be called silent. */
  downloadsObserved: boolean;
  /** The wait actually spent, from just before the press to the end of the settle. */
  spentMs: number;
};

/** The press's own window: armed just before the input leaves, ended when the settle wait ends. */
type PressWatch = {
  /**
   * Ends the window and reads what the press left behind. Never throws; answers once. The window
   * closes synchronously, inside the call - a tab created after it returns is not this press's.
   */
  settle(): Promise<PressFacts>;
  /** Ends the window without reading - the call is answering some other way. Idempotent. */
  stop(): void;
};

/** The contract's bounds on what an observation may carry (agentEffectObservationSchema). */
const PRESS_LIST_MAX = 10;
const PRESS_URL_MAX = 2048;
/** The response's own bound on `hint`. */
const HINT_MAX = 400;

/**
 * A link that was pressed and led nowhere within the window (015 FR-201, contracts rule 6).
 *
 * The window is stated in it because it is the only thing the answer actually knows: nothing
 * happened *yet*. The page may have handled the press itself, or be about to navigate.
 */
function linkHint(windowMs: number): string {
  return (
    `The link was pressed, but nothing navigated, opened or downloaded within ${windowMs} ms. ` +
    "The page may handle it itself — read the page or wait before assuming it did nothing."
  );
}

/**
 * Which field took the keys when focus was on the clicked ref's path but not on the ref's own
 * element (039 FR-569). Role and label are what a read already shows for that field, the label cut
 * to a `find` label's bound and held to one line without quotes, so nothing it holds can end the
 * sentence early or run past the hint's own bound.
 */
function receivedByHint(tool: "type" | "key", field: FocusReceivedBy): string {
  const label = (field.label ?? "")
    .replace(/[\u0000-\u001f\u007f"]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, DEFAULT_BOUNDS.maxLabelChars);
  const role = (field.role ?? "field").replace(/[^\w -]/gu, "").slice(0, 40) || "field";
  const named = label === "" ? `the ${role}` : `the ${role} "${label}"`;
  return `The ${tool === "type" ? "text" : "key"} went to ${named}: focus is on that field, not on the element named.`;
}

/**
 * The most one focus check may take from its first ask: each ask is cut off at what is left of it, so a hung
 * ask cannot hold the call, and a check before the keys re-asks an unknown answer until it is spent (041 D-041-6).
 */
const FOCUS_UNKNOWN_BUDGET_MS = 2000;

/**
 * A confirmed focus answer settles inside this poll. The check after a key re-asks an unknown answer only
 * inside it (the key is sent, and a key that navigates must not wait), but an ask already under way is
 * still given the whole budget above, so a renderer that is busy after the key is awaited, not dropped.
 */
const FOCUS_POLL_MS = 50;

const TIMED_OUT = Symbol("timed-out");

/** `work`'s answer, or `TIMED_OUT` once `ms` has passed - on a real timer, so a hung ask cannot hold the call. */
function withinMs<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cutoff = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([work, cutoff]).finally(() => clearTimeout(timer));
}

/** What a `key` says when its target did not hold focus before the key: the miss was seen, so the key was held back. */
const KEY_NOT_SENT_FOCUS_LOST_HINT =
  "The key was not sent: focus was not on the element named. Read the page again before retrying.";

/**
 * What a call says when its focus check could not run (041 D-041-4). Before any key it says nothing
 * was sent; after the key it says the key went and where focus ended up is not known. Either way the
 * agent is told to read the page again, because the frame or document it named may be gone.
 */
function focusUnconfirmedHint(tool: "type" | "key", sent: boolean): string {
  const what = tool === "type" ? "text" : "key";
  return sent
    ? `The ${what} was sent, but where focus ended up could not be checked. Read the page again before relying on it.`
    : `The ${what} was not sent: where focus is could not be checked (the frame or page may have changed under the click). Read the page again before retrying.`;
}

/**
 * The tabs a press opened, and the one move that makes them this session's (015 FR-200, contracts
 * rule 7). Seeing a tab open does not hold it; `tabs_claim` does. One tab is named with its
 * address, as the contract words it; an address too long for the hint, or several tabs, are named
 * by id alone - the observation beside it carries every address in full.
 */
function newTabsHint(tabs: PressFacts["newTabs"]): string {
  const [only] = tabs;
  if (tabs.length === 1 && only) {
    const named = `The press opened tab ${only.tabId} (${only.url}). It is not held by this session; use tabs_claim to act on it.`;
    if (only.url !== "" && named.length <= HINT_MAX) return named;
    return `The press opened tab ${only.tabId}. It is not held by this session; use tabs_claim to act on it.`;
  }
  const listed = `The press opened tabs ${tabs.map((tab) => tab.tabId).join(", ")}. They are not held by this session; use tabs_claim to act on them.`;
  return listed.length <= HINT_MAX
    ? listed
    : `The press opened ${tabs.length} tabs. They are not held by this session; use tabs_claim to act on them.`;
}

/**
 * The press's facts, turned into the observation's additive fields and the answer's hint, once the
 * verdict has said whether the document moved (015 FR-200 – FR-202).
 *
 * `url` is only for a document that changed - an unchanged tab's address is not news. Every outcome
 * that happened is reported, so a press that navigated *and* opened a tab says both. `observedForMs`
 * is the opposite claim - that none of the three happened - so it is made only when all three were
 * actually watched; a runner that cannot see downloads says nothing rather than "nothing".
 */
function pressOutcome(
  facts: PressFacts,
  documentChanged: boolean,
  link: boolean,
  windowMs: number,
): { fields: Partial<AgentEffectObservation>; hint?: string } {
  const newTabs = facts.newTabs.slice(0, PRESS_LIST_MAX);
  const downloads = facts.downloads.slice(0, PRESS_LIST_MAX);
  const nothing = !documentChanged && newTabs.length === 0 && downloads.length === 0 && facts.downloadsObserved;
  const fields: Partial<AgentEffectObservation> = {
    ...(documentChanged && facts.url !== undefined ? { url: facts.url } : {}),
    ...(newTabs.length > 0 ? { newTabs } : {}),
    ...(downloads.length > 0 ? { downloads } : {}),
    ...(nothing ? { observedForMs: facts.spentMs } : {}),
  };
  if (facts.newTabs.length > 0) return { fields, hint: newTabsHint(facts.newTabs) };
  if (nothing && link) return { fields, hint: linkHint(windowMs) };
  return { fields };
}

/** An address the observation may carry: whole, or not at all (a cut address reads as another). */
function boundedUrl(url: string | undefined): string | undefined {
  return url !== undefined && url !== "" && url.length <= PRESS_URL_MAX ? url : undefined;
}

/** `chrome.tabs.onCreated`, when this worker has it; a no-op subscription when it does not. */
function watchChromeTabCreated(listener: (tab: CreatedTabEvent) => void): () => void {
  const events = typeof chrome !== "undefined" ? chrome.tabs?.onCreated : undefined;
  if (!events) return () => {};
  const handler = (tab: chrome.tabs.Tab): void => listener(tab);
  events.addListener(handler);
  return () => events.removeListener(handler);
}

/** A tab's committed address, or its pending one; `undefined` for a tab that cannot be read. */
async function chromeTabUrl(tabId: number): Promise<string | undefined> {
  const tab = await chrome.tabs.get(tabId);
  return tab.url || tab.pendingUrl || undefined;
}

/**
 * Decision 8's mapping from a refused execution to a tool outcome. Each word means one thing:
 * `stale` is a handle or a document that has moved on, `not-actionable` is a page this extension
 * may not act on, `stopped` is the fence, and everything else is a `failed` carrying the runtime's
 * own stable code - never a sentence.
 */
function refusalOutcome(reason: string): { outcome: AgentNativeResponse["outcome"]; reason: string } {
  if (reason === "stale-target" || reason === "stale-context" || reason === "stale-binding") {
    return { outcome: "stale", reason };
  }
  if (reason === "unsupported-page") return { outcome: "not-actionable", reason };
  if (reason === "fence-refused" || reason === "cancelled") return { outcome: "stopped", reason };
  if (reason === "denied" || reason === "submission-guard") return { outcome: "denied", reason };
  return { outcome: "failed", reason };
}

/** One element's box, as its own document reports it. */
export type TargetRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The frame that claimed the ref, and its box in that frame's own viewport (004/T128 gap 2) -
   * what a same-frame confirmation has to ask in, since `elementFromPoint` is a fact about one
   * document and the top document's point is not that document's own. Present only when a frame
   * offset was actually applied; the single-document page needs none, and asking frame 0 with the
   * page point already is that document's own point.
   *
   * `documentEpoch` is that same frame's own epoch, as its own collection just declared it (004/T128
   * gap 3) - not the top document's, which a nested frame's own document never shares. A
   * confirmation that checked the frame's answer against the top epoch always refused a framed
   * target, on a document that had never gone stale at all.
   *
   * `canonicalOrigin` is that same frame's own origin, as its own collection just declared it
   * (004/T129, B71) - not the top document's, which a genuinely cross-origin frame never has and
   * never will. A confirmation that checked the frame's answer against the top origin always
   * refused a cross-origin target, structurally rather than on any real staleness.
   */
  frame?: {
    frameId: number;
    rect: { x: number; y: number; width: number; height: number };
    documentEpoch: string;
    canonicalOrigin: string;
    /**
     * This frame's own CDP session, when it is a genuine out-of-process (cross-site) frame
     * (004/T129). Present only for that case - `createTargetLocator` never composes an offset for
     * it (there is nothing above it in the page's own process to compose with) - and it is what
     * routes delivery through `{tabId, sessionId}` at this frame's *own* coordinates, in the frame's
     * own rect above, rather than through the tab at a page point.
     */
    sessionId?: string;
  };
  /**
   * The element is a link with an address (015/T406, FR-201): the frame that claimed the ref gave it
   * the role `link`, which the collection gives only to an anchor that has an `href` or to an element
   * the page itself calls a link. Read for one thing only - a press on a link that caused nothing is
   * the press whose silence needs explaining. Absent for everything else, and when not reported.
   */
  link?: true;
};

export type TargetLocator = (input: {
  context: AgentToolContext;
  binding: AgentPageBinding;
  ref: string;
  /**
   * Whether this locate is about to compute a coordinate to deliver at, as opposed to one whose
   * only purpose is to verify what already happened (004/T128, B70). Only the former scrolls the
   * target into view - a locate that re-measures to check movement would have its own comparison
   * defeated by a scroll that re-centres the element to exactly where it centred it before, making
   * a genuinely moved element measure identical to where it started. The call site states which one
   * it is; nothing here infers it from the effect's name.
   */
  scroll: boolean;
}) => Promise<TargetRect | TargetLocateStale | TargetLocateNotActionable | undefined>;

/**
 * What a delivery-wide locate answers when the ref itself is gone (004/T136), aggregated across
 * every frame: `undefined` still means "not located" - no frame has ever heard of this ref, or the
 * page has only one document and it did not claim one - while this means at least one frame's
 * registry once bound it and the element has since left. The two lead an agent to different next
 * moves, so `locator`/`deliverPointer`'s callers answer `stale-reference` for this one rather than
 * `target-not-located`.
 */
export type TargetLocateStale = { stale: true };

/**
 * A third fact `undefined` cannot carry (004/T161): the page itself is one this extension may not
 * act on at all (`unsupported-page` - a `chrome://` page, a PDF viewer), discovered when the
 * collection this locate needed threw that specific error. "Not located" tells the agent to read the
 * page again and retry; that is the wrong next move for a page that can never be read at all, so
 * `locator`'s callers answer `not-actionable` for this one instead of `target-not-located`.
 */
export type TargetLocateNotActionable = { notActionable: true };

/**
 * Where the locators for one delivery come from (004/T125a).
 *
 * A locator is opened per delivery rather than per runner because that is the lifetime of the
 * frame geometry behind it: within one delivery a chain is measured once, and the delivery is
 * where the measurement stops being trustworthy.
 */
export type TargetLocatorSource = {
  forDelivery(): TargetLocator;
};

/**
 * What confirming a delivered point found (004/T128, T129): the ref it was computed for or a
 * descendant of it (`hit`), a live element that is neither (`missed`, with what was actually
 * there - bounded the way a `find` candidate already is), or no answer at all because the round
 * trip that asks could not run (`unconfirmed` - `stale-context`'s family, 004/T129). The three are
 * kept apart rather than collapsed to a boolean: a miss and an unanswerable check are different
 * facts, and only the first is something the confirmation actually observed.
 */
export type TargetConfirmResult =
  | { outcome: "hit" }
  | { outcome: "missed"; role?: string; label?: string }
  | { outcome: "unconfirmed" };

/**
 * Whether a point that was just delivered resolves, in the page's own hit-testing, to the ref it
 * was computed for - or to a descendant of it (004/T128).
 *
 * Deliberately a second, independent question from `TargetLocator`'s: a locator answers "where is
 * this ref", which is exactly the machinery a wrong rect would come from, so asking it again after
 * delivery would only repeat whatever it already got wrong. This asks the page's own
 * `elementFromPoint` instead - the same primitive a point target is minted from before the gate
 * (`refs.ts`) - which is a fact about the document, not a restatement of this worker's arithmetic.
 */
export type TargetConfirmer = (input: {
  context: AgentToolContext;
  binding: AgentPageBinding;
  ref: string;
  /** In the frame's own coordinates - the top document's, for a target with no `frameId` below. */
  point: { x: number; y: number };
  /** The frame that claimed the ref (004/T128 gap 2); absent asks the top document. */
  frameId?: number;
  /**
   * The epoch that frame's own document must still be at (004/T128 gap 3): the frame's own, as
   * `TargetRect.frame.documentEpoch` carried it from the locate that found the target, when a frame
   * claimed the ref - or absent for the top document, whose epoch is the binding's own.
   */
  documentEpoch?: string;
  /**
   * The origin that frame's own document must still answer from (004/T129, B71): the frame's own,
   * as `TargetRect.frame.canonicalOrigin` carried it from the locate that found the target - or
   * absent for the top document, whose origin is the binding's own. Without this a genuinely
   * cross-origin frame's answer was always compared against the top document's origin instead,
   * which is structural, not staleness, so a click landing inside such a frame always refused.
   */
  frameOrigin?: string;
}) => Promise<TargetConfirmResult>;

/**
 * The default confirmer: asks the document what is actually at the delivered point, through the
 * same `content.resolve-point` round trip a point target already resolves through, and checks
 * whether it minted the ref this delivery was aimed at.
 *
 * `targetHandle` rides along so the document can answer "or a descendant of it" on its own side
 * (004/T128 gap 1 - `content-runtime/index.ts`): a hit on the ref's own element or on any element
 * it contains is the ref, checked against the registry's live element, never against the
 * rect-collection walk that is itself under suspicion.
 *
 * The round trip itself can fail two different ways (004/T129), and they are not the same fact:
 * `reply.ok === false` means the check never ran at all - refused upstream, in the `stale-context`
 * family - so `unconfirmed` is the only honest answer; a resolved-but-different reply means the
 * check *did* run and named something else, which is a real `missed`, carried with what the page
 * says was actually there.
 */
export function createTargetConfirmer(resolve: typeof resolveHandleOnTab = resolveHandleOnTab): TargetConfirmer {
  return async ({ context, binding, ref, point, frameId, documentEpoch, frameOrigin }) => {
    // 004/T147 (S4 review): `resolve` throws on several paths (`unsupported-page`, `no-active-tab`,
    // `content.probe`, `content.injection`) - a routine trigger is a click that navigates to a PDF or
    // a `chrome://` page. Nothing above this call site catches a throw, so it used to escape all the
    // way to the agent bridge's own catch and answer `failed / handler-error` for an effect that had
    // already landed. A confirmation that cannot be made is exactly what `unconfirmed` already means
    // for a reply that says `ok: false`; a confirmation that could not even ask means the same thing.
    let reply: Awaited<ReturnType<typeof resolveHandleOnTab>>;
    try {
      reply = await resolve({
        taskId: context.taskId,
        operationId: context.operationId,
        runtimeEpochId: context.runtimeEpochId,
        nonce: context.nonce,
        expectedTabId: binding.tabId,
        canonicalOrigin: binding.canonicalOrigin,
        // The frame that claimed the ref carries its own epoch (004/T128 gap 3); the top document's
        // is the binding's own, unchanged. Confirming a framed answer against the binding's epoch
        // compares two different documents and refuses a target that never went stale.
        documentEpoch: documentEpoch ?? binding.documentEpoch,
        // Same reasoning, for the origin (004/T129, B71): the frame that claimed the ref carries its
        // own origin; the top document's is the binding's own, unchanged. Comparing a cross-origin
        // frame's answer against the binding's origin refuses a target whose document never moved.
        frameOrigin: frameOrigin ?? binding.canonicalOrigin,
        generalPageReadGrantId: context.generalPageReadGrantId,
        point,
        targetHandle: ref,
        ...(frameId === undefined ? {} : { frameId }),
        tab: binding.tabId,
      });
    } catch {
      return { outcome: "unconfirmed" };
    }
    if (reply.ok === false) return { outcome: "unconfirmed" };
    if (reply.outcome === "missed") {
      return { outcome: "missed", ...(reply.role ? { role: reply.role } : {}), ...(reply.label ? { label: reply.label } : {}) };
    }
    if (reply.outcome === "resolved" && reply.candidates.some((candidate) => candidate.targetHandle === ref)) {
      return { outcome: "hit" };
    }
    return { outcome: "missed" };
  };
}

/**
 * Whether the element a key press was aimed at still has focus, asked after delivery (004/T128,
 * B65): `focusRetained` had no producer on this path at all - `effect-verification.ts` requires it
 * to be exactly `true`, and nothing here ever set it, so every browser-level key press answered
 * `focus-lost` whether or not the page agreed.
 *
 * Three-way, mirroring `TargetConfirmer` (004/T161): `true` is a confirmed hit, `false` is a
 * confirmed miss - the round trip ran and named something else - and `undefined` is that the round
 * trip could not run at all. A caught throw is the last case, not the second: it is not evidence
 * that focus moved, and reporting it as `false` claimed a miss nothing here actually observed.
 */
export type FocusConfirmer = (input: {
  context: AgentToolContext;
  binding: AgentPageBinding;
  /** The ref the key press was clicked onto before it was delivered. */
  ref: string;
  /** The frame that claimed the ref (004/T155); absent asks the top document. */
  frameId?: number;
  /**
   * The epoch that frame's own document must still be at (004/T155), mirroring
   * `TargetConfirmer.documentEpoch`: the frame's own, as `TargetRect.frame.documentEpoch` carried
   * it from the locate that claimed the ref - or absent for the top document, whose epoch is the
   * binding's own.
   */
  documentEpoch?: string;
  /**
   * The origin that frame's own document must still answer from (004/T155), mirroring
   * `TargetConfirmer.frameOrigin`: the frame's own, as `TargetRect.frame.canonicalOrigin` carried
   * it - or absent for the top document, whose origin is the binding's own.
   */
  frameOrigin?: string;
}) => Promise<FocusConfirmResult>;

/**
 * The field that holds focus when it is on the clicked ref's path (039 FR-568) but is not the ref's
 * own element: the editing host above a span, or the control of the label a point landed on. Its
 * role and label are what a read already shows for it, bounded as a `find` label is (FR-569).
 */
export type FocusReceivedBy = { role?: string; label?: string };

/**
 * What a focus check answers: `true` for focus on the ref's own element, an object when it is on
 * the ref's path but another element holds it (039 D-039-1), `false` for a confirmed miss, and
 * `undefined` when the round trip could not run (004/T161).
 */
export type FocusConfirmResult = boolean | undefined | { retained: true; receivedBy: FocusReceivedBy };

/**
 * The default confirmer: the same round trip the click confirmation uses, with no point at all - a
 * point resolves what is under it, and its absence resolves the document's own `activeElement`
 * (`content-broker.ts`, `content.resolve-active-element`). A fact about the document, never this
 * worker's own bookkeeping.
 *
 * The clicked ref rides along (039 FR-568, R-547), so the document can say focus is on the path the
 * click took - the ref's element, an ancestor of it across shadow roots, or the control of the label
 * it sits in - rather than only that the very same element holds it.
 */
export function createFocusConfirmer(resolve: typeof resolveHandleOnTab = resolveHandleOnTab): FocusConfirmer {
  return async ({ context, binding, ref, frameId, documentEpoch, frameOrigin }) => {
    // 004/T147 (S4 review): the keyboard path's own confirmation reaches the same `resolve` the
    // click family's does, and the same throws (`unsupported-page`, `no-active-tab`,
    // `content.probe`, `content.injection`) used to escape uncaught here too - a key press or typed
    // text that had landed was reported `failed / handler-error` instead of the honest, bounded
    // `focus-lost` a reply of `ok: false` already answers with, two lines below.
    let reply: Awaited<ReturnType<typeof resolveHandleOnTab>>;
    try {
      reply = await resolve({
        taskId: context.taskId,
        operationId: context.operationId,
        runtimeEpochId: context.runtimeEpochId,
        nonce: context.nonce,
        expectedTabId: binding.tabId,
        canonicalOrigin: binding.canonicalOrigin,
        // 004/T155: the frame that claimed the ref carries its own epoch, the same way the click
        // confirmation's `documentEpoch ?? binding.documentEpoch` already does above - not the top
        // document's, which a nested frame's own document never shares.
        documentEpoch: documentEpoch ?? binding.documentEpoch,
        // Same reasoning, for the origin (004/T155): the frame that claimed the ref carries its own
        // origin; the top document's is the binding's own, unchanged. Comparing a cross-origin
        // frame's answer against the binding's origin refused a focus check on a document that
        // never moved.
        frameOrigin: frameOrigin ?? binding.canonicalOrigin,
        generalPageReadGrantId: context.generalPageReadGrantId,
        targetHandle: ref,
        ...(frameId === undefined ? {} : { frameId }),
        tab: binding.tabId,
      });
    } catch {
      // 004/T161: the round trip never ran at all - the same `unsupported-page` family
      // `createTargetConfirmer` already answers `unconfirmed` for - so this is honestly "unknown",
      // not a confirmed loss of focus.
      return undefined;
    }
    // `ok: false` is the same "never ran" fact as the throw above (stale-context, refused upstream);
    // a resolved-but-different reply is a real check that ran and found something else, which is a
    // confirmed miss.
    if (reply.ok === false) return undefined;
    if (reply.outcome !== "resolved") return false;
    if (!reply.candidates.some((candidate) => candidate.targetHandle === ref)) return false;
    if (reply.receivedBy === undefined) return true;
    const { role, label } = reply.receivedBy;
    return {
      retained: true,
      receivedBy: { ...(role === undefined ? {} : { role }), ...(label === undefined ? {} : { label }) },
    };
  };
}

export type TargetLocatorDeps = {
  /** Where each frame's own viewport begins on the page (004/T125a); measured per delivery. */
  offsets: FrameOffsets;
  enumerateFrames?: FrameEnumerator;
  collect?: typeof collectFromActiveTab;
  /**
   * Whether a claimed frame is a genuine out-of-process (cross-site) frame with its own CDP
   * session, and which one (004/T129). Asked before any offset is composed - a session frame never
   * gets one, by design (`TargetRect.frame.sessionId`) - and only for a frame that has already
   * claimed a ref, never speculatively for every frame of the page. Absent means every claimed
   * frame is measured the existing way, which is what every same-site test still exercises.
   */
  sessionFor?: (tabId: number, frameId: number, expectedOrigin: string) => Promise<string | undefined>;
};

/**
 * One frame's answer about one ref (004/T136): where it is, that this frame's registry once bound
 * it but the element is gone, or nothing - this frame has never heard of it. A locate asks every
 * frame, so "gone" and "nothing" are not the same fact: only the frame that minted a ref can ever
 * answer "gone" for it, and every other frame answers "nothing" whether the ref is healthy elsewhere
 * or dead everywhere - the aggregation in `createTargetLocator` is what turns that per-frame split
 * into one page-level answer.
 */
type FrameLocateResult =
  | { rect: TargetRect; documentEpoch: string; canonicalOrigin: string; link?: true }
  | { gone: true };

/** One frame's answer to "is this ref yours, and where is it in your viewport", and its own epoch. */
async function locateInFrame(
  collect: typeof collectFromActiveTab,
  input: { context: AgentToolContext; binding: AgentPageBinding; ref: string; scroll: boolean },
  frameId: number | undefined,
): Promise<FrameLocateResult | undefined> {
  const collected = await collect({
    taskId: input.context.taskId,
    operationId: input.context.operationId,
    runtimeEpochId: input.context.runtimeEpochId,
    nonce: input.context.nonce,
    // `page.target-metadata` is what puts a handle on a node at all - the content runtime mints
    // under it and the broker projects under it - and this collection exists to ask "is this ref
    // yours", a question answered by comparing handles. Without it every node came back nameless,
    // so the comparison below matched nothing and an effect refused a ref `find` had just handed
    // back (004/T129e). It is the same pair `read_page` and `find` already ask this document for,
    // in the same lease and under the same general grant; a handle is opaque and carries no page
    // content, so nothing new about the page is disclosed by asking for the element's own name.
    requested: ["page.structure", "page.target-metadata"],
    generalGrantActive: true,
    generalPageReadGrantId: input.context.generalPageReadGrantId,
    formGrantActive: false,
    mintPolicy: "all-controls",
    rootTargetHandle: input.ref,
    // 004/T128, B67 G5 correction: the reference scrolls a ref's own element to the centre of its
    // frame before it takes the rect a click is computed from; we did not, and a target that lays
    // out below an ancestor iframe's own visible box was a real click on a real box that happened to
    // be off screen. This is the one collection that is about to deliver a coordinate at the rect it
    // measures - `read_page`/`find` never set it, because a read must never move the page, and
    // neither does a locate whose purpose is only to verify a rect it already delivered at
    // (004/T128, B70): the call site says which this is (`input.scroll`).
    scrollIntoView: input.scroll,
    includeFrameFacts: true,
    ...(frameId === undefined ? {} : { frameId }),
    tab: input.binding.tabId,
  });
  for (const node of collected.semanticNodes ?? []) {
    const entry = node as { targetHandle?: unknown; rect?: TargetRect; role?: unknown; inLink?: unknown };
    if (entry.targetHandle === input.ref && entry.rect) {
      return {
        rect: entry.rect,
        documentEpoch: collected.documentEpoch,
        canonicalOrigin: collected.canonicalOrigin,
        // 015/T406: whether it is a link rides beside its box, for the press that needs to know.
        // 039/FR-571: or the collection says the element sits inside a link (a point click lands on the span).
        ...(entry.role === "link" || entry.inLink === true ? { link: true as const } : {}),
      };
    }
  }
  // 004/T136: this frame's own registry told the collection it once bound this ref but the element
  // has left the document - this frame's answer for it is "gone", not merely "not found here".
  if ((collected as { rootTargetGone?: boolean }).rootTargetGone === true) return { gone: true };
  return undefined;
}

/**
 * Correlates a claimed frame to the CDP session that is *actually* it, when it has one (004/T129).
 *
 * Chrome's own frame id equals the target id an out-of-process frame attaches under - the fact
 * `Target.attachedToTarget` (`input.ts`) makes the session table cheap to build at all - but
 * nothing bridges that value to the numeric id this worker's own frame enumeration uses; the one
 * existing bridge between the two (`pairFrameTokens`, `frames.ts`) pairs siblings *by order*, which
 * is exactly the defect already removed from the same-origin offset chain, so it is not reused here
 * to invent the same kind of mistake in a new place. This settles the question a different way,
 * exactly rather than by position: it writes one nonce into the specific numeric frame a ref was
 * just found in - the same per-frame injection every other locate already uses, in the page's own
 * (`MAIN`) world so a bare evaluate can see it - and reads it back through each attached session
 * with one bounded `Runtime.evaluate` (no domain enabled; `input.ts`'s invariant).
 *
 * The echo alone only proves a session's document ran the script that wrote the nonce - not which
 * document that was, nor that it was the only one (004/T149). Three checks make the correlation
 * mean what it claims: the echoing session's own `url` (already in hand, never previously read) must
 * share the claimed frame's origin, ruling a leaked or guessed nonce useless without also occupying
 * that origin; every candidate is scanned rather than stopping at the first echo, and more than one
 * origin-matching echo - an order only the page itself controls, by choosing when it creates its
 * iframes - is refused rather than resolved by picking one; and the global is deleted after the
 * round trip either way, so it never persists as a stable tell that this extension is driving the
 * tab, on the one path whose whole point is input a page cannot distinguish from a person's.
 *
 * Skipped entirely when the tab has no attached session at all (`sessions` empty) - a same-site
 * page pays nothing for a question that only a cross-site one can answer yes to, and the presence
 * or absence of any session is itself the tab's own answer to "does this page have an OOPIF".
 */
export function createOopifSessionResolver(deps: {
  sessions: (tabId: number) => Array<{ sessionId: string; url: string }>;
  writeNonce: (tabId: number, frameId: number, nonce: string) => Promise<void>;
  clearNonce: (tabId: number, frameId: number) => Promise<void>;
  send: (
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    sessionId: string,
  ) => Promise<Record<string, unknown>>;
}): (tabId: number, frameId: number, expectedOrigin: string) => Promise<string | undefined> {
  return async (tabId, frameId, expectedOrigin) => {
    const candidates = deps.sessions(tabId);
    if (candidates.length === 0) return undefined;
    const nonceBytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(nonceBytes);
    const nonce = `oopif-${frameId}-${[...nonceBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    try {
      await deps.writeNonce(tabId, frameId, nonce);
    } catch {
      // The frame could not be written to - it navigated away mid-delivery, most likely. There is
      // nothing left to correlate a session against.
      return undefined;
    }
    const matches: string[] = [];
    for (const candidate of candidates) {
      try {
        const evaluated = await deps.send(
          tabId,
          "Runtime.evaluate",
          { expression: "window.__pocAgentOopifNonce", returnByValue: true },
          candidate.sessionId,
        );
        const value = (evaluated as { result?: { value?: unknown } }).result?.value;
        if (value !== nonce) continue;
        let origin: string | undefined;
        try {
          origin = new URL(candidate.url).origin;
        } catch {
          origin = undefined;
        }
        if (origin === expectedOrigin) matches.push(candidate.sessionId);
      } catch {
        // This session could not be asked - detached mid-delivery, most likely - so it is passed
        // over; another candidate may still confirm.
      }
    }
    try {
      await deps.clearNonce(tabId, frameId);
    } catch {
      // Best-effort: the frame may already be gone. The tell it leaves behind is no worse than one
      // that was already going to disappear with the document.
    }
    return matches.length === 1 ? matches[0] : undefined;
  };
}

/**
 * Where the element is **on the page** (004/T121 for the box, T125 for the page it is on).
 *
 * A collection rooted at the handle is what answers the first half: the registry that minted the
 * ref is the thing that can still find its element, and every collected node carries the box its
 * own frame sees. Nothing about that box is remembered between calls - a coordinate cached across
 * an effect names whatever is painted there later, which is the addressing scheme refs exist to
 * avoid.
 *
 * The second half is the frame. A target registry is per document, so "whose ref is this" is a
 * question every frame can only answer about itself, and they are asked together. The frame that
 * claims it also decides the offset added to its answer, because the box it reported is in its own
 * viewport and input is addressed in the top document's. A frame that claims the ref but whose
 * offset could not be measured leaves the target *unlocated* - the effect says so, rather than
 * delivering a real click at the frame-local coordinates, which is a click on the page's own
 * furniture at that point.
 */
export function createTargetLocator(deps: TargetLocatorDeps): TargetLocatorSource {
  const collect = deps.collect ?? collectFromActiveTab;
  const enumerate = deps.enumerateFrames ?? enumerateTabFrames;
  return {
    forDelivery: () => {
      // One measurement per delivery, shared by every ref this delivery locates - a drag's two
      // endpoints and the re-measure that follows it walk the chain once between them - and
      // dropped with the locator when the delivery returns.
      let measurement: FrameOffsetMeasurement | undefined;
      return async (input) => {
        const frames = await tabFrames(input.binding.tabId, input.binding.canonicalOrigin, enumerate);
        if (frames.length <= 1) {
          // One document: the frame-local box *is* the page's, byte for byte the 003 path.
          // 004/T147 (S4 review): the multi-frame branch below already treats a frame it could not
          // ask (`collect` throws - the same `resolveBoundPage`/`ensureContentRuntime` class of
          // failure a confirmation now catches too) as one that has not claimed the ref; this, the
          // far more common single-document case, had no such guard and let the same throw escape
          // uncaught before the effect it was locating for had even been delivered.
          let located: FrameLocateResult | undefined;
          try {
            located = await locateInFrame(collect, input, undefined);
          } catch (error) {
            // 004/T161: `unsupported-page` is a fact about the page, not about this ref - re-reading
            // the page (what "not located" tells the agent to do) can never change it, so it is
            // named rather than collapsed into the same "not located" every other throw here means.
            return error instanceof Error && error.message === "unsupported-page"
              ? { notActionable: true }
              : undefined;
          }
          if (located === undefined) return undefined;
          if (!("rect" in located)) return { stale: true };
          return located.link ? { ...located.rect, link: true } : located.rect;
        }
        const found = await Promise.all(
          frames.map(async (frame) => {
            try {
              const located = await locateInFrame(collect, input, frame.frameId);
              return located === undefined ? undefined : { frame, ...located };
            } catch {
              // A frame that could not be asked has not claimed the ref; another one may still.
              return undefined;
            }
          }),
        );
        const claimed = found.find(
          (
            entry,
          ): entry is {
            frame: (typeof frames)[number];
            rect: TargetRect;
            documentEpoch: string;
            canonicalOrigin: string;
            link?: true;
          } => entry !== undefined && "rect" in entry,
        );
        if (!claimed) {
          // 004/T136: a locate asks every frame - the frame that minted a now-dead ref answers
          // "gone", and every other frame answers "never heard of it" (`locateInFrame`'s own
          // contract). The page's own answer is stale if *any* frame says gone, and not-located
          // only once every one of them says unknown.
          const anyGone = found.some((entry) => entry !== undefined && "gone" in entry);
          return anyGone ? { stale: true } : undefined;
        }

        // 004/T129: a genuinely cross-site frame is never in this tab's own process, so there is
        // nothing above it to compose an offset with - the debugger's own chain (`DOM.getFrameOwner`
        // et al.) never reaches into it either, which is the failure this branch exists ahead of
        // rather than a case that branch happens to also cover. Asked only for the frame that
        // already claimed the ref, never spent on every frame the page has.
        let sessionId: string | undefined;
        try {
          sessionId = await deps.sessionFor?.(input.binding.tabId, claimed.frame.frameId, claimed.canonicalOrigin);
        } catch {
          sessionId = undefined;
        }
        if (sessionId !== undefined) {
          return {
            x: claimed.rect.x,
            y: claimed.rect.y,
            width: claimed.rect.width,
            height: claimed.rect.height,
            ...(claimed.link ? { link: true as const } : {}),
            frame: {
              frameId: claimed.frame.frameId,
              rect: claimed.rect,
              documentEpoch: claimed.documentEpoch,
              canonicalOrigin: claimed.canonicalOrigin,
              sessionId,
            },
          };
        }

        measurement ??= deps.offsets.forDelivery(input.binding.tabId);
        const offset = await measurement.offsetFor(frames, claimed.frame.frameId);
        if (!offset) return undefined;
        return {
          x: claimed.rect.x + offset.x,
          y: claimed.rect.y + offset.y,
          width: claimed.rect.width,
          height: claimed.rect.height,
          ...(claimed.link ? { link: true as const } : {}),
          // 004/T128 gap 2: the frame that claimed the ref, and its box in that frame's own
          // viewport - what a same-frame confirmation has to ask in, since the offset above turns
          // that box into the *page's* coordinates and a confirmer asking frame 0 with a page point
          // asks the wrong document for a framed target. gap 3: and its own epoch, since that
          // document's freshness is a fact about it, never about the top document's. 004/T129: and
          // its own origin, for the same reason - a genuinely cross-origin frame never has the top
          // document's.
          frame: {
            frameId: claimed.frame.frameId,
            rect: claimed.rect,
            documentEpoch: claimed.documentEpoch,
            canonicalOrigin: claimed.canonicalOrigin,
          },
        };
      };
    },
  };
}

/** The four gestures that differ only in which button goes down and how many times (G6). */
const POINTER_CLICKS = {
  click: { capability: "browser.click", effect: "activated", button: "left", clickCount: 1 },
  right_click: {
    capability: "browser.right-click",
    effect: "context-activated",
    button: "right",
    clickCount: 1,
  },
  double_click: {
    capability: "browser.double-click",
    effect: "double-activated",
    button: "left",
    clickCount: 2,
  },
  triple_click: {
    capability: "browser.triple-click",
    effect: "triple-activated",
    button: "left",
    clickCount: 3,
  },
} as const satisfies Record<
  string,
  { capability: RuntimeAction; effect: string; button: PointerButton; clickCount: number }
>;

/** Which tools this slice delivers through the debugger rather than through the page. */
function isPointerTool(tool: AgentToolName): boolean {
  return tool in POINTER_CLICKS || tool === "hover" || tool === "drag";
}

/**
 * `computer`'s actions that press (015/T406, contracts/press-outcomes.md "Applies to"): the four
 * clicks `deliverPosition` delivers. `middle_click` is named by the contract "where supported";
 * this tool has none. `type` and `key` click only to place a caret, which is not the press asked for.
 */
function isPositionPress(action: string): boolean {
  return action === "left_click" || action === "right_click" || action === "double_click" || action === "triple_click";
}

/**
 * The effects that put input into the page, and so may make it produce a file (FR-077, #36
 * follow-up): every click, a drag, typing, a key, a form value, and `computer`'s actions that land.
 * Hovering, scrolling and `computer`'s screenshot, wait and scroll only look or move the view.
 */
function putsInputIntoPage(tool: AgentToolName, args: Record<string, unknown>): boolean {
  if (tool === "hover" || tool === "scroll") return false;
  if (tool === "computer") {
    const action = String(args.action);
    return action !== "screenshot" && action !== "wait" && action !== "scroll";
  }
  return true;
}

/** The two the keyboard delivers (004/T123): typing a string, and pressing one named key. */
function isKeyboardTool(tool: AgentToolName): boolean {
  return tool === "type" || tool === "key";
}

/** The centre of a box, which is where a person's pointer lands on a control. */
function centreOf(rect: TargetRect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * The point a target names, when it is a point rather than a ref (038 FR-563, R-545): already in
 * the top document's viewport pixels (`toViewportArgs`), where a person's pointer would land.
 */
function namedPointOf(target: AgentTarget | undefined): ViewportPoint | undefined {
  const value = target as { x?: unknown; y?: unknown } | undefined;
  return typeof value?.x === "number" && typeof value.y === "number" ? { x: value.x, y: value.y } : undefined;
}

/**
 * Whether two drag ends would not move the pointer at all (039 FR-570, R-548): the two points that
 * would be delivered are less than one CSS pixel apart. Two ends on one canvas, slider track or map
 * are a real drag when they are named at different points; the element they resolve to decides
 * nothing here.
 */
function pointsAreTheSame(from: ViewportPoint, to: ViewportPoint): boolean {
  return Math.hypot(from.x - to.x, from.y - to.y) < 1;
}

/**
 * Where a located target's own hit confirmation asks (004/T128 gap 2): a framed ref at its box's
 * centre in its own frame, any other ref at its delivered point - and a point target always at the
 * point it was named at (038 FR-564). A point resolves in the top document only, so the landing check
 * (`landedWhereDecided`) has already refused a point whose ref any child frame claimed; the one frame
 * a point's locate can still name is the top document (frame 0 of a page with several), whose own
 * coordinates are the named point's.
 */
function confirmationPointOf(rect: TargetRect, deliveredAt: ViewportPoint, named: ViewportPoint | undefined): ViewportPoint {
  if (named !== undefined) return named;
  return rect.frame ? centreOf(rect.frame.rect) : deliveredAt;
}

/**
 * What the pre-gate claim found (030 R-443, data-model DecidingSite): which frame held each named
 * ref, and the site that decides the action. It lives for one call.
 *
 * `deciding` is absent when every named ref is in the top document, or in no frame at all - the
 * page's site decides, exactly as before this feature (FR-465).
 */
type PreGateClaim = {
  frames: ReadonlyMap<string, RefFrame | undefined>;
  deciding?: DecidingSite;
  /**
   * Each child frame a named ref was claimed in, and what its sender said before the gate - the
   * frame, document and site the re-check right before the gesture holds it to (030 R-446).
   */
  probed?: ReadonlyMap<number, DecidingSite>;
  /**
   * Each point the action names, and the site found under it before the gate (030 R-442): `target`
   * for a click, hover, key or `computer` action, `from` and `to` for a drag. The re-check runs the
   * walk again at the point the gesture is delivered at.
   */
  points?: ReadonlyMap<PointEnd, DecidingSite>;
  /**
   * The site of the frame holding focus before the gate, for keys sent to focus (030 T908); the
   * re-check reads focus again right before the first key.
   */
  focus?: DecidingSite;
};

/** Where an action's point sits in its arguments. */
type PointEnd = "target" | "from" | "to";

/** Nothing named before the gate: a tool that names no element, no point and sends no keys to focus. */
const NO_CLAIM: PreGateClaim = { frames: new Map() };

/**
 * Whether the action's keys go to whatever has focus (030 T908): `type` or `key` with no target, and
 * `computer`'s `type` or `key` with no point. Those are decided by the frame holding focus.
 */
function sendsKeysToFocus(tool: AgentToolName, args: Record<string, unknown>, position: ViewportPoint | undefined): boolean {
  if (isKeyboardTool(tool)) return args.target === undefined;
  if (tool !== "computer") return false;
  const action = String(args.action);
  return (action === "type" || action === "key") && position === undefined;
}

/**
 * The refs an element-reference action names before the gate (030 FR-454, D-030-6).
 *
 * A point target names no ref yet - it is resolved after the gate, in the top document - so it is
 * not claimed here; the frame under it is found by `namedPoints` instead.
 */
function namedRefs(tool: AgentToolName, args: Record<string, unknown>): string[] {
  if (!isPointerTool(tool) && !isKeyboardTool(tool)) return [];
  const targets = tool === "drag" ? [args.from, args.to] : [args.target];
  return targets.flatMap((target) => {
    const ref = (target as { ref?: unknown } | undefined)?.ref;
    return typeof ref === "string" ? [ref] : [];
  });
}

/**
 * How long the consent card waits to learn which control a ref is (006 FR-085, 2026-11-21).
 *
 * The read happens only when the owner is about to be asked, and the owner is waiting for the card
 * while it runs; past this the card is raised saying it could not tell which control it is.
 */
export const TARGET_READ_BOUND_MS = 1_500;

/** The longest name the projection carries (contracts `targetLabel`, max 200). */
const TARGET_NAME_MAX_CHARS = 200;

/**
 * The one element a single-element reference action is on (006 FR-085, 2026-11-21): a click of any
 * kind, a hover, `type` or `key` with a ref target, and `form_input`'s own `ref`. A drag names two,
 * a point or focus names none, and every other tool keeps the card it had: `undefined`.
 */
function singleTargetRef(tool: AgentToolName, args: Record<string, unknown>): string | undefined {
  if (tool === "form_input") return typeof args.ref === "string" ? args.ref : undefined;
  if (tool === "drag" || (!isPointerTool(tool) && !isKeyboardTool(tool))) return undefined;
  const ref = (args.target as { ref?: unknown } | undefined)?.ref;
  return typeof ref === "string" ? ref : undefined;
}

/** What the card says about the control: a list member, and the page's name when it gave one. */
type CardTarget = { targetRole: string; targetLabel?: string };

/**
 * The double and corner quotation marks of both card locales and their look-alikes (consent
 * statement 4): the panel wraps the name in “…” or 「…」, and a page name carrying a closing mark
 * would end that quotation early, so what followed would read as the card's own words.
 *
 * The look-alikes are every mark drawn like a double quote or a corner bracket, whatever its
 * Unicode category (consent-name review, Nit 1; find-kinds review, Nit 1): modifier and
 * double/triple primes ˝ ˮ ʺ ″ ‴ ‶ ‷, the Hebrew gershayim ״, ornament quotes ❝ ❞ ❠ 🙶 🙷 🙸, the low
 * reversed ⹂, ditto 〃, and the half, corner, ceiling and floor brackets ⸢ ⸣ ⸤ ⸥ ⌜ ⌝ ⌞ ⌟ ⌈ ⌉ ⌊ ⌋.
 * Single quotes, guillemets and the apostrophe are left alone: none of them can close “…” or 「…」.
 */
const CARD_QUOTE_MARKS = /["“”„‟＂〝〞〟「」『』｢｣﹁﹂﹃﹄˝ˮʺ״″‴‶‷❝❞❠⹂〃⸢⸣⸤⸥⌜⌝⌞⌟⌈⌉⌊⌋🙶🙷🙸]/gu;

/**
 * The page's name for a control as the card shows it: the characters that restyle a sentence
 * removed (`shownText`), every quotation mark that could close the card's quote replaced by a plain
 * apostrophe (it closes neither locale's quote, and still shows the page quoted something), whitespace
 * and line breaks collapsed to single spaces so a name cannot span lines, and bounded. A name that
 * is empty after that is no name.
 */
function cardName(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  const collapsed = shownText(label).replace(CARD_QUOTE_MARKS, "'").replace(/\s+/gu, " ").trim();
  const name = Array.from(collapsed).slice(0, TARGET_NAME_MAX_CHARS).join("").trim();
  return name.length === 0 ? undefined : name;
}

/** The card's fields for what the read found; nothing found is `unreadable`, never a guess. */
function cardTargetOf(description: RefDescription | undefined): CardTarget {
  if (description === undefined) return { targetRole: TARGET_UNREADABLE };
  const name = cardName(description.label);
  return {
    targetRole: targetRoleOf(description.role, description.type),
    ...(name === undefined ? {} : { targetLabel: name }),
  };
}

/**
 * The points an element tool names as its target (`{target: {x, y}}`, a drag's `from`/`to`), in the
 * frame's pixels (030 T898). `computer`'s own point is the preflight's.
 */
function namedPoints(tool: AgentToolName, args: Record<string, unknown>): Array<[PointEnd, ViewportPoint]> {
  if (!isPointerTool(tool) && !isKeyboardTool(tool)) return [];
  const ends: PointEnd[] = tool === "drag" ? ["from", "to"] : ["target"];
  return ends.flatMap((end): Array<[PointEnd, ViewportPoint]> => {
    const value = args[end] as { x?: unknown; y?: unknown } | undefined;
    return typeof value?.x === "number" && typeof value.y === "number" ? [[end, { x: value.x, y: value.y }]] : [];
  });
}

/**
 * Whether a point target is one the page can never hit (#55), so it is refused before the owner is
 * asked about it rather than after.
 *
 * A point target is resolved after the gate by the top document's `elementFromPoint`, which finds
 * nothing once the point, rounded to the nearest pixel, is off the layout viewport (scrollbars not
 * included; measured 2026-11-15), and the call answers `no-match`. Only a point a whole pixel past an
 * edge is refused here: neither the browser's rounding of the point nor that of the measured size
 * can bring it back in, so a point the page could still round onto the edge is decided and asked
 * exactly as before.
 */
function pointPastViewport(point: ViewportPoint, viewport: Viewport): boolean {
  return point.x <= -1 || point.y <= -1 || point.x >= viewport.width + 1 || point.y >= viewport.height + 1;
}

/**
 * One site for the whole action, from each child frame's decision (030 FR-450, FR-464).
 *
 * Every named ref has to be decided by the same site. A drag between the page and another site's
 * frame, or between two sites' frames, has no one site to ask about, so it counts as unknown and
 * always asks; so does any frame whose site could not be established.
 *
 * `dragSites` (#51) is the drag's start and end site when each end is decided by a known site. It is
 * only carried onto the unknown a two-site drag collapses to, so its card can name both sites; it
 * changes nothing about the decision.
 */
function combineDecisions(
  decided: DecidingSite[],
  anyTop: boolean,
  pageSite: string,
  dragSites?: [string, string],
): DecidingSite | undefined {
  if (decided.length === 0) return undefined;
  const unknown = decided.find((entry) => entry.kind === "unknown");
  if (unknown) return unknown;
  const frames = decided.filter((entry): entry is Extract<DecidingSite, { kind: "frame" }> => entry.kind === "frame");
  if (frames.length === 0) return decided[0];
  const first = frames[0]!;
  if (anyTop || frames.length !== decided.length || frames.some((entry) => entry.site !== first.site)) {
    const named = dragSites !== undefined && dragSites[0] !== dragSites[1];
    return { kind: "unknown", pageSite, ...(named ? { sites: dragSites } : {}) };
  }
  return first;
}

/**
 * Whether the delivery claim found `ref` in the frame and document the gate decided for (030 R-443).
 *
 * A ref the pre-gate claim did not place in a child frame - the top document, no frame at all, or a
 * point resolved after the gate - must be delivered in the top document. A child frame's must be
 * found in that same frame, in the same document (its own epoch). Anything else is cancelled before
 * input leaves; the full re-check right before the gesture is R-446's.
 */
function landedWhereDecided(claim: PreGateClaim, ref: string, rect: TargetRect): boolean {
  const decided = claim.frames.get(ref);
  const decidedFrame = decided?.frameId ?? 0;
  const deliveredFrame = rect.frame?.frameId ?? 0;
  if (decidedFrame !== deliveredFrame) return false;
  if (decidedFrame === 0) return true;
  return rect.frame?.documentEpoch === decided?.documentEpoch;
}

export function createAgentEffects(deps: AgentEffectDeps): AgentEffectRunner {
  const execute = deps.execute ?? executeOnActiveTab;
  const probe = deps.probe ?? probeActiveTab;
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS;
  // #70: every all-frames lookup this runner makes for a call goes through its own memory, so one
  // stuck lookup is waited for once per call; lookups made by anything else on the tab never do.
  const callLookups = deps.allFramesMemo ?? createAllFramesCallMemo();
  const enumerateCallFrames = callLookups.guard((tabId: number) => enumerateTabFrames(tabId));
  const injected = deps.locate;
  const locators: TargetLocatorSource = injected
    ? { forDelivery: () => injected }
    : createTargetLocator({
        enumerateFrames: enumerateCallFrames,
        // 004/T128, B67: a same-origin chain measures its own offset in-page, in one round trip;
        // only a frame that walk could not reach the top from falls back to the debugger's chain,
        // which rides the same attachment the input does - one debugger on the tab, measured only
        // for a tab an effect is already being delivered to.
        offsets: createHybridFrameOffsets({
          measureInPage: callLookups.guard(enumerateFrameOffsets),
          cdp: createFrameOffsets({
            send: (tabId, method, params) => deps.attachments.send(tabId, method, params),
          }),
        }),
        // 004/T129: a claimed frame with its own out-of-process session skips the offset chain
        // above entirely (`createTargetLocator`'s own branch) - this is only how that frame's
        // session is found, never how its geometry is.
        sessionFor: createOopifSessionResolver({
          sessions: (tabId) => deps.attachments.oopifSessions(tabId),
          writeNonce: deps.writeFrameNonce ?? writeFrameNonce,
          clearNonce: deps.clearFrameNonce ?? clearFrameNonce,
          send: (tabId, method, params, sessionId) => deps.attachments.send(tabId, method, params, sessionId),
        }),
      });
  const confirmPoint = deps.confirm ?? createTargetConfirmer();
  const confirmFocus = deps.confirmFocus ?? createFocusConfirmer();
  // The input budget of the call delivering on each tab (015 review F4). One call per tab is in
  // flight (FR-043), and a batch runs its steps one after another, so a tab has at most one.
  const inputBudgets = new Map<number, InputBudget>();
  const budgetOf = (tabId: number): InputBudget | undefined => inputBudgets.get(tabId);
  const pointer: AgentPointerInput = createPointerInput({
    attachments: deps.attachments,
    ...(deps.cursor ? { cursor: deps.cursor } : {}),
    budget: budgetOf,
  });
  const keyboard: AgentKeyboardInput = createKeyboardInput({ attachments: deps.attachments, budget: budgetOf });
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        (timer as unknown as { unref?: () => void }).unref?.();
      }));
  const now = deps.now ?? (() => Date.now());
  const watchTabCreated = deps.watchTabCreated ?? watchChromeTabCreated;
  const readTabUrl = deps.tabUrl ?? chromeTabUrl;
  const readAddress = deps.tabAddress ?? readTabAddress;
  const claimRefFrame =
    deps.claimRefFrame ?? ((context, binding, ref) => discoverRefFrame(context, binding, ref, enumerateCallFrames));
  const probed = deps.probeFrameSender ? { probeFrameSender: deps.probeFrameSender } : {};
  const readDescription = deps.readRefDescription ?? readRefDescription;
  const targetReadMs = deps.targetReadMs ?? TARGET_READ_BOUND_MS;

  /**
   * Which control the consent card names (006 FR-085, change log 2026-11-21), read in the frame the
   * claim found the ref in (the top document when it found none, and for `form_input`, which runs
   * there). Fail-soft and bounded: a read that throws, takes longer than `targetReadMs` or finds no
   * node for the ref is `unreadable`. It decides nothing - the gate has already decided to ask - and
   * nothing waits on it once the card is up. Not a single-element action: no fields at all.
   */
  async function cardTargetFor(
    tool: AgentToolName,
    args: Record<string, unknown>,
    context: AgentToolContext,
    binding: AgentPageBinding,
    claim: PreGateClaim,
  ): Promise<CardTarget | Record<string, never>> {
    const ref = singleTargetRef(tool, args);
    if (ref === undefined) return {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), targetReadMs);
      (timer as unknown as { unref?: () => void }).unref?.();
    });
    try {
      const read = readDescription(context, binding, ref, claim.frames.get(ref)).catch(() => undefined);
      return cardTargetOf(await Promise.race([read, bound]));
    } finally {
      clearTimeout(timer);
    }
  }
  /** A claimed child frame's site, from the browser's sender for one message it sends (030 R-440). */
  const frameSiteOf = createFrameSiteOf(deps.probeFrameSender);
  /** The site under a point (030 FR-455), over the input attachment the gesture will leave by. */
  const pointSiteOf = createPointSiteOf({
    attachments: deps.attachments,
    readFrameMarks: callLookups.guard(deps.readFrameMarks ?? readMainWorldMarks),
    ...probed,
  });
  /** The site of the frame holding focus (030 T908), where keys sent with no target land. */
  const focusSiteOf = createFocusSiteOf({
    readFrameFocus: callLookups.guard(deps.readFrameFocus ?? readFrameFocus),
    ...probed,
  });

  /**
   * The pre-gate claim (030 R-443, T892): which frame holds each ref the action names, found
   * without scrolling, and the site that decides it.
   *
   * Nothing on the page moves before the owner answers: the question is the scroll-free "is this
   * ref yours" collection, and the probe sends one message from the frame. A ref in the top
   * document costs no probe, and a page whose refs are all there decides on its own site as before.
   */
  async function claimBeforeGate(
    tool: AgentToolName,
    args: Record<string, unknown>,
    acting: Record<string, unknown>,
    context: AgentToolContext,
    binding: AgentPageBinding,
    /** `computer`'s point, in the frame's pixels, when its action names one (004/T139 preflight). */
    position: ViewportPoint | undefined,
  ): Promise<PreGateClaim> {
    const refs = namedRefs(tool, args);
    // 030 T898: a point is asked of the browser before the gate - `computer`'s, or an element
    // tool's point target, which is otherwise resolved in the top document only after it.
    const pointed: Array<[PointEnd, ViewportPoint]> =
      tool === "computer" ? (position === undefined ? [] : [["target", position]]) : namedPoints(tool, acting);
    // 030 T908: keys with no target go to the frame holding focus, so that frame decides them.
    const toFocus = sendsKeysToFocus(tool, args, position);
    if (refs.length === 0 && pointed.length === 0 && !toFocus) return NO_CLAIM;
    const frames = new Map<string, RefFrame | undefined>();
    const probed = new Map<number, DecidingSite>();
    const points = new Map<PointEnd, DecidingSite>();
    const decided: DecidingSite[] = [];
    let anyTop = false;
    for (const ref of refs) {
      if (frames.has(ref)) continue;
      let frame: RefFrame | undefined;
      try {
        frame = await claimRefFrame(context, binding, ref);
      } catch {
        frame = undefined;
      }
      frames.set(ref, frame);
      if (frame === undefined || frame.frameId === 0) {
        anyTop = true;
        continue;
      }
      const site = probed.get(frame.frameId) ?? (await frameSiteOf(binding, frame.frameId));
      probed.set(frame.frameId, site);
      decided.push(site);
    }
    for (const [end, point] of pointed) {
      const site = await pointSiteOf(binding, point);
      points.set(end, site);
      // A point in the top document is the page's, exactly as a ref there is.
      if (decidedByTopDocument(site)) anyTop = true;
      else decided.push(site);
    }
    // #51: the site that decides each end of a drag, start then end, for the card that names them;
    // `undefined` when an end is not decided by a known site. Display only.
    const dragEndSites = (): [string, string] | undefined => {
      const ends = (["from", "to"] as const).map((end): string | undefined => {
        const ref = (args[end] as { ref?: unknown } | undefined)?.ref;
        let deciding: DecidingSite | undefined;
        if (typeof ref === "string") {
          const frame = frames.get(ref);
          if (frame === undefined || frame.frameId === 0) return binding.site;
          deciding = probed.get(frame.frameId);
        } else {
          deciding = points.get(end);
        }
        return deciding === undefined || deciding.kind === "unknown" ? undefined : deciding.site;
      });
      return ends[0] === undefined || ends[1] === undefined ? undefined : [ends[0], ends[1]];
    };
    const focus = toFocus ? await focusSiteOf(binding) : undefined;
    if (focus !== undefined) {
      // Focus in the top document is the page's, exactly as a ref there is (FR-465).
      if (decidedByTopDocument(focus)) anyTop = true;
      else decided.push(focus);
    }
    const deciding = combineDecisions(decided, anyTop, binding.site, tool === "drag" ? dragEndSites() : undefined);
    return {
      frames,
      ...(deciding === undefined ? {} : { deciding }),
      ...(probed.size === 0 ? {} : { probed }),
      ...(points.size === 0 ? {} : { points }),
      ...(focus === undefined ? {} : { focus }),
    };
  }

  /**
   * The frame re-check right before the gesture (030 FR-460, R-446, T901), after the top-site check.
   *
   * Each child frame a ref was claimed in is probed again and must answer from the same frame and
   * browser document with the same site; each point is walked again at the point the gesture is
   * delivered at and must find the same site, frame and document. Anything else throws
   * `FrameMovedBeforeDispatch` before the first event. A ref in the top document - every ref of a
   * page of one document - has nothing to probe. Keys sent to focus read focus again and must find
   * it in the same site, frame and document (T908), the top document included.
   */
  function frameRecheck(
    binding: AgentPageBinding,
    claim: PreGateClaim,
    at: Partial<Record<PointEnd, ViewportPoint>>,
  ): (() => Promise<void>) | undefined {
    const probed = claim.probed;
    const points = claim.points;
    const focus = claim.focus;
    if (probed === undefined && points === undefined && focus === undefined) return undefined;
    const moved = () => new FrameMovedBeforeDispatch(frameAnswerSite(claim));
    return async () => {
      for (const [frameId, decided] of probed ?? []) {
        if (!sameDecidingSite(decided, await frameSiteOf(binding, frameId))) throw moved();
      }
      for (const [end, decided] of points ?? []) {
        const point = at[end];
        if (point === undefined) throw moved();
        if (!sameDecidingSite(decided, await pointSiteOf(binding, point))) throw moved();
      }
      if (focus !== undefined && !sameDecidingSite(focus, await focusSiteOf(binding))) throw moved();
    };
  }

  /**
   * The check a delivery runs at its last moment (014 change log 2026-10-11): is the tab still on
   * the site this call's gate decided about - the binding's - with no navigation elsewhere pending.
   */
  function onGatedSite(binding: AgentPageBinding): () => Promise<boolean> {
    return () => stillOnOrigin(binding.tabId, binding.site, readAddress);
  }

  /**
   * The same check, then the delivery marker (014 FR-181, 008/R-136; review S1-F1).
   *
   * The marker says "from here on the page may have been given something", and the ring a recorded
   * frame draws is read from it. Both are true only once the check has let the gesture go: a press
   * the check refused sent nothing, so an interrupt during it answers "nothing was delivered" and
   * no ring is drawn for it.
   */
  function onGatedSiteThenDelivered(
    binding: AgentPageBinding,
    callId: string,
    delivery: Parameters<NonNullable<AgentEffectDeps["onDelivered"]>>[1],
    /** 030 T901: the frame re-check, after the top-site one; it throws when the frame moved. */
    recheckFrame?: () => Promise<void>,
  ): () => Promise<boolean> {
    const check = onGatedSite(binding);
    return async () => {
      if (!(await check())) return false;
      await recheckFrame?.();
      deps.onDelivered?.(callId, delivery);
      return true;
    };
  }

  /** A tab's address for the observation; any failure to read it is "not known", never a throw. */
  async function tabUrlOf(tabId: number): Promise<string | undefined> {
    try {
      return await readTabUrl(tabId);
    } catch {
      return undefined;
    }
  }

  /**
   * Arms one press's window (015/T406, FR-200, FR-202, R-198).
   *
   * Called just before the input leaves, so a tab the press opens cannot be created before anyone
   * is listening, and so the downloads asked for later are exactly the ones started from this
   * moment on. It waits for nothing: the window is the settle wait verification already spends, and
   * `settle` is called when that wait ends, with the reads running beside the re-probe.
   */
  function armPress(tabId: number, sessionId: string): PressWatch {
    const since = now();
    const opened: Array<{ tabId: number; eventUrl: string | undefined }> = [];
    let unsubscribe: (() => void) | undefined = watchTabCreated((tab) => {
      // Only this press's: a tab the pressed tab opened. `openerTabId` is the browser's own link.
      if (tab.openerTabId !== tabId || tab.id === undefined) return;
      opened.push({ tabId: tab.id, eventUrl: tab.pendingUrl || tab.url || undefined });
    });
    const stop = (): void => {
      unsubscribe?.();
      unsubscribe = undefined;
    };
    let facts: Promise<PressFacts> | undefined;
    return {
      stop,
      settle() {
        facts ??= (async (): Promise<PressFacts> => {
          stop();
          const spentMs = Math.max(0, now() - since);
          const seen = opened.slice();
          const [url, newTabs, downloads] = await Promise.all([
            tabUrlOf(tabId),
            Promise.all(
              seen.map(async (tab) => ({
                tabId: tab.tabId,
                // The address now, which a tab opened a moment ago may only have as pending; the
                // event's own as the fallback. Empty rather than cut when neither fits.
                url: boundedUrl((await tabUrlOf(tab.tabId)) ?? tab.eventUrl) ?? boundedUrl(tab.eventUrl) ?? "",
                held: false as const,
              })),
            ),
            (async () => {
              if (!deps.downloads) return [];
              try {
                return await deps.downloads.createdSince(sessionId, since);
              } catch {
                return [];
              }
            })(),
          ]);
          const bounded = boundedUrl(url);
          return {
            ...(bounded === undefined ? {} : { url: bounded }),
            newTabs,
            downloads: downloads.map((record) => ({
              id: record.id,
              filename: record.filename,
              url: record.url,
              state: record.state,
            })),
            downloadsObserved: deps.downloads !== undefined,
            spentMs,
          };
        })();
        return facts;
      },
    };
  }

  /**
   * 004/T128 follow-up (B66): whether a key press's target kept focus, checked more than once
   * rather than sampled after one fixed wait. `Input.dispatchKeyEvent` resolves once Chrome has
   * queued the event, not once the renderer has run the page's own handler and settled focus
   * (measured live, T128/B65) - a constant sleep either over-pays once focus has already settled
   * or still loses the race on a loaded machine. This checks immediately, then again at short
   * intervals, and stops the moment focus is confirmed.
   *
   * Bounded by time, not by attempts (041 FR-585). A confirmed miss settles in the short poll
   * (`FOCUS_POLL_MS` of polling, counted in sleeps as before): the renderer either moved focus by then or
   * it did not, and an unknown answer after a miss does not undo it. A check that has seen no miss and
   * could not run (`undefined`) is asked again until `retryWindowMs` after the first ask - `FOCUS_UNKNOWN_BUDGET_MS`
   * before the keys, `FOCUS_POLL_MS` after a key. Each ask, whenever it starts, is cut off at what is
   * left of `FOCUS_UNKNOWN_BUDGET_MS`: one ask can otherwise wait the content broker's own deadline
   * (10 s), six times over. A reply that comes after its ask was cut off is ignored, and an unknown
   * answer never replaces a confirmed miss seen earlier in the same check (a later hit still wins).
   */
  async function pollFocusRetained(
    context: AgentToolContext,
    binding: AgentPageBinding,
    ref: string,
    /** The frame that claimed `ref` (004/T155); absent asks the top document. */
    frame?: TargetRect["frame"],
    retryWindowMs: number = FOCUS_UNKNOWN_BUDGET_MS,
  ): Promise<{ retained: boolean | undefined; receivedBy?: FocusReceivedBy }> {
    const settleMs = FOCUS_POLL_MS;
    const intervalMs = 10;
    const startedAt = now();
    let last: boolean | undefined;
    for (let waited = 0; ; waited += intervalMs) {
      const spent = now() - startedAt;
      // The retry window ends an unknown check; a confirmed miss is settled by its own poll below. Either way
      // no ask starts once the budget is spent, so a hung ask holds the call no longer than the budget.
      if (spent >= FOCUS_UNKNOWN_BUDGET_MS || (last === undefined && spent >= retryWindowMs)) return { retained: last };
      const left = FOCUS_UNKNOWN_BUDGET_MS - spent;
      const asked = confirmFocus({
        context,
        binding,
        ref,
        ...(frame
          ? { frameId: frame.frameId, documentEpoch: frame.documentEpoch, frameOrigin: frame.canonicalOrigin }
          : {}),
      });
      // A reply that arrives after the cut-off, or a rejection nobody is waiting for, is not news.
      void asked.catch(() => undefined);
      const raced = await withinMs(asked, left);
      const answered = raced === TIMED_OUT ? undefined : raced;
      if (answered === true || typeof answered === "object") {
        return typeof answered === "object"
          ? { retained: true, receivedBy: answered.receivedBy }
          : { retained: true };
      }
      if (answered === false) last = false;
      // A confirmed miss settles on 50 ms of polling (as in 0.26.2), whatever came after it; an unknown answer
      // never replaces it. Only a check that has seen no miss is ended by the retry window.
      if (last === false && waited >= settleMs) return { retained: false };
      const spentNow = now() - startedAt;
      if (spentNow >= FOCUS_UNKNOWN_BUDGET_MS || (last === undefined && spentNow >= retryWindowMs)) {
        return { retained: last };
      }
      await sleep(intervalMs);
    }
  }

  /** What a tab's frame is measured from: the same facts the pictures are taken against (R-282). */
  const frameDeps: PhotographDeps = deps.currentViewport ? { currentViewport: deps.currentViewport } : {};

  /** One picture of a tab, region or whole, through the `screenshot` tool's own lookup. */
  async function photograph(tabId: number, region?: CaptureRegion, beforeCapture?: () => Promise<boolean>) {
    return photographTab(
      {
        tabId,
        ...(region === undefined ? {} : { region }),
        ...(beforeCapture === undefined ? {} : { beforeCapture }),
      },
      {
        ...(deps.capture ? { capture: deps.capture } : {}),
        ...(deps.listTabs ? { listTabs: deps.listTabs } : {}),
        ...(deps.captureDeps ? { captureDeps: deps.captureDeps } : {}),
        // The emulated frame and the way to photograph it (012/T311): the same two facts the
        // `screenshot` tool is given, so the two tools cannot answer different pictures of one tab.
        ...(deps.currentViewport ? { currentViewport: deps.currentViewport } : {}),
        send: (id, method, params) => deps.attachments.send(id, method, params),
        // 012/S2c F2: after an eviction the record says "emulated" while this worker holds no
        // attachment; the emulation's own holder is claimed rather than the picture being refused.
        ensureAttached: (id) => deps.attachments.acquire(id, "viewport"),
        // 031/T940, T945: the capture's own hold, which also lets the active tab be photographed
        // off its surface without being brought forward - the `screenshot` tool's paths exactly.
        hold: (id) => deps.attachments.hold(id),
      },
    );
  }

  /** Turns one tool call into the runtime action, with every target already a ref. */
  async function planEffect(
    tool: AgentToolName,
    args: Record<string, unknown>,
    context: AgentToolContext,
    binding: AgentPageBinding,
  ): Promise<{ ok: true; plan: EffectPlan } | { ok: false; outcome: AgentNativeResponse["outcome"]; reason: string }> {
    const ref = async (
      target: AgentTarget | undefined,
    ): Promise<{ ok: true; ref: string } | { ok: false; outcome: AgentNativeResponse["outcome"]; reason: string }> => {
      const resolved = await resolveRef(context, binding, target);
      if (resolved.ok) return resolved;
      return resolved.reason === "stale"
        ? { ok: false, outcome: "stale", reason: "stale-context" }
        : { ok: false, outcome: "failed", reason: resolved.reason };
    };

    if (tool === "form_input") {
      // The one effect whose target is a `ref` and never a point: setting a control's value is
      // about that control's identity, and a coordinate names whatever is painted there when the
      // effect lands (contracts `agentFormInputShape`).
      return {
        ok: true,
        plan: {
          capability: "browser.form-input",
          args: { targetHandle: String(args.ref), value: args.value },
          repeat: 1,
        },
      };
    }
    if (tool === "scroll" && args.target === undefined) {
      return {
        ok: true,
        plan: {
          capability: "browser.scroll",
          args: {
            mode: "viewport",
            direction: (args.direction as "up" | "down" | undefined) ?? "down",
            magnitude: (args.amount as "small" | "medium" | "large" | undefined) ?? "medium",
          },
          repeat: 1,
        },
      };
    }

    const target = await ref(args.target as AgentTarget | undefined);
    if (!target.ok) return target;
    const handle = target.ref;
    switch (tool) {
      case "click":
        return { ok: true, plan: { capability: "browser.click", args: { targetHandle: handle }, repeat: 1 } };
      case "right_click":
        return { ok: true, plan: { capability: "browser.right-click", args: { targetHandle: handle }, repeat: 1 } };
      case "double_click":
        return { ok: true, plan: { capability: "browser.double-click", args: { targetHandle: handle }, repeat: 1 } };
      case "triple_click":
        return { ok: true, plan: { capability: "browser.triple-click", args: { targetHandle: handle }, repeat: 1 } };
      case "hover":
        return { ok: true, plan: { capability: "browser.hover", args: { targetHandle: handle }, repeat: 1 } };
      case "scroll":
        return {
          ok: true,
          plan: { capability: "browser.scroll", args: { mode: "target", targetHandle: handle }, repeat: 1 },
        };
      // `type` and `key` are not here: both leave through the keyboard now (004/T123), and a
      // plan for them would be a second, page-level route to the very input this slice replaces.
      default:
        return { ok: false, outcome: "failed", reason: "tool-not-implemented" };
    }
  }

  /**
   * The verification 003 wrote, over a delivery it did not have (004/T121).
   *
   * Nothing about the rule moves: the settle window, the re-probe of the bound tab, and the same
   * verdicts. What changes is where the evidence comes from. A page-level executor could say what
   * it had just done inside the document; the debugger's dispatch cannot - it returns when the
   * browser has queued the events, not when the page has finished reacting - so the *only* honest
   * synchronous evidence is what this worker measured itself (the box the page reported for the
   * target, and for a drag whether that box then moved). Everything else about the document is the
   * probe's to say, which is why an `ok` here still names something observed rather than sent.
   */
  /**
   * Waits for whatever is in flight, unless a dialog opens on that tab first (008/FR-111).
   *
   * The poll is on this worker's *own* map, never on the page: the dialog is heard as an event and
   * this only asks how the map stands, which costs nothing and cannot itself be blocked by a modal
   * renderer. `before` is what was open when the work started, so a dialog left over from earlier
   * does not end a wait it has nothing to do with.
   */
  function racingDialog<T>(
    tabId: number,
    before: CurrentDialog | undefined,
    work: Promise<T>,
  ): Promise<{ done: T } | { dialog: CurrentDialog }> {
    const look = deps.currentDialog;
    if (!look) return work.then((done) => ({ done }));
    let stopped = false;
    const watch = (async (): Promise<CurrentDialog | undefined> => {
      while (!stopped) {
        const now = look(tabId);
        if (now && now.id !== before?.id) return now;
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, DIALOG_RACE_POLL_MS);
          (timer as unknown as { unref?: () => void }).unref?.();
        });
      }
      return undefined;
    })();
    return Promise.race([
      work.then((done) => ({ done }) as { done: T }),
      watch.then((dialog) => (dialog ? ({ dialog } as { dialog: CurrentDialog }) : new Promise<never>(() => {}))),
    ]).finally(() => {
      stopped = true;
      // The loser is still in flight against a page nobody can answer for; its settling - or its
      // failure - is not this call's news any more, and must not surface as an unhandled rejection.
      void work.catch(() => undefined);
    });
  }

  async function verifyDelivered(
    callId: string,
    capability: RuntimeAction,
    evidence: Extract<PageExecutionOutcome, { ok: true }>,
    binding: AgentPageBinding,
    context: AgentToolContext,
    /** The click family's own check on its own arithmetic (004/T128, T129); absent for everything else. */
    pointConfirmation?: TargetConfirmResult,
    /**
     * A press's window and whether its target was a link (015/T406); absent for every effect that
     * is not a press. The caller armed it before the input left and stops it when this returns.
     */
    press?: { watch: PressWatch; link: boolean },
    /** What the call itself has to say beside the verdict (039 FR-569); a press's own hint comes first. */
    hint?: string,
    /** The focus check could not run (041): the verdict is `focus-unconfirmed`, whatever `focusRetained` holds. */
    focusUnconfirmed?: boolean,
  ): Promise<AgentNativeResponse> {
    // What was open before this effect, so a dialog found afterwards can be told from one that was
    // already there (008/T226): only a *new* one is this call's own doing.
    const dialogBefore = deps.currentDialog?.(binding.tabId);
    // 015/T406: the press's window ends the moment the settle wait does - synchronously, before the
    // re-probe is sent - and what it saw is read then, beside the probe rather than after it.
    let collecting: Promise<PressFacts> | undefined;
    const verifying = verifyPageEffect({
      executed: evidence,
      effect: { documentChanged: false },
      capability,
      tabId: binding.tabId,
      documentEpoch: binding.documentEpoch,
      canonicalOrigin: binding.canonicalOrigin,
      taskId: context.taskId,
      operationId: `verify-${callId}`,
      runtimeEpochId: context.runtimeEpochId,
      nonce: context.nonce,
      settleMs,
      probe,
      tab: binding.tabId,
      ...(pointConfirmation === undefined ? {} : { pointConfirmation: pointConfirmation.outcome }),
      ...(focusUnconfirmed === true ? { focusUnconfirmed } : {}),
      ...(press === undefined
        ? {}
        : {
            onSettled: () => {
              collecting = press.watch.settle();
            },
          }),
    });
    /**
     * The dialog this effect raised, raced against the verification (008/FR-111, US3 scenario 1).
     *
     * Raced rather than awaited, because a page with a dialog open answers *nothing*: the verify
     * asks the content runtime for the document's state, the renderer is stopped behind the box,
     * and the call sat there until the host's own thirty-second bound - measured on the gate, which
     * is exactly the silence this feature exists to end. So the moment a dialog appears on that tab
     * the wait is over and the answer says what is actually known: the input was delivered, nothing
     * was verified, and here is the dialog that is why. The losing verification is left in flight -
     * it settles when the dialog is answered, and by then its verdict is about a page the agent has
     * already been told about.
     */
    const raced = await racingDialog(binding.tabId, dialogBefore, verifying);
    if ("dialog" in raced) {
      const unverified = observationOf(evidence, "target-unconfirmed");
      return unverified === undefined
        ? answer(callId, "failed", "unreadable-evidence")
        : { callId, outcome: "ok", result: { observed: unverified, dialog: raced.dialog } };
    }
    const verdict = raced.done;
    const current = deps.currentDialog?.(binding.tabId);
    /** A dialog that arrived just as the verification finished still belongs to this call. */
    const raised = current && current.id !== dialogBefore?.id ? current : undefined;
    if (verdict !== "verified") deps.bindings.invalidate(binding.tabId);
    const observed = observationOf(evidence, verdict);
    if (!observed) return answer(callId, "failed", "unreadable-evidence");
    // A `target-missed` verdict says what was actually under the point, when the page could say -
    // the same bounded role and name `find` already discloses under this grant (004/T129).
    const described =
      pointConfirmation?.outcome === "missed"
        ? {
            ...(pointConfirmation.role ? { role: pointConfirmation.role } : {}),
            ...(pointConfirmation.label ? { label: pointConfirmation.label } : {}),
          }
        : {};
    // 015/T406: what the press caused, now that the verdict says whether the document moved.
    // A verification that ended without its settle wait still closes the window here.
    const outcomes = press
      ? pressOutcome(await (collecting ?? press.watch.settle()), observed.documentChanged, press.link, settleMs)
      : undefined;
    return {
      callId,
      outcome: "ok",
      result: {
        observed: { ...observed, ...described, ...outcomes?.fields },
        ...(raised === undefined ? {} : { dialog: raised }),
      },
      ...((outcomes?.hint ?? hint) === undefined ? {} : { hint: outcomes?.hint ?? hint }),
    };
  }

  /**
   * One pointer gesture, delivered browser-level (004/T121, US5, G6, FR-064).
   *
   * The order inside is the order the page experiences: the pointer moves to the element's centre
   * and only then presses, so the hover state the page keeps for itself is true when the press
   * lands. A hover is that move and nothing after it.
   *
   * Two refusals come before any of it. A tab the debugger could not be attached to answers
   * `input-unavailable` with Chrome's reason and delivers nothing at all - there is no page-level
   * second route, because those are the events this replaces (R-113). And an element the document
   * can no longer place has no centre to aim at; clicking where it used to be would hit whatever is
   * painted there now, so the effect says it could not be located instead.
   */
  /**
   * Where a named target is, or the answer to give instead - shared by every browser-level effect.
   *
   * An element the document can no longer place has no point to aim at, and acting where it used
   * to be would touch whatever is painted there now, so the effect says it could not be located.
   */
  /**
   * A target's ref, without locating it yet (004/T128, B70). Split out of `locator` below so a
   * multi-point effect can name every point it needs *before* locating any of them - naming a point
   * target resolves it against the page as the page is right now (`content.resolve-point`), and a
   * locate that scrolls moves the page out from under a point not yet named.
   */
  function targetResolver(
    context: AgentToolContext,
    binding: AgentPageBinding,
    callId: string,
  ): (
    target: AgentTarget | undefined,
  ) => Promise<{ ok: true; ref: string } | { ok: false; response: AgentNativeResponse }> {
    return async (target) => {
      const resolved = await resolveRef(context, binding, target);
      if (resolved.ok) return { ok: true, ref: resolved.ref };
      return {
        ok: false,
        response:
          resolved.reason === "stale"
            ? answer(callId, "stale", "stale-context")
            : answer(callId, "failed", resolved.reason),
      };
    };
  }

  function locator(
    locate: TargetLocator,
    context: AgentToolContext,
    binding: AgentPageBinding,
    callId: string,
    claim: PreGateClaim,
  ): (
    target: AgentTarget | undefined,
  ) => Promise<
    | {
        ok: true;
        ref: string;
        rect: TargetRect;
        /** Where the pointer goes: the named point for a point target (038 FR-563), else the box centre. */
        at: ViewportPoint;
        /** The point the agent named, when the target was one (038 FR-564). */
        named?: ViewportPoint;
      }
    | { ok: false; response: AgentNativeResponse }
  > {
    const resolve = targetResolver(context, binding, callId);
    return async (target) => {
      const named = namedPointOf(target);
      const resolved = await resolve(target);
      if (!resolved.ok) return resolved;
      // Every caller of this wrapper names and locates one point at a time, so a ref's locate is
      // the scrolling kind (004/T128, B70) - a drag's two endpoints go through `targetResolver` and
      // its own scroll-once rule directly, below, rather than here. A point target's never is (038
      // FR-563, R-545): the agent read it off the page as it is now, and a scroll moves the page out
      // from under it. Its element is still located - it decides the frame (030 R-443), the link
      // flag (015/T406) and the box the pill steps aside from (035 R-526).
      const rect = await locate({ context, binding, ref: resolved.ref, scroll: named === undefined });
      // 004/T161: named ahead of the generic "not located" below - a page this extension may not
      // act on at all is not a ref that reading the page again could ever find.
      if (rect !== undefined && "notActionable" in rect) {
        return { ok: false, response: answer(callId, "not-actionable", "unsupported-page") };
      }
      if (rect === undefined) return { ok: false, response: targetNotLocatedAnswer(callId) };
      // 004/T136: the ref resolved a moment ago (`targetResolver` above), but the element it names
      // has left the document since - a fact only this locate, which actually asks every frame, can
      // observe. That is a dead reference, not a page this locate simply could not search.
      if ("stale" in rect) return { ok: false, response: staleReferenceAnswer(callId) };
      // 030 R-443: the gate decided for the frame the pre-gate claim found; a delivery claim that
      // lands anywhere else is not what the owner was asked about, so nothing is sent.
      if (!landedWhereDecided(claim, resolved.ref, rect)) return { ok: false, response: frameMovedAnswer(callId, claim) };
      return { ok: true, ref: resolved.ref, rect, at: named ?? centreOf(rect), ...(named === undefined ? {} : { named }) };
    };
  }

  async function deliverPointer(
    tool: AgentToolName,
    args: Record<string, unknown>,
    context: AgentToolContext,
    binding: AgentPageBinding,
    callId: string,
    claim: PreGateClaim,
    holds: CallHolds,
  ): Promise<AgentNativeResponse> {
    const acquired = await holdInput(binding.tabId, holds);
    if (!acquired.ok) return inputUnavailable(callId, acquired.unavailableReason);

    // This delivery's locator, and with it this delivery's frame geometry: it goes out of scope
    // when the gesture is answered, which is the whole lifetime an offset is trustworthy for.
    const locate = locators.forDelivery();
    const at = locator(locate, context, binding, callId, claim);

    if (tool === "drag") {
      // Both endpoints are named before either is located (004/T128, B70): naming a point target
      // resolves it against the page as it is *right now* (`content.resolve-point`), and the first
      // endpoint's locate below is the scrolling kind - resolving the second endpoint after that
      // scroll would ask `content.resolve-point` at a coordinate the scroll had already moved the
      // page out from under.
      const resolve = targetResolver(context, binding, callId);
      const from = await resolve(args.from as AgentTarget);
      if (!from.ok) return from.response;
      const to = await resolve(args.to as AgentTarget);
      if (!to.ok) return to.response;
      // An endpoint the agent named as a point is delivered at that point (038 FR-563, R-545).
      const fromNamed = namedPointOf(args.from as AgentTarget);
      const toNamed = namedPointOf(args.to as AgentTarget);
      // A drag scrolls, if at all, once: the first endpoint's locate scrolls it into view, and the
      // second is measured in whatever scroll state that established, or the two coordinates
      // `pointer.drag` is about to use would describe two different scroll positions. A drag that
      // names a point at either end does not scroll at all (038 R-545): a scroll for the other end
      // would move the page out from under the point, which was named against the page as it is.
      const fromLocated = await locate({
        context,
        binding,
        ref: from.ref,
        scroll: fromNamed === undefined && toNamed === undefined,
      });
      // 004/T161: named ahead of "not located" for the same reason `locator` above does.
      if (fromLocated !== undefined && "notActionable" in fromLocated) {
        return answer(callId, "not-actionable", "unsupported-page");
      }
      if (fromLocated === undefined) return targetNotLocatedAnswer(callId);
      if ("stale" in fromLocated) return staleReferenceAnswer(callId);
      const toLocated = await locate({ context, binding, ref: to.ref, scroll: false });
      if (toLocated !== undefined && "notActionable" in toLocated) {
        return answer(callId, "not-actionable", "unsupported-page");
      }
      if (toLocated === undefined) return targetNotLocatedAnswer(callId);
      if ("stale" in toLocated) return staleReferenceAnswer(callId);
      // 030 R-443: both ends have to be where the gate decided they were.
      if (!landedWhereDecided(claim, from.ref, fromLocated) || !landedWhereDecided(claim, to.ref, toLocated)) {
        return frameMovedAnswer(callId, claim);
      }
      const fromRect = fromLocated;
      const toRect = toLocated;
      // 004/T151: `createTargetLocator` composes a same-site frame's offset into the page's own
      // coordinates, but a genuine out-of-process (OOPIF) frame gets none - there is nothing above
      // it in this tab's own process to compose with (`TargetRect.frame.sessionId`'s own doc) - so
      // its rect is frame-local, in a coordinate space only its own CDP session can interpret. A
      // gesture delivered through one session can only carry coordinates from one such space; only
      // `from`'s session is ever used below, so endpoints on either side of that boundary would
      // dispatch `to`'s coordinate as if it were `from`'s document's own, landing wherever that
      // document happens to have something, in a completely different document than the one the
      // agent named. Refused before anything is delivered, never guessed at.
      if (fromRect.frame?.sessionId !== toRect.frame?.sessionId) {
        return answer(callId, "failed", "cross-frame-drag");
      }
      // Each end at its named point, or a ref's at its box centre (038 FR-563).
      const fromAt = fromNamed ?? centreOf(fromRect);
      const toAt = toNamed ?? centreOf(toRect);
      // A drag that would not move is no drag (039 FR-570, R-548): decided on the two points that
      // would be delivered, not on the elements they resolve to - two points on one canvas are a
      // real gesture. Nothing has been sent to the page yet.
      if (pointsAreTheSame(fromAt, toAt)) return answer(callId, "failed", "same-endpoints");
      // 040 FR-572, D-040-1: two ends that resolve to one element have no second box to compare, so
      // that element is not expected to move; the press point is asked about instead, as a click's is
      // (004/T128) and before the gesture leaves, for the reason a click's is (T168). A drag between
      // two elements asks nothing and keeps the moved-box rule below.
      const withinOne = from.ref === to.ref;
      const pressConfirmation = withinOne
        ? await confirmPoint({
            context,
            binding,
            ref: from.ref,
            point: confirmationPointOf(fromRect, fromAt, fromNamed),
            ...(fromRect.frame
              ? {
                  frameId: fromRect.frame.frameId,
                  documentEpoch: fromRect.frame.documentEpoch,
                  frameOrigin: fromRect.frame.canonicalOrigin,
                }
              : {}),
          })
        : undefined;
      // Both ends, for the path a recorded frame draws (008/FR-105), once the check let it go.
      await pointer.drag(binding.tabId, fromAt, toAt, {
        // 035 R-526: the start target's box goes with the press move; the end names no box.
        box: fromRect,
        ...(fromRect.frame?.sessionId === undefined ? {} : { sessionId: fromRect.frame.sessionId }),
        beforeDispatch: onGatedSiteThenDelivered(
          binding,
          callId,
          { from: fromAt, to: toAt },
          // 030 R-446: the walk again at the points the gesture leaves at (038 FR-564).
          frameRecheck(binding, claim, { from: fromAt, to: toAt }),
        ),
      });
      // Whether it moved is measured, not assumed: the dragged element's box is asked for again
      // and compared with the one the gesture started from. This locate verifies; it must not
      // scroll (004/T128, B70) - a scroll here would re-centre the element to exactly where the
      // delivering locate above already centred it, normalising away the very difference this
      // check exists to see.
      const after = await locate({ context, binding, ref: from.ref, scroll: false });
      const afterRect = after !== undefined && !("stale" in after) && !("notActionable" in after) ? after : undefined;
      const moved = afterRect !== undefined && (afterRect.x !== fromRect.x || afterRect.y !== fromRect.y);
      return verifyDelivered(
        callId,
        "browser.drag",
        { ok: true, effect: "dragged", moved, documentChanged: false },
        binding,
        context,
        pressConfirmation,
      );
    }

    const target = await at(args.target as AgentTarget | undefined);
    if (!target.ok) return target.response;
    // 038 FR-563: the named point for a point target, the located box's centre for a ref.
    const point = target.at;
    // The one place the point a click or a hover was aimed at exists (008/FR-105, R-136); it is
    // told once the gesture's last check has let it go.
    const deliveredAt = onGatedSiteThenDelivered(binding, callId, { point }, frameRecheck(binding, claim, { target: point }));
    // The one thing this worker can see for itself about a hover: the page gave the element a box
    // with area, so there was something at that point to hover.
    const targetVisible = target.rect.width > 0 && target.rect.height > 0;

    if (tool === "hover") {
      await pointer.hover(binding.tabId, point, {
        box: target.rect,
        ...(target.rect.frame?.sessionId === undefined ? {} : { sessionId: target.rect.frame.sessionId }),
        beforeDispatch: deliveredAt,
      });
      // 004/T150: hover's entire purpose is to change what is under the pointer, so this worker's
      // own rect arithmetic (`targetVisible` above, kept as it was before the hover) is not evidence
      // that the hover landed - an overlay that steals the pointer leaves that rect untouched. The
      // confirmation asks the same question the click family already does (004/T128, T129): does the
      // delivered point actually resolve to the target now, in the frame that claimed it.
      const pointConfirmation = await confirmPoint({
        context,
        binding,
        ref: target.ref,
        point: confirmationPointOf(target.rect, point, target.named),
        ...(target.rect.frame
          ? {
              frameId: target.rect.frame.frameId,
              documentEpoch: target.rect.frame.documentEpoch,
              frameOrigin: target.rect.frame.canonicalOrigin,
            }
          : {}),
      });
      return verifyDelivered(
        callId,
        "browser.hover",
        { ok: true, effect: "hovered", targetVisible, documentChanged: false },
        binding,
        context,
        pointConfirmation,
      );
    }

    const gesture = POINTER_CLICKS[tool as keyof typeof POINTER_CLICKS];
    // 004/T128: for a ref the point is this worker's own arithmetic on the rect `at` reported - never
    // page semantics - and it is checked rather than assumed, because the rect it came from is exactly
    // the thing that has been wrong before with nothing to catch it. A point target is delivered at
    // the point the agent named and asked about there (038 FR-563, FR-564): the question is still
    // whether that point resolves to the element found at it. The confirmation itself has to
    // ask the frame that claimed the target, in that frame's own coordinates (gap 2): frame 0 asked
    // about a page-level point refuses a framed click whether or not the delivered point was right,
    // which is unmeasurable rather than honest.
    //
    // Checked *before* the click leaves, not after (004/T168). The question is whether the point
    // resolves to the target; a click's own effect changes what is under that point - a play
    // button whose click draws the player's controls over it, a toggle that expands into the box it
    // hid - so a hit-test made afterwards answers with whatever the effect put there and reported
    // `target-missed` on clicks that landed exactly where they were aimed. Measured on YouTube's
    // embed: the delivered point was the button's centre to the pixel, the video played, and the
    // post-click hit-test found the control that had replaced the button. `hover` keeps its check
    // after delivery (T150): its whole purpose is to change what is under the pointer.
    const pointConfirmation = await confirmPoint({
      context,
      binding,
      ref: target.ref,
      point: confirmationPointOf(target.rect, point, target.named),
      ...(target.rect.frame
        ? {
            frameId: target.rect.frame.frameId,
            documentEpoch: target.rect.frame.documentEpoch,
            frameOrigin: target.rect.frame.canonicalOrigin,
          }
        : {}),
    });
    const evidence = {
      ok: true,
      effect: gesture.effect,
      clicks: gesture.clickCount,
      documentChanged: false,
    } as Extract<PageExecutionOutcome, { ok: true }>;
    /**
     * The dispatch itself is raced, not only the verification (008/FR-111, measured on the gate).
     *
     * `Input.dispatchMouseEvent` waits for the renderer to have handled the event, and a handler
     * that calls `alert` *is* the renderer stopping - so the command that delivered the click never
     * returns while the box is up. A confirm opened a moment later (the ordinary case) returns
     * normally and is caught by the verification's own race below; this is the other case, where
     * the dialog and the click are the same turn.
     */
    const before = deps.currentDialog?.(binding.tabId);
    // 015/T406: armed just before the press leaves, so nothing it opens is created unheard; stopped
    // however this call answers.
    const watch = armPress(binding.tabId, context.sessionId);
    try {
      const delivery = await racingDialog(
        binding.tabId,
        before,
        pointer.click(binding.tabId, point, {
          button: gesture.button,
          clickCount: gesture.clickCount,
          box: target.rect,
          ...(target.rect.frame?.sessionId === undefined ? {} : { sessionId: target.rect.frame.sessionId }),
          beforeDispatch: deliveredAt,
        }),
      );
      if ("dialog" in delivery) {
        const unverified = observationOf(evidence, "target-unconfirmed");
        return unverified === undefined
          ? answer(callId, "failed", "unreadable-evidence")
          : { callId, outcome: "ok", result: { observed: unverified, dialog: delivery.dialog } };
      }
      return await verifyDelivered(callId, gesture.capability, evidence, binding, context, pointConfirmation, {
        watch,
        link: target.rect.link === true,
      });
    } finally {
      watch.stop();
    }
  }

  /**
   * Typing and a key press, delivered browser-level (004/T123, US5, G7, FR-064).
   *
   * A key event goes wherever the page's focus is, so a named target is *clicked* first - the way a
   * person reaches the field they are about to type in, and the only route the debugger gives us to
   * put the caret somewhere. Without a target the keys go to whatever already has focus, which is
   * what an absent target has meant since 003.
   *
   * What comes back is what this worker measured itself, on B36's rule: the characters it
   * delivered, and the key it pressed. Whether the page's suggestion list opened is the probe's to
   * say - a protocol dispatch returns when the events are queued, not when the page has reacted.
   */
  async function deliverKeyboard(
    tool: AgentToolName,
    args: Record<string, unknown>,
    context: AgentToolContext,
    binding: AgentPageBinding,
    callId: string,
    claim: PreGateClaim,
    holds: CallHolds,
  ): Promise<AgentNativeResponse> {
    const acquired = await holdInput(binding.tabId, holds);
    if (!acquired.ok) return inputUnavailable(callId, acquired.unavailableReason);

    const named = args.target as AgentTarget | undefined;
    // The ref a named target resolved to, kept for the key branch below (004/T128, B65): it is what
    // "the target kept focus" is checked against once the keys have been delivered.
    let clickedRef: string | undefined;
    // The frame that claimed the clicked target (004/T155): the focus check below has to ask that
    // frame's own document, in its own identity - never the tab's, the same distinction the click
    // confirmation already draws for `frameId`, `documentEpoch` and `frameOrigin`.
    let clickedFrame: TargetRect["frame"];
    // The frame's own CDP session, when the click above landed on a genuinely out-of-process frame
    // (004/T129): the keys that follow have to reach the same document the click just focused, not
    // the tab's own top-level session, or they land wherever that session's page has focus instead.
    let sessionId: string | undefined;
    /**
     * A dispatch raced against the worker's dialog map, as the click path's is (016/FR-242, R-208).
     *
     * A key handler - or the focusing click's own handler - that calls `alert` holds the dispatch for
     * as long as the box is up, exactly as a click's does; without the race the call waited out the
     * input deadline and answered page-not-responding for a page that had simply asked the owner
     * something. `evidence` is what this call can say it delivered up to that point, unconfirmed.
     */
    const racedDelivery = async (
      evidence: Extract<PageExecutionOutcome, { ok: true }>,
      work: () => Promise<unknown>,
    ): Promise<AgentNativeResponse | undefined> => {
      const before = deps.currentDialog?.(binding.tabId);
      const delivery = await racingDialog(binding.tabId, before, work());
      if (!("dialog" in delivery)) return undefined;
      const unverified = observationOf(evidence, "target-unconfirmed");
      return unverified === undefined
        ? answer(callId, "failed", "unreadable-evidence")
        : { callId, outcome: "ok", result: { observed: unverified, dialog: delivery.dialog } };
    };
    // What the call had delivered when a dialog took the focusing click: nothing of its own keys.
    const beforeKeys = (): Extract<PageExecutionOutcome, { ok: true }> =>
      (tool === "type"
        ? { ok: true, effect: "text-entered", charactersChanged: 0, documentChanged: false }
        : { ok: true, effect: "key-pressed", key: String(args.key ?? ""), documentChanged: false }) as Extract<
        PageExecutionOutcome,
        { ok: true }
      >;
    if (named !== undefined) {
      const target = await locator(locators.forDelivery(), context, binding, callId, claim)(named);
      if (!target.ok) return target.response;
      clickedRef = target.ref;
      clickedFrame = target.rect.frame;
      sessionId = clickedFrame?.sessionId;
      /**
       * The marker, before the first thing this call puts into the page (014 FR-181).
       *
       * The pointer family writes it with the point it measured, for the ring a recorded frame
       * draws; here there is no point worth drawing - the click is how a caret is placed, not the
       * action the owner asked for - so the record carries nothing and says only what it is for:
       * from the moment the check lets the click go, an interrupt cannot honestly say the page was
       * given nothing (review S1-F1: not before - a click the check refused gave it nothing).
       */
      const focusing = await racedDelivery(beforeKeys(), () =>
        // 038 FR-563: a point target's placing click lands on the named point; a ref's at its centre.
        pointer.click(binding.tabId, target.at, {
          button: "left",
          clickCount: 1,
          // 035 R-526: the focusing click aims at the target, so the page can step the pill aside.
          box: target.rect,
          ...(sessionId === undefined ? {} : { sessionId }),
          beforeDispatch: onGatedSiteThenDelivered(
            binding,
            callId,
            {},
            frameRecheck(binding, claim, { target: target.at }),
          ),
        }),
      );
      if (focusing !== undefined) return focusing;
    }

    /**
     * The last word before the first key (014 change log 2026-10-12).
     *
     * A named target was reached by a click whose own check already asked whether the tab is still
     * on the decided site, and the keys follow it as one gesture (as a drag's release follows its
     * press); the marker is written again here, which is the same fact. Keys sent to whatever has
     * focus have no gesture before them, so they ask the same question themselves: a tab that left
     * the site while the call waited - on a consent card, say - is given nothing, and no marker.
     * They also read focus again (030 T908): focus that moved to another frame since the gate is a
     * frame that moved, and no key is sent.
     */
    const keysMayLeave: () => Promise<boolean> =
      named === undefined
        ? onGatedSiteThenDelivered(binding, callId, {}, frameRecheck(binding, claim, {}))
        : async () => {
            deps.onDelivered?.(callId, {});
            return true;
          };

    if (tool === "type") {
      const text = String(args.text ?? "");
      // 004/T159 (second review): T146 asked whether the clicked target kept focus, but only after
      // `keyboard.type` had already run - the wrong-field scenario was reported honestly, but
      // `replace` mode's own select-all-and-delete, and the text itself, had already gone into the
      // wrong field by then. Moved to right here, between the click and the typing, so a caret that
      // never landed on the named target refuses *before* a single character is sent. An absent
      // target names nothing to check focus against, so it verifies exactly as before (undefined
      // stays undefined).
      //
      // Checked once, and deliberately not re-checked after typing finishes (decision, T159 second
      // half): a control that moves focus **by design** while it types - an OTP box auto-advancing
      // between digits, a combobox handing focus to its own listbox - would otherwise be reported as
      // `focus-lost` for behaviour that is not a failure at all, and this worker has no way to tell
      // that case apart from a genuine wrong-field click after the fact. The only fact it can stand
      // behind honestly is whether the caret was in the named target *before* typing started, which
      // is also the only moment a wrong-field click can still be refused rather than merely confessed.
      const focus =
        clickedRef === undefined
          ? undefined
          : await pollFocusRetained(context, binding, clickedRef, clickedFrame);
      const focusRetained = focus?.retained;
      if (focusRetained === false) {
        return verifyDelivered(
          callId,
          "browser.enter-text",
          {
            ok: true,
            effect: "text-entered",
            charactersChanged: 0,
            documentChanged: false,
            focusRetained,
          } as Extract<PageExecutionOutcome, { ok: true }>,
          binding,
          context,
        );
      }
      // 041 FR-582: a check that could not run is not a pass. The frame the click went to may be gone,
      // and focus may sit in another field; no character is sent until the agent has read the page again.
      if (focus !== undefined && focusRetained === undefined) {
        return verifyDelivered(
          callId,
          "browser.enter-text",
          {
            ok: true,
            effect: "text-entered",
            charactersChanged: 0,
            documentChanged: false,
          } as Extract<PageExecutionOutcome, { ok: true }>,
          binding,
          context,
          undefined,
          undefined,
          focusUnconfirmedHint("type", false),
          true,
        );
      }
      // The keys themselves, with or without a target above (014 FR-181).
      const typed = {
        ok: true,
        effect: "text-entered",
        // The characters this worker delivered, counted the way it delivered them - by code
        // point, so an emoji is the one character it was typed as.
        charactersChanged: [...text].length,
        documentChanged: false,
        ...(focusRetained === undefined ? {} : { focusRetained }),
      } as Extract<PageExecutionOutcome, { ok: true }>;
      if (!(await keysMayLeave())) return siteMovedAnswer(callId);
      const dialogAnswer = await racedDelivery(typed, () =>
        keyboard.type(binding.tabId, text, {
          replace: args.mode !== "insert",
          ...(sessionId === undefined ? {} : { sessionId }),
        }),
      );
      if (dialogAnswer !== undefined) return dialogAnswer;
      return verifyDelivered(
        callId,
        "browser.enter-text",
        typed,
        binding,
        context,
        undefined,
        undefined,
        focus?.receivedBy === undefined ? undefined : receivedByHint("type", focus.receivedBy),
      );
    }

    const key = String(args.key ?? "");
    // 041 FR-583: the check `type` runs before its first character, `key` runs before its key. A key
    // is not undone by the answer that follows it (an Enter submits, a Delete deletes), so a target that
    // did not hold focus, or whose focus could not be read, is given no key at all.
    const before =
      clickedRef === undefined ? undefined : await pollFocusRetained(context, binding, clickedRef, clickedFrame);
    if (before !== undefined && before.retained !== true) {
      return verifyDelivered(
        callId,
        "browser.key-press",
        {
          ok: true,
          effect: "key-pressed",
          key,
          documentChanged: false,
          ...(before.retained === false ? { focusRetained: false } : {}),
        } as Extract<PageExecutionOutcome, { ok: true }>,
        binding,
        context,
        undefined,
        undefined,
        before.retained === undefined ? focusUnconfirmedHint("key", false) : KEY_NOT_SENT_FOCUS_LOST_HINT,
        before.retained === undefined,
      );
    }
    if (!(await keysMayLeave())) return siteMovedAnswer(callId);
    const pressedDialog = await racedDelivery(beforeKeys(), () =>
      keyboard.press(binding.tabId, key, {
        ...(Array.isArray(args.modifiers) ? { modifiers: args.modifiers as string[] } : {}),
        repeat: Number(args.repeat ?? 1),
        ...(sessionId === undefined ? {} : { sessionId }),
      }),
    );
    if (pressedDialog !== undefined) return pressedDialog;
    // 004/T128, B65: a named target's own document says whether it still has focus, asked the same
    // way the click family confirms its point - fresh, after delivery, never assumed. An absent
    // target names nothing to check focus against, so it verifies exactly as before (undefined
    // stays undefined, the pre-existing behaviour this fix does not touch). `pollFocusRetained`
    // is the bounded poll, not a fixed wait (T128 follow-up, B66). An answer that could not be had is
    // `focus-unconfirmed`, never `focus-lost` (041 FR-584): the key was sent and nothing observed where it went.
    const focus =
      clickedRef === undefined
        ? undefined
        : await pollFocusRetained(context, binding, clickedRef, clickedFrame, FOCUS_POLL_MS);
    const focusRetained = focus?.retained;
    const focusUnconfirmed = focus !== undefined && focusRetained === undefined;
    return verifyDelivered(
      callId,
      "browser.key-press",
      {
        ok: true,
        effect: "key-pressed",
        key,
        documentChanged: false,
        ...(focusRetained === undefined ? {} : { focusRetained }),
      } as Extract<PageExecutionOutcome, { ok: true }>,
      binding,
      context,
      undefined,
      undefined,
      focusUnconfirmed
        ? focusUnconfirmedHint("key", true)
        : before?.receivedBy === undefined
          ? undefined
          : receivedByHint("key", before.receivedBy),
      focusUnconfirmed,
    );
  }

  /**
   * What acting by position establishes *before* the owner is asked (004/T139, US7, FR-070).
   *
   * Every other effect names an element and the worker works out where it is; this one names where,
   * and there may be nothing there at all - so the two facts a coordinate needs are settled first:
   * the attachment the input will leave by, and the tab's own viewport. A point past the edge is
   * refused here, before the gate, for two reasons that point the same way: the owner should not be
   * asked about a click that was never going to be delivered, and the refusal names the viewport,
   * which is what lets the agent aim the next attempt instead of guessing.
   *
   * `screenshot` and `wait` do neither. They land nowhere - the contract forbids them a point - so
   * attaching a debugger for them would put Chrome's "being debugged" bar in front of the owner for
   * a call that touches nothing.
   */
  async function preflightPosition(
    /** Already in the frame's pixels (`toViewportArgs`); the viewport is measured in those. */
    args: Record<string, unknown>,
    binding: AgentPageBinding,
    callId: string,
    /** The latest picture's space: a refusal names *its* size, the one the agent aims in (R-280). */
    space: ScreenshotSpace | undefined,
    /** The call's holds (031/T945): this one lasts through the gate to the delivery. */
    holds: CallHolds,
  ): Promise<
    | { ok: true; point?: PositionPoint; viewport?: Viewport }
    | { ok: false; response: AgentNativeResponse }
  > {
    const action = String(args.action);
    if (action === "screenshot" || action === "wait") return { ok: true };

    const acquired = await holdInput(binding.tabId, holds);
    if (!acquired.ok) return { ok: false, response: inputUnavailable(callId, acquired.unavailableReason) };

    const viewport = await measureViewport(binding.tabId, (tabId, method, params) =>
      deps.attachments.send(tabId, method, params),
    );
    // A tab that will not say how big it is cannot be aimed at. Nothing is delivered on a guess:
    // the same reasoning as an element the document can no longer place.
    if (!viewport) return { ok: false, response: answer(callId, "failed", "viewport-unknown") };

    const point = positionOf(args);
    if (point && !insideViewport(point, viewport)) {
      return { ok: false, response: outsideViewport(callId, space ? space.image : viewport) };
    }
    return { ok: true, ...(point === undefined ? {} : { point }), viewport };
  }

  /**
   * The picture the owner decides by (004/T139, FR-069).
   *
   * Taken only when the gate actually asks - a site the owner set to allow never pays for it, and
   * the capture is not free: it brings the agent's tab to the front and puts the owner's back.
   * Reading a tab is ungated by design, so taking it before the answer is not a decision made
   * without consent; delivering anything would be, and nothing is.
   *
   * When the worker could not crop, the crop is left off rather than sent as a whole-viewport
   * picture labelled with a rectangle it is not: the owner then decides on the summary, as they do
   * for every other effect.
   */
  async function promptCrop(
    binding: AgentPageBinding,
    point: PositionPoint,
    viewport: Viewport,
  ): Promise<Pick<Parameters<AgentPromptController["ask"]>[0], "targetCrop">> {
    const region = cropAround(point, viewport);
    const photo = await photograph(binding.tabId, region);
    if (!photo.ok || !photo.image.cropped) return {};
    return { targetCrop: { mimeType: "image/png", data: photo.image.data, ...region } };
  }

  /**
   * One `computer` call, once the owner's decision is in (004/T139, US7, R-120).
   *
   * The two actions that touch nothing are answered here; everything else leaves through
   * `deliverPosition`, which is four calls into the same pointer and keyboard every other effect
   * uses. There is no second dispatcher, and that is the whole design of the tool: a coordinate is
   * a different *address*, never a different way of reaching the page.
   */
  async function runPosition(
    args: Record<string, unknown>,
    point: PositionPoint | undefined,
    context: AgentToolContext,
    binding: AgentPageBinding,
    callId: string,
    /** What was decided about the frame under the point (030 T898); re-checked before the gesture. */
    claim: PreGateClaim,
  ): Promise<AgentNativeResponse> {
    const action = String(args.action);

    if (action === "screenshot") {
      // This picture is handed to the agent, so the page's marks are hidden for it (033 FR-509,
      // R-499). The consent card's crop (`promptCrop`) is the owner's and keeps them.
      const photo = await withMarksHidden(
        binding.tabId,
        () => photograph(binding.tabId, undefined, onGatedSite(binding)),
        deps.marks,
      );
      if (!photo.ok) {
        if (photo.reason === "site-moved") return siteMovedAnswer(callId);
        // The attachment's refusal in the attachment's own words (012/S2c F2), exactly as every
        // other action in this file answers one.
        if (photo.reason === "input-unavailable") return inputUnavailable(callId, photo.unavailableReason);
        // 031 R-463: the `screenshot` tool's own answer for a minimized window it could not photograph.
        if (photo.reason === "window-minimized") return windowMinimizedAnswer(callId);
        // #93: a picture that ran out its bound, in the `screenshot` tool's words.
        if (photo.reason === "page-not-responding") {
          return answer(callId, AGENT_015_REASON_OUTCOMES["page-not-responding"], "page-not-responding");
        }
        return answer(callId, photo.reason === "tab-gone" ? "stale" : "not-readable", photo.reason);
      }
      // Still over the frame budget at the lowest JPEG quality (R-281): the `screenshot` tool's own
      // refusal, and the space is left as it was - this picture never reaches the agent.
      const tooLarge = screenshotTooLarge(photo.image);
      if (tooLarge !== undefined) {
        deps.reportDiagnostic?.("agent.screenshot.too-large");
        return answer(callId, "failed", tooLarge);
      }
      // The picture the agent will aim by from now on (R-280): its size and frame are the space
      // its next points are mapped through. One whose frame was unknown leaves nothing to map by.
      await deps.screenshotSpaces
        ?.remember(binding.tabId, spaceOfPicture(photo.image, photo.frame))
        .catch(() => undefined);
      // The `screenshot` tool's own shape, so an agent that took one either way reads one answer.
      // `cropped` is false because this action never asks for a region: the field says whether a
      // requested rectangle was applied, and there was none to apply - which is also why `coverage`
      // is always the viewport here. The rest are 012's fields, carried when they are known: the
      // frame says which pixels the coordinates this tool takes are in, and that is the one thing
      // an agent aiming a click at a picture has to be told.
      return {
        callId,
        outcome: "ok",
        result: {
          mimeType: photo.image.mimeType,
          data: photo.image.data,
          cropped: false,
          ...(photo.image.width === undefined || photo.image.height === undefined
            ? {}
            : { width: photo.image.width, height: photo.image.height }),
          scale: photo.image.scale,
          ...(photo.frame === undefined ? {} : { frame: photo.frame }),
          coverage: "viewport",
        },
      };
    }

    if (action === "wait") {
      const startedAt = Date.now();
      await sleep(Number(args.ms));
      // 003's `wait` words for a wait that ended the one way a fixed wait can end well, so a
      // position wait and a `wait` call report the same thing.
      return {
        callId,
        outcome: "ok",
        result: { outcome: "condition-met", waitedMs: Math.max(0, Date.now() - startedAt) },
      };
    }

    /**
     * The marker, before the first thing this action puts into the page (014 FR-181, review F5).
     *
     * Every action still here reaches the page - the two that do not were answered above - so this
     * is the line after which an interrupt cannot honestly say the page was given nothing. It
     * carries no point: the ring a recorded frame draws belongs to the gesture families that
     * measured a target's box, and `computer` was aimed by the agent rather than measured here.
     *
     * An action with a point starts with a pointer gesture, whose last check writes the marker once
     * it lets the gesture go (review S1-F1). Keys sent to whatever has focus (`type`/`key` without a
     * point) have no gesture before them, so the same check runs here, immediately before them, and
     * a tab that left the site is given nothing (014 change log 2026-10-12) - and focus is read
     * again, so keys whose focus moved to another frame since the gate are not sent (030 T908).
     */
    if (point === undefined && !(await onGatedSiteThenDelivered(binding, callId, {}, frameRecheck(binding, claim, {}))())) {
      return siteMovedAnswer(callId);
    }

    // 015/T406: the four position clicks are presses like any other and report what they caused.
    // Nothing located the point's element, so there is no role to call it a link by: a position
    // press that caused nothing states its window and carries no link hint.
    const watch = isPositionPress(action) ? armPress(binding.tabId, context.sessionId) : undefined;
    try {
      const effect = await deliverPosition({
        tabId: binding.tabId,
        action,
        args,
        point,
        pointer,
        keyboard,
        beforeDispatch: onGatedSiteThenDelivered(
          binding,
          callId,
          {},
          point === undefined ? undefined : frameRecheck(binding, claim, { target: point }),
        ),
      });
      return await verifyDelivered(
        callId,
        effect.capability,
        { ok: true, ...effect.evidence } as Extract<PageExecutionOutcome, { ok: true }>,
        binding,
        context,
        undefined,
        watch === undefined ? undefined : { watch, link: false },
      );
    } finally {
      watch?.stop();
    }
  }

  /**
   * What the chaining rule may be told about (008/FR-112, S4 review).
   *
   * The record answers one question - "did the owner approve something *on this page* a moment
   * ago" - so only an action that reaches the page may write one. `computer` is the exception in
   * the list of gated tools: a `screenshot` takes a picture and a `wait` sleeps, neither touches
   * the renderer, and a record written for either would hand whatever a timer opens a second later
   * an accept the owner never agreed to.
   */
  function noteApproval(tabId: number, tool: AgentToolName, args: Record<string, unknown>): void {
    if (tool === "computer") {
      const action = String(args.action);
      if (action === "screenshot" || action === "wait") return;
    }
    deps.onApproved?.(tabId, tool);
  }

  /**
   * One call, with the download observer's page-action window closed when it answers (FR-077, #36
   * follow-up) - however it answers, the settle wait and verification included, since a press reads
   * the downloads it began at the end of that wait. A batch step comes through here as its own call.
   */
  async function runCall(request: AgentToolRequest): Promise<AgentNativeResponse> {
    const pageAction: PageActionWindow = {};
    const holds: CallHolds = [];
    const frameLookups: AllFramesCallWindow = {};
    try {
      return await runEffect(request, pageAction, holds, frameLookups);
    } finally {
      // #70: however the call answered, its memory of a timed-out all-frames lookup ends with it.
      frameLookups.close?.();
      pageAction.close?.();
      // 031/T945, R-466: however the call answered, its holds on the attachment end with it.
      for (const held of holds) held.done();
    }
  }

  /**
   * `input` for this call, held until the call answers (031/T945, R-466): `runCall` ends every hold.
   *
   * Held rather than acquired, so the call counts as in progress for the idle release: a recording
   * or viewport that lets go mid-call does not start the 20 s countdown under it, and a `computer`
   * action's attachment from its preflight lasts through the owner's answer to the delivery.
   */
  async function holdInput(tabId: number, holds: CallHolds): Promise<AttachmentOutcome> {
    const held = await deps.attachments.hold(tabId);
    holds.push(held);
    return held.outcome;
  }

  async function runEffect(
    request: AgentToolRequest,
    pageAction: PageActionWindow,
    holds: CallHolds,
    frameLookups: AllFramesCallWindow,
  ): Promise<AgentNativeResponse> {
    const { callId, tool } = request;
    // Where this call's input budget is measured from (015 review F4): as near the host's own start
    // of its per-call wait as this runner can see.
    const receivedAt = now();
    const context = deps.context.forCall(request.sessionId, callId);
    const parsed = agentToolArgSchemas[tool].safeParse(request.args);
    if (!parsed.success) {
      return answer(callId, "failed", "invalid-arguments");
    }
    const args = parsed.data as Record<string, unknown>;
    const tabId = typeof args.tabId === "number" ? args.tabId : request.tabId;
    if (tabId === undefined) return answer(callId, "failed", "no-tab");
    // #70: from here to the answer - the pre-gate claim, the frame re-check before dispatch and the
    // locate - one stuck all-frames lookup on this tab is waited for once, not once per lookup.
    frameLookups.close = callLookups.open(tabId);
    const ownership = await deps.tabOwnership(request.sessionId, tabId);
    if (ownership.state !== "this") {
      // FR-034: a tab this session does not hold is not this agent's to touch, whatever the site
      // mode says about it - and the refusal says whether anyone else has it (004/T104).
      return ownershipRefusal(callId, ownership);
    }

    const bound = await deps.bindings.bind(tabId, context);
    if (!bound.ok) {
      // 015/T401 (FR-206): a page that is still open and did not answer in time is `failed`, with
      // the reason and what may help, never the `stale` that sends the agent to re-read a page
      // that never went anywhere.
      return bindingFailureResponse(callId, bound, "not-actionable");
    }
    const binding = bound.binding;

    if (tool === "find") {
      const found = await findOnTab(context, binding, String(args.query), Number(args.maxCandidates ?? 3));
      return found.ok
        ? { callId, outcome: "ok", result: found.result }
        : answer(callId, found.reason === "stale" ? "stale" : "not-readable", found.reason);
    }

    /**
     * The call's points in the frame's own pixels (012 change log 2026-10-17, R-280), mapped once
     * here from the latest whole-viewport picture of this tab, before anything resolves or refuses
     * them. Only what is *delivered* uses them: the gate, the owner's summary and the stated plan
     * keep the arguments the agent wrote, so a plan matches its own steps whatever the mapping is.
     */
    const space = await deps.screenshotSpaces?.get(tabId).catch(() => undefined);
    if (space && carriesPoint(tool, args)) {
      // The frame the picture was of must still be the frame the point lands in (R-282): a window
      // resized or a page zoomed since would put it somewhere the agent did not look. Refused
      // before the gate, so the owner is never asked about a point that cannot mean what it says.
      // Measured the way the picture's frame was (emulation record, else tab size over zoom) -
      // `computer`'s own layout metrics leave out the scrollbar, so they cannot be compared with it.
      const changed = viewportChangedReason(space, (await captureFrameFacts(tabId, frameDeps)).frame?.width);
      if (changed !== undefined) return answer(callId, "failed", changed);
    }
    const acting = toViewportArgs(tool, args, space);

    // Acting by position settles its address before anybody is asked about it (004/T139).
    let position: { point?: PositionPoint; viewport?: Viewport } = {};
    if (tool === "computer") {
      const preflight = await preflightPosition(acting, binding, callId, space, holds);
      if (!preflight.ok) return preflight.response;
      position = preflight;
    }

    /**
     * 030 R-443, R-444: which site decides. An element-reference action whose ref is in another
     * site's frame is decided by that frame's site - its mode, its plan, its session plan - and one
     * whose frame's site is unknown by nobody's (`site: null` always asks). Every other action is
     * decided by the page's site, exactly as before (FR-465).
     *
     * 030 T898: so is a coordinate action - `computer`'s point, or an element tool's point target -
     * by the innermost frame under its point, which the debugger is asked about here. An element
     * tool attaches for it now rather than after the gate; `computer`'s preflight already has.
     */
    if (tool !== "computer" && namedPoints(tool, acting).length > 0) {
      const acquired = await holdInput(binding.tabId, holds);
      if (!acquired.ok) return inputUnavailable(callId, acquired.unavailableReason);
      // #55: a point the page can never hit is refused before its frame is looked for and before
      // anybody is asked, with the answer the page would give it (`no-match`). A tab whose viewport
      // cannot be measured is decided as before.
      const viewport = await measureViewport(binding.tabId, (id, method, params) => deps.attachments.send(id, method, params));
      if (viewport && namedPoints(tool, acting).some(([, point]) => pointPastViewport(point, viewport))) {
        return answer(callId, "failed", "no-match");
      }
    }
    const claim = await claimBeforeGate(tool, args, acting, context, binding, position.point);
    const gateSite = gateSiteOf(claim.deciding, binding.site);
    // The card names the frame only when the frame, not the page, is what is being decided (R-445).
    const promptFrame = promptFrameOf(claim.deciding);
    const record = gateSite === null ? undefined : await deps.siteModes.get(gateSite);
    const decision = decideGate({
      sessionId: context.sessionId,
      tabId,
      site: gateSite,
      mode: record?.mode ?? "ask",
      tool,
      args,
      ...(deps.statedPlan && gateSite !== null ? { plan: deps.statedPlan(gateSite) } : {}),
      // 017: the calling session's own plan, for the site this decision is about - or, 031 R-456,
      // its page-actions grant for that site.
      sitePlanCovers: gateSite !== null && (await pageActionsCovered(deps, request.sessionId, gateSite)),
    });
    if (decision.decision === "refuse") {
      return answer(callId, "failed", decision.reason);
    }
    if (decision.decision === "admit" && decision.step !== undefined && gateSite !== null) {
      deps.onAdmitted?.(gateSite, decision.step);
    }
    if (decision.decision === "admit") {
      // 008/R-139: the owner's consent for this tab is now a moment old, and a dialog that opens
      // inside the next second belongs to it. Recorded on admission for the same reason the plan
      // advances there - it is the decision that is being remembered, not the outcome.
      noteApproval(tabId, tool, args);
    }
    if (decision.decision === "prompt") {
      // Asked, answered, the lease read again, an Allow always on an unknown site refused, the chosen
      // mode stored: the order both runners keep (`askAndApplyConsent`).
      const consent = await askAndApplyConsent({
        callId,
        sessionId: request.sessionId,
        tabId,
        claim,
        gateSite,
        promptFrame,
        tabOwnership: deps.tabOwnership,
        siteModes: deps.siteModes,
        ask: async () => {
          // 006 FR-085 (2026-11-21): which control, read now that the owner is about to be asked.
          const cardTarget = await cardTargetFor(tool, args, context, binding, claim);
          return deps.prompts.ask({
            // Whose question this is (B5): the host giving up on *this* call takes it down, and a
            // backstop for some other call leaves it standing.
            callId,
            // And which call the host knows it as, when this effect is a batch step (011 review H1).
            hostCallId: request.hostCallId,
            // And whether the owner ended the call while the runner was still getting here (FR-179).
            stopped: request.stopped,
            sessionId: request.sessionId,
            site: binding.site,
            ...(promptFrame === undefined ? {} : { frame: promptFrame }),
            tool,
            argsSummary: summariseToolCall(tool, args),
            ...cardTarget,
            // The one target that cannot be described in words: a picture of the place instead.
            ...(position.point && position.viewport
              ? await promptCrop(binding, position.point, position.viewport)
              : {}),
          });
        },
      });
      if (!consent.ok) return consent.response;
      // 031 R-456: "This session" - the gate's site, for this session only, with where it was given.
      await recordSessionGrant(deps.sessionGrants, request.sessionId, gateSite, tool, consent.allowed, deps.reportDiagnostic);
      // The owner's own yes, which is the other half of "approved" (008/R-139).
      noteApproval(tabId, tool, args);
    }

    /**
     * FR-077, #36 follow-up: from here the call is this session's own action on the page, so a file
     * the page produces now that names no origin (a `data:` link has no referrer) is this session's.
     * Opened only once the gate let the call through - never while the owner is still being asked,
     * when anything that downloads is the owner's doing - and bounded by the call's own time, so a
     * call that never reaches its end cannot hold it open. `runCall` closes it when the call answers.
     */
    if (putsInputIntoPage(tool, args)) {
      pageAction.close = deps.downloads?.actingOnPage?.(request.sessionId, now() + AGENT_CALL_TIMEOUT_MS);
    }

    if (tool === "computer") {
      const delivered = await answeringInputDeadline(callId, binding.tabId, receivedAt, () =>
        runPosition(acting, position.point, context, binding, callId, claim),
      );
      if (delivered.outcome === "ok") deps.onEffect?.(request.sessionId, binding.tabId);
      return delivered;
    }

    if (isPointerTool(tool) || isKeyboardTool(tool)) {
      // Browser-level from here (004/T121, T123). The gate has already decided, and the refs are
      // resolved inside, so the order every effect keeps - own, bind, gate, resolve, act, verify -
      // is the same one whichever way the input is delivered.
      const delivered = await answeringInputDeadline(callId, binding.tabId, receivedAt, () =>
        isPointerTool(tool)
          ? deliverPointer(tool, acting, context, binding, callId, claim, holds)
          : deliverKeyboard(tool, acting, context, binding, callId, claim, holds),
      );
      if (delivered.outcome === "ok") deps.onEffect?.(request.sessionId, binding.tabId);
      return delivered;
    }

    const planned = await planEffect(tool, acting, context, binding);
    if (!planned.ok) return answer(callId, planned.outcome, planned.reason);

    /**
     * The marker, before the page is asked to do it (014 FR-181, T369 review F5).
     *
     * `scroll` and `form_input` are the two effects that still run inside the page rather than
     * through the debugger, and they were the two that wrote nothing here - so an interrupt that
     * landed after one had gone out answered "nothing was delivered" about a page that had already
     * been told to scroll or to take a value. Nothing is drawn for them (no point was measured);
     * the record says only what it is for.
     */
    deps.onDelivered?.(callId, {});

    return answeringInPageDeadline(callId, receivedAt, async (budget) => {
      let last: Extract<PageExecutionOutcome, { ok: true }> | undefined;
      for (let attempt = 0; attempt < planned.plan.repeat; attempt += 1) {
        // Answered already: nothing further is sent, and what this returns is read by nobody.
        if (!budget.live()) return inputNotAnswered(callId);
        let outcome: PageExecutionOutcome;
        try {
          outcome = await execute({
            taskId: context.taskId,
            operationId: context.operationId,
            runtimeEpochId: context.runtimeEpochId,
            capability: planned.plan.capability,
            arguments: planned.plan.args,
            documentEpoch: binding.documentEpoch,
            canonicalOrigin: binding.canonicalOrigin,
            nonce: context.nonce,
            expectedTabId: binding.tabId,
            // Decision 3: the owner's per-site consent has already decided this call, so the page's
            // classification refusals are skipped. Nothing else is.
            policy: "trusted-agent",
            tab: binding.tabId,
            // 015 change log 2026-10-18: the call's own budget is part of the fence, and the frame
            // carries the moment the agent is answered so a page that reaches it later refuses it.
            stillAllowed: budget.live,
            deadlineAt: budget.deadlineAt,
          });
        } catch (error) {
          /**
           * A probe or injection in front of the action frame that hit its deadline (015 change log
           * 2026-10-18): no `content.execute-action` frame was ever sent, so nothing may have taken
           * effect and the retry-safe words are the true ones. Only on the first attempt - once one
           * has landed, a later attempt's silence is about a page already acted on.
           */
          const code = pageFailureCode(error);
          if (isPageDeadline(error) && last === undefined && (code === "content.probe" || code === "content.injection")) {
            return bindingFailureResponse(callId, { ok: false, reason: "page-not-responding" }, "not-actionable");
          }
          // The executor threw *after* the effect may have begun, which is the one case where nothing
          // was observed at all. It is never reported as success.
          deps.reportDiagnostic?.("agent.effect.execute-uncertain");
          // The action frame was sent and the page did not answer it in time (a first-attempt probe
          // or injection deadline was answered above): the same fact, and the same words, as a spent
          // budget (015 change log 2026-10-18).
          if (isPageDeadline(error)) return inputNotAnswered(callId);
          return answer(callId, "failed", error instanceof Error ? error.message : "execute-failed");
        }
        if (!outcome.ok) {
          // The page refused the frame past its `deadlineAt`: that is the spent budget, whichever of
          // the two the worker happens to see first, never a Stop (015 change log 2026-10-18).
          if (outcome.reason === "cancelled" && (!budget.live() || now() >= budget.deadlineAt)) {
            return inputNotAnswered(callId);
          }
          const mapped = refusalOutcome(outcome.reason);
          return answer(callId, mapped.outcome, mapped.reason);
        }
        last = outcome;
        if (outcome.documentChanged === true) break;
      }
      if (!last) return answer(callId, "failed", "nothing-executed");
      if (!budget.live()) return inputNotAnswered(callId);

      const dialogBefore = deps.currentDialog?.(binding.tabId);
      const verifying = verifyPageEffect({
        executed: last,
        effect: { documentChanged: last.documentChanged === true },
        capability: planned.plan.capability,
        tabId: binding.tabId,
        documentEpoch: binding.documentEpoch,
        canonicalOrigin: binding.canonicalOrigin,
        taskId: context.taskId,
        operationId: `verify-${callId}`,
        runtimeEpochId: context.runtimeEpochId,
        nonce: context.nonce,
        settleMs,
        probe,
        tab: binding.tabId,
      });
      // The same race the browser-level path runs (008/FR-111): a page holding a dialog open answers
      // no verification at all, so the dialog ends the wait and is what this call reports.
      const raced = await racingDialog(binding.tabId, dialogBefore, verifying);
      if ("dialog" in raced) {
        const unverified = observationOf(last, "target-unconfirmed");
        if (!budget.live()) return inputNotAnswered(callId);
        if (unverified !== undefined) {
          deps.onEffect?.(request.sessionId, binding.tabId);
          return { callId, outcome: "ok", result: { observed: unverified, dialog: raced.dialog } };
        }
        return answer(callId, "failed", "unreadable-evidence");
      }
      const verdict = raced.done;
      if (verdict !== "verified") {
        // The document moved under the effect, or the effect's own evidence says it did not land.
        // Every handle bound to that document is gone with it.
        deps.bindings.invalidate(binding.tabId);
      }
      // A dialog that arrived just as the verification finished is still this effect's news.
      const current = deps.currentDialog?.(binding.tabId);
      const raised = current && current.id !== dialogBefore?.id ? current : undefined;
      const observed = observationOf(last, verdict);
      // The binding correction above is a fact about the page and stands; the effect report does not.
      if (!budget.live()) return inputNotAnswered(callId);
      if (!observed) return answer(callId, "failed", "unreadable-evidence");
      deps.onEffect?.(request.sessionId, binding.tabId);
      return { callId, outcome: "ok", result: { observed, ...(raised === undefined ? {} : { dialog: raised }) } };
    });
  }

  /** The call's time ran out with input in the page (015/T402, FR-206, review F1, F4). */
  function inputNotAnswered(callId: string): AgentNativeResponse {
    return {
      callId,
      outcome: AGENT_015_REASON_OUTCOMES["page-not-responding"],
      reason: "page-not-responding",
      hint: INPUT_NOT_ANSWERED_HINT,
    };
  }

  /**
   * `scroll` and `form_input` under the call's time (015 change log 2026-10-12).
   *
   * They run inside the page rather than through `Input.*`, as a chain of round trips each bounded at
   * the 10 s content deadline on its own - probe, an injection and a second probe when the runtime is
   * gone, the action, and for `form_input` a re-probe after the settle wait. Chained, or after a
   * consent prompt held the call, that passed the host's 30 s and the agent was told the host's
   * `timed-out / no-answer`. So the chain gets the deadline the input budget has - the same end, the
   * same floor - and answers as a spent budget does when it passes. The page's late answer is read
   * by nobody; what it did is the "may have taken effect" the hint says.
   *
   * 015 change log 2026-10-18: once it has answered, the delivery it raced stops - `live()` turns
   * false, which closes the executor's fence and skips whatever the delivery had left (the
   * verification, the effect report) - and the action frame carries `deadlineAt`, so a page that only
   * reaches it later refuses it. An action the page is already running is not stopped.
   */
  async function answeringInPageDeadline(
    callId: string,
    receivedAt: number,
    deliver: (budget: InPageBudget) => Promise<AgentNativeResponse>,
  ): Promise<AgentNativeResponse> {
    const deadline = Math.max(receivedAt + INPUT_CALL_BUDGET_MS, now() + INPUT_BUDGET_FLOOR_MS);
    let answered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const spent = new Promise<AgentNativeResponse>((resolve) => {
      timer = setTimeout(() => {
        answered = true;
        resolve(inputNotAnswered(callId));
      }, Math.max(0, deadline - now()));
    });
    try {
      return await Promise.race([deliver({ live: () => !answered, deadlineAt: deadline }), spent]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * An input dispatch the page did not answer (015/T402, FR-206, R-197): the same outcome and reason
   * as a binding that hit the deadline, but not its "retry" - the input was delivered and may have
   * taken effect (review F1), so the hint sends the agent to look first. Anything else a delivery
   * throws goes on exactly as before.
   *
   * The delivery runs under the call's one input budget (review F4, `INPUT_CALL_BUDGET_MS`): spent,
   * it ends the call the same way and in the same words as a single dispatch that timed out.
   */
  async function answeringInputDeadline(
    callId: string,
    tabId: number,
    receivedAt: number,
    deliver: () => Promise<AgentNativeResponse>,
  ): Promise<AgentNativeResponse> {
    let deadline: number | undefined;
    const budget: InputBudget = {
      remainingMs() {
        // Fixed at the first dispatch, so whatever went before it never leaves it less than the floor.
        deadline ??= Math.max(receivedAt + INPUT_CALL_BUDGET_MS, now() + INPUT_BUDGET_FLOOR_MS);
        return deadline - now();
      },
    };
    inputBudgets.set(tabId, budget);
    try {
      return await deliver();
    } catch (error) {
      // 014 change log 2026-10-11: the gesture's last check found the tab elsewhere and sent nothing.
      if (isSiteMovedBeforeDispatch(error)) return siteMovedAnswer(callId);
      // 030 FR-460, T901: the frame the decision was made for moved before the first event.
      if (isFrameMovedBeforeDispatch(error)) return frameMovedResponse(callId, error.site);
      if (!isInputDispatchDeadline(error)) throw error;
      return inputNotAnswered(callId);
    } finally {
      if (inputBudgets.get(tabId) === budget) inputBudgets.delete(tabId);
    }
  }

  return {
    handles(tool) {
      return tool === "find" || isAgentEffectTool(tool);
    },
    run: runCall,
  };
}
