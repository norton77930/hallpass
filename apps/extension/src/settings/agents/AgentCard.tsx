import { forwardRef, useId, type ReactElement, type Ref } from "react";
import { AGENT_VERSION_RETRY_BOUND_MS, type ConversationAgent, type ConversationAgentAvailability } from "@hallpass/contracts";
import {
  AGENT_DOWNLOAD_MINUTES,
  downloadSizeOf,
  agentState,
  agentWarnings,
  downloadKind,
  isReadyState,
  toolsStatus,
  type AgentState,
  type ToolsStatus,
} from "../agent-model.js";
import { signInStepOf } from "../../agent-entries.js";
import { useSettings } from "../context.js";
import { Avatar, Mark, Switch, type MarkKind } from "../parts.js";
import { AgentTest } from "./AgentTest.js";
import { InstallProgress, MiniProgress } from "./InstallProgress.js";

const STATE_BADGE: Record<AgentState, string> = {
  ready: "ok",
  readyWarnings: "warn",
  needsDownload: "action",
  downloading: "busy",
  notInstalled: "off",
  needsSignIn: "action",
  checking: "busy",
};

/** The tools status of the card's check row and of the Browser tools table: one mark and one message each. */
export const TOOLS_STATUS_VIEW: Record<ToolsStatus, { mark: MarkKind; key: string }> = {
  available: { mark: "ok", key: "settings.toolStatus.available" },
  needsComponent: { mark: "warn", key: "settings.toolStatus.needsComponent" },
  notSupported: { mark: "muted", key: "settings.toolStatus.notSupported" },
  afterHelper: { mark: "muted", key: "settings.toolStatus.afterHelper" },
  unknown: { mark: "muted", key: "settings.toolStatus.afterHelper" },
};

/**
 * 024 FR-377, FR-378, D-024-7: one agent as a collapsible card - a row when closed (name, state, and
 * while relevant a small bar or the warning count), its details when open. The name is the disclosure
 * button. 044 D-044-8: there is one agent, so the card has no Make default and no Enabled switch.
 */
export const AgentCard = forwardRef(function AgentCard(
  props: {
    agent: ConversationAgent;
    entry: ConversationAgentAvailability;
    open: boolean;
    onToggle: () => void;
  },
  disclosure: Ref<HTMLButtonElement>,
): ReactElement {
  const { agent, entry, open } = props;
  const { t, nameOf } = useSettings();
  const name = nameOf(agent);
  const kind = agentState(entry, name);
  const warnings = agentWarnings(entry, name);
  const ids = { body: useId(), heading: useId(), consent: useId() };
  const warned = warnings.length;

  const meta = entry.version === undefined ? "—" : `v${entry.version}`;

  return (
    <article
      className={`acard${open ? " is-open" : ""}`}
      aria-labelledby={ids.heading}
      data-agent={agent}
      data-state={kind}
    >
      <div className="acard-head">
        <Avatar agent={agent} name={name} />
        <h3 className="acard-name" id={ids.heading}>
          <button
            ref={disclosure}
            type="button"
            className="disc"
            aria-expanded={open}
            aria-controls={ids.body}
            data-fid={`disc-${agent}`}
            onClick={props.onToggle}
          >
            <span className="chev" aria-hidden="true" />
            <span>{name}</span>
            <span className="sr-only">, {t("settings.card.details")}</span>
          </button>
        </h3>
        <span className={`badge ${STATE_BADGE[kind]}`}>{t(`settings.state.${kind}`)}</span>
      </div>
      {open || (kind !== "downloading" && warned === 0) ? null : (
        <div className="acard-sub">
          {kind === "downloading" ? <MiniProgress agent={agent} name={name} install={entry.install} t={t} /> : null}
          {warned === 0 ? null : (
            <span className="acard-warn">
              <span aria-hidden="true">!</span> {t(warned === 1 ? "settings.card.warningsOne" : "settings.card.warnings", { count: warned })}
            </span>
          )}
        </div>
      )}
      <div className="acard-body" id={ids.body} role="region" aria-labelledby={ids.heading} hidden={!open}>
        {open ? <CardBody agent={agent} entry={entry} kind={kind} meta={meta} consentId={ids.consent} /> : null}
      </div>
    </article>
  );
});

function CardBody(props: {
  agent: ConversationAgent;
  entry: ConversationAgentAvailability;
  kind: AgentState;
  meta: string;
  consentId: string;
}): ReactElement {
  const { agent, entry, kind } = props;
  const { state: projection, t, nameOf } = useSettings();
  const name = nameOf(agent);
  const warnings = agentWarnings(entry, name);
  return (
    <>
      <p className="meta">{props.meta}</p>
      {kind === "downloading" ? <InstallProgress agent={agent} name={name} install={entry.install} t={t} /> : null}
      <Notes agent={agent} entry={entry} kind={kind} warnings={warnings} />
      <Checks agent={agent} entry={entry} kind={kind} />
      <div className="divider" />
      <div className="card-actions">
        <PrimaryAction agent={agent} entry={entry} kind={kind} consent={projection.consent === "granted"} consentId={props.consentId} />
      </div>
      <AgentTest agent={agent} entry={entry} available={isReadyState(kind)} />
    </>
  );
}

function Notes(props: {
  agent: ConversationAgent;
  entry: ConversationAgentAvailability;
  kind: AgentState;
  warnings: ReturnType<typeof agentWarnings>;
}): ReactElement | null {
  const { agent, entry, kind } = props;
  const { t, nameOf, locale } = useSettings();
  const name = nameOf(agent);
  const infos: string[] = [];
  const bad: string[] = [];
  if (kind === "needsDownload") {
    infos.push(
      downloadKind(agent) === "helper"
        ? t("settings.note.helperWhy", { agent: name, size: downloadSizeOf(agent) ?? "" })
        : t("settings.note.notInstalled", { size: downloadSizeOf(agent) ?? "", estimate: AGENT_DOWNLOAD_MINUTES }),
    );
  }
  if (kind === "needsDownload") {
    if (entry.install?.phase === "interrupted") infos.push(t("settings.progress.interrupted"));
    if (entry.install?.phase === "failed") {
      bad.push(t("settings.progress.failed", { reason: entry.install.error ?? t("settings.error.generic") }), t("settings.progress.failedHint"));
    }
  }
  if (kind === "notInstalled") {
    if (entry.availability === "version-problem" && entry.versionTimedOut === true && entry.versionRetried === true) {
      // #25: the background retry timed out as well - say why it may be, and what to do.
      infos.push(t("settings.warning.versionBusy", { agent: name, seconds: AGENT_VERSION_RETRY_BOUND_MS / 1000 }));
    } else if (entry.availability === "version-problem" && entry.versionTimedOut === true) {
      // 024 R-374: a slow `--version` is not one that printed no version; the broker retries it.
      infos.push(t("settings.warning.versionTimedOut", { agent: name }));
    } else if (entry.availability === "version-problem") {
      infos.push(entry.version === undefined || entry.detail === undefined ? t("settings.warning.versionUnreadable", { agent: name }) : entry.detail);
    } else {
      infos.push(t("settings.note.programMissing", { agent: name }));
    }
  }
  // 042: still being checked - a slow `--version` says why (the broker asked it again in the background).
  if (kind === "checking" && entry.versionTimedOut === true) {
    infos.push(t("settings.warning.versionTimedOut", { agent: name }));
  }
  // 042 R-559, FR-593: the entry's own step, the text the side panel's cards give for the same state.
  if (kind === "needsSignIn") {
    const step = signInStepOf(agent, locale);
    if (step !== undefined) infos.push(step);
  }
  if (infos.length === 0 && bad.length === 0 && props.warnings.length === 0) return null;
  return (
    <div className="notes">
      {infos.map((text) => (
        <p key={text} className="note info">
          {text}
        </p>
      ))}
      {bad.map((text) => (
        <p key={text} className="note bad">
          {text}
        </p>
      ))}
      {props.warnings.map((warning) => (
        <p key={warning.key} className="note warn">
          <span className="mark" aria-hidden="true">
            !
          </span>
          <span>{t(warning.key, warning.vars)}</span>
        </p>
      ))}
    </div>
  );
}

/** FR-378: the checks - from the local check only (FR-397). */
function Checks(props: { agent: ConversationAgent; entry: ConversationAgentAvailability; kind: AgentState }): ReactElement {
  const { agent, entry, kind } = props;
  const { t } = useSettings();
  // A program that needs sign-in is there; only what it is signed in to is missing.
  const ready = isReadyState(kind) || kind === "needsSignIn";
  const version: { mark: MarkKind; text: string } = entry.version === undefined ? { mark: "muted", text: "—" } : { mark: "ok", text: entry.version };

  let prereq: { mark: MarkKind; text: string };
  if (downloadKind(agent) === "agent") {
    prereq = ready ? { mark: "ok", text: t("settings.check.nothingNeeded") } : { mark: "muted", text: t("settings.check.afterDownload") };
  } else if (ready) {
    prereq = { mark: "ok", text: t("settings.check.helperInstalled") };
  } else if (kind === "needsDownload") {
    prereq = { mark: "bad", text: t("settings.check.helperMissing") };
  } else {
    // Only an agent that needs the download is missing the helper; a missing program waits for it.
    prereq = { mark: "muted", text: t("settings.check.afterDownload") };
  }

  const model: { mark: MarkKind; text: string } =
    entry.lastTest === undefined
      ? { mark: "muted", text: t("settings.check.modelNotChecked") }
      : entry.lastTest.model.answered
        ? { mark: "ok", text: t("settings.check.modelAnswered") }
        : { mark: "bad", text: t("settings.check.modelFailed") };

  const tools = TOOLS_STATUS_VIEW[toolsStatus(entry)];
  const chips: Array<[string, boolean | undefined]> = [
    [t("settings.attach.images"), entry.accepts?.image],
    // 042 R-568: Hallpass puts a tab's text, and a text file's, into the prompt itself, so neither depends on what the agent takes.
    [t("settings.attach.tab"), true],
    [t("settings.attach.files"), true],
  ];

  return (
    <dl className="checks">
      <Row label={t("settings.check.version")} mark={version.mark} text={version.text} />
      <Row label={t("settings.check.prereq")} mark={prereq.mark} text={prereq.text} />
      <Row label={t("settings.check.model")} mark={model.mark} text={model.text} />
      <Row label={t("settings.check.tools")} mark={tools.mark} text={t(tools.key)} />
      <dt>{t("settings.check.attach")}</dt>
      <dd>
        {entry.accepts === undefined ? (
          <span className="meta">{t("settings.attach.unknown")}</span>
        ) : (
          chips.map(([label, accepted]) => (
            <span key={label} className={`chip${accepted === true ? "" : " no"}`}>
              <span aria-hidden="true">{accepted === true ? "✓ " : "✕ "}</span>
              {label}
              <span className="sr-only">: {t(accepted === true ? "settings.attach.accepted" : "settings.attach.refused")}</span>
            </span>
          ))
        )}
      </dd>
    </dl>
  );
}

function Row(props: { label: string; mark: MarkKind; text: string }): ReactElement {
  return (
    <>
      <dt>{props.label}</dt>
      <dd>
        <Mark kind={props.mark} />
        <span>{props.text}</span>
      </dd>
    </>
  );
}

/**
 * FR-379, FR-380, FR-299: Download / Cancel / Try again from the card; Check again where there is
 * nothing for Hallpass to download (a program that is missing, or one still to be signed in to). With
 * the side-panel-agent switch off the broker refuses an install (FR-299), so the card offers the switch
 * first and the download waits for it; with it on, the download needs nothing else (044 D-044-8).
 */
function PrimaryAction(props: {
  agent: ConversationAgent;
  entry: ConversationAgentAvailability;
  kind: AgentState;
  consent: boolean;
  consentId: string;
}): ReactElement | null {
  const { agent, entry, kind } = props;
  const { t, run, notify, latest } = useSettings();
  if (kind === "downloading") {
    return (
      <button
        type="button"
        className="btn"
        data-fid={`cancel-${agent}`}
        onClick={() => {
          void run({ type: "ui.conversation.install-cancel", payload: { agent } }, () => notify(t("settings.toast.downloadCancelled")));
        }}
      >
        {t("settings.action.cancel")}
      </button>
    );
  }

  const checkAgain = (
    <button
      type="button"
      className="btn quiet"
      data-fid={`recheck-${agent}`}
      onClick={() => {
        const before = JSON.stringify({ ...entry, checkedAt: undefined });
        void run({ type: "ui.conversation.check-agents", payload: { agent } }, () => {
          const now = latest().agents.find((item) => item.agent === agent);
          const changed = now !== undefined && JSON.stringify({ ...now, checkedAt: undefined }) !== before;
          notify(t(changed ? "settings.notice.checkedChanged" : "settings.notice.checked"));
        });
      }}
    >
      {t("settings.action.checkAgain")}
    </button>
  );

  if (kind === "needsDownload") {
    const retry = entry.install?.phase === "failed" || entry.install?.phase === "interrupted";
    return (
      <>
        {props.consent ? null : (
          <div className="consent-gate">
            <Switch
              checked={false}
              label={t("settings.tools.switchTitle")}
              describedBy={props.consentId}
              onChange={() => {
                void run({ type: "ui.conversation.consent", payload: { granted: true } });
              }}
            >
              {t("settings.tools.switchTitle")}
            </Switch>
            <span id={props.consentId} className="meta">
              {t("settings.tools.switchDesc")}
            </span>
          </div>
        )}
        <button
          type="button"
          className="btn primary"
          disabled={!props.consent}
          aria-describedby={props.consent ? undefined : props.consentId}
          data-fid={`download-${agent}`}
          onClick={() => {
            void run({ type: "ui.conversation.install", payload: { agent } });
          }}
        >
          {retry
            ? t("settings.action.tryAgain")
            : downloadKind(agent) === "helper"
              ? t("settings.action.downloadHelper", { size: downloadSizeOf(agent) ?? "" })
              : t("settings.action.downloadAgent", { size: downloadSizeOf(agent) ?? "" })}
        </button>
      </>
    );
  }
  // #94: a card still reading Checking offers it too - a check that is slow to answer is the one to ask again.
  if (kind === "notInstalled" || kind === "needsSignIn" || kind === "checking") return checkAgain;
  return null;
}
