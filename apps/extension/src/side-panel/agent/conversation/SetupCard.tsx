import { useId, type ReactElement } from "react";
import type { ConversationAgent, ConversationAgentAvailability } from "@hallpass/contracts";
import { notReadyReason } from "./not-ready.js";

type T = (key: string) => string;

/** One offered agent as the setup card lists it: its name, the worker's report and the entry's next step. */
export type SetupAgent = {
  agent: ConversationAgent;
  name: string;
  /** The worker's entry for the agent; absent until it has reported it. */
  entry: ConversationAgentAvailability | undefined;
  /** What the owner does to sign in, from the agent's entry (said when the agent needs it). */
  signInStep: string | undefined;
};

/**
 * 042 US3, FR-599, R-560: no offered agent is ready, so the panel says how to get one going - one card
 * naming both routes. The side-panel route lists each offered agent with why it cannot start and, for
 * one that needs to sign in, the entry's next step; the settings page has its card. The MCP route is
 * for an agent in a terminal: it needs no side-panel agent at all. Built from the card the panel
 * already uses when an agent cannot start (`NotReadyCard`): same section, same buttons.
 */
export function SetupCard(props: {
  agents: readonly SetupAgent[];
  t: T;
  /** The settings page at the agents section. */
  onOpenSettings: () => void;
  /** The settings page at the outside agents - where terminal agents are paired. */
  onOpenMcpRoute: () => void;
}): ReactElement {
  const { t } = props;
  const titleId = useId();
  const panelId = useId();
  const mcpId = useId();
  return (
    <section className="agent-page agent-conversation-setup" data-setup="no-agent" aria-labelledby={titleId}>
      <h2 id={titleId}>{t("conversation.setup.title")}</h2>
      <h3 id={panelId}>{t("conversation.setup.panel.title")}</h3>
      <p>{t("conversation.setup.panel.lead")}</p>
      <ul aria-labelledby={panelId} className="agent-conversation-setup-agents">
        {props.agents
          .filter((item) => item.entry?.availability !== "ready")
          .map((item) => (
          <li key={item.agent} data-agent={item.agent}>
            <span>{notReadyReason(item.entry, item.name, t) ?? notReadyReason(undefined, item.name, t)}</span>
            {item.entry?.availability === "needs-sign-in" && item.signInStep !== undefined ? (
              <>
                {" "}
                <span>{item.signInStep}</span>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="agent-prompt-actions">
        <button type="button" className="agent-primary" onClick={props.onOpenSettings}>
          {t("conversation.agentMenu.openSettings")}
        </button>
      </div>
      <h3 id={mcpId}>{t("conversation.setup.mcp.title")}</h3>
      <p>{t("conversation.setup.mcp.body")}</p>
      <div className="agent-prompt-actions">
        <button type="button" onClick={props.onOpenMcpRoute}>
          {t("conversation.mcpRoute.link")}
        </button>
      </div>
    </section>
  );
}
