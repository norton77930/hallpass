import { panelAgentEntry, panelAgents, type ConversationAgent, type PanelAgentEntry, type PanelAgentId } from "@hallpass/contracts";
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

/** The entry of `agent`, or `undefined` for an id no entry describes. */
export function agentEntryOf(agent: string): PanelAgentEntry | undefined {
  try {
    return panelAgentEntry(agent as PanelAgentId);
  } catch {
    return undefined;
  }
}

/** The agent's name in the locale; the id itself when no entry describes it. */
export function agentNameOf(agent: string, locale: string): string {
  return agentEntryOf(agent)?.names[selectLocale(locale)] ?? agent;
}

/** One character, on the conversation drawer's rows; decoration only. */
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

/** The terminal command that gives the agent a new key (the same in every locale); `undefined` when the entry has none. */
export function signInCommandOf(agent: string): string | undefined {
  return agentEntryOf(agent)?.signIn.command;
}

/** For the owner's eyes ("60 MB"); `undefined` for an agent Hallpass downloads nothing for. */
export function downloadSizeOf(agent: string): string | undefined {
  const obtain = agentEntryOf(agent)?.obtain;
  return obtain === undefined || obtain.kind === "installed" ? undefined : obtain.downloadSize;
}
