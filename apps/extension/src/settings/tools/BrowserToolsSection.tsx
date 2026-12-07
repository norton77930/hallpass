import { useId, type ReactElement } from "react";
import { agentOrder, toolsStatus, type ToolsStatus } from "../agent-model.js";
import { TOOLS_STATUS_VIEW } from "../agents/AgentCard.js";
import { useSettings } from "../context.js";
import { Avatar, Mark, Switch } from "../parts.js";

/** 042 R-553: one sentence per status, the same for every agent - what the entry says decides the status. */
const NOTE_KEYS: Record<ToolsStatus, string> = {
  available: "settings.tools.note.attached",
  afterHelper: "settings.tools.note.afterHelper",
  needsComponent: "settings.tools.note.needsComponent",
  notSupported: "settings.tools.note.notSupported",
  unknown: "settings.tools.note.afterHelper",
};

/**
 * 024 FR-386, D-024-13: the one setting of this section is the side-panel switch ("Let side-panel
 * agents use the browser tools"), above a table that only reports - which agent can use the tools and,
 * when it cannot, why. The switch shows what the worker last projected; a press only asks, exactly as
 * the side panel's own switch does, so the two never disagree about the consent.
 *
 * 047 R-617: shown under the Usher card on the Usher tab, with its own heading; the MCP-route pointer opens
 * the Outside agents tab.
 */
export function BrowserToolsSection(): ReactElement {
  const { state, t, run, nameOf, navigate } = useSettings();
  const noteId = useId();
  const headingId = useId();
  const granted = state.consent === "granted";
  const note = state.consent === "granted" ? "settings.tools.switchOn" : state.consent === "withdrawn" ? "settings.tools.switchOff" : "settings.tools.switchUnknown";
  const entries = agentOrder().flatMap((agent) => {
    const entry = state.agents.find((item) => item.agent === agent);
    return entry === undefined ? [] : [entry];
  });
  const helperProblem = state.agentsUnavailable !== undefined || entries.length === 0;

  return (
    <section className="stack narrow tools-section" data-section-body="tools" data-consent={state.consent} aria-labelledby={headingId}>
      <h3 id={headingId}>{t("settings.nav.tools")}</h3>
      <div className="blk">
        <div className="row-item boxed" data-tools-switch-card>
          <span className="grow">
            <strong>{t("settings.tools.switchTitle")}</strong>
            <br />
            <span className="meta">{t("settings.tools.switchDesc")}</span>
            <br />
            <span id={noteId} className="meta">
              {t(note)}
            </span>
          </span>
          <Switch
            checked={granted}
            label={t("settings.tools.switchTitle")}
            describedBy={noteId}
            onChange={(next) => {
              void run({ type: "ui.conversation.consent", payload: { granted: next } });
            }}
          />
        </div>
      </div>
      {helperProblem ? (
        <p className="note warn">{t("settings.helper.missingBody")}</p>
      ) : (
        <table className="tools">
          <thead>
            <tr>
              <th scope="col">{t("settings.tools.col.agent")}</th>
              <th scope="col">{t("settings.tools.col.tools")}</th>
              <th scope="col">{t("settings.tools.col.notes")}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const view = TOOLS_STATUS_VIEW[toolsStatus(entry)];
              return (
                <tr key={entry.agent} data-agent={entry.agent}>
                  <th scope="row">
                    <span className="agent-cell">
                      <Avatar agent={entry.agent} name={nameOf(entry.agent)} size="sm" />
                      {nameOf(entry.agent)}
                    </span>
                  </th>
                  <td>
                    <Mark kind={view.mark} /> {t(view.key)}
                  </td>
                  <td className="meta">{t(NOTE_KEYS[toolsStatus(entry)], { agent: nameOf(entry.agent) })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="meta">{t("settings.tools.readOnly")}</p>
      {/* 042 FR-609, R-565: side-panel agents get no extra MCP servers (spec 027's section is gone); more tools come over the MCP route. */}
      <p className="meta" data-note="mcp-route">
        {t("settings.tools.mcpRoute")}{" "}
        <button type="button" className="btn" onClick={() => navigate({ section: "outside" })}>
          {t("settings.agents.mcpLink")}
        </button>
      </p>
    </section>
  );
}
