import { lookup } from "../../locales/catalog.js";

/**
 * The indicator's sender (004/T107b, FR-062, SC-032).
 *
 * The page half is `content-runtime/indicator.ts` and the return half is `ui.agent.focus-main`;
 * this is the middle one - the only thing in the worker that ever says "show it".
 *
 * Two rules, and neither is about drawing anything:
 *
 * - **Only a tab the session holds is told.** The message is raised where a tab *joins* a session
 *   and lowered where it leaves, so the badge on the owner's page follows the lease and nothing
 *   else. A tab nobody holds is never asked to display an agent that is not working in it.
 * - **The page asks after a navigation.** A new document loses the indicator with the old one, so
 *   the freshly loaded content script announces itself and is answered with that tab's state.
 *   The worker therefore tracks no navigations, and the same answer heals a worker that was
 *   evicted. An announcement from an unheld tab is answered "no indicator" rather than dropped:
 *   silence and "you have none" are different facts, which is T107a's lesson from the other side.
 *
 * The copy crosses already localised. A content script running in a page has no business choosing
 * what the owner is told, so the worker looks the strings up in the browser's own UI language.
 */

/**
 * 045 R-599 (specs/045-pill-redesign/contracts/pill-messages.md): the card's state. `acting` shows Stop
 * and the menu, `idle` the mark and the menu and no Stop, `held` the held label and Resume (034).
 */
export type PillMode = "acting" | "idle" | "held";

/**
 * 045 R-599: whose session it is - a side-panel conversation's (`panel`) or an outside agent's - because
 * the menu differs: only an outside agent's offers "Stop this agent" (FR-652).
 */
export type PillKind = "panel" | "outside";

/** Every word a show message carries (045 R-603); the page refuses one missing any of them. */
export type PillWords = {
  actingLabel: string;
  idleLabel: string;
  heldLabel: string;
  stop: string;
  resume: string;
  menu: string;
  backToTab: string;
  openPanel: string;
  /** 035 R-532: what the card says when the open did not succeed. */
  panelUnopened: string;
  moveTop: string;
  moveBottom: string;
  stopAgent: string;
  nothingToStop: string;
  stopUndelivered: string;
  resumeUndelivered: string;
};

/**
 * The worker's copy of the message; the page's is `content-runtime/indicator.ts`. Both follow
 * specs/045-pill-redesign/contracts/pill-messages.md and change together (045 R-603). `{ show: false }`
 * takes the card down; a show message carries the mode, the kind, the owner's edge (035) and every word,
 * whatever the mode.
 */
export type IndicatorMessage =
  | { type: "indicator"; show: false }
  | ({ type: "indicator"; show: true; mode: PillMode; kind: PillKind; edge: "top" | "bottom" } & PillWords);

/** What a freshly loaded content script sends; the worker answers with the tab's state. */
export const AGENT_ANNOUNCE = "ui.agent.announce" as const;

export type AgentAnnounceMessage = { type: typeof AGENT_ANNOUNCE };

export function isAgentAnnounceMessage(message: unknown): message is AgentAnnounceMessage {
  return (
    !!message && typeof message === "object" && (message as { type?: unknown }).type === AGENT_ANNOUNCE
  );
}

export type AgentIndicatorDeps = {
  /**
   * Sends one tab its indicator message. Addressed to the top frame: the indicator is one badge on
   * the page, not one per frame, and the declared script runs in every frame of it.
   */
  send: (tabId: number, message: IndicatorMessage) => Promise<void>;
  /**
   * Puts the declared content script into a tab that has none. A tab already open when the
   * extension was (re)loaded never got it - the browser injects declared scripts only into
   * documents loaded afterwards - so a raise sent there finds no receiver.
   */
  inject: (tabId: number) => Promise<void>;
  /** A page that cannot be injected (the browser's own pages, the store) is only worth a diagnostic. */
  reportDiagnostic: (code: string) => void;
  /** Which session holds this tab right now, if any. The lease is the only authority (R-117). */
  holderOf: (tabId: number) => Promise<string | undefined>;
  /** The owner's language, as the browser reports it. */
  locale: () => string;
  /**
   * 045 R-599: which card a session's tabs show. Synchronous on purpose: a raise must leave in the
   * order it was asked, or a lower sent right after it could reach the page first. Absent: acting.
   */
  modeOf?: (sessionId: string) => PillMode;
  /** 045 R-599: whose session it is, for the menu. Synchronous for the same reason. Absent: outside. */
  kindOf?: (sessionId: string) => PillKind;
  /** 034: the tabs a session holds right now, by its leases - what `raiseSession` tells. */
  tabsOf?: (sessionId: string) => Promise<number[]>;
  /**
   * 035 R-528: the owner's edge for the pill. `current` is the memory mirror, read when a message
   * leaves; `ready` resolves once the stored value has been loaded, and the first messages after a
   * worker start wait for it so a restarted worker never draws a pill at the wrong edge. Absent:
   * the edge is `top` and nothing waits.
   */
  pillEdge?: { ready: () => Promise<void>; current: () => "top" | "bottom" };
};

export type AgentIndicator = {
  /**
   * A tab joined a session: it says so on the page from now on, in the session's pill state (034).
   * Without a session the card is an outside agent's acting one.
   */
  raise: (tabId: number, sessionId?: string) => void;
  /** 034 R-515, 045 R-600: the session was held or resumed, or its mode moved - every tab it holds redraws. */
  raiseSession: (sessionId: string) => Promise<void>;
  /** A tab left one - released, closed, the session ended, or the owner unpaired its agent. */
  lower: (tabId: number) => void;
  /** A page announced itself; it is answered with what its tab's lease says (T107b). */
  answerAnnouncement: (tabId: number) => Promise<void>;
};

export function createAgentIndicator(deps: AgentIndicatorDeps): AgentIndicator {
  /**
   * The one place the card's words are chosen (034 FR-523, FR-524; 045 R-603). Every word travels with
   * every state: the not-delivered words because the worker may be the very thing a press cannot reach
   * (034 R-517), the rest because the page holds no text of its own and the state can change under an
   * open menu.
   */
  function shown(sessionId: string | undefined): IndicatorMessage {
    const locale = deps.locale();
    const words = (key: string): string => lookup(key, locale);
    return {
      type: "indicator",
      show: true,
      mode: sessionId === undefined ? "acting" : (deps.modeOf?.(sessionId) ?? "acting"),
      kind: sessionId === undefined ? "outside" : (deps.kindOf?.(sessionId) ?? "outside"),
      edge: deps.pillEdge?.current() ?? "top",
      actingLabel: words("agent.indicator.acting"),
      idleLabel: words("agent.indicator.idle"),
      heldLabel: words("agent.indicator.held"),
      stop: words("agent.indicator.stop"),
      resume: words("agent.indicator.resume"),
      menu: words("agent.indicator.menu"),
      backToTab: words("agent.indicator.focusMain"),
      openPanel: words("agent.indicator.openPanel"),
      panelUnopened: words("agent.indicator.panelUnopened"),
      moveTop: words("agent.indicator.moveToTop"),
      moveBottom: words("agent.indicator.moveToBottom"),
      stopAgent: words("agent.indicator.stopAgent"),
      nothingToStop: words("agent.indicator.nothingToStop"),
      stopUndelivered: words("agent.indicator.stopUndelivered"),
      resumeUndelivered: words("agent.indicator.resumeUndelivered"),
    };
  }

  /**
   * 035 R-528: the owner's edge is loaded from storage once per worker start. Until it has been, every
   * message waits behind the same promise - raise, lower and the announcement's answer alike - so they
   * still leave in the order they were asked; once it has, a send is made in the call, as it always was.
   */
  let edgeLoaded = deps.pillEdge === undefined;
  let edgeLoading: Promise<void> | undefined;
  function afterEdgeLoaded(): Promise<void> {
    edgeLoading ??= deps.pillEdge!.ready().then(
      () => {
        edgeLoaded = true;
      },
      () => {
        edgeLoaded = true;
      },
    );
    return edgeLoading;
  }

  /** Sends one message to a tab's top frame; a pill is told the edge as of the moment it leaves. */
  function dispatch(tabId: number, message: IndicatorMessage): Promise<void> {
    if (edgeLoaded) return deps.send(tabId, message);
    return afterEdgeLoaded().then(() =>
      deps.send(tabId, message.show ? { ...message, edge: deps.pillEdge?.current() ?? "top" } : message),
    );
  }

  function raise(tabId: number, sessionId?: string): void {
    // A raise nobody received means the page has no content script (an extension reload leaves
    // every open tab without one). Inject it once; its own announcement is then answered with
    // this tab's state, so nothing is resent here. Only the raise does this: a failed lower has
    // nothing on the page to take down, and the announcement's answer never injects - which is
    // what keeps inject -> announce -> answer from ever becoming a loop.
    void dispatch(tabId, shown(sessionId)).catch(() =>
      deps.inject(tabId).catch(() => deps.reportDiagnostic("agent.indicator.inject-failed")),
    );
  }

  return {
    raise,
    async raiseSession(sessionId) {
      for (const tabId of (await deps.tabsOf?.(sessionId)) ?? []) raise(tabId, sessionId);
    },
    lower(tabId) {
      void dispatch(tabId, { type: "indicator", show: false }).catch(() => undefined);
    },
    async answerAnnouncement(tabId) {
      const holder = await deps.holderOf(tabId);
      // 034 US3.4: a page that reloads while its session is held draws the held pill again.
      void dispatch(tabId, holder === undefined ? { type: "indicator", show: false } : shown(holder)).catch(
        () => undefined,
      );
    },
  };
}
