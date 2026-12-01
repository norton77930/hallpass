import type { AgentTestResult, ConversationAgent, ConversationAgentAvailability, SettingsState } from "@hallpass/contracts";
import { agentEntryOf, offeredAgents } from "../agent-entries.js";
import type { TextVars } from "./settings-text.js";

/**
 * 024 R-374 / D-024-14: what the page says about an agent, derived from the overview entry the worker
 * projects and nothing else. The state says how ready the agent is.
 */
export type AgentState = "ready" | "readyWarnings" | "needsDownload" | "downloading" | "notInstalled" | "needsSignIn" | "checking";

/**
 * 042 R-553: the agents the page shows, in entry order - the offered entries (a retired one has no card).
 * Read when called, so an entry added in `packages/contracts/src/panel-agents.ts` appears with no edit here.
 */
export const agentOrder = (): readonly ConversationAgent[] => offeredAgents();

/** What the owner is told about the time of a download; today's figure, shown as an estimate (spec "Assumptions"). */
export const AGENT_DOWNLOAD_MINUTES = "5–6";

/**
 * The size the owner is told ("60 MB") is the entry's own (`obtain.downloadSize`), an empty text for an
 * agent Hallpass downloads nothing for.
 */
export { downloadSizeOf } from "../agent-entries.js";

/** A fetched agent is downloaded whole; an adapter is a small helper next to the program the owner has. */
export function downloadKind(agent: ConversationAgent): "helper" | "agent" {
  return agentEntryOf(agent)?.obtain.kind === "fetched" ? "agent" : "helper";
}

const RUNNING_PHASES = ["preparing", "downloading", "finishing"] as const;

export function isDownloading(entry: ConversationAgentAvailability): boolean {
  return entry.installing !== undefined || (entry.install !== undefined && (RUNNING_PHASES as readonly string[]).includes(entry.install.phase));
}

/** A warning in the owner's words: the message key and what the card adds to it. */
export type AgentWarning = { key: string; vars: TextVars };

/** FR-378: notes and warnings of a ready agent. The `{agent}` variable is the card's to add. */
export function agentWarnings(entry: ConversationAgentAvailability, name: string): AgentWarning[] {
  if (entry.availability !== "ready") return [];
  const warnings: AgentWarning[] = [];
  if (entry.notes?.includes("pre-release") === true) warnings.push({ key: "settings.note.preRelease", vars: { agent: name } });
  return warnings;
}

export function agentState(entry: ConversationAgentAvailability, name: string): AgentState {
  if (isDownloading(entry)) return "downloading";
  // 042: the broker's check ran out of time and asks again in the background - not known yet, so no
  // negative state (Not installed, Needs sign-in) until its answer comes in the next overview.
  if (entry.availability === "checking") return "checking";
  if (entry.availability === "needs-install") return "needsDownload";
  if (entry.availability === "missing" || entry.availability === "version-problem") return "notInstalled";
  // 042 R-559: installed and not signed in - not a ready state (no default, no Test) until the entry's sign-in step is done.
  if (entry.availability === "needs-sign-in") return "needsSignIn";
  return agentWarnings(entry, name).length > 0 ? "readyWarnings" : "ready";
}

export const isReadyState = (state: AgentState): boolean => state === "ready" || state === "readyWarnings";

/** FR-377: cards needing a download (or a reinstall) or carrying warnings start open. */
export function needsAttention(state: AgentState): boolean {
  return state === "needsDownload" || state === "notInstalled" || state === "needsSignIn" || state === "readyWarnings";
}

export type AgentSummary = { ready: number; total: number; downloading: number; attention: number; warnings: number };

/**
 * FR-376: the counts in the navigation.
 * 042: only the offered agents count - a retired agent has no card to attend to.
 */
export function summarize(state: SettingsState, nameOf: (agent: ConversationAgent) => string): AgentSummary {
  const offered = agentOrder();
  const shown = state.agents.filter((entry) => offered.includes(entry.agent));
  const summary: AgentSummary = { ready: 0, total: shown.length, downloading: 0, attention: 0, warnings: 0 };
  for (const entry of shown) {
    const kind = agentState(entry, nameOf(entry.agent));
    // A ready agent with a warning counts under warnings, not under ready (spec US1 scenario 2).
    if (kind === "ready") summary.ready += 1;
    if (kind === "readyWarnings") summary.warnings += 1;
    if (kind === "downloading") summary.downloading += 1;
    if (kind === "needsDownload" || kind === "notInstalled" || kind === "needsSignIn") summary.attention += 1;
  }
  return summary;
}

/** FR-386: the status of an agent's browser tools; `needs-helper` and the other three, from the local check. */
export type ToolsStatus = "available" | "needsComponent" | "notSupported" | "afterHelper" | "unknown";

export function toolsStatus(entry: ConversationAgentAvailability): ToolsStatus {
  switch (entry.browserTools) {
    case "available":
      return "available";
    case "needs-helper":
      return "afterHelper";
    case "missing-component":
      return "needsComponent";
    case "not-supported":
      return "notSupported";
    default:
      break;
  }
  // Before the helper has said: what the entry says - an agent without the tools, or one the owner sets up first.
  if (agentEntryOf(entry.agent)?.takesBrowserTools === false) return "notSupported";
  return entry.availability === "ready" ? "available" : "afterHelper";
}

/** The message key of a test's failure, in the owner's words (FR-381), and what it needs. */
export type TestLine =
  | { kind: "passed"; key: string; vars: TextVars }
  | { kind: "partial"; key: "settings.test.partial"; vars: TextVars }
  | { kind: "failed"; key: string; vars: TextVars };

/** The bound a test is held to (R-379), told when a test timed out. */
export const TEST_TIMEOUT_SECONDS = 90;

export function describeTest(result: AgentTestResult, t: (key: string) => string): TestLine {
  const ms = result.model.answered ? result.model.ms : 0;
  if (result.outcome === "passed") {
    const key =
      result.browserTools === "available"
        ? "settings.test.passedTools"
        : result.browserTools === "not-supported"
          ? "settings.test.passedNoTools"
          : "settings.test.passed";
    return { kind: "passed", key, vars: { ms } };
  }
  if (result.outcome === "partial") {
    const component = result.browserTools === "missing-component" ? t("settings.test.component.mcp") : t("settings.test.component.browserTools");
    return { kind: "partial", key: "settings.test.partial", vars: { ms, component } };
  }
  if (result.start !== "ok") return { kind: "failed", key: "settings.test.failed.start", vars: {} };
  if (result.keyHint !== undefined) return { kind: "failed", key: "settings.test.failed.key", vars: { variable: result.keyHint } };
  if (!result.model.answered) {
    const timedOut = /time.?out|timed out|no answer within/iu.test(result.model.reason);
    return timedOut
      ? { kind: "failed", key: "settings.test.failed.timeout", vars: { seconds: TEST_TIMEOUT_SECONDS } }
      : { kind: "failed", key: "settings.test.failed.model", vars: {} };
  }
  return { kind: "failed", key: "settings.test.failed.other", vars: {} };
}
