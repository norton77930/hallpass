import { useId, type ReactElement } from "react";
import type { ConversationAgentAvailability } from "@hallpass/contracts";

/**
 * 019 US3, FR-299, FR-302, D-019-5, D-019-7: what the owner sees before an agent's first conversation
 * from the panel.
 *
 * 024 FR-384, D-024-2, D-024-3: a download is not started from a message - an agent that still needs
 * one gets the first-open card (044, `UsherSetupCard`), which has the download.
 * What is left here is the one-time consent for an agent that is ready: nothing leaves the panel until
 * the owner presses Allow; the card says that the agent runs with the owner's own settings and that it
 * will use this browser under the site rules. Cancel sends nothing. Hallpass never asks for the agent's
 * sign-in (FR-302); the guidance below points at the agent's own setup.
 */

type T = (key: string) => string;

export function FirstUseCard(props: {
  agentName: string;
  /**
   * 042 R-553: the entry's own notes in the locale - an agent that reads its own settings says where
   * they live and that Hallpass never asks for a key (FR-355). With none, the general sentence.
   */
  entryNotes?: readonly string[];
  /** 021 FR-350: the worker's notes on the agent (`pre-release`). */
  notes?: ConversationAgentAvailability["notes"];
  t: T;
  onAccept: () => void;
  onCancel: () => void;
}): ReactElement {
  const { t } = props;
  const titleId = useId();
  const fill = (key: string): string => t(key).replace("{agent}", () => props.agentName);
  const own = props.entryNotes ?? [];
  return (
    <section aria-labelledby={titleId} className="agent-page agent-conversation-setup" data-setup="first-use">
      <h2 id={titleId}>{fill("conversation.firstUse.title")}</h2>
      {props.notes?.includes("pre-release") === true ? <p>{t("conversation.note.pre-release")}</p> : null}
      {own.length === 0 ? <p>{fill("conversation.firstUse.settings")}</p> : own.map((note) => <p key={note}>{note}</p>)}
      <p>{t("conversation.firstUse.browser")}</p>
      <div className="agent-prompt-actions">
        <button type="button" className="agent-primary" onClick={props.onAccept}>
          {t("conversation.firstUse.allow")}
        </button>
        <button type="button" onClick={props.onCancel}>
          {t("conversation.firstUse.cancel")}
        </button>
      </div>
    </section>
  );
}
