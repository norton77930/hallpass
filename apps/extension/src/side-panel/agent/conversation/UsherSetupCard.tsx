import { useEffect, useId, useState, type ReactElement } from "react";
import type { ConversationAgent, ConversationAgentAvailability } from "@hallpass/contracts";
import { agentEntryOf, downloadSizeOf } from "../../../agent-entries.js";
import { etaText, progressText } from "../../../settings/agents/InstallProgress.js";
import type { SendCommand } from "../AgentShell.js";

type T = (key: string) => string;

/**
 * 044 R-596, data-model.md "First-open card states": what the new conversation's middle shows while Usher
 * cannot start. Exactly one state, derived from Usher's availability, its install state and the panel's
 * consent; `undefined` means no card - Usher is ready, or the worker has not reported it yet.
 */
export type UsherCardState =
  | "needs-download-consent"
  | "needs-download"
  | "downloading"
  | "download-failed"
  | "needs-sign-in"
  | "checking";

/** Install phases that mean a download is under way (R-375): the broker's file, or the live overview. */
const RUNNING = new Set(["preparing", "downloading", "finishing"]);
const FAILED = new Set(["failed", "interrupted", "cancelled"]);

/** The broker's check ran after the download ended (both absent or unreadable times count as not yet). */
function checkedSince(checkedAt: string | undefined, endedAt: string | undefined): boolean {
  if (checkedAt === undefined || endedAt === undefined) return false;
  return Date.parse(checkedAt) >= Date.parse(endedAt);
}

export function usherCardState(entry: ConversationAgentAvailability | undefined, consented: boolean): UsherCardState | undefined {
  if (entry === undefined || entry.availability === "ready") return undefined;
  // A check still under way (042 `checking`, a slow answer asked again in the background) is no "no" yet.
  if (entry.availability === "checking") return "checking";
  if (entry.availability === "needs-sign-in") return "needs-sign-in";
  const phase = entry.install?.phase;
  if (entry.installing !== undefined || (phase !== undefined && RUNNING.has(phase))) return "downloading";
  if (phase !== undefined && FAILED.has(phase)) return "download-failed";
  // The download ended; the broker's re-check says what is next (sign-in, or ready). A stored `done` outlives
  // the install tree, so it only means "checking" until a check ran after the download ended; after that
  // the availability stands and the card offers the download again (FR-635a).
  if (phase === "done" && !checkedSince(entry.checkedAt, entry.install?.endedAt)) return "checking";
  return consented ? "needs-download" : "needs-download-consent";
}

function CheckMark(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

type StepStatus = "current" | "done" | "later";

function Step(props: { n: number; status: StepStatus; title: string; failed?: boolean; children?: React.ReactNode }): ReactElement {
  return (
    <li className="agent-usher-step" data-step={props.n} data-status={props.status} {...(props.status === "current" ? { "aria-current": "step" as const } : {})}>
      <span className="agent-usher-mark" aria-hidden="true">
        {props.status === "done" ? <CheckMark /> : props.n}
      </span>
      <div className="agent-usher-step-body">
        <h3 {...(props.failed === true ? { "data-failed": "" } : {})}>{props.title}</h3>
        {props.children}
      </div>
    </li>
  );
}

/** The side panel's words over the settings page's pure estimate helpers (`etaText` asks for two keys). */
const etaIn = (install: ConversationAgentAvailability["install"], t: T): string =>
  etaText(install, (key, vars) =>
    key === "settings.progress.timeLeftShort"
      ? t("conversation.usher.eta.short")
      : t("conversation.usher.eta.minutes").replace("{minutes}", () => String(vars?.minutes ?? 1)),
  );

function Progress(props: { install: ConversationAgentAvailability["install"]; label: string; t: T }): ReactElement {
  const { t } = props;
  const { percent } = progressText(props.install);
  const eta = etaIn(props.install, t);
  const line =
    percent === undefined
      ? t("conversation.usher.progress.preparing")
      : eta === ""
        ? t("conversation.usher.progress.percent").replace("{percent}", () => String(percent))
        : t("conversation.usher.progress.line").replace("{percent}", () => String(percent)).replace("{eta}", () => eta);
  return (
    <div className="agent-usher-progress">
      <p className="agent-usher-progress-line">{line}</p>
      <div
        className="agent-usher-bar"
        role="progressbar"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === undefined ? {} : { "aria-valuenow": percent })}
        aria-valuetext={line}
      >
        <div className="agent-usher-bar-fill" style={{ width: `${percent ?? 0}%` }} />
      </div>
    </div>
  );
}

function CopyButton(props: { text: string; t: T }): ReactElement {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => {
        // A panel that may not write to the clipboard simply stays "Copy": the command is on screen to select.
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(props.text))
          .then(() => setCopied(true))
          .catch(() => undefined);
      }}
    >
      {copied ? props.t("conversation.usher.copied") : props.t("conversation.usher.copy")}
    </button>
  );
}

/**
 * 044 US2, FR-635 - FR-638, R-596 (the owner's variant A): one card in the welcome's place that lists both
 * steps - download Usher, then give it a model key - marks the current one with a filled number, leaves the
 * later one grey with no button and shows a finished one as done. Every button sends one command the panel
 * port already carries; the card ends with the MCP pointer. No height cap: the middle area is the one
 * scroll area.
 */
export function UsherSetupCard(props: {
  agent: ConversationAgent;
  state: UsherCardState;
  entry: ConversationAgentAvailability | undefined;
  t: T;
  send: SendCommand;
}): ReactElement {
  const { t, state, agent, send } = props;
  const titleId = useId();
  const size = downloadSizeOf(agent) ?? "";
  const command = agentEntryOf(agent)?.signIn.command;
  const install = (): void => send({ type: "ui.conversation.install", payload: { agent } });
  const checkAgain = (): void => send({ type: "ui.conversation.check-agents", payload: { agent } });
  const phase = props.entry?.install?.phase;
  const failedKey = phase === "interrupted" || phase === "cancelled" ? phase : "failed";

  const downloadStep = ((): ReactElement | null => {
    switch (state) {
      case "needs-download-consent":
      case "needs-download":
        return (
          <Step n={1} status="current" title={t("conversation.usher.step1.download").replace("{size}", () => size)}>
            <p>{t("conversation.usher.step1.body")}</p>
            <div className="agent-prompt-actions">
              {state === "needs-download-consent" ? (
                <button
                  type="button"
                  className="agent-primary"
                  onClick={() => {
                    // The one-time consent on the owner's press, then the download it allows.
                    send({ type: "ui.conversation.consent", payload: { granted: true } });
                    install();
                  }}
                >
                  {t("conversation.usher.allowDownload")}
                </button>
              ) : (
                <button type="button" className="agent-primary" onClick={install}>
                  {t("conversation.usher.download")}
                </button>
              )}
            </div>
          </Step>
        );
      case "downloading":
        return (
          <Step n={1} status="current" title={t("conversation.usher.downloading")}>
            <Progress install={props.entry?.install} label={t("conversation.usher.downloading")} t={t} />
            <div className="agent-prompt-actions">
              <button type="button" onClick={() => send({ type: "ui.conversation.install-cancel", payload: { agent } })}>
                {t("conversation.usher.cancel")}
              </button>
            </div>
          </Step>
        );
      case "download-failed":
        return (
          <Step n={1} status="current" failed title={t("conversation.usher.failed.title")}>
            <p>{t(`conversation.usher.failed.${failedKey}`)}</p>
            <div className="agent-prompt-actions">
              <button type="button" className="agent-primary" onClick={install}>
                {t("conversation.usher.tryAgain")}
              </button>
              <button type="button" onClick={() => send({ type: "ui.agent.open-settings", payload: { route: `#agents/${agent}` } })}>
                {t("conversation.usher.details")}
              </button>
            </div>
          </Step>
        );
      case "needs-sign-in":
        return <Step n={1} status="done" title={t("conversation.usher.done")} />;
      case "checking":
        return null;
    }
  })();

  const keyStep =
    state === "checking" ? null : state === "needs-sign-in" ? (
      <Step n={2} status="current" title={t("conversation.usher.step2.title")}>
        <p>{t("conversation.usher.step2.body")}</p>
        {command === undefined ? null : <pre className="agent-usher-command"><code>{command}</code></pre>}
        <div className="agent-prompt-actions">
          {command === undefined ? null : <CopyButton text={command} t={t} />}
          <button type="button" className="agent-primary" onClick={checkAgain}>
            {t("conversation.usher.checkAgain")}
          </button>
        </div>
      </Step>
    ) : (
      // Not yet: grey, and no button - nothing here can be done before the download.
      <Step n={2} status="later" title={t("conversation.usher.step2.title")}>
        <p>{t("conversation.usher.step2.later")}</p>
      </Step>
    );

  return (
    <section className="agent-usher-card" data-usher-card={state} aria-labelledby={titleId}>
      <h2 id={titleId}>{t("conversation.usher.title")}</h2>
      {state === "checking" ? (
        <div className="agent-usher-checking" aria-live="polite">
          <p>{t("conversation.usher.checking")}</p>
          <div className="agent-prompt-actions">
            <button type="button" className="agent-primary" onClick={checkAgain}>
              {t("conversation.usher.checkAgain")}
            </button>
          </div>
        </div>
      ) : (
        <ol className="agent-usher-steps">
          {downloadStep}
          {keyStep}
        </ol>
      )}
      <div className="agent-usher-mcp">
        <h3>{t("conversation.setup.mcp.title")}</h3>
        <p>{t("conversation.setup.mcp.body")}</p>
        <div className="agent-prompt-actions">
          <button type="button" onClick={() => send({ type: "ui.agent.open-settings", payload: { route: "#sites" } })}>
            {t("conversation.mcpRoute.link")}
          </button>
        </div>
      </div>
    </section>
  );
}
