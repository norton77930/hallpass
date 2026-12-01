import { useEffect, useRef, useState, type ReactElement } from "react";
import type { ConversationAgent } from "@hallpass/contracts";
import { agentOrder, agentState, needsAttention } from "../agent-model.js";
import { useSettings } from "../context.js";
import type { SettingsRoute } from "../routes.js";
import { AgentCard } from "./AgentCard.js";
import { SkillSection } from "./SkillSection.js";

/**
 * 024 FR-376, FR-377, T757: the Agents section - what the helper cannot say is told first (the page
 * still opens), then one collapsible card per offered agent. A card starts open when its agent needs a
 * download or carries a warning, as it is first seen; after that only the owner (or a `#agents/<agent>`
 * route) opens or closes it, so a projection never moves a card under their hands.
 *
 * 044 US3, D-044-8, FR-639, FR-640: the side panel runs Usher alone, so there is one card - no Make
 * default, no Enabled switch - and a short note that coding agents reach Hallpass over MCP, with the
 * button to the pairing steps.
 */
export function AgentsSection(props: { route: SettingsRoute }): ReactElement {
  const { state, t, run, nameOf, navigate } = useSettings();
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
      {/* 044 FR-640: coding agents in a terminal or an editor use Hallpass over MCP, paired under Sites & permissions. */}
      <div className="note info" data-note="mcp-route">
        <div className="notes">
          <p>{t("settings.agents.mcpNote")}</p>
          <div>
            <button type="button" className="btn" onClick={() => navigate({ section: "sites" })}>
              {t("settings.agents.mcpLink")}
            </button>
          </div>
        </div>
      </div>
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
      {/* 026: only while a helper of this release reports the folders. */}
      {!helperProblem && state.skills !== undefined ? <SkillSection skills={state.skills} /> : null}
    </>
  );
}
