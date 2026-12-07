import { useEffect, useState, type ReactElement } from "react";
import type { AgentBridgeDiagnostics } from "@hallpass/contracts";
import { lookup } from "../../locales/catalog.js";
import { mcpSetupTexts } from "../../ui-shared/mcp-setup.js";

/**
 * The one page shown while nothing can be done (006 FR-082, D-006-3): what happened, what to do,
 * a retry, and the technical facts folded away.
 *
 * Three copy variants on one layout. `not-paired` is a browser no agent has ever paired with, whatever
 * the link is doing - the owner's next step is to start an agent, not to retry a bridge. `bridge-lost`
 * is a paired browser whose link is down, which is the case the retry and the details are for.
 * T607 (Q1): `helper-down` is a browser nobody paired with whose helper (the broker the side panel's
 * own agent runs through) cannot be reached - the panel says that, rather than "no agent is
 * connected", which would send the owner to pair an agent when the helper is what is missing.
 *
 * 047 FR-688, R-619: the page is a centred empty state with the Hallpass mark and exactly one primary
 * button. Where the helper has reported the MCP server's location (FR-693) the `not-paired` page
 * leads with "Copy MCP setup" (the Claude Code command the installer prints) and a quiet "Setup for
 * other clients" (the server definition), with "Check again" beside them as a secondary button. Where
 * it never has, the line says to run the installer and "Check again" is the primary button. The other
 * two variants are about a link that is down, not about an agent to add: "Check again" stays their
 * primary button, and the copy actions, when the location is known, are quiet ones under it.
 */
export type NotConnectedVariant = "not-paired" | "bridge-lost" | "helper-down";

type CopyState = "idle" | "claude" | "definition" | "failed";

/** How long "Copied" stays on screen. */
const COPIED_MS = 2500;

export function NotConnected(props: {
  variant: NotConnectedVariant;
  diagnostics: AgentBridgeDiagnostics;
  locale: string;
  onRetry: () => void;
}): ReactElement {
  const t = (key: string): string => lookup(key, props.locale);
  const { relayPid, recordPath, lastDisconnect, mcpServerPath } = props.diagnostics;
  const [copy, setCopy] = useState<CopyState>("idle");
  const [detailsOpen, setDetailsOpen] = useState(false);

  // The confirmation is a moment, not a state of the page: it goes away by itself. A refusal stays,
  // because the texts it opened under the details are what the owner is now reading.
  useEffect(() => {
    if (copy !== "claude" && copy !== "definition") return undefined;
    const timer = setTimeout(() => {
      setCopy("idle");
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copy]);

  // Literal keys per variant, never a built one: the locale contract test scans the panel's
  // sources for `t("agent.…")` literals, and a key it cannot see is a key it cannot check.
  const words =
    props.variant === "not-paired"
      ? {
          title: t("agent.notPaired.title"),
          body: mcpServerPath !== undefined ? t("agent.notPaired.bodyCopy") : t("agent.notPaired.bodyInstall"),
        }
      : props.variant === "helper-down"
        ? { title: t("agent.helperDown.title"), body: t("agent.helperDown.body") }
        : { title: t("agent.bridgeLost.title"), body: t("agent.bridgeLost.body") };
  const known =
    relayPid !== undefined || recordPath !== undefined || lastDisconnect !== undefined || mcpServerPath !== undefined;
  const texts = mcpServerPath !== undefined ? mcpSetupTexts(mcpServerPath) : undefined;
  const copyLeads = texts !== undefined && props.variant === "not-paired";

  const write = (which: "claude" | "definition"): void => {
    if (texts === undefined) return;
    const text = which === "claude" ? texts.claudeCode : texts.definition;
    // The click is the gesture the clipboard needs. A missing clipboard and a refused write end the same way.
    const refused = (): void => {
      setCopy("failed");
      setDetailsOpen(true);
    };
    try {
      void navigator.clipboard.writeText(text).then(() => {
        setCopy(which);
      }, refused);
    } catch {
      refused();
    }
  };

  const copyClaude = (
    <button
      type="button"
      className={copyLeads ? "agent-primary" : "agent-quiet"}
      data-mcp-setup="claude"
      onClick={() => {
        write("claude");
      }}
    >
      {t("agent.mcpSetup.copyClaude")}
    </button>
  );
  const copyDefinition = (
    <button
      type="button"
      className="agent-quiet"
      data-mcp-setup="definition"
      onClick={() => {
        write("definition");
      }}
    >
      {t("agent.mcpSetup.copyDefinition")}
    </button>
  );
  const checkAgain = (
    <button type="button" className={copyLeads ? undefined : "agent-primary"} onClick={props.onRetry}>
      {t("agent.retry")}
    </button>
  );

  return (
    <section className="agent-page agent-empty" data-variant={props.variant} aria-labelledby="agent-page-title">
      <span className="agent-empty-mark" data-mark="" aria-hidden="true" />
      <h2 id="agent-page-title">{words.title}</h2>
      <p>{words.body}</p>
      <div className="agent-empty-actions">
        {copyLeads ? copyClaude : null}
        {checkAgain}
      </div>
      {texts !== undefined ? (
        <div className="agent-empty-actions">
          {copyLeads ? null : copyClaude}
          {copyDefinition}
        </div>
      ) : null}
      {/* Empty until a copy is pressed; a polite live region so the answer is read out as well as seen. */}
      <p className="agent-empty-status" role="status">
        {copy === "claude" || copy === "definition"
          ? t("agent.mcpSetup.copied")
          : copy === "failed"
            ? t("agent.mcpSetup.copyFailed")
            : null}
      </p>
      {/*
        Collapsed by default: these are the facts the 004 rings keep for a gate, shown so the owner
        can read them out when asking for help, not so they have to read them every time. A refused
        copy opens it, with both texts in it to select by hand.
      */}
      <details
        className="agent-details"
        open={detailsOpen}
        onToggle={(event) => {
          setDetailsOpen(event.currentTarget.open);
        }}
      >
        <summary>{t("agent.details.title")}</summary>
        {known ? (
          <ul>
            {relayPid !== undefined ? <li>{t("agent.details.relayPid").replace("{pid}", String(relayPid))}</li> : null}
            {recordPath !== undefined ? <li>{t("agent.details.recordPath").replace("{path}", () => recordPath)}</li> : null}
            {mcpServerPath !== undefined ? (
              <li>{t("agent.details.mcpServerPath").replace("{path}", () => mcpServerPath)}</li>
            ) : null}
            {lastDisconnect ? <li>{t("agent.details.lastDisconnect").replace("{at}", lastDisconnect.at)}</li> : null}
            {lastDisconnect?.reason !== undefined ? (
              // Chrome's own sentence about the port; a function replacer, so a dollar sign in it is inert.
              <li>{t("agent.details.lastDisconnectReason").replace("{reason}", () => lastDisconnect.reason ?? "")}</li>
            ) : null}
          </ul>
        ) : (
          <p>{t("agent.details.none")}</p>
        )}
        {copy === "failed" && texts !== undefined ? (
          <div className="agent-empty-texts">
            <p>{t("agent.mcpSetup.claudeLabel")}</p>
            <code>{texts.claudeCode}</code>
            <p>{t("agent.mcpSetup.definitionLabel")}</p>
            <code>{texts.definition}</code>
          </div>
        ) : null}
      </details>
    </section>
  );
}
