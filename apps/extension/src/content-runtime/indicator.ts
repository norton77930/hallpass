import { INDICATOR_MARKER_ATTRIBUTE } from "./indicator-marker.js";
import { adoptMark } from "./marks.js";

export { INDICATOR_MARKER_ATTRIBUTE } from "./indicator-marker.js";

/**
 * The in-page indicator (004 FR-062, R-117, data-model "Indicator"; 045 R-602, R-603).
 *
 * Every tab a session holds says on the page itself what the agent is doing there, and offers the owner
 * a few controls. The worker sends every word already in the owner's locale; nothing here reads a message
 * table and the page holds no text of its own, because a content script running in a page has no business
 * choosing what the owner is told.
 *
 * The card is drawn into an open shadow root under one host element (`data-hallpass-pill`), so its hover,
 * focus, menu and dark-scheme styles are CSS rules the page's own CSS cannot reach. Open, not closed, so
 * the packaged gate can read the card's words.
 */

/** What the worker's session is doing (045 FR-646): acting, idle, or held by the owner (034). */
export type IndicatorMode = "acting" | "idle" | "held";

/** Which kind of session holds the tab: a side-panel conversation, or an agent outside the browser. */
export type IndicatorKind = "panel" | "outside";

export type PillEdge = "top" | "bottom";

/** Every word the card shows, in the owner's locale, as plain text (contracts/pill-messages.md). */
const WORD_KEYS = [
  "actingLabel",
  "idleLabel",
  "heldLabel",
  "stop",
  "resume",
  "menu",
  "backToTab",
  "openPanel",
  "moveTop",
  "moveBottom",
  "stopAgent",
  "nothingToStop",
  "stopUndelivered",
  "resumeUndelivered",
  "panelUnopened",
] as const;
type PillWords = Record<(typeof WORD_KEYS)[number], string>;

const MODES: readonly string[] = ["acting", "idle", "held"];
const KINDS: readonly string[] = ["panel", "outside"];

/** A show message carries the mode, the kind and every word; a hide carries nothing else. */
export type IndicatorMessage =
  | { type: "indicator"; show: false }
  | ({
      type: "indicator";
      show: true;
      mode: IndicatorMode;
      kind: IndicatorKind;
      /** 035 (R-530): the owner's edge; absent or any other value is the top. */
      edge?: PillEdge;
    } & PillWords);

type ShownIndicator = Extract<IndicatorMessage, { show: true }>;

/**
 * What a press sends: Stop, Resume and Hold (034, 045) carry the type and nothing else - the page names no
 * session or tab; the move press (035/R-529) names the edge its item shows and nothing else.
 */
export type PillPress =
  | { type: "ui.agent.pill-stop" }
  | { type: "ui.agent.pill-resume" }
  | { type: "ui.agent.pill-hold" }
  | { type: "ui.agent.pill-move"; to: PillEdge };
/** `outcome: "nothing"` (045/R-601): the Stop press found nothing running to stop. */
export type PillPressReply = { accepted: boolean; outcome?: "nothing" };

/** What the Open side panel item sends (035/R-527), and the worker's answer. */
export type PillOpenPress = { type: "ui.agent.pill-open-panel" };
export type PillOpenReply = { opened: boolean };

/** No answer this long after a press: the same press goes once more; twice as long: the owner is told. */
const PILL_RESEND_MS = 1000;
const PILL_UNDELIVERED_MS = 2000;
/** How long "nothing to stop" stays on the card (045/FR-651). */
const PILL_NOTHING_NOTE_MS = 3000;

/** The pill's distance from its edge, and how far its area reaches past its box (035/R-525). */
const PILL_MARGIN_PX = 8;
const PILL_AREA_GROW_PX = 8;

/** A rectangle in top-document viewport pixels; the same shape as the cursor message's `box`. */
export type PillBox = { x: number; y: number; width: number; height: number };
/** What the agent last pointed at: the point, and the target's box when the step had one. */
export type PillPoints = { point: { x: number; y: number }; box?: PillBox };

/** How the pill and the glow are found again; the exclusion they both wear is the marker's. */
export const INDICATOR_PILL_ATTRIBUTE = "data-hallpass-pill";
export const INDICATOR_GLOW_ATTRIBUTE = "data-hallpass-glow";

/**
 * The glow's own numbers (045 prototype V1, contracts/pill-messages.md "Note words"): a faint glow in the
 * side panel's accent colour - a 2 px inset line at 65% and an inset blur at 45% of it - breathing between
 * 0.6 and 1 over 2.4 seconds. The accent is the panel's (side-panel/agent/tokens.css) as RGB values: light
 * by default, the dark one when the browser prefers a dark scheme. The edge of the page is the one place
 * every layout leaves free, which is what makes it readable on any site at a glance.
 */
const GLOW_ACCENT_LIGHT = "58, 62, 158"; // #3a3e9e
const GLOW_ACCENT_DARK = "164, 166, 242"; // #a4a6f2
const glowShadow = (accent: string): string =>
  `inset 0 0 0 2px rgba(${accent}, 0.65), inset 0 0 22px rgba(${accent}, 0.45)`;
const GLOW_PULSE_MS = 2400;
const GLOW_RESTING_OPACITY = "0.85";

export type IndicatorHost = {
  doc: Document;
  /** Sends the worker one message; the caller decides whether that is a port or `runtime`. */
  send: (message: { type: "ui.agent.focus-main" }) => void;
  /**
   * Sends the worker a press and resolves with its reply; `undefined` is "no reply" (a rejected send
   * included). Absent means this host cannot press, and Stop, Resume, Hold and Move do nothing.
   */
  press?: (message: PillPress) => Promise<PillPressReply | undefined>;
  /**
   * Sends the open press once (035/R-527) and resolves with the worker's reply; `undefined` is "no
   * reply" (a rejected send included). Absent means this host cannot open, and the item does nothing.
   */
  openPanel?: () => Promise<PillOpenReply | undefined>;
  /**
   * Whether this document is the top one. The pill is drawn wherever the message lands; the glow
   * is the *page's* edge and is drawn in the top document only - one page, one glow, never one per
   * frame. Absent means top, which is what a host built for a single document is.
   */
  isTopFrame?: boolean;
  /**
   * Whether this click came from the owner rather than from the page (004 FR-062, R-117).
   *
   * The default is the browser's own answer and production never passes anything else. It is a
   * parameter only because `isTrusted` is unforgeable by design - in a browser and in jsdom alike -
   * so the owner's half of the claim can be exercised no other way. Nothing in the extension may
   * pass a predicate that answers `true` for a page's event.
   */
  isTrustedEvent?: (event: Event) => boolean;
};

/**
 * Accepts only the exact shape above (R-603): a hide with nothing else, or a show with the mode, the kind
 * and every word. The shape of 034 and 035 is refused - content runtime and worker ship in one bundle, so
 * no mixed-version state needs handling. A page posting anything else is not answered.
 */
export function isIndicatorMessage(message: unknown): message is IndicatorMessage {
  if (!message || typeof message !== "object") return false;
  const candidate = message as Record<string, unknown>;
  if (candidate.type !== "indicator" || typeof candidate.show !== "boolean") return false;
  if (!candidate.show) return true;
  if (typeof candidate.mode !== "string" || !MODES.includes(candidate.mode)) return false;
  if (typeof candidate.kind !== "string" || !KINDS.includes(candidate.kind)) return false;
  // 035 (R-530): an `edge` of the wrong value is not a refusal - it is read as the top where it is used.
  return WORD_KEYS.every((key) => typeof candidate[key] === "string");
}

function edgeOf(message: ShownIndicator): PillEdge {
  return (message.edge as unknown) === "bottom" ? "bottom" : "top";
}

/**
 * Whether this message is the one that takes the indicator down - the moment the tab leaves the
 * session, which everything else drawn for that session (the pointer) takes as its own cue.
 */
export function isIndicatorHide(message: unknown): boolean {
  return isIndicatorMessage(message) && message.show === false;
}

export function removeIndicator(doc: Document): void {
  // Both pieces, by their own names: the marker attribute is shared with the pointer, which has
  // its own lifetime and must not go with the banner.
  for (const element of doc.querySelectorAll<HTMLElement>(`[${INDICATOR_PILL_ATTRIBUTE}], [${INDICATOR_GLOW_ATTRIBUTE}]`)) {
    element.remove();
  }
}

/**
 * The glow around the page while an agent is acting in this tab: a fixed, click-through layer whose
 * inset shadows light the four edges, breathing unless the owner asked for reduced motion.
 */
function drawGlow(doc: Document): void {
  const view = doc.defaultView;
  const dark = view?.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
  const layer = doc.createElement("div");
  layer.setAttribute(INDICATOR_GLOW_ATTRIBUTE, "");
  layer.setAttribute(INDICATOR_MARKER_ATTRIBUTE, "");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483646",
    pointerEvents: "none",
    boxShadow: glowShadow(dark ? GLOW_ACCENT_DARK : GLOW_ACCENT_LIGHT),
    opacity: GLOW_RESTING_OPACITY,
  });
  const stillness = view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  if (!stillness && typeof layer.animate === "function") {
    layer.animate([{ opacity: 0.6 }, { opacity: 1 }, { opacity: 0.6 }], {
      duration: GLOW_PULSE_MS,
      iterations: Number.POSITIVE_INFINITY,
      easing: "ease-in-out",
    });
  }
  // Drawn while a capture has the marks hidden: hidden at birth (033/R-499).
  adoptMark(doc, layer);
  doc.body?.appendChild(layer);
}

/**
 * The answer that came before the page had a body, one per document.
 *
 * The agent script runs at `document_start` and announces at once; the worker's answer routinely
 * lands while the parser is still in `<head>`, and a message dropped then was never sent again -
 * a tab that loaded while held showed no indicator at all. So the latest message waits here and is
 * applied the moment a body exists. Latest wins: a second show replaces the first, and a hide
 * clears the wait outright, so nothing is drawn for a tab that has already left the session.
 */
type PendingIndicator = { message: IndicatorMessage; host: IndicatorHost; stop: () => void };
const pendingByDocument = new WeakMap<Document, PendingIndicator>();

function clearPending(doc: Document): void {
  pendingByDocument.get(doc)?.stop();
  pendingByDocument.delete(doc);
}

/**
 * Keeps the latest message for when the body appears. Two cues, whichever comes first: a mutation
 * observer, because the body is parsed well before `DOMContentLoaded` and the owner should see the
 * indicator as soon as the page does; and `DOMContentLoaded` itself, for a document with no
 * observer to offer. One watcher per document - a later message only replaces what it will draw.
 */
function deferUntilBody(message: IndicatorMessage, host: IndicatorHost): void {
  const { doc } = host;
  const waiting = pendingByDocument.get(doc);
  if (waiting) {
    waiting.message = message;
    waiting.host = host;
    return;
  }

  const onReady = (): void => {
    const pending = pendingByDocument.get(doc);
    if (!pending || !doc.body) return;
    clearPending(doc);
    applyIndicator(pending.message, pending.host);
  };
  const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  const observer = Observer ? new Observer(onReady) : undefined;
  observer?.observe(doc, { childList: true, subtree: true });
  doc.addEventListener("DOMContentLoaded", onReady);
  pendingByDocument.set(doc, {
    message,
    host,
    stop: () => {
      observer?.disconnect();
      doc.removeEventListener("DOMContentLoaded", onReady);
    },
  });
}

/** One press at a time per drawn pill; a pill the worker redraws starts clean (a new element, a new entry). */
const pressingByPill = new WeakSet<HTMLElement>();

/** What a press does with its outcome: both are optional, and both leave a pill that has gone alone. */
type PressOutcome = {
  /** Called with the worker's reply, accepted or not. */
  onReply?: (reply: PillPressReply) => void;
  /** Called when two seconds pass without any reply. */
  onUndelivered?: () => void;
};

/**
 * Sends a press and watches for the answer (034/R-517): no reply after a second sends the same press
 * once more, no reply after two tells the owner (`onUndelivered`). A rejected send is no reply. Any reply,
 * accepted or not, ends the watch and goes to `onReply`; the worker's next `indicator` message is what
 * redraws the pill. A pill that has left the document (redrawn or taken down) is left alone.
 */
function pressOnPill(host: IndicatorHost, pill: HTMLElement, press: PillPress, outcome: PressOutcome): void {
  if (!host.press || pressingByPill.has(pill)) return;
  pressingByPill.add(pill);
  let answered = false;
  let resend: ReturnType<typeof setTimeout> | undefined;
  let giveUp: ReturnType<typeof setTimeout> | undefined;

  const attempt = (): void => {
    try {
      void host.press?.({ ...press }).then(
        (reply) => {
          if (reply === undefined || answered) return;
          answered = true;
          clearTimeout(resend);
          clearTimeout(giveUp);
          pressingByPill.delete(pill);
          if (pill.isConnected) outcome.onReply?.(reply);
        },
        () => {
          /* a rejected send is no reply */
        },
      );
    } catch {
      /* a send that throws is no reply either */
    }
  };

  attempt();
  resend = setTimeout(() => {
    if (!answered && pill.isConnected) attempt();
  }, PILL_RESEND_MS);
  giveUp = setTimeout(() => {
    pressingByPill.delete(pill);
    if (answered || !pill.isConnected) return;
    outcome.onUndelivered?.();
  }, PILL_UNDELIVERED_MS);
}

/** One open press at a time per drawn pill; a pill the worker redraws starts clean. */
const openingByPill = new WeakSet<HTMLElement>();

/**
 * The Open side panel press (035/R-527, R-530): sent once - a resend carries no user gesture - and the
 * owner is told with `onUnopened` when the reply is `{ opened: false }`, the send was rejected (the host
 * resolves that as no reply) or two seconds pass in silence. A pill that has left the document is left alone.
 */
function openOnPill(host: IndicatorHost, pill: HTMLElement, onUnopened: () => void): void {
  if (!host.openPanel || openingByPill.has(pill)) return;
  openingByPill.add(pill);
  let settled = false;

  const settle = (opened: boolean): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    openingByPill.delete(pill);
    if (!opened && pill.isConnected) onUnopened();
  };
  const timer = setTimeout(() => settle(false), PILL_UNDELIVERED_MS);

  try {
    void host.openPanel().then(
      (reply) => settle(reply?.opened === true),
      () => settle(false),
    );
  } catch {
    settle(false);
  }
}

/**
 * Where the pill sits (035/R-524, R-525, data-model "Pill place"). Pure: the owner's edge, the pill's box
 * (only its x, width and height count - it is mirrored to either edge), the viewport and what the agent
 * last pointed at. The pill's area at an edge is its box there grown by 8 px on every side; the pill
 * steps to the other edge when the points overlap the owner's area and not the other one.
 */
export function placeFor(
  ownerEdge: PillEdge,
  pillBox: Pick<PillBox, "x" | "width" | "height">,
  viewport: { width: number; height: number },
  points: PillPoints | undefined,
): PillEdge {
  if (!points) return ownerEdge;
  const areaAt = (edge: PillEdge): PillBox => {
    const y = edge === "top" ? PILL_MARGIN_PX : viewport.height - PILL_MARGIN_PX - pillBox.height;
    return {
      x: pillBox.x - PILL_AREA_GROW_PX,
      y: y - PILL_AREA_GROW_PX,
      width: pillBox.width + 2 * PILL_AREA_GROW_PX,
      height: pillBox.height + 2 * PILL_AREA_GROW_PX,
    };
  };
  const overlaps = (area: PillBox): boolean => {
    const { point, box } = points;
    const inside = point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height;
    if (inside) return true;
    return (
      box !== undefined &&
      box.x <= area.x + area.width &&
      box.x + box.width >= area.x &&
      box.y <= area.y + area.height &&
      box.y + box.height >= area.y
    );
  };
  const otherEdge: PillEdge = ownerEdge === "top" ? "bottom" : "top";
  return overlaps(areaAt(ownerEdge)) && !overlaps(areaAt(otherEdge)) ? otherEdge : ownerEdge;
}

/** What the page remembers of the pill's place, per document; it outlives one drawn pill (a redraw keeps `lastPoints`). */
type PillPlaceState = {
  ownerEdge: PillEdge;
  lastPoints: PillPoints | undefined;
  /** The drawn pill (the host element), and how to put it at a place; absent while no pill is drawn. */
  element: HTMLElement | undefined;
  apply: ((place: PillEdge) => void) | undefined;
  /** 045/FR-653: whether the owner has the menu open; a redraw by a new message keeps it open. */
  menuOpen: boolean;
  /** Takes the open menu's document listeners away; absent while the menu is closed. */
  disposeMenu: (() => void) | undefined;
};
const placeByDocument = new WeakMap<Document, PillPlaceState>();

function placeStateOf(doc: Document): PillPlaceState {
  let state = placeByDocument.get(doc);
  if (!state) {
    state = { ownerEdge: "top", lastPoints: undefined, element: undefined, apply: undefined, menuOpen: false, disposeMenu: undefined };
    placeByDocument.set(doc, state);
  }
  return state;
}

/** Decides the place from the owner's edge and the kept points, and applies it to the drawn pill. */
function refreshPlace(doc: Document, state: PillPlaceState): void {
  const { element, apply } = state;
  if (!element || !apply || !element.isConnected) return;
  if (!state.lastPoints) {
    apply(state.ownerEdge);
    return;
  }
  const view = doc.defaultView;
  const viewport = {
    width: view?.innerWidth ?? doc.documentElement.clientWidth,
    height: view?.innerHeight ?? doc.documentElement.clientHeight,
  };
  apply(placeFor(state.ownerEdge, element.getBoundingClientRect(), viewport, state.lastPoints));
}

/**
 * Records what the agent is pointing at (`undefined`: nothing - the pointer left or went to rest) and puts
 * the pill where it asks (035/R-524). Synchronous, so the entry can call it before the pointer's glide
 * starts. The points are kept across a redraw by a new `indicator` message and dropped when the indicator
 * is taken down.
 */
export function placePill(doc: Document, points: PillPoints | undefined): void {
  const state = placeStateOf(doc);
  state.lastPoints = points;
  refreshPlace(doc, state);
}

/**
 * The card's look (045/R-602, FR-657..FR-659): the side panel's palette A2 tokens (side-panel/agent/tokens.css)
 * copied as values, light by default and dark by the browser's own colour scheme - not the page's
 * `color-scheme`. The card has its own background, border and shadow, so it reads on any page; every word
 * stays on one line.
 */
const PILL_CSS = [
  ":host{all:initial}",
  "*{box-sizing:border-box}",
  ".wrap{--bg:#f8f8fd;--surface:#f0f0fa;--line-strong:#cdcde6;--text:#191a2b;--text-2:#45475f;--text-3:#5a5c76;--accent:#3a3e9e;--accent-text:#ffffff;--ok:#23703f;--warn:#8f520e;--warn-soft:#fbf0dc;--warn-line:#e3c9a0;--danger:#a33128;--danger-text:#ffffff;--focus:#3a3e9e;" +
    'display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:calc(100vw - 16px);font:12.5px/1.2 system-ui,-apple-system,"Segoe UI","Noto Sans TC","Microsoft JhengHei",sans-serif;color:var(--text);white-space:nowrap}',
  '.wrap[data-edge="bottom"]{flex-direction:column-reverse}',
  "@media (prefers-color-scheme:dark){.wrap{--bg:#15162a;--surface:#1c1d34;--line-strong:#4a4c78;--text:#ecedfa;--text-2:#babcd6;--text-3:#9597b5;--accent:#a4a6f2;--accent-text:#14152e;--ok:#7fcf96;--warn:#eeb466;--warn-soft:#33291a;--warn-line:#6b4d22;--danger:#f19a8f;--danger-text:#3b0f0a;--focus:#a4a6f2}}",
  "button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:none;cursor:pointer}",
  "button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}",
  ".card{display:flex;align-items:center;gap:9px;max-width:100%;padding:7px 7px 7px 9px;background:var(--bg);color:var(--text);border:1px solid var(--line-strong);border-radius:12px;box-shadow:0 4px 14px rgba(0,0,0,.2);pointer-events:auto}",
  ".card.idle{gap:6px;max-width:200px;max-height:40px;padding:5px 8px;overflow:hidden;text-align:left;opacity:.92;box-shadow:0 1px 4px rgba(0,0,0,.12)}",
  ".card.idle:hover,.card.idle:focus-visible{opacity:1}",
  ".card.warn{max-width:100%;background:var(--warn-soft);color:var(--warn);border-color:var(--warn-line)}",
  ".mark{flex:none;display:block}",
  ".m-bg{fill:var(--accent)}",
  ".m-h{fill:none;stroke:var(--accent-text);stroke-width:2.6;stroke-linecap:round}",
  ".wi{display:none;flex:none}",
  ".warn .wi{display:block}",
  ".warn .mark,.warn .dot{display:none}",
  ".lbl{display:inline-flex;align-items:center;gap:7px;min-width:0;font-weight:600}",
  ".idle .lbl{font-weight:500;color:var(--text-3)}",
  ".warn .lbl{color:var(--warn)}",
  ".text{min-width:0;overflow:hidden;text-overflow:ellipsis}",
  ".dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--text-3)}",
  ".dot.live{background:var(--ok);animation:pulse 1.6s ease-in-out infinite}",
  ".dot.held{background:var(--warn)}",
  "@keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(35,112,63,.5)}50%{box-shadow:0 0 0 4px transparent}}",
  "@media (prefers-reduced-motion:reduce){.dot.live{animation:none}}",
  ".btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 11px;border-radius:8px;font-weight:700;white-space:nowrap}",
  ".btn.stop{background:var(--danger);color:var(--danger-text)}",
  ".btn.primary{background:var(--accent);color:var(--accent-text)}",
  ".btn:hover{filter:brightness(1.1)}",
  ".ib{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border:1px solid var(--line-strong);border-radius:8px;color:var(--text-2)}",
  ".ib:hover,.ib[aria-expanded=true]{background:var(--surface)}",
  ".warn .ib{color:var(--warn);border-color:var(--warn-line)}",
  ".hint{display:inline-flex;flex:none;margin-left:2px;color:var(--text-3)}",
  ".menu{display:flex;flex-direction:column;min-width:176px;padding:4px;background:var(--bg);color:var(--text);border:1px solid var(--line-strong);border-radius:10px;box-shadow:0 8px 22px rgba(0,0,0,.25);pointer-events:auto}",
  ".mi{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border-radius:6px;text-align:left;color:var(--text)}",
  ".mi:hover,.mi:focus-visible{background:var(--surface)}",
  ".mi svg{flex:none;color:var(--text-3)}",
  '.mi[data-to="top"] svg{transform:rotate(180deg)}',
].join("\n");

/**
 * Puts the card's rules in the shadow root. A constructed stylesheet where the browser has one: a page's
 * `style-src` cannot block it, and a `<style>` element a content script adds to the page's DOM can be
 * blocked, which would leave the card unstyled. Where it has none the rules go in one `<style>` element.
 */
function installStyles(doc: Document, root: ShadowRoot): void {
  const Sheet = (doc.defaultView as (Window & { CSSStyleSheet?: typeof CSSStyleSheet }) | null)?.CSSStyleSheet;
  try {
    if (typeof Sheet === "function" && "adoptedStyleSheets" in root) {
      const sheet = new Sheet();
      sheet.replaceSync(PILL_CSS);
      root.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    /* fall through to the style element */
  }
  const style = doc.createElement("style");
  style.textContent = PILL_CSS;
  root.appendChild(style);
}

const SVG_NS = "http://www.w3.org/2000/svg";
type Shape = [tag: string, attributes: Record<string, string>];

/** An inline SVG built node by node, from constants only: no markup string crosses into the page. */
function svgOf(doc: Document, size: number, viewBox: string, shapes: Shape[], className?: string): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (className) svg.setAttribute("class", className);
  for (const [tag, attributes] of shapes) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    svg.appendChild(node);
  }
  return svg;
}

const STROKE = { fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" };
const ICONS = {
  /** The Hallpass mark: the extension icon's H on its rounded square. */
  mark: (doc: Document, size: number) =>
    svgOf(
      doc,
      size,
      "0 0 24 24",
      [
        ["rect", { class: "m-bg", width: "24", height: "24", rx: "6" }],
        ["path", { class: "m-h", d: "M7.5 6.5v11M16.5 6.5v11M7.5 12h9" }],
      ],
      "mark",
    ),
  dots: (doc: Document) =>
    svgOf(doc, 14, "0 0 14 14", [
      ["circle", { cx: "2.5", cy: "7", r: "1.4", fill: "currentColor" }],
      ["circle", { cx: "7", cy: "7", r: "1.4", fill: "currentColor" }],
      ["circle", { cx: "11.5", cy: "7", r: "1.4", fill: "currentColor" }],
    ]),
  stop: (doc: Document) => svgOf(doc, 10, "0 0 10 10", [["rect", { x: "1", y: "1", width: "8", height: "8", rx: "1.8", fill: "currentColor" }]]),
  play: (doc: Document) => svgOf(doc, 10, "0 0 10 10", [["path", { d: "M2 1l7 4-7 4z", fill: "currentColor" }]]),
  warn: (doc: Document) =>
    svgOf(
      doc,
      15,
      "0 0 16 16",
      [
        ["path", { d: "M8 1.8l6.5 11.4h-13z", ...STROKE }],
        ["path", { d: "M8 6.5v3M8 11.2v.1", ...STROKE, "stroke-width": "1.6" }],
      ],
      "wi",
    ),
  back: (doc: Document) => svgOf(doc, 13, "0 0 14 14", [["path", { d: "M8 3L4 7l4 4M4 7h7", ...STROKE }]]),
  panel: (doc: Document) =>
    svgOf(doc, 13, "0 0 14 14", [
      ["rect", { x: "1.5", y: "2", width: "11", height: "10", rx: "1.8", fill: "none", stroke: "currentColor", "stroke-width": "1.4" }],
      ["path", { d: "M8.5 2v10", fill: "none", stroke: "currentColor", "stroke-width": "1.4" }],
    ]),
  /** Points down; the menu turns it up for an item that moves the card to the top. */
  move: (doc: Document) => svgOf(doc, 13, "0 0 14 14", [["path", { d: "M7 2v10M3.5 8.5L7 12l3.5-3.5", ...STROKE }]]),
};

function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

/**
 * Draws the card for one show message and wires its controls (045/R-602). The host element keeps the
 * marker attribute and the exclusion; the card, the menu and the notes are inside its open shadow root.
 */
function drawPill(message: ShownIndicator, host: IndicatorHost, place: PillPlaceState): void {
  const { doc } = host;
  const body = doc.body;
  if (!body) return;
  const { mode } = message;

  const pill = element(doc, "div");
  pill.setAttribute(INDICATOR_PILL_ATTRIBUTE, "");
  pill.setAttribute(INDICATOR_MARKER_ATTRIBUTE, "");
  /**
   * Belt and braces for the two ways a page collection could still see it: the collector skips the
   * marked subtree by name, and `aria-hidden` keeps it out of anything reading the document
   * through the accessibility tree - a page's own script, a screen reader, or a later reader here.
   */
  pill.setAttribute("aria-hidden", "true");
  // 035 (R-530, R-531): drawn at the owner's edge, 8 px in from it and from the right; the step-aside
  // below may move it to the other edge once it is in the document and can be measured. The host lets a
  // click through; only the card and the menu take one (their rules say `pointer-events: auto`).
  const ownerEdge = edgeOf(message);
  Object.assign(pill.style, {
    position: "fixed",
    ...(ownerEdge === "bottom" ? { bottom: `${PILL_MARGIN_PX}px` } : { top: `${PILL_MARGIN_PX}px` }),
    right: `${PILL_MARGIN_PX}px`,
    zIndex: "2147483647",
    display: "block",
    pointerEvents: "none",
  });

  const root = pill.attachShadow({ mode: "open" });
  installStyles(doc, root);
  const wrap = element(doc, "div", "wrap");
  wrap.setAttribute("data-edge", ownerEdge);
  root.appendChild(wrap);

  /**
   * The security property (R-117, FR-062, 034/R-522, 045/FR-654). A page script can call `click()` on any
   * element in its own document, so a control that acted on every click would let the page decide when the
   * owner's window comes forward, when the agent is stopped, or when a menu opens. Only an event the
   * browser itself made is trusted.
   */
  const trusted = (event: Event): boolean =>
    (host.isTrustedEvent ?? ((candidate: Event) => candidate.isTrusted === true))(event);
  const onOwnerPress = (target: HTMLElement, action: () => void): void => {
    target.addEventListener("click", (event: Event) => {
      if (!trusted(event)) return;
      action();
    });
  };

  // The card: the mark, the words, and Stop or Resume and the menu button; idle is one button.
  const resting = mode === "acting" ? message.actingLabel : mode === "idle" ? message.idleLabel : message.heldLabel;
  const card = element(doc, mode === "idle" ? "button" : "div", mode === "idle" ? "card idle" : "card");
  const label = element(doc, "span", "lbl");
  if (mode !== "idle") label.appendChild(element(doc, "i", mode === "acting" ? "dot live" : "dot held"));
  const words = element(doc, "span", "text");
  words.textContent = resting;
  label.appendChild(words);
  card.append(ICONS.mark(doc, mode === "idle" ? 16 : 22), ICONS.warn(doc), label);

  // A note over the card's words: not delivered (034/R-517) or nothing to stop (045/FR-651). `forMs` puts
  // the card's own words back. `textContent`, never `innerHTML`: the words cross from the worker as text.
  // While a note shows the card is the warning mark, the note and the "⋯" button only (045 F2): Stop or
  // Resume leaves the card and comes back with the card's words, or with the redraw that ends an untimed note.
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  let mainButton: HTMLElement | undefined;
  let moreButton: HTMLElement | undefined;
  const showNote = (note: string, forMs?: number): void => {
    clearTimeout(noteTimer);
    noteTimer = undefined;
    words.textContent = note;
    card.classList.add("warn");
    mainButton?.remove();
    if (forMs === undefined) return;
    noteTimer = setTimeout(() => {
      words.textContent = resting;
      card.classList.remove("warn");
      if (mainButton && moreButton) card.insertBefore(mainButton, moreButton);
    }, forMs);
  };
  const stopPress = (type: "ui.agent.pill-stop" | "ui.agent.pill-hold"): void =>
    pressOnPill(host, pill, { type }, {
      onReply: (reply) => {
        if (reply.outcome === "nothing") showNote(message.nothingToStop, PILL_NOTHING_NOTE_MS);
      },
      onUndelivered: () => showNote(message.stopUndelivered),
    });

  // The menu (045/FR-653): under the card, above it at the bottom edge (the wrapper's `data-edge`).
  let drawnAt: PillEdge = ownerEdge;
  const otherEdge = (): PillEdge => (drawnAt === "top" ? "bottom" : "top");
  const moveWords = (): string => (drawnAt === "top" ? message.moveBottom : message.moveTop);
  let menu: HTMLElement | undefined;
  let moveItem: { button: HTMLElement; words: Text } | undefined;
  let opener: HTMLElement = card;

  const syncMove = (): void => {
    if (!moveItem) return;
    moveItem.words.data = moveWords();
    moveItem.button.setAttribute("data-to", otherEdge());
  };

  const closeMenu = (): void => {
    menu?.remove();
    menu = undefined;
    moveItem = undefined;
    opener.setAttribute("aria-expanded", "false");
    place.disposeMenu?.();
    place.disposeMenu = undefined;
    place.menuOpen = false;
  };

  const buildMenu = (): HTMLElement => {
    const list = element(doc, "div", "menu");
    list.setAttribute("role", "menu");
    const item = (icon: SVGElement, caption: string, onChoose: () => void): { button: HTMLElement; words: Text } => {
      const button = element(doc, "button", "mi");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      const text = doc.createTextNode(caption);
      button.append(icon, text);
      onOwnerPress(button, () => {
        closeMenu();
        onChoose();
      });
      list.appendChild(button);
      return { button, words: text };
    };
    item(ICONS.back(doc), message.backToTab, () => host.send({ type: "ui.agent.focus-main" }));
    item(ICONS.panel(doc), message.openPanel, () => openOnPill(host, pill, () => showNote(message.panelUnopened)));
    moveItem = item(ICONS.move(doc), moveWords(), () =>
      pressOnPill(host, pill, { type: "ui.agent.pill-move", to: otherEdge() }, {}),
    );
    syncMove();
    // An idle outside agent has nothing on the card to stop: its menu holds the session instead (FR-652).
    if (message.kind === "outside" && mode === "idle") item(ICONS.stop(doc), message.stopAgent, () => stopPress("ui.agent.pill-hold"));
    return list;
  };

  const openMenu = (): void => {
    if (menu) return;
    menu = buildMenu();
    wrap.appendChild(menu);
    opener.setAttribute("aria-expanded", "true");
    place.menuOpen = true;
    // Escape and a press outside close it; neither acts on the page, so neither needs the owner's trust.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeMenu();
    };
    const onPressOutside = (event: Event): void => {
      if (!event.composedPath().includes(pill)) closeMenu();
    };
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("pointerdown", onPressOutside, true);
    place.disposeMenu = () => {
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("pointerdown", onPressOutside, true);
    };
  };

  const toggleMenu = (): void => (menu ? closeMenu() : openMenu());

  if (mode === "idle") {
    const button = card as HTMLButtonElement;
    button.type = "button";
    const hint = element(doc, "span", "hint");
    hint.appendChild(ICONS.dots(doc));
    card.appendChild(hint);
    opener = button;
  } else {
    // Stop with acting, Resume with held; then the menu button.
    const main = element(doc, "button", mode === "acting" ? "btn stop" : "btn primary");
    main.type = "button";
    main.append(mode === "acting" ? ICONS.stop(doc) : ICONS.play(doc), doc.createTextNode(mode === "acting" ? message.stop : message.resume));
    onOwnerPress(main, () =>
      mode === "acting"
        ? stopPress("ui.agent.pill-stop")
        : pressOnPill(host, pill, { type: "ui.agent.pill-resume" }, { onUndelivered: () => showNote(message.resumeUndelivered) }),
    );
    const more = element(doc, "button", "ib");
    more.type = "button";
    more.append(ICONS.dots(doc));
    card.append(main, more);
    mainButton = main;
    moreButton = more;
    opener = more;
  }
  opener.setAttribute("aria-label", message.menu);
  opener.setAttribute("aria-haspopup", "menu");
  opener.setAttribute("aria-expanded", "false");
  onOwnerPress(opener, toggleMenu);
  wrap.appendChild(card);

  place.ownerEdge = ownerEdge;
  place.element = pill;
  place.apply = (at: PillEdge): void => {
    drawnAt = at;
    pill.style.top = at === "top" ? `${PILL_MARGIN_PX}px` : "";
    pill.style.bottom = at === "bottom" ? `${PILL_MARGIN_PX}px` : "";
    wrap.setAttribute("data-edge", at);
    syncMove();
  };

  adoptMark(doc, pill);
  body.appendChild(pill);
  // A new message while the menu is open redraws the card and keeps the menu open (FR-653).
  if (place.menuOpen) openMenu();
  // A redraw keeps what the agent last pointed at, so it does not undo a step aside (035/R-530).
  refreshPlace(doc, place);
}

/**
 * Applies one `indicator` message. Returns whether the message was one this module owns, so the
 * entry can tell "handled" from "not mine" without inspecting the shape a second time.
 */
export function applyIndicator(message: unknown, host: IndicatorHost): boolean {
  if (!isIndicatorMessage(message)) return false;
  const { doc } = host;
  removeIndicator(doc);
  const place = placeStateOf(doc);
  // The replaced card's document listeners go; `menuOpen` stays, so the new card can reopen the menu.
  place.disposeMenu?.();
  place.disposeMenu = undefined;
  place.element = undefined;
  place.apply = undefined;
  if (message.show && !doc.body) {
    deferUntilBody(message, host);
    return true;
  }
  // Whatever was waiting for the body is superseded by this message, drawn or hidden.
  clearPending(doc);
  if (!message.show) {
    // The tab left the session: what the agent pointed at went with it (035/R-525), and so did the menu.
    place.lastPoints = undefined;
    place.menuOpen = false;
    return true;
  }
  if (!doc.body) return true;

  // The glow is the acting state's: an idle or held card is quiet (045/FR-649, FR-650).
  if (host.isTopFrame !== false && message.mode === "acting") drawGlow(doc);
  drawPill(message, host, place);
  return true;
}
