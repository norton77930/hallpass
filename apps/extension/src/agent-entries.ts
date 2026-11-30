import { PANEL_AGENT_ENTRIES, panelAgentEntry, panelAgents, type ConversationAgent, type PanelAgentEntry, type PanelAgentId } from "@hallpass/contracts";
import { selectLocale } from "./locales/catalog.js";

/**
 * 042 R-553 (FR-596): the extension's one reading of the shipped agent entries
 * (`packages/contracts/src/panel-agents.ts`). The side panel, the settings page and the worker ask
 * here for an agent's name, mark, notes, download size and next step instead of keeping a table of
 * their own, so an agent added there appears in all of them with no edit in this folder.
 *
 * Every function reads the entries when it is called (never at import), and a stored id with no entry
 * - a conversation written by a later release - gets a neutral answer instead of an exception.
 */

/** The entries the panel and the settings page offer, in entry order (R-554: retired ones are not). */
export function offeredEntries(): readonly PanelAgentEntry[] {
  return panelAgents();
}

/** The ids of the offered entries, in entry order. */
export function offeredAgents(): ConversationAgent[] {
  return offeredEntries().map((entry) => entry.id as ConversationAgent);
}

/**
 * 042 R-560, FR-599: the offered ids a first open may select, in entry order - the entries marked
 * `firstOpen` (locked Claude Code, then Usher once its entry is there). Any other ready agent is chosen
 * by the owner from the picker; the setup card shows while none of these is ready.
 */
export function firstOpenAgents(): ConversationAgent[] {
  return offeredEntries()
    .filter((entry) => entry.firstOpen === true)
    .map((entry) => entry.id as ConversationAgent);
}

/** The entry of `agent`, or `undefined` for an id no entry describes. */
export function agentEntryOf(agent: string): PanelAgentEntry | undefined {
  try {
    return panelAgentEntry(agent as PanelAgentId);
  } catch {
    return undefined;
  }
}

/** R-554: the agent's entry is retired - its conversations stay listed, explained, and cannot continue. */
export function isRetiredAgent(agent: string): boolean {
  return agentEntryOf(agent)?.retired !== undefined;
}

/** The agent's name in the locale; the id itself when no entry describes it. */
export function agentNameOf(agent: string, locale: string): string {
  return agentEntryOf(agent)?.names[selectLocale(locale)] ?? agent;
}

/** One character, in the agent menu and on the drawer's rows; decoration only. */
export function agentMarkOf(agent: string): string {
  return agentEntryOf(agent)?.mark ?? "?";
}

/** The short notes the entry says beside the agent, in the locale. */
export function agentNotesOf(agent: string, locale: string): readonly string[] {
  return agentEntryOf(agent)?.notes[selectLocale(locale)] ?? [];
}

/** What the owner does when the agent is not signed in, in the locale. */
export function signInStepOf(agent: string, locale: string): string | undefined {
  return agentEntryOf(agent)?.signIn.nextStep[selectLocale(locale)];
}

/** 042 R-554: the names, in the locale, of the retired entries - the agents that now reach Hallpass over MCP only. */
export function retiredAgentNames(locale: string): string[] {
  return PANEL_AGENT_ENTRIES.filter((entry: PanelAgentEntry) => entry.retired !== undefined).map((entry) => entry.names[selectLocale(locale)]);
}

/** For the owner's eyes ("60 MB"); `undefined` for an agent Hallpass downloads nothing for. */
export function downloadSizeOf(agent: string): string | undefined {
  const obtain = agentEntryOf(agent)?.obtain;
  return obtain === undefined || obtain.kind === "installed" ? undefined : obtain.downloadSize;
}
