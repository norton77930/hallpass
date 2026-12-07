import { useEffect, useRef, useState, type ReactElement } from "react";
import type { ConversationAgent } from "@hallpass/contracts";
import { agentOrder, agentState, needsAttention } from "../agent-model.js";
import { useSettings } from "../context.js";
import type { SettingsRoute } from "../routes.js";
import { AgentCard } from "./AgentCard.js";

/**
 * 024 FR-376, FR-377, T757: the Agents section - what the helper cannot say is told first (the page
 * still opens), then one collapsible card per offered agent. A card starts open when its agent needs a
 * download or carries a warning, as it is first seen; after that only the owner (or a `#agents/<agent>`
 * route) opens or closes it, so a projection never moves a card under their hands.
 *
 * 044 US3, D-044-8, FR-639: the side panel runs Usher alone, so there is one card - no Make default, no
 * Enabled switch.
 *
 * 047 R-617: this is the top of the Usher tab. The MCP-route note (044 FR-640) became the Outside agents
 * tab's description, and the agent skill moved to that tab.
 */
export function AgentsSection(props: { route: SettingsRoute }): ReactElement {
  const { state, t, run, nameOf } = useSettings();
  const initial = useRef<Partial<Record<ConversationAgent, boolean>>>({});
  const [chosen, setChosen] = useState<Partial<Record<ConversationAgent, boolean>>>({});
  const discs = useRef<Partial<Record<ConversationAgent, HTMLButtonElement | null>>>({});

  const entries = agentOrder().flatMap((agent) => {
    const entry = state.agents.find((item) => item.agent === agent);
    return entry === undefined ? [] : [entry];
  });
  for (const entry of entries) {
    // 042 `checking` is no state yet: the card's open state is taken from its first answer.
    if (initial.current[entry.agent] === undefined && entry.availability !== "checking") {
      initial.current[entry.agent] = needsAttention(agentState(entry, nameOf(entry.agent)));
    }
  }

  // `#agents/<agent>`: open that card, bring it into view and put the focus on its name.
  const routed = props.route.agent;
  useEffect(() => {
    if (routed === undefined) return;
    setChosen((current) => ({ ...current, [routed]: true }));
    const disc = discs.current[routed];
    disc?.scrollIntoView?.({ block: "start" });
    disc?.focus({ preventScroll: true });
  }, [routed]);

  const helperProblem = state.agentsUnavailable !== undefined || state.bridge !== "connected";
  return (
    <>
      {state.agentsUnavailable === "platform-unsupported" ? (
        // 028 FR-437: not a fault to retry - side-panel agents are Windows-only for now.
        <div className="note info" role="status">
          <div className="notes">
            <h3>{t("settings.helper.windowsOnlyTitle")}</h3>
            <p>{t("settings.helper.windowsOnlyBody")}</p>
          </div>
        </div>
      ) : helperProblem ? (
        <div className="note warn helper-missing" role="status">
          <div className="notes">
            <h3>{t(state.agentsUnavailable === "host-outdated" ? "settings.connection.helperNeedsUpdate" : "settings.helper.missingTitle")}</h3>
            <p>{t(state.agentsUnavailable === "host-outdated" ? "settings.helper.needsUpdate" : "settings.helper.missingBody")}</p>
            <div>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void run({ type: "ui.conversation.check-agents", payload: {} });
                }}
              >
                {t("settings.helper.retry")}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="cards">
          {entries.map((entry) => (
            <AgentCard
              key={entry.agent}
              ref={(element) => {
                discs.current[entry.agent] = element;
              }}
              agent={entry.agent}
              entry={entry}
              open={chosen[entry.agent] ?? initial.current[entry.agent] ?? false}
              onToggle={() => setChosen((current) => ({ ...current, [entry.agent]: !(current[entry.agent] ?? initial.current[entry.agent] ?? false) }))}
            />
          ))}
        </div>
      )}
    </>
  );
}
