import type { ReactElement } from "react";
import { keyRefusedSaid } from "./broker-words.js";
import { CopyButton } from "./CopyButton.js";

/**
 * Owner chat 2026-12-12 (layout V1): what follows the title of an `agent-key-refused` notice, in the
 * timeline and in a command's failure alike - one next step, the entry's sign-in command to copy (when
 * it has one), and the agent's own text folded away, so the broker's English sentence is never on screen
 * outside the fold. The agent's text is inert.
 */
export function KeyRefusedBody(props: {
  detail: string;
  /** The entry's sign-in command; `undefined` when the entry has none. */
  command: string | undefined;
  agentName: string;
  t: (key: string) => string;
}): ReactElement {
  const { t, command } = props;
  const said = keyRefusedSaid(props.detail) ?? props.detail;
  const next = command === undefined ? t("conversation.notice.key-refused.nextNoCommand").replace("{agent}", () => props.agentName) : t("conversation.notice.key-refused.next");
  return (
    <>
      <p className="agent-conversation-detail">{next}</p>
      {command === undefined ? null : (
        <>
          <pre className="agent-usher-command"><code>{command}</code></pre>
          <div className="agent-prompt-actions">
            <CopyButton text={command} t={t} />
          </div>
        </>
      )}
      {said === "" ? null : (
        <details className="agent-conversation-fold">
          <summary>{t("conversation.notice.key-refused.raw")}</summary>
          <p className="agent-conversation-detail">{said}</p>
        </details>
      )}
    </>
  );
}
