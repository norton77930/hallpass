import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { AgentAppearance, ConversationAgent, SettingsResult, SettingsState, SettingsToast } from "@hallpass/contracts";
import { agentNameOf } from "../agent-entries.js";
import { AgentsSection } from "./agents/AgentsSection.js";
import {
  SettingsContext,
  type AgentOutput,
  type NoticeOptions,
  type SendSettingsCommand,
  type SettingsCommandInput,
  type SettingsContextValue,
} from "./context.js";
import { ConnectionSection } from "./connection/ConnectionSection.js";
import { HELPER_TEXT, helperStatus } from "./connection/helper-status.js";
import { Overview } from "./Overview.js";
import { overviewModel, type OverviewTab } from "./overview-model.js";
import { OutsideSection } from "./outside/OutsideSection.js";
import { Mark } from "./parts.js";
import { BrowserToolsSection } from "./tools/BrowserToolsSection.js";
import { SitesSection } from "./sites/SitesSection.js";
import { SETTINGS_SECTIONS, type SettingsRoute, type SettingsSection } from "./routes.js";
import { makeTranslate, resolveLocale } from "./settings-text.js";
import "../side-panel/agent/tokens.css";
import "./settings.css";

export type SettingsViewProps = {
  state: SettingsState;
  send: SendSettingsCommand;
  route: SettingsRoute;
  appearance: AgentAppearance;
  onNavigate?: (route: SettingsRoute) => void;
  /** The browser's UI language, for System. */
  systemLanguage?: string;
  output?: Partial<Record<ConversationAgent, AgentOutput>>;
  /** The latest `worker.settings.toast`; `seq` changes with each one so the same toast twice is two toasts. */
  toast?: (SettingsToast & { seq: number }) | undefined;
  now?: () => Date;
  /** The connector gave up reconnecting: said at the top, above whatever was last shown. */
  lost?: boolean;
};

type Notice = { id: number; text: string; action?: NonNullable<NoticeOptions["action"]> };

/** How long a notice stays: the Undo of a revoke gets a few seconds more (FR-385). */
const NOTICE_MS = 3_000;
const NOTICE_WITH_ACTION_MS = 7_000;

/** The line under each tab's title (the Overview has its verdict instead). */
const TAB_DESC: Record<OverviewTab, string> = {
  usher: "settings.tabs.usher.desc",
  outside: "settings.tabs.outside.desc",
  sites: "settings.tabs.sites.desc",
  connection: "settings.tabs.connection.desc",
};

/**
 * 024 FR-375, D-024-7: the settings page as a pure view of the projection. Nothing here touches
 * `chrome.*`: it gets the projection, a way to send a command and learn its result, the route and the
 * appearance, and says what happened in a polite notice. The connector (`SettingsConnector`) owns the port.
 *
 * 047 D-047-4, FR-683, R-617 (layout L2): a top bar on `--header-bg` - the mark, the title and a bridge
 * pill - with a row of five tabs under it (a dot on a tab that holds something needing the owner). The
 * page opens on the Overview (`Overview.tsx`, drawn from `overviewModel`); each other tab is a title, a
 * description line and today's section components, regrouped by who acts.
 */
export function SettingsView(props: SettingsViewProps): ReactElement {
  const { state, appearance, route } = props;
  const locale = resolveLocale(appearance.language, props.systemLanguage ?? "en-US");
  const t = useMemo(() => makeTranslate(locale), [locale]);
  // 042 R-553: an agent's name is its entry's, in the page's locale.
  const nameOf = useCallback((agent: ConversationAgent): string => agentNameOf(agent, locale), [locale]);
  const nowOf = props.now ?? (() => new Date());

  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const noticeId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const latestState = useRef(state);
  latestState.current = state;
  const sendRef = useRef(props.send);
  sendRef.current = props.send;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, []);

  const notify = useCallback((text: string, options?: NoticeOptions): void => {
    if (!mounted.current) return;
    noticeId.current += 1;
    const id = noticeId.current;
    setNotice({ id, text, ...(options?.action === undefined ? {} : { action: options.action }) });
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice((current) => (current?.id === id ? undefined : current)), options?.action === undefined ? NOTICE_MS : NOTICE_WITH_ACTION_MS);
  }, []);

  const run = useCallback(
    async (command: SettingsCommandInput, onOk?: (result: SettingsResult) => void): Promise<boolean> => {
      let result: SettingsResult;
      try {
        result = await sendRef.current(command);
      } catch {
        notify(t("settings.error.generic"));
        return false;
      }
      if (!result.ok) {
        // 026 FR-420: a skill that could not be written says why (the helper said the profile as %USERPROFILE%).
        const reason = result.error?.code === "skill-write-failed" ? result.error.detail : undefined;
        notify(reason === undefined ? t("settings.error.generic") : t("settings.skill.writeFailed", { reason }));
        return false;
      }
      onOk?.(result);
      return true;
    },
    [notify, t],
  );

  // The worker's own word that something finished (FR-379: told once, to every open page).
  const toastSeq = props.toast?.seq;
  useEffect(() => {
    const toast = props.toast;
    if (toast === undefined) return;
    const agent = nameOf(toast.agent);
    notify(
      toast.kind === "install-done"
        ? t("settings.toast.downloadDone", { agent })
        : toast.kind === "install-failed"
          ? t("settings.toast.downloadFailed", { agent })
          : t("settings.toast.testDone", { agent }),
    );
    // Only a new toast speaks; a re-render with the same one is not another toast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toastSeq]);

  // D-024-20: the page follows the appearance at once - the theme as `data-theme`, the language as `lang`.
  useEffect(() => {
    const root = document.documentElement;
    root.lang = locale;
    if (appearance.theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", appearance.theme);
    document.title = t("settings.title");
  }, [appearance.theme, locale, t]);

  // Pressing a tab (or an Overview button) moves the reader to the new heading; opening the page does not.
  const heading = useRef<HTMLHeadingElement>(null);
  const firstSection = useRef(route.section);
  useEffect(() => {
    if (firstSection.current === route.section) return;
    firstSection.current = route.section;
    heading.current?.focus({ preventScroll: true });
  }, [route.section]);

  const value: SettingsContextValue = {
    state,
    appearance,
    locale,
    t,
    send: props.send,
    run,
    notify,
    latest: () => latestState.current,
    nameOf,
    navigate: (next) => props.onNavigate?.(next),
    output: props.output ?? {},
    now: nowOf,
  };

  const overview = overviewModel(state, t, nameOf);
  const pending = new Set<SettingsSection>(overview.items.map((item) => item.tab));
  const bridge = helperStatus(state);
  const go = (section: SettingsSection): void => props.onNavigate?.({ section });

  return (
    <SettingsContext.Provider value={value}>
      <div className="agent-shell settings-page">
        {props.lost === true ? (
          <p className="note bad connection-lost" role="alert">
            {t("settings.connectionLost")}
          </p>
        ) : null}
        <header className="top">
          <div className="top-row">
            <span className="brand">
              <span className="brand-mark" aria-hidden="true">
                H
              </span>
              <h1>{t("settings.title")}</h1>
            </span>
            <span className="grow" />
            <span className="bridge-pill" data-bridge-pill={bridge}>
              <Mark kind={HELPER_TEXT[bridge].mark} />
              <span className="sr-only">{t("settings.connection.helper")}: </span>
              {t(HELPER_TEXT[bridge].key)}
            </span>
          </div>
          <nav className="tabs" aria-label={t("settings.nav.label")}>
            {SETTINGS_SECTIONS.map((section) => (
              <button
                key={section}
                type="button"
                data-settings-tab={section}
                data-fid={`tab-${section}`}
                aria-current={route.section === section ? "page" : undefined}
                onClick={() => go(section)}
              >
                {t(`settings.tabs.${section}`)}
                {pending.has(section) ? (
                  <>
                    <span className="tab-dot" aria-hidden="true" />
                    <span className="sr-only">, {t("settings.tabs.pending")}</span>
                  </>
                ) : null}
              </button>
            ))}
          </nav>
        </header>
        <main className="page">
          {route.section === "overview" ? (
            <Overview model={overview} headingRef={heading} />
          ) : (
            <>
              <div className="sec-head">
                <h2 id="sec-title" ref={heading} tabIndex={-1}>
                  {t(`settings.tabs.${route.section}`)}
                </h2>
                <p>{t(TAB_DESC[route.section])}</p>
              </div>
              {route.section === "usher" ? (
                <div className="stack">
                  <div>
                    <AgentsSection route={route} />
                  </div>
                  <BrowserToolsSection />
                </div>
              ) : null}
              {route.section === "outside" ? <OutsideSection /> : null}
              {route.section === "sites" ? <SitesSection route={route} /> : null}
              {route.section === "connection" ? <ConnectionSection /> : null}
            </>
          )}
        </main>
        <div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
          {notice === undefined ? null : (
            <div className="toast" data-notice="">
              <span>{notice.text}</span>
              {notice.action === undefined ? null : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const action = notice.action;
                    setNotice(undefined);
                    action?.run();
                  }}
                >
                  {notice.action.label}
                </button>
              )}
              <button type="button" className="btn toast-close" aria-label={t("settings.toast.dismiss")} onClick={() => setNotice(undefined)}>
                ×
              </button>
            </div>
          )}
        </div>
      </div>
    </SettingsContext.Provider>
  );
}
