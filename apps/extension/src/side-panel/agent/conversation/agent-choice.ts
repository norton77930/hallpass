import type { AgentChoices, ConversationAgent, ConversationAgentAvailability } from "@hallpass/contracts";
import { firstOpenAgents, offeredAgents } from "../../../agent-entries.js";

/**
 * 024 FR-384, D-024-2, D-024-3, R-380: which agents the picker offers and which one a new conversation
 * starts on.
 *
 * Both come from the worker's `conversation.choices` (AgentChoices, kept per browser and set on the
 * settings page); the panel remembers nothing of its own any more (the 020 "agent used last" is gone,
 * the worker seeded the default from it once). A projection without `choices` - a worker from before
 * 024 - offers every agent, so the picker never goes empty on an older pair.
 *
 * 042 R-553, R-554: the agents are the shipped entries that are not retired, in entry order; a retired
 * agent (Codex, DeepSeek) is never listed, whatever an older record says.
 */

/** The enabled, offered agents, in entry order. */
export function enabledAgents(choices: AgentChoices | undefined): ConversationAgent[] {
  return offeredAgents().filter((agent) => choices === undefined || choices.enabled[agent] === true);
}

/**
 * The agent a new conversation starts on: the owner's default; with no default, the first enabled
 * first-open candidate (042 FR-599, R-560: ready or not - when it is not ready the panel shows the setup
 * card and the owner picks another agent; a candidate still `checking` is not a "no" and is chosen before a
 * later ready one), else the first enabled agent that is ready, else the first
 * enabled one, else the first offered agent (nothing is enabled, and the composer says so). A default whose agent has stopped being ready is kept, not replaced - the composer
 * then says why it cannot send (data-model "Readiness changes later").
 */
export function startingAgent(
  choices: AgentChoices | undefined,
  agents: readonly ConversationAgentAvailability[],
): ConversationAgent {
  if (choices?.default != null && offeredAgents().includes(choices.default)) return choices.default;
  const enabled = enabledAgents(choices);
  const is = (agent: ConversationAgent, ...states: ConversationAgentAvailability["availability"][]) =>
    agents.some((entry) => entry.agent === agent && states.includes(entry.availability));
  const candidates = enabled.filter((agent) => firstOpenAgents().includes(agent));
  // 042 `checking`: a candidate whose check has not answered is not "no" - it is chosen, and shows its
  // not-ready line until it answers; only a candidate that has answered "no" is passed over.
  const decided = candidates.find((agent) => is(agent, "ready", "checking"));
  return decided ?? candidates[0] ?? enabled.find((agent) => is(agent, "ready")) ?? enabled[0] ?? offeredAgents()[0]!;
}
