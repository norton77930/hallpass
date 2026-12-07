import type { ReactElement } from "react";
import { AGENT_APPEARANCE_LANGUAGES, AGENT_APPEARANCE_THEMES, type AgentAppearance } from "@hallpass/contracts";
import { useSettings } from "../context.js";

/**
 * 047 R-617: the theme and language selects (D-024-20), moved out of the top bar into an Appearance block
 * of Connection & diagnostics. Same ids, labels and command as before; the page follows the choice at once.
 */
export function AppearanceBlock(): ReactElement {
  const { appearance, t, run } = useSettings();
  const set = (change: Partial<AgentAppearance>): void => {
    void run({ type: "ui.settings.appearance-set", payload: change });
  };
  return (
    <section className="blk appearance" data-section="appearance" aria-labelledby="appearance-title">
      <h3 id="appearance-title">{t("settings.appearance.title")}</h3>
      <p className="meta">{t("settings.appearance.desc")}</p>
      <div className="prefs">
        <label className="pref-label" htmlFor="settings-theme">
          {t("settings.themeLabel")}
        </label>
        <select
          id="settings-theme"
          className="sel"
          value={appearance.theme}
          onChange={(event) => set({ theme: event.target.value as AgentAppearance["theme"] })}
        >
          {AGENT_APPEARANCE_THEMES.map((theme) => (
            <option key={theme} value={theme}>
              {t(`settings.theme.${theme}`)}
            </option>
          ))}
        </select>
        <label className="pref-label" htmlFor="settings-language">
          {t("settings.languageLabel")}
        </label>
        <select
          id="settings-language"
          className="sel"
          value={appearance.language}
          onChange={(event) => set({ language: event.target.value as AgentAppearance["language"] })}
        >
          {AGENT_APPEARANCE_LANGUAGES.map((language) => (
            <option key={language} value={language} lang={language === "system" ? undefined : language}>
              {t(`settings.language.${language}`)}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}
