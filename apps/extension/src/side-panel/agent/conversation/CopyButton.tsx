import { useEffect, useState, type ReactElement } from "react";

/** The Copy button beside a command the panel shows (the setup card's key step, a refused key's notice). */
export function CopyButton(props: { text: string; t: (key: string) => string }): ReactElement {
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
