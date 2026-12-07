import { useEffect, useRef, useState, type ReactElement } from "react";
import { mcpSetupTexts } from "../../ui-shared/mcp-setup.js";
import { useSettings } from "../context.js";
import { writeClipboard } from "./clipboard.js";

type Kind = "claude" | "definition";

/** How long a button says "Copied" before it reads as itself again. */
const COPIED_MS = 2_500;

/**
 * 047 FR-694, FR-688, R-618, R-619: the MCP setup actions, in Connection & diagnostics and in the
 * Outside agents empty state. With the location the helper last reported (FR-693), the primary button
 * copies the Claude Code command and a quiet one the definition for other clients - the texts the
 * installers print - each confirming in place. A refused clipboard says so and shows both texts to copy
 * by hand. Without a location, the run-the-installer sentence. The path appears nowhere else on the page
 * (the diagnostics copy stays path-free, 024 FR-395).
 */
export function McpSetupActions(): ReactElement {
  const { state, t } = useSettings();
  const path = state.diagnostics?.mcpServerPath;
  const [copied, setCopied] = useState<Kind | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (path === undefined) {
    return (
      <p className="meta mcp-setup-unknown" data-mcp-setup="unknown">
        {t("settings.mcpSetup.unknown")}
      </p>
    );
  }

  const texts = mcpSetupTexts(path);
  const copy = (kind: Kind): void => {
    void writeClipboard(kind === "claude" ? texts.claudeCode : texts.definition).then(
      () => {
        setFailed(false);
        setCopied(kind);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(undefined), COPIED_MS);
      },
      () => {
        setCopied(undefined);
        setFailed(true);
      },
    );
  };

  return (
    <div className="mcp-setup">
      <div className="mcp-setup-actions">
        <button type="button" className="btn primary" data-mcp-setup="claude" onClick={() => copy("claude")}>
          {t(copied === "claude" ? "settings.mcpSetup.copied" : "settings.mcpSetup.copyClaude")}
        </button>
        <button type="button" className="btn quiet" data-mcp-setup="definition" onClick={() => copy("definition")}>
          {t(copied === "definition" ? "settings.mcpSetup.copied" : "settings.mcpSetup.copyDefinition")}
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {copied === undefined ? "" : t("settings.mcpSetup.copied")}
        </span>
      </div>
      {failed ? (
        <div className="mcp-setup-failed">
          <p className="note bad" role="alert">
            {t("settings.mcpSetup.copyFailed")}
          </p>
          <span className="meta">{t("settings.mcpSetup.claudeLabel")}</span>
          <code>{texts.claudeCode}</code>
          <span className="meta">{t("settings.mcpSetup.definitionLabel")}</span>
          <code>{texts.definition}</code>
        </div>
      ) : null}
    </div>
  );
}
