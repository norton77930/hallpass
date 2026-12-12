import {
  AGENT_TOOL_NAMES,
  type AgentActivityItem,
  type AgentToolName,
  type CONVERSATION_NOTICES,
  type SiteMode,
} from "@hallpass/contracts";
import { TARGET_ROLES, type TargetRole } from "../target-role.js";

/**
 * Every message key the agent side panel can put on screen (003/T068, rebuilt in 006 S1).
 *
 * It is a module of its own, and the panel imports it rather than holding the strings inline, for
 * two reasons. The panel's own maps - a site mode, a tool - are lookups keyed by closed contract
 * values, so the compiler can insist there is a key for every value the worker may send. And the
 * list is then something a test can walk without rendering React: the locale contract checks that
 * every key here resolves in both locales, which is the only way a missing zh-TW string is caught
 * before an owner meets it.
 */

/**
 * The three modes, in the order they widen. Each has its own reviewed sentence rather than a
 * transliteration of the contract value: the owner is choosing what an agent may do to their pages,
 * and "skip-checks" is not what that choice sounds like in a person's language.
 */
export const MODE_KEYS: Record<SiteMode, string> = {
  ask: "agent.modeAsk",
  "follow-a-plan": "agent.modeFollowAPlan",
  "skip-checks": "agent.modeSkipChecks",
};

/**
 * One sentence per tool, for the question the owner is actually answering.
 *
 * The worker sends its own summary of a call in the projection, and that summary is written in
 * English by code that has no idea who is reading it. What is *shown* is looked up here instead:
 * the projection names the tool, the tool is a closed set, and every panel sentence then comes from
 * the same reviewed tables as the rest of the section. The price is that the sentence describes the
 * tool rather than its arguments - which is what the panel is allowed to know anyway (FR-035).
 */
export const TOOL_SUMMARY_KEYS: Record<AgentToolName, string> = Object.fromEntries(
  AGENT_TOOL_NAMES.map((tool) => [tool, `agent.summary.${tool}`]),
) as Record<AgentToolName, string>;

/**
 * The two sentences `upload_image` has, when the question knows which one it is (014 FR-196).
 *
 * One tool, two acts the owner would answer differently: handing a screenshot to a file field, and
 * dropping it at a point on the page. The generic sentence above covers both and says neither,
 * which is the right answer only while the projection cannot tell them apart - so these are keyed
 * off `AgentEffectPrompt.delivery` and used exactly when it is present.
 */
export const UPLOAD_DELIVERY_SUMMARY_KEYS: Record<"input" | "drop", string> = {
  input: "agent.summary.upload_image.input",
  drop: "agent.summary.upload_image.drop",
};

/**
 * 006 FR-085 (2026-11-21): the word for each kind of control a consent card can name. Keyed off the
 * closed list the worker sends from (`target-role.ts`), so a member added there cannot reach a card
 * with no word for it; a role outside the list is shown as `other`, never as the page spelled it.
 */
export const TARGET_ROLE_KEYS: Record<TargetRole, string> = Object.fromEntries(
  TARGET_ROLES.map((role) => [role, `agent.targetRole.${role}`]),
) as Record<TargetRole, string>;

/** 031 FR-475, R-458: what a session grant allows (the contract's own values). */
export const SESSION_GRANT_KIND_KEYS: Record<"page-actions" | "diagnostics" | "scripts", string> = {
  "page-actions": "agent.session.grantKind.page-actions",
  diagnostics: "agent.session.grantKind.diagnostics",
  // 043 R-583, FR-628: page JavaScript on a loopback site.
  scripts: "agent.session.grantKind.scripts",
};

/** 036 FR-546, FR-556: where a grant or an answer was given, as a name - Chrome or the terminal. */
export const SESSION_PLACE_KEYS: Record<"client" | "browser", string> = {
  client: "agent.session.place.client",
  browser: "agent.session.place.browser",
};

/**
 * One reviewed word per outcome an activity item can carry (008 FR-113).
 *
 * Keyed off the contract's own value the same way the tool summaries are, so an outcome added to
 * the projection cannot reach a card with no sentence for it: the compiler asks for the key, and
 * the locale contract test asks for the string in both languages.
 */
export const ACTIVITY_OUTCOME_KEYS: Record<NonNullable<AgentActivityItem["outcome"]>, string> = {
  accepted: "agent.activity.accepted",
  "accepted-chained": "agent.activity.accepted-chained",
  dismissed: "agent.activity.dismissed",
  refused: "agent.activity.refused",
  "closed-by-owner": "agent.activity.closed-by-owner",
  stayed: "agent.activity.stayed",
  left: "agent.activity.left",
  exported: "agent.activity.exported",
  restored: "agent.activity.restored",
  // 012: the two outcomes a viewport item can carry (FR-159).
  set: "agent.activity.set",
  cleared: "agent.activity.cleared",
  // 013: what became of a picture the session put into a page (FR-174). Delivery, never
  // acceptance: what the page then does with the file is the page's own business.
  delivered: "agent.activity.delivered",
  // 014: the owner ended a step and kept everything else (FR-182).
  interrupted: "agent.activity.interrupted",
  // 017: what became of a session site plan (FR-263).
  approved: "agent.activity.approved",
  replaced: "agent.activity.replaced",
  withdrawn: "agent.activity.withdrawn",
  ended: "agent.activity.ended",
  // 034 R-521: the owner's Stop on the page, and lifting it (the kind lines are in AGENT_PANEL_KEYS below).
  held: "agent.activity.held",
  resumed: "agent.activity.resumed",
};

/**
 * 032 FR-494, R-488: the words of a consent activity line, keyed off the contract's own values so a
 * question, a place or an answer added there cannot reach a card without a sentence (the compiler asks
 * for the key and the locale test asks for the string in both languages).
 */
type ConsentItem = { [K in "question" | "channel" | "answer"]-?: NonNullable<AgentActivityItem[K]> };

export const CONSENT_QUESTION_KEYS: Record<ConsentItem["question"], string> = {
  effect: "agent.activity.consentQuestion.effect",
  script: "agent.activity.consentQuestion.script",
  diagnostics: "agent.activity.consentQuestion.diagnostics",
  transition: "agent.activity.consentQuestion.transition",
  "site-plan": "agent.activity.consentQuestion.site-plan",
  plan: "agent.activity.consentQuestion.plan",
  "upload-directory": "agent.activity.consentQuestion.upload-directory",
  dialog: "agent.activity.consentQuestion.dialog",
};

/** Where an answer was given; `none` is a timeout, which has a sentence of its own. */
export const CONSENT_PLACE_KEYS: Record<Exclude<ConsentItem["channel"], "none">, string> = {
  client: "agent.activity.consentPlace.client",
  browser: "agent.activity.consentPlace.browser",
};

export const CONSENT_ANSWER_KEYS: Record<Exclude<ConsentItem["answer"], "timed-out">, string> = {
  once: "agent.activity.consentAnswer.once",
  session: "agent.activity.consentAnswer.session",
  always: "agent.activity.consentAnswer.always",
  deny: "agent.activity.consentAnswer.deny",
};

/**
 * The two window states `resize_window` can have taken a window out of (008 FR-119).
 *
 * A state word is the browser's, not a sentence, so the card looks it up like every other word it
 * shows: the worker's activity item carries `maximized` or `fullscreen` and the panel says what
 * that means in the owner's language.
 */
export const WINDOW_STATE_KEYS: Record<"maximized" | "fullscreen", string> = {
  maximized: "agent.activity.windowMaximized",
  fullscreen: "agent.activity.windowFullscreen",
};

/**
 * 019 R-317: the conversation notices the panel says itself (`CONVERSATION_NOTICES`), keyed by the
 * closed contract list so a code added there without a sentence does not compile. The broker's text
 * under it is only the detail.
 */
export const CONVERSATION_NOTICE_KEYS: Record<(typeof CONVERSATION_NOTICES)[number], string> = {
  "sandbox-permissions-declined": "conversation.notice.sandbox-permissions-declined",
  // 025 R-402: the generic sentences; the log says them with the names when the broker's text carries them.
  "model-refused": "conversation.notice.model-refused",
  "model-unavailable": "conversation.notice.model-unavailable",
  // 023 R-368: the two notices that carry the agent (and a variable's name); the panel words both.
  "browser-tools-missing": "conversation.notice.browser-tools-missing",
  "key-env-not-in-browser": "conversation.notice.key-env-not-in-browser",
};

/**
 * Every key the section looks up, in one list.
 *
 * The static ones are written out; the three keyed maps are expanded from the contract's own closed
 * sets, so a mode or a tool added there arrives here without anybody remembering to add it.
 */
export const AGENT_PANEL_KEYS: readonly string[] = [
  // 016 FR-224: no `agent.appTitle` - the browser's side-panel header already names the product.
  // The not-connected page (FR-082).
  "agent.notPaired.title",
  "agent.bridgeLost.title",
  "agent.bridgeLost.body",
  // T607 (Q1): the helper (broker) cannot be reached.
  "agent.helperDown.title",
  "agent.helperDown.body",
  "agent.retry",
  "agent.details.title",
  "agent.details.relayPid",
  "agent.details.recordPath",
  "agent.details.lastDisconnect",
  "agent.details.lastDisconnectReason",
  "agent.details.none",
  // 047 FR-688, FR-693.
  "agent.notPaired.bodyCopy",
  "agent.notPaired.bodyInstall",
  "agent.mcpSetup.copyClaude",
  "agent.mcpSetup.copyDefinition",
  "agent.mcpSetup.copied",
  "agent.mcpSetup.copyFailed",
  "agent.mcpSetup.claudeLabel",
  "agent.mcpSetup.definitionLabel",
  "agent.details.mcpServerPath",
  // The status row (FR-083).
  "agent.status.connected",
  // The session count and the per-agent unpair (016 FR-223).
  "agent.status.sessions",
  "agent.status.sessionsOne",
  "agent.status.sessionsNone",
  "agent.status.unpairAgent",
  "agent.status.menu",
  "agent.unpair",
  // 018 FR-268, FR-279: this browser's name.
  "agent.browser.this",
  // 018 FR-274: the in-browser choice card ("Use this browser for <agent>?").
  "agent.browserChoice.title",
  "agent.browserChoice.body",
  "agent.browserChoice.confirm",
  "agent.browserChoice.decline",
  // The site list (FR-086).
  "agent.sitesTitle",
  // T605: the heading over the session cards.
  "agent.sessionsTitle",
  "agent.siteRevoke",
  // 016 FR-235 – FR-237: no permissive badge and no "granted" line; the visible texts of the
  // checkbox and the revoke, whose accessible names carry the site.
  "agent.diagnosticsLabel",
  "agent.diagnosticsText",
  "agent.diagnosticsAlways",
  "agent.diagnosticsEvaluateLabel",
  // The moves the owner remembered, listed in the same place and revoked the same way (014 FR-191).
  "agent.transitionsTitle",
  "agent.transitionRow",
  "agent.transitionLastUsed",
  "agent.transitionNeverUsed",
  "agent.transitionRevoke",
  // The directories the local host may read uploads from, and their revoke (014 FR-191, FR-192).
  "agent.uploadRootsTitle",
  "agent.uploadRootRevoke",
  // The session cards (FR-087).
  // 016 FR-228 – FR-234: title, subtitle, the three states, the last action, the id under technical
  // details, and the controls that are shown only when they would do something.
  "agent.session.started",
  "agent.session.working",
  "agent.session.waiting",
  "agent.session.idle",
  "agent.session.idleUnknown",
  "agent.session.justNow",
  "agent.session.minutesAgo",
  "agent.session.hoursAgo",
  "agent.session.id",
  "agent.session.stop",
  "agent.session.takeBack",
  // 036 FR-541 - FR-546, FR-556: the redesigned card - the count of tabs in the header, the primary action, the
  // open/fold name, the Idle heading, the "Sites and permissions" section with its marks, the grant place, the
  // fold of the activity rows and the quiet last line. The place names are expanded below.
  "agent.session.tabCount",
  "agent.session.tabCountOne",
  "agent.session.answer",
  "agent.session.toggleShow",
  "agent.session.toggleHide",
  "agent.session.groupIdle",
  "agent.session.sitesTitle",
  "agent.session.markTab",
  "agent.session.markPlan",
  "agent.session.grantPlace",
  "agent.session.showAll",
  "agent.session.showLess",
  "agent.session.startedDetails",
  // 017 FR-259: the control on the "Sites and permissions" title that ends the site plan.
  "agent.session.sitePlanWithdraw",
  // The second control beside Stop, and what it says when nothing was running (014 FR-178).
  "agent.session.interrupt",
  "agent.session.nothingToInterrupt",
  // 034 R-521: a session the owner stopped from the page, and the control that lifts it.
  "agent.session.heldFromPage",
  "agent.session.resume",
  // The recording line (008 FR-109).
  "agent.session.recording",
  "agent.session.recordingFull",
  "agent.session.recordingExported",
  // The activity list (008 FR-113). The outcome words are expanded from the contract's own closed
  // set below, the way the modes and the tools are, so an outcome added there arrives here.
  "agent.activity.title",
  "agent.activity.dialog",
  // The window a session gave back (008 FR-119).
  "agent.activity.restore",
  // The emulated viewport a session gave a tab, and gave back (012 FR-159).
  "agent.activity.viewportSet",
  "agent.activity.viewportCleared",
  // 017 FR-263: the site-plan activity sentence.
  "agent.activity.sitePlan",
  "agent.activity.sitePlanOne",
  // The picture a session put into one of the owner's pages (013 FR-174), and the panel's own word
  // for a page whose site the worker did not resolve.
  "agent.activity.uploadInput",
  "agent.activity.uploadDrop",
  "agent.activity.unknownSite",
  // The step the owner ended themselves (014 FR-182).
  "agent.activity.interrupt",
  // 034 R-521: the owner's Stop on the page and the resume that lifted it.
  "agent.activity.hold",
  "agent.activity.resume",
  // 036 FR-550: a Stop with its Resume as one row, k of them as one, and the consent row's question and site.
  "agent.activity.holdResume",
  "agent.activity.holdResumeMany",
  "agent.activity.consentRow",
  // 032 FR-494: the settled-question line and the sentence for a kind the panel has no words for.
  // The question, place and answer words are expanded below from the contract's own values.
  "agent.activity.consent",
  "agent.activity.consentAnswered",
  "agent.activity.consentTimedOut",
  "agent.activity.other",
  // The dialog questions and the non-blocking notice (008 FR-114, FR-115).
  "agent.prompt.dialogAccept",
  "agent.prompt.dialogQuote",
  "agent.prompt.beforeunloadForce",
  // The move a tab made, and the owner's three answers to it (014 FR-187, FR-188).
  "agent.prompt.transition",
  "agent.transitionContinue",
  "agent.transitionAlways",
  "agent.transitionDecline",
  // The files outside the owner's directories, and their three answers (014 FR-193).
  "agent.prompt.uploadDirectory",
  "agent.uploadFileDirectory",
  "agent.uploadOnce",
  "agent.uploadAlways",
  "agent.uploadDecline",
  "agent.notice.dialogAccepted",
  "agent.notice.dialogFollows",
  "agent.notice.dismiss",
  // The prompts (FR-084, FR-085) and the plan card.
  "agent.pairingTitle",
  "agent.pairingBody",
  "agent.pairingOrigin",
  "agent.pairingWaiting",
  "agent.forwardingDisclosure",
  "agent.accept",
  "agent.ignore",
  "agent.promptTitle",
  "agent.consentBody",
  // 006 FR-085 (2026-11-21): which control the action is on; the kinds are TARGET_ROLE_KEYS.
  "agent.promptTargetNamed",
  "agent.promptTargetUnnamed",
  "agent.promptTargetUnreadable",
  "agent.promptCropAlt",
  "agent.allowOnce",
  // 031 FR-470, R-461: allow every covered page action of this session on this site.
  "agent.allowSession",
  "agent.allowAlways",
  // 030 #51: the same button on a frame card, naming the frame's site.
  "agent.allowAlwaysOn",
  "agent.refuse",
  // 030 FR-457, FR-458: the card for an action inside an embedded frame.
  "agent.prompt.frameSite",
  "agent.prompt.frameHeldBy",
  "agent.prompt.frameUnknown",
  "agent.prompt.frameTwoSites",
  "agent.prompt.frameAnswer",
  "agent.planTitle",
  "agent.planSite",
  "agent.planExclude",
  "agent.approvePlan",
  "agent.denyPlan",
  // 017 FR-251, FR-252: the site-plan card.
  "agent.sitePlan.title",
  "agent.sitePlan.purpose",
  "agent.sitePlan.originsTitle",
  "agent.sitePlan.alreadyApproved",
  "agent.sitePlan.stepsTitle",
  "agent.sitePlan.warning",
  "agent.sitePlan.approve",
  "agent.sitePlan.decline",
  // 019/T544: the tab bar above the conversation and today's view.
  "agent.tabs.label",
  "agent.tabs.conversation",
  "agent.tabs.waiting",
  // 019 FR-308, R-328, T556: who made a site's last change.
  "agent.siteChangedBy.panel-agent",
  // 019 US5, US6, FR-303, FR-304, T563: the list of conversations and the folder chooser.
  "conversation.error.path-entry",
  "conversation.list.label",
  "conversation.list.cannotContinue",
  "conversation.list.inUseElsewhere",
  "conversation.list.remove",
  "conversation.list.removeShort",
  "conversation.list.removeNote",
  "conversation.list.notice.index-unreadable",
  "conversation.folders.label",
  "conversation.folders.scratch",
  "conversation.folders.add",
  "conversation.folders.remove",
  "conversation.folders.pathLabel",
  "conversation.folders.addTyped",
  // T608 (J6, M1): a typed path that is no folder, and an agent whose version cannot be read, in the panel's words.
  "conversation.folders.notFound",
  "conversation.version.unreadable",
  // 020 FR-317, T592: Copy on a finished reply, and its short confirmation.
  "conversation.reply.copy",
  "conversation.reply.copied",
  // 020 US1, FR-312 - FR-315, T588 - T590: the message box first, its chips and the agent menu.
  "conversation.chips.label",
  "conversation.chip.folder",
  "conversation.chip.fixed",
  "conversation.new",
  // 020 US5, FR-321, T598: the header's list button and the drawer of conversations.
  "conversation.header.list",
  "conversation.drawer.search",
  "conversation.drawer.close",
  "conversation.drawer.empty",
  "conversation.drawer.noMatch",
  "conversation.group.today",
  "conversation.group.week",
  "conversation.group.earlier",
  // 020 US3, FR-318, T595: the live line and the folded steps of a turn.
  "conversation.turn.live",
  "conversation.turn.step",
  "conversation.turn.steps",
  "conversation.turn.problems",
  // 020 US4, FR-319, T596: the line a permission card's answer leaves.
  "conversation.answered.allow-once",
  "conversation.answered.reject",
  "conversation.answered.allow-conversation",
  "conversation.answered.by-rule",
  "conversation.answered.cancelled",
  "conversation.answered.agent-exited",
  // 020 US4, FR-320, T597: the mode chip's menu explains each mode.
  // T605: the empty conversation's welcome and its suggestions (they only fill the message box).
  "conversation.welcome.title",
  "conversation.welcome.lead",
  "conversation.suggest.label",
  "conversation.suggest.summarise",
  "conversation.suggest.table",
  // T605: the mode chip's short visible label.
  // 020 T606: the owner's review of the T605 shots.
  "conversation.held.hint",
  "conversation.composer.waiting",
  "conversation.reply.copyLabel",
  "conversation.cannotResume.body",
  "conversation.cannotResume.remove",
  "conversation.cannotResume.placeholder",
  "conversation.error.goConnections",
  "conversation.error.openList",
  "conversation.jumpLatest",
  // H3: the broker's turn-stopped / turn-failed notices, said in the panel's locale (stopped reuses the state's sentence).
  "conversation.state.stopped",
  // 021 US1 - US5, FR-343 - FR-358: the agents' notes, first use, starting and Cancel,
  // a card with nothing to allow, the mode notes, a conversation that cannot be replayed, and where
  // the agents' own model settings live.
  "conversation.note.pre-release",
  // 023 US2, D-023-5, R-370: the starting line with its time, and the wait for the model.
  "conversation.state.startingTimed",
  "conversation.turn.waitingModel",
  "conversation.turn.waitingModelHint",
  // 023 US3/US4: the agent's own words for the browser tools it did not take (the generic and the key one come from the notice map).
  // 023 US5, D-023-8: the conversation details' agent output.
  "conversation.output.button",
  "conversation.output.title",
  "conversation.output.note",
  "conversation.output.loading",
  "conversation.output.empty",
  "conversation.output.refresh",
  "conversation.state.cancelStart",
  "conversation.state.cancelStartLabel",
  "conversation.state.start-cancelled",
  "conversation.permission.unnamed",
  // D-021-16: an agent that keeps the mode it started with; the refusal of a switch says so too.
  "conversation.error.mode-fixed",
  "conversation.noReplay",
  "conversation.notice.turn-failed",
  // T607 (K1): the broker's crash notice, said in the panel's locale, its exit code kept as a value.
  "conversation.notice.agent-exited.exit",
  // T609: the broker's remaining templates (refusal details and notices), said from the locale.
  "conversation.detail.noLongerHas",
  "conversation.detail.folderNotListed",
  "conversation.detail.folderGone",
  "conversation.detail.scratchFailed",
  "conversation.detail.modeNotChanged",
  "conversation.detail.redownload",
  "conversation.detail.consentWithdrawn",
  "conversation.detail.shuttingDown",
  "conversation.detail.cannotContinue",
  "conversation.detail.answerNotSaved",
  "conversation.detail.notCarriedOut",
  "conversation.detail.dialogTimedOut",
  "conversation.detail.dialogFailed",
  "conversation.detail.dialogExit",
  "conversation.detail.dialogStart",
  "conversation.detail.starting",
  "conversation.detail.switching",
  "conversation.notice.no-once-option",
  "conversation.notice.mode-reload-failed",
  "conversation.notice.mode-reset-failed",
  "conversation.notice.turn-ended",
  // 024 D-024-11, D-024-12, D-024-18, FR-384, FR-392 - FR-394, T752: the second tab is Sessions; the
  // site rules, upload folders, paired-agent list, browser name and panel switch live on the settings
  // page, which the panel links to. The old `agent.tabs.connections` and the keys of the removed rows
  // stay in the catalogue until S4 deletes their UI.
  "agent.tabs.sessions",
  "agent.sessions.empty",
  "agent.sessions.openSettings",
  "agent.session.manageSiteLabel",
  "agent.status.settings",
  // 044 FR-635 - FR-638, R-596: the first-open card (the composer's line, the MCP pointer, the card's steps).
  "conversation.setup.composer",
  "conversation.setup.mcp.title",
  "conversation.setup.mcp.body",
  "conversation.mcpRoute.link",
  "conversation.usher.title",
  "conversation.usher.step1.download",
  "conversation.usher.step1.body",
  "conversation.usher.allowDownload",
  "conversation.usher.download",
  "conversation.usher.downloading",
  "conversation.usher.progress.percent",
  "conversation.usher.progress.line",
  "conversation.usher.progress.preparing",
  "conversation.usher.eta.minutes",
  "conversation.usher.eta.short",
  "conversation.usher.cancel",
  "conversation.usher.failed.title",
  "conversation.usher.failed.interrupted",
  "conversation.usher.failed.failed",
  "conversation.usher.failed.cancelled",
  "conversation.usher.tryAgain",
  "conversation.usher.details",
  "conversation.usher.done",
  "conversation.usher.step2.title",
  "conversation.usher.step2.later",
  "conversation.usher.step2.body",
  "conversation.usher.copy",
  "conversation.usher.copied",
  "conversation.usher.checkAgain",
  "conversation.usher.checking",
  // Owner chat 2026-12-12 (V1): a refused key's next step and the fold of the agent's own words.
  "conversation.notice.key-refused.next",
  "conversation.notice.key-refused.nextNoCommand",
  "conversation.notice.key-refused.raw",
  // 042 US4, FR-607: a failed step's reason.
  "conversation.action.reason.tab-busy",
  "conversation.action.reason.queue-timeout",
  "conversation.action.reason.refused-by-site",
  "conversation.action.reason.not-a-browser-tool",
  "conversation.action.reason.other",
  "agent.moreWaitingOne",
  "agent.moreWaiting",
  ...Object.values(MODE_KEYS),
  ...Object.values(TOOL_SUMMARY_KEYS),
  ...Object.values(UPLOAD_DELIVERY_SUMMARY_KEYS),
  ...Object.values(TARGET_ROLE_KEYS),
  ...Object.values(ACTIVITY_OUTCOME_KEYS),
  ...Object.values(CONSENT_QUESTION_KEYS),
  ...Object.values(CONSENT_PLACE_KEYS),
  ...Object.values(CONSENT_ANSWER_KEYS),
  ...Object.values(SESSION_GRANT_KIND_KEYS),
  ...Object.values(SESSION_PLACE_KEYS),
  ...Object.values(WINDOW_STATE_KEYS),
  ...Object.values(CONVERSATION_NOTICE_KEYS),
];
