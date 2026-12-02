/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotDocument } from "../src/content-runtime/collector.js";
import { bindAgentContentRuntime, indicatorHost } from "../src/content-runtime/agent-entry.js";
import {
  applyIndicator,
  INDICATOR_GLOW_ATTRIBUTE,
  INDICATOR_MARKER_ATTRIBUTE,
  INDICATOR_PILL_ATTRIBUTE,
  isIndicatorMessage,
  placeFor,
  placePill,
} from "../src/content-runtime/indicator.js";
import { pillWords as words, showMessage } from "./pill-words.js";

/**
 * 004/T106, 034/T1013, 035, 045/T1277-T1284 - the in-page indicator (FR-062, R-117; spec 045 R-602, R-603).
 *
 * Every tab a session holds says so on the page itself. The card lives in an open shadow root under one
 * host element; every word on it comes from the worker's message. Two of the claims are not about what the
 * owner sees:
 *
 * - every pressable element acts on a **trusted** press only. A page script can call `click()` on anything
 *   in its own document, so a control that answered a synthetic event would let the page steer the owner's
 *   focus or stop the agent - the indicator would become an attack the extension installed.
 * - the indicator is never part of a collection. It is the extension's own furniture; an agent reading its
 *   own indicator back out of `read_page` would be reading its own tail.
 */

type Press =
  | { type: "ui.agent.pill-stop" }
  | { type: "ui.agent.pill-resume" }
  | { type: "ui.agent.pill-hold" }
  | { type: "ui.agent.pill-move"; to: "top" | "bottom" };
type PressReply = { accepted: boolean; outcome?: "nothing" } | undefined;
type OpenReply = { opened: boolean } | undefined;

const never = <T>(): Promise<T> => new Promise(() => undefined);

/** A host for the card: records what it sends; trusts every event unless told not to. */
function pillHost(
  answerPress: (press: Press, attempt: number) => Promise<PressReply> = never,
  trusted = true,
  answerOpen: () => Promise<OpenReply> = never,
) {
  const pressed: Press[] = [];
  const opened: number[] = [];
  return {
    doc: document,
    sent: [] as unknown[],
    send(message: { type: "ui.agent.focus-main" }) {
      this.sent.push(message);
    },
    press(message: Press): Promise<PressReply> {
      pressed.push(message);
      return answerPress(message, pressed.length);
    },
    openPanel(): Promise<OpenReply> {
      opened.push(opened.length + 1);
      return answerOpen();
    },
    pressed,
    opened,
    ...(trusted ? { isTrustedEvent: () => true } : {}),
  };
}

function pill(): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[${INDICATOR_PILL_ATTRIBUTE}]`);
  expect(found, "the pill must be drawn").not.toBeNull();
  return found as HTMLElement;
}

function shadow(): ShadowRoot {
  const root = pill().shadowRoot;
  expect(root, "the card is in an open shadow root").not.toBeNull();
  return root as ShadowRoot;
}

/** What the owner reads: the card and its menu, without the stylesheet's text. */
function text(): string {
  return shadow().querySelector(".wrap")?.textContent ?? "";
}

function buttons(): HTMLElement[] {
  return Array.from(shadow().querySelectorAll<HTMLElement>("button"));
}

function buttonNamed(name: string): HTMLElement | undefined {
  return buttons().find((button) => button.textContent === name || button.getAttribute("aria-label") === name);
}

function menuItems(): string[] {
  return Array.from(shadow().querySelectorAll(".menu [role=menuitem]")).map((item) => item.textContent ?? "");
}

function menuItem(name: string): HTMLElement | undefined {
  return Array.from(shadow().querySelectorAll<HTMLElement>(".menu [role=menuitem]")).find((item) => item.textContent === name);
}

function click(element: HTMLElement | undefined): void {
  expect(element, "the control must be on the card").toBeDefined();
  element?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
}

afterEach(() => {
  applyIndicator({ type: "indicator", show: false }, pillHost());
  document.body.innerHTML = "";
  placePill(document, undefined);
});

describe("T106 the in-page indicator", () => {
  it("renders on show and is gone again on hide", () => {
    const page = pillHost();

    applyIndicator(showMessage(), page);

    expect(text(), "the card shows the worker's words").toContain(words.actingLabel);

    // Shown twice is still one indicator: the worker re-states the card on every change, and a second
    // element would stack on the first for as long as the session held the tab.
    applyIndicator(showMessage({ actingLabel: "Still working in this tab" }), page);
    expect(document.querySelectorAll(`[${INDICATOR_PILL_ATTRIBUTE}]`).length).toBe(1);
    expect(document.querySelectorAll(`[${INDICATOR_GLOW_ATTRIBUTE}]`).length, "and one glow").toBe(1);
    expect(text()).toContain("Still working in this tab");

    applyIndicator({ type: "indicator", show: false }, page);
    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).toBeNull();
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`), "the glow goes with the banner").toBeNull();
  });

  it("stays out of the page's way: the host lets clicks through, and holds no text of its own", () => {
    applyIndicator(showMessage(), pillHost());

    const element = pill();
    expect(element.style.position).toBe("fixed");
    expect(element.style.pointerEvents).toBe("none");
    expect(element.getAttribute(INDICATOR_MARKER_ATTRIBUTE), "excluded from every collection").toBe("");
    expect(element.childNodes.length, "everything is in the shadow root").toBe(0);
    expect(shadow().querySelector("style")?.textContent, "only the card's controls take a click").toMatch(
      /\.card\s*\{[^}]*pointer-events:\s*auto/,
    );
  });

  it("sends ui.agent.focus-main for the owner's own choice in the menu and for nothing else", () => {
    // What a page script can do: it can reach the element and click it, by either route. Every event a
    // script makes is untrusted, and that is the whole difference the control turns on.
    const page = pillHost(never, false);
    applyIndicator(showMessage(), page);
    buttonNamed(words.menu)?.click();
    click(buttonNamed(words.menu));
    expect(menuItems(), "an agent's press opens nothing").toEqual([]);
    expect(page.sent, "a synthetic click must move nobody's focus").toEqual([]);

    // The owner's own click, which no test can forge: jsdom defines `isTrusted` as an unforgeable own
    // getter, exactly as the browser does. So the trust question is asked through one seam whose default
    // *is* `event.isTrusted`, and the trusted half replaces that seam - which leaves the trust check as the
    // only difference between the two halves of this test.
    let owner = true;
    const trusting = { ...pillHost(), isTrustedEvent: () => owner };
    applyIndicator(showMessage(), trusting);
    click(buttonNamed(words.menu));
    owner = false;
    menuItem(words.backToTab)?.click();
    click(menuItem(words.backToTab));
    expect(trusting.sent, "an untrusted click on an item does nothing either").toEqual([]);
    owner = true;
    click(menuItem(words.backToTab));
    expect(trusting.sent).toEqual([{ type: "ui.agent.focus-main" }]);
  });

  it("is never part of a collection", () => {
    document.body.innerHTML = '<p>Ordinary page text</p><button id="real">Real button</button>';
    applyIndicator(showMessage(), pillHost());

    const snapshot = snapshotDocument(document, "https://page.test", 200, undefined, "all-controls");

    expect(snapshot.visibleText).toContain("Ordinary page text");
    expect(snapshot.visibleText, "the indicator's own copy is not page text").not.toContain(words.actingLabel);
    // 004/T117d: the page's own paragraph and button - the walk sees prose now - and nothing of the
    // indicator, which is what this test is about.
    expect(snapshot.targets.map((target) => target.role), "the page's own elements, and only them").toEqual([
      "paragraph",
      "button",
    ]);
    expect(snapshot.targets.find((target) => target.role === "button")?.text).toContain("Real button");
    expect(snapshot.controls).toEqual([]);
  });
});

describe("the message guard (R-603)", () => {
  it("accepts a hide with nothing else, and a show with every field", () => {
    expect(isIndicatorMessage({ type: "indicator", show: false })).toBe(true);
    expect(isIndicatorMessage(showMessage())).toBe(true);
    expect(isIndicatorMessage(showMessage({ mode: "idle", kind: "panel", edge: "bottom", somethingNew: 1 }))).toBe(true);
  });

  it("refuses a show that lacks any listed field, or carries one of the wrong type", () => {
    for (const key of Object.keys(words)) {
      const { [key]: _gone, ...without } = showMessage();
      expect(isIndicatorMessage(without), `a show without ${key}`).toBe(false);
      expect(isIndicatorMessage(showMessage({ [key]: 7 })), `${key} of the wrong type`).toBe(false);
    }
    const { mode: _mode, ...noMode } = showMessage();
    const { kind: _kind, ...noKind } = showMessage();
    expect(isIndicatorMessage(noMode)).toBe(false);
    expect(isIndicatorMessage(noKind)).toBe(false);
  });

  it("refuses the shape of 034 and 035, and a mode or kind this build does not know", () => {
    expect(isIndicatorMessage({ type: "indicator", show: true, label: "Agent", action: "Back" })).toBe(false);
    expect(isIndicatorMessage(showMessage({ mode: "working" }))).toBe(false);
    expect(isIndicatorMessage(showMessage({ mode: "sideways" }))).toBe(false);
    expect(isIndicatorMessage(showMessage({ kind: "other" }))).toBe(false);
    expect(isIndicatorMessage({ type: "indicator" })).toBe(false);
    expect(isIndicatorMessage({ type: "something-else", show: true })).toBe(false);
  });

  it("draws nothing for a refused message", () => {
    expect(applyIndicator({ type: "indicator", show: true, label: "Agent", action: "Back" }, pillHost())).toBe(false);
    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).toBeNull();
  });

  it("reads an edge of the wrong type as the top, as 035 did", () => {
    expect(isIndicatorMessage(showMessage({ edge: 7 }))).toBe(true);
    applyIndicator(showMessage({ edge: 7 }), pillHost());
    expect(pill().style.top).toBe("8px");
  });
});

/**
 * 2026-09-16, 045/FR-649, FR-650 - the glow around the page while an agent is acting in the tab.
 */
describe("the page-edge glow", () => {
  /** jsdom has no `matchMedia`; a test that needs the browser's colour scheme stubs it and takes it away. */
  function preferScheme(scheme: "light" | "dark"): void {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: query.includes("prefers-color-scheme") && query.includes(scheme), media: query }),
    });
  }
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)["matchMedia"];
  });

  it("lights the four edges as a fixed, click-through layer, in the panel's accent, while acting", () => {
    applyIndicator(showMessage(), pillHost());

    const glow = document.querySelector<HTMLElement>(`[${INDICATOR_GLOW_ATTRIBUTE}]`);
    expect(glow, "the glow is drawn with the acting card").not.toBeNull();
    expect(glow?.style.position).toBe("fixed");
    expect(glow?.style.inset).toMatch(/^0(px)?$/);
    expect(glow?.style.pointerEvents).toBe("none");
    expect(glow?.style.boxShadow).toContain("inset");
    expect(glow?.style.boxShadow, "045 F1: no longer the earlier red").not.toContain("255, 59, 48");
    expect(glow?.style.boxShadow, "the light accent #3a3e9e").toContain("rgba(58, 62, 158");
    expect(glow?.getAttribute(INDICATOR_MARKER_ATTRIBUTE), "excluded from every collection").toBe("");
    expect(glow?.getAttribute("aria-hidden")).toBe("true");
    expect(glow?.children.length, "nothing inside it to read or click").toBe(0);
  });

  it("follows the browser's colour scheme: the dark accent #a4a6f2 when it prefers dark, the light one otherwise", () => {
    preferScheme("dark");
    applyIndicator(showMessage(), pillHost());
    const dark = document.querySelector<HTMLElement>(`[${INDICATOR_GLOW_ATTRIBUTE}]`)?.style.boxShadow ?? "";
    expect(dark).toContain("rgba(164, 166, 242");
    expect(dark).not.toContain("58, 62, 158");
    expect(dark).not.toContain("255, 59, 48");

    preferScheme("light");
    applyIndicator(showMessage(), pillHost());
    const light = document.querySelector<HTMLElement>(`[${INDICATOR_GLOW_ATTRIBUTE}]`)?.style.boxShadow ?? "";
    expect(light).toContain("rgba(58, 62, 158");
    expect(light).not.toContain("164, 166, 242");
  });

  it("is drawn only for acting: idle and held cards have none, and a state change takes it away", () => {
    applyIndicator(showMessage({ mode: "idle" }), pillHost());
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`), "idle: no glow").toBeNull();
    applyIndicator(showMessage({ mode: "held" }), pillHost());
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`), "held: no glow").toBeNull();

    applyIndicator(showMessage({ mode: "acting" }), pillHost());
    expect(document.querySelectorAll(`[${INDICATOR_GLOW_ATTRIBUTE}]`).length).toBe(1);
    applyIndicator(showMessage({ mode: "idle" }), pillHost());
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`), "acting turned idle: the glow goes").toBeNull();
    expect(document.querySelectorAll(`[${INDICATOR_PILL_ATTRIBUTE}]`).length).toBe(1);
  });

  it("is the page's edge, so a child frame draws the pill but never a glow", () => {
    applyIndicator(showMessage(), { ...pillHost(), isTopFrame: false });

    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).not.toBeNull();
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`), "one page, one glow").toBeNull();
  });

  it("goes down with the banner and leaves the pointer alone", () => {
    const page = pillHost();
    applyIndicator(showMessage(), page);
    // The pointer wears the same exclusion marker; the banner's removal is by the banner's names.
    const pointer = document.createElement("div");
    pointer.setAttribute(INDICATOR_MARKER_ATTRIBUTE, "");
    pointer.setAttribute("data-hallpass-cursor", "");
    document.body.appendChild(pointer);

    applyIndicator({ type: "indicator", show: false }, page);

    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`)).toBeNull();
    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).toBeNull();
    expect(document.querySelector("[data-hallpass-cursor]"), "the pointer has its own lifetime").not.toBeNull();
  });

  it("is never part of a collection either", () => {
    document.body.innerHTML = '<p>Ordinary page text</p><button id="real">Real button</button>';
    applyIndicator(showMessage(), pillHost());

    const snapshot = snapshotDocument(document, "https://page.test", 200, undefined, "all-controls");

    expect(snapshot.targets.map((target) => target.role)).toEqual(["paragraph", "button"]);
  });
});

/**
 * 004/T107b - the page's half of "the page asks".
 *
 * A navigation reloads this script at `document_start` and the indicator goes with the old
 * document. Rather than have the worker watch every navigation, the freshly loaded script says it
 * is there and the worker answers with that tab's state - the same shape as T107a's lesson, and it
 * heals a worker that was evicted just as well as a page that navigated.
 */
describe("T107b the content script announces itself", () => {
  it("announces on load so the worker can re-raise the indicator", () => {
    const sent: unknown[] = [];
    const runtime = {
      id: "hallpass-test-extension",
      sendMessage: (message: unknown) => void sent.push(message),
      onMessage: { addListener: () => undefined },
    };

    bindAgentContentRuntime(runtime, document);

    expect(sent).toEqual([{ type: "ui.agent.announce" }]);
  });

  it("says nothing when there is no extension runtime to say it to", () => {
    const sent: unknown[] = [];
    const runtime = { sendMessage: (message: unknown) => void sent.push(message) };

    bindAgentContentRuntime(runtime, document);

    expect(sent).toEqual([]);
  });
});

/**
 * 045/T1277 - the acting card (US1, FR-649, FR-651, FR-654).
 */
describe("045 the acting card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws the mark, a live dot, the acting words, Stop and a menu button, and no other control", () => {
    applyIndicator(showMessage(), pillHost());

    expect(shadow().querySelector("svg"), "the Hallpass mark").not.toBeNull();
    expect(shadow().querySelector(".dot.live"), "the live dot").not.toBeNull();
    expect(text()).toContain(words.actingLabel);
    expect(buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([words.stop, words.menu]);
    expect(text(), "the menu is closed until it is pressed").not.toContain(words.backToTab);
    expect(buttons().find((button) => button.textContent === words.stop)?.classList.contains("stop")).toBe(true);
  });

  it("sends nothing for an untrusted press on Stop", async () => {
    const page = pillHost(never, false);
    applyIndicator(showMessage(), page);
    buttonNamed(words.stop)?.click();
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(3000);

    expect(page.pressed).toEqual([]);
    expect(text(), "and nothing is claimed undelivered").not.toContain(words.stopUndelivered);
  });

  it("sends exactly the stop press for a trusted press and awaits the reply", async () => {
    const page = pillHost(async () => ({ accepted: true }));
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(0);

    expect(page.pressed).toEqual([{ type: "ui.agent.pill-stop" }]);
    expect(page.sent, "Stop is not the focus-main control").toEqual([]);
  });

  it("shows nothing extra when accepted: true arrives within a second, or accepted: false", async () => {
    for (const accepted of [true, false]) {
      const page = pillHost(async () => ({ accepted }));
      applyIndicator(showMessage(), page);
      click(buttonNamed(words.stop));
      await vi.advanceTimersByTimeAsync(3000);

      expect(page.pressed.length, "no resend after an answer").toBe(1);
      expect(text()).not.toContain(words.stopUndelivered);
      expect(text()).not.toContain(words.nothingToStop);
    }
  });

  it("shows nothingToStop for about 3 s on outcome nothing, and keeps the card", async () => {
    const page = pillHost(async () => ({ accepted: true, outcome: "nothing" }));
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(0);

    expect(text()).toContain(words.nothingToStop);
    expect(buttonNamed(words.stop), "045 F2: Stop leaves the card while the note shows").toBeUndefined();
    expect(document.querySelectorAll(`[${INDICATOR_PILL_ATTRIBUTE}]`).length).toBe(1);

    await vi.advanceTimersByTimeAsync(2900);
    expect(text()).toContain(words.nothingToStop);
    await vi.advanceTimersByTimeAsync(200);
    expect(text(), "the card is itself again").not.toContain(words.nothingToStop);
    expect(text()).toContain(words.actingLabel);
    expect(buttonNamed(words.stop), "and Stop is back").toBeDefined();
    expect(page.pressed.length, "an answer is an answer: no resend").toBe(1);
  });

  it("sends the same press once more after a silent second, and shows the stop words after two", async () => {
    const page = pillHost(never);
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));

    await vi.advanceTimersByTimeAsync(999);
    expect(page.pressed.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.pressed).toEqual([{ type: "ui.agent.pill-stop" }, { type: "ui.agent.pill-stop" }]);
    expect(text(), "not yet").not.toContain(words.stopUndelivered);

    await vi.advanceTimersByTimeAsync(999);
    expect(text()).not.toContain(words.stopUndelivered);
    await vi.advanceTimersByTimeAsync(1);
    expect(text()).toContain(words.stopUndelivered);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.pressed.length, "one resend, never more").toBe(2);
  });

  it("counts a rejected send as no reply", async () => {
    const page = pillHost(() => Promise.reject(new Error("Extension context invalidated.")));
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));

    await vi.advanceTimersByTimeAsync(1000);
    expect(page.pressed.length, "resent like a silent one").toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(text()).toContain(words.stopUndelivered);
  });

  it("takes an answer to the resend as an answer", async () => {
    const page = pillHost((_press, attempt) => (attempt === 1 ? never() : Promise.resolve({ accepted: true })));
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(5000);

    expect(page.pressed.length).toBe(2);
    expect(text()).not.toContain(words.stopUndelivered);
  });

  it("does not draw on a pill the worker has already taken down", async () => {
    const page = pillHost(never);
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.stop));
    applyIndicator({ type: "indicator", show: false }, page);
    await vi.advanceTimersByTimeAsync(5000);

    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).toBeNull();
    expect(page.pressed.length, "a pill that is gone does not resend").toBe(1);
  });

  it("shows words with markup characters literally", async () => {
    const markup = "<img src=x onerror=alert(1)> & <b>bold</b>";
    applyIndicator(
      showMessage({ mode: "held", heldLabel: markup, resume: markup, resumeUndelivered: markup }),
      pillHost(never),
    );
    expect(shadow().querySelector("img, b"), "no element came from the words").toBeNull();
    expect(text()).toContain(markup);

    click(buttonNamed(markup));
    await vi.advanceTimersByTimeAsync(2000);
    expect(shadow().querySelector("img, b")).toBeNull();
    expect(text().split(markup).length, "the not-delivered words replace the label, and Resume leaves the card").toBe(2);
  });
});

/** 045 F2 - a note card is the warning mark, the note and the menu button; Stop and Resume are not on it. */
describe("045 the note card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const labels = (): Array<string | null> => buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent);

  it("takes Stop away while stopUndelivered shows, and keeps the mark, the note and the menu button", async () => {
    applyIndicator(showMessage(), pillHost(never));
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(2000);

    expect(text()).toContain(words.stopUndelivered);
    expect(shadow().querySelector(".card")?.classList.contains("warn")).toBe(true);
    expect(shadow().querySelector("svg.wi"), "the warning mark").not.toBeNull();
    expect(labels()).toEqual([words.menu]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(labels(), "an undelivered note stays until the card is redrawn").toEqual([words.menu]);

    applyIndicator(showMessage(), pillHost(never));
    expect(labels(), "the redraw brings Stop back").toEqual([words.stop, words.menu]);
  });

  it("takes Resume away while resumeUndelivered shows", async () => {
    applyIndicator(showMessage({ mode: "held" }), pillHost(never));
    click(buttonNamed(words.resume));
    await vi.advanceTimersByTimeAsync(2000);

    expect(text()).toContain(words.resumeUndelivered);
    expect(labels()).toEqual([words.menu]);
  });

  it("takes Stop away while panelUnopened shows", async () => {
    applyIndicator(showMessage(), pillHost(never, true, async () => ({ opened: false })));
    click(buttonNamed(words.menu));
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(0);

    expect(text()).toContain(words.panelUnopened);
    expect(labels()).toEqual([words.menu]);
  });

  it("takes Stop away for the 3 s of nothingToStop, and puts it back when the note ends", async () => {
    applyIndicator(showMessage(), pillHost(async () => ({ accepted: true, outcome: "nothing" })));
    click(buttonNamed(words.stop));
    await vi.advanceTimersByTimeAsync(0);

    expect(text()).toContain(words.nothingToStop);
    expect(labels()).toEqual([words.menu]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(text()).toContain(words.actingLabel);
    expect(labels(), "Stop is back, before the menu button").toEqual([words.stop, words.menu]);
  });
});

/** 045/T1278 - the held card (FR-656). */
describe("045 the held card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws the mark, the held words, Resume and the menu button, and no Stop and no glow", () => {
    applyIndicator(showMessage({ mode: "held" }), pillHost());

    expect(shadow().querySelector("svg")).not.toBeNull();
    expect(text()).toContain(words.heldLabel);
    expect(text()).not.toContain(words.actingLabel);
    expect(buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([words.resume, words.menu]);
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`)).toBeNull();
  });

  it("sends exactly the resume press for a trusted press, and nothing for an untrusted one", async () => {
    const untrusting = pillHost(never, false);
    applyIndicator(showMessage({ mode: "held" }), untrusting);
    buttonNamed(words.resume)?.click();
    click(buttonNamed(words.resume));
    await vi.advanceTimersByTimeAsync(3000);
    expect(untrusting.pressed).toEqual([]);
    expect(text()).not.toContain(words.resumeUndelivered);

    const page = pillHost(async () => ({ accepted: true }));
    applyIndicator(showMessage({ mode: "held" }), page);
    click(buttonNamed(words.resume));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.pressed).toEqual([{ type: "ui.agent.pill-resume" }]);
  });

  it("shows the resume words when a Resume press goes unanswered", async () => {
    const page = pillHost(never);
    applyIndicator(showMessage({ mode: "held" }), page);
    click(buttonNamed(words.resume));
    await vi.advanceTimersByTimeAsync(2000);

    expect(page.pressed).toEqual([{ type: "ui.agent.pill-resume" }, { type: "ui.agent.pill-resume" }]);
    expect(text()).toContain(words.resumeUndelivered);
    expect(text()).not.toContain(words.stopUndelivered);
  });
});

/** 045/T1281 - the idle card and the menu (US2, FR-650, FR-652, FR-653, FR-654). */
describe("045 the idle card and the menu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws the mark and the idle words as one button, with no Stop and no glow", () => {
    applyIndicator(showMessage({ mode: "idle" }), pillHost());

    expect(shadow().querySelector("svg")).not.toBeNull();
    expect(text()).toContain(words.idleLabel);
    expect(buttons().length, "the whole card is the one button").toBe(1);
    expect(buttons()[0]?.textContent).toContain(words.idleLabel);
    expect(buttons()[0]?.getAttribute("aria-label")).toBe(words.menu);
    expect(buttonNamed(words.stop)).toBeUndefined();
    expect(document.querySelector(`[${INDICATOR_GLOW_ATTRIBUTE}]`)).toBeNull();
  });

  it("opens the menu on an owner press on the idle card: back, panel, move to the other edge, stop for outside", () => {
    applyIndicator(showMessage({ mode: "idle", kind: "outside" }), pillHost());
    expect(menuItems()).toEqual([]);

    click(buttons()[0]);

    expect(menuItems()).toEqual([words.backToTab, words.openPanel, words.moveBottom, words.stopAgent]);
  });

  it("leaves out Stop this agent for a panel session, and while acting or held", () => {
    applyIndicator(showMessage({ mode: "idle", kind: "panel" }), pillHost());
    click(buttons()[0]);
    expect(menuItems()).toEqual([words.backToTab, words.openPanel, words.moveBottom]);

    applyIndicator({ type: "indicator", show: false }, pillHost());
    applyIndicator(showMessage({ mode: "acting", kind: "outside" }), pillHost());
    click(buttonNamed(words.menu));
    expect(menuItems(), "an acting card has Stop on its face").toEqual([words.backToTab, words.openPanel, words.moveBottom]);

    applyIndicator({ type: "indicator", show: false }, pillHost());
    applyIndicator(showMessage({ mode: "held", kind: "outside" }), pillHost());
    click(buttonNamed(words.menu));
    expect(menuItems()).toEqual([words.backToTab, words.openPanel, words.moveBottom]);
  });

  it("names the other edge: move to top while the card is at the bottom", () => {
    applyIndicator(showMessage({ mode: "idle", edge: "bottom" }), pillHost());
    click(buttons()[0]);
    expect(menuItems()).toEqual([words.backToTab, words.openPanel, words.moveTop, words.stopAgent]);
  });

  it("opens nothing for an agent's press on the idle card or on the menu button", () => {
    const idle = pillHost(never, false);
    applyIndicator(showMessage({ mode: "idle" }), idle);
    buttons()[0]?.click();
    click(buttons()[0]);
    expect(menuItems()).toEqual([]);

    const acting = pillHost(never, false);
    applyIndicator(showMessage({ mode: "acting" }), acting);
    buttonNamed(words.menu)?.click();
    click(buttonNamed(words.menu));
    expect(menuItems()).toEqual([]);
  });

  it("toggles on the opening control, and shows aria-expanded", () => {
    applyIndicator(showMessage(), pillHost());
    const opener = buttonNamed(words.menu);
    expect(opener?.getAttribute("aria-haspopup")).toBe("menu");
    expect(opener?.getAttribute("aria-expanded")).toBe("false");
    click(opener);
    expect(opener?.getAttribute("aria-expanded")).toBe("true");
    expect(menuItems().length).toBe(3);
    click(opener);
    expect(menuItems()).toEqual([]);
    expect(opener?.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape and on a press outside, and not on a press inside", () => {
    applyIndicator(showMessage(), pillHost());

    click(buttonNamed(words.menu));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    pill().dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    expect(menuItems().length, "neither another key nor a press on the card closes it").toBe(3);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menuItems()).toEqual([]);

    click(buttonNamed(words.menu));
    expect(menuItems().length).toBe(3);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    expect(menuItems()).toEqual([]);
  });

  it("stops listening once the menu is closed, and once the indicator is taken down", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    applyIndicator(showMessage(), pillHost());
    click(buttonNamed(words.menu));
    const added = add.mock.calls.filter(([type]) => type === "keydown" || type === "pointerdown").length;
    expect(added).toBeGreaterThan(0);

    click(buttonNamed(words.menu));
    expect(remove.mock.calls.filter(([type]) => type === "keydown" || type === "pointerdown").length).toBe(added);

    click(buttonNamed(words.menu));
    applyIndicator({ type: "indicator", show: false }, pillHost());
    expect(remove.mock.calls.filter(([type]) => type === "keydown" || type === "pointerdown").length).toBe(added * 2);
    vi.restoreAllMocks();
  });

  it("sends the item's body and closes the menu: back to the agent's tab", () => {
    const page = pillHost();
    applyIndicator(showMessage({ mode: "idle" }), page);
    click(buttons()[0]);
    click(menuItem(words.backToTab));

    expect(page.sent).toEqual([{ type: "ui.agent.focus-main" }]);
    expect(menuItems()).toEqual([]);
  });

  it("sends the open press once for Open side panel, and closes the menu", async () => {
    const page = pillHost(never, true, async () => ({ opened: true }));
    applyIndicator(showMessage({ mode: "idle" }), page);
    click(buttons()[0]);
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(5000);

    expect(page.opened.length).toBe(1);
    expect(page.pressed, "the open press is not a 034 press").toEqual([]);
    expect(menuItems()).toEqual([]);
  });

  it("shows panelUnopened on the card for { opened: false }, keeps the card's state, never resends, shows it once", async () => {
    const page = pillHost(never, true, async () => ({ opened: false }));
    applyIndicator(showMessage({ mode: "held" }), page);
    click(buttonNamed(words.menu));
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(0);

    expect(text()).toContain(words.panelUnopened);
    expect(shadow().querySelector(".card")?.classList.contains("warn"), "the warn-card treatment").toBe(true);
    expect(buttonNamed(words.resume), "045 F2: no Resume while the note shows").toBeUndefined();
    expect(buttonNamed(words.menu), "the menu button stays").toBeDefined();
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.opened.length).toBe(1);
    expect(text().split(words.panelUnopened).length).toBe(2);
  });

  it("shows panelUnopened for a rejected open send and for 2 s of silence, and nothing when it opened", async () => {
    const rejected = pillHost(never, true, () => Promise.reject(new Error("Extension context invalidated.")));
    applyIndicator(showMessage({ mode: "idle" }), rejected);
    click(buttons()[0]);
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(0);
    expect(text()).toContain(words.panelUnopened);

    const silent = pillHost();
    applyIndicator(showMessage({ mode: "idle" }), silent);
    click(buttons()[0]);
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(1999);
    expect(text()).not.toContain(words.panelUnopened);
    await vi.advanceTimersByTimeAsync(1);
    expect(text()).toContain(words.panelUnopened);
    await vi.advanceTimersByTimeAsync(10000);
    expect(silent.opened.length, "never resent").toBe(1);

    const opened = pillHost(never, true, async () => ({ opened: true }));
    applyIndicator(showMessage({ mode: "idle" }), opened);
    click(buttons()[0]);
    click(menuItem(words.openPanel));
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).not.toContain(words.panelUnopened);
  });

  it("does not draw the unopened note on a pill that has been taken down", async () => {
    const page = pillHost();
    applyIndicator(showMessage({ mode: "idle" }), page);
    click(buttons()[0]);
    click(menuItem(words.openPanel));
    applyIndicator({ type: "indicator", show: false }, page);
    await vi.advanceTimersByTimeAsync(5000);
    expect(document.querySelector(`[${INDICATOR_PILL_ATTRIBUTE}]`)).toBeNull();
  });

  it("sends the move press naming the edge the item shows, with 034's timing", async () => {
    const page = pillHost();
    applyIndicator(showMessage({ mode: "idle", edge: "top" }), page);
    click(buttons()[0]);
    click(menuItem(words.moveBottom));
    expect(page.pressed).toEqual([{ type: "ui.agent.pill-move", to: "bottom" }]);
    expect(menuItems()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(page.pressed.length, "resent once after a silent second").toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.pressed.length, "never more").toBe(2);

    const other = pillHost(async () => ({ accepted: true }));
    applyIndicator(showMessage({ mode: "idle", edge: "bottom" }), other);
    click(buttons()[0]);
    click(menuItem(words.moveTop));
    await vi.advanceTimersByTimeAsync(0);
    expect(other.pressed).toEqual([{ type: "ui.agent.pill-move", to: "top" }]);
  });

  it("sends pill-hold for Stop this agent, with the stop timing and words", async () => {
    const page = pillHost();
    applyIndicator(showMessage({ mode: "idle", kind: "outside" }), page);
    click(buttons()[0]);
    click(menuItem(words.stopAgent));
    expect(page.pressed).toEqual([{ type: "ui.agent.pill-hold" }]);
    expect(menuItems()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(page.pressed).toEqual([{ type: "ui.agent.pill-hold" }, { type: "ui.agent.pill-hold" }]);
    expect(text(), "not yet").not.toContain(words.stopUndelivered);
    await vi.advanceTimersByTimeAsync(1000);
    expect(text()).toContain(words.stopUndelivered);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.pressed.length, "one resend, never more").toBe(2);
  });

  it("sends nothing for an untrusted press on an item", async () => {
    const trusting = pillHost();
    applyIndicator(showMessage({ mode: "idle" }), trusting);
    click(buttons()[0]);
    // The menu stays open across a redraw; the redraw's host no longer trusts the event: what a page script's click is.
    const { isTrustedEvent: _trusting, ...page } = trusting;
    applyIndicator(showMessage({ mode: "idle" }), page);
    for (const item of [words.backToTab, words.openPanel, words.moveBottom, words.stopAgent]) {
      menuItem(item)?.click();
      click(menuItem(item));
    }
    await vi.advanceTimersByTimeAsync(5000);

    expect(page.sent).toEqual([]);
    expect(page.pressed).toEqual([]);
    expect(page.opened).toEqual([]);
    expect(menuItems().length, "and the menu stays as it was").toBe(4);
  });

  it("keeps an open menu open across a state change, with the items of the new state", () => {
    const page = pillHost();
    applyIndicator(showMessage({ mode: "acting" }), page);
    click(buttonNamed(words.menu));
    expect(menuItems()).toEqual([words.backToTab, words.openPanel, words.moveBottom]);

    applyIndicator(showMessage({ mode: "acting", actingLabel: "Still working in this tab" }), page);
    expect(text()).toContain("Still working in this tab");
    expect(menuItems(), "the same items").toEqual([words.backToTab, words.openPanel, words.moveBottom]);

    applyIndicator(showMessage({ mode: "idle" }), page);
    expect(menuItems(), "idle outside: Stop this agent joins").toEqual([
      words.backToTab,
      words.openPanel,
      words.moveBottom,
      words.stopAgent,
    ]);

    // It still closes: the listeners of the card that was replaced did not leak.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menuItems()).toEqual([]);
  });

  it("is closed by a hide, and does not come back with the next show", () => {
    const page = pillHost();
    applyIndicator(showMessage(), page);
    click(buttonNamed(words.menu));
    applyIndicator({ type: "indicator", show: false }, page);
    applyIndicator(showMessage(), page);
    expect(menuItems()).toEqual([]);
  });
});

/** 045/T1283, T1284 - the look (US3, FR-657, FR-658, FR-659). */
describe("045 the look", () => {
  const styleText = (): string => shadow().querySelector("style")?.textContent ?? "";

  it("carries its rules in one style element of the shadow root, with a dark scheme rule", () => {
    applyIndicator(showMessage(), pillHost());

    expect(shadow().querySelectorAll("style").length).toBe(1);
    expect(styleText()).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)/);
    expect(styleText(), "the card has its own border and shadow").toMatch(/\.card\s*\{[^}]*box-shadow/);
    expect(styleText()).toMatch(/\.card\s*\{[^}]*border-radius:\s*12px/);
    expect(styleText(), "one line for every word").toMatch(/white-space:\s*nowrap/);
    expect(styleText(), "hover and focus are rules, not script").toMatch(/:hover/);
    expect(styleText()).toMatch(/:focus-visible/);
  });

  it("uses the side panel's warm palette", () => {
    applyIndicator(showMessage(), pillHost());
    // Light: --bg, --accent, --danger; dark: --bg, --accent (apps/extension/src/side-panel/agent/tokens.css).
    for (const value of ["#f9f7f2", "#3a3e9e", "#a33128", "#1b1916", "#a4a6f2", "#f19a8f"]) {
      expect(styleText()).toContain(value);
    }
  });

  it("keeps the idle card within 40 px tall and 200 px wide", () => {
    applyIndicator(showMessage({ mode: "idle" }), pillHost());

    expect(styleText()).toMatch(/\.card\.idle\s*\{[^}]*max-height:\s*40px/);
    expect(styleText()).toMatch(/\.card\.idle\s*\{[^}]*max-width:\s*200px/);
    expect(shadow().querySelector(".card")?.classList.contains("idle")).toBe(true);
  });

  it("opens the menu toward the middle of the page: downward at the top edge, upward at the bottom edge", () => {
    applyIndicator(showMessage({ edge: "top" }), pillHost());
    expect(shadow().querySelector(".wrap")?.getAttribute("data-edge")).toBe("top");
    applyIndicator(showMessage({ edge: "bottom" }), pillHost());
    expect(shadow().querySelector(".wrap")?.getAttribute("data-edge")).toBe("bottom");
    expect(styleText()).toMatch(/\.wrap\[data-edge="bottom"\]\s*\{[^}]*flex-direction:\s*column-reverse/);
  });

  it("uses a constructed stylesheet where the browser has one, which a page's CSP cannot block", () => {
    const sheets: string[] = [];
    class FakeSheet {
      replaceSync(css: string): void {
        sheets.push(css);
      }
    }
    const view = document.defaultView as unknown as Record<string, unknown>;
    const before = view["CSSStyleSheet"];
    view["CSSStyleSheet"] = FakeSheet;
    Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", { configurable: true, writable: true, value: [] });
    try {
      applyIndicator(showMessage(), pillHost());
      expect(sheets.length).toBe(1);
      expect(sheets[0]).toMatch(/prefers-color-scheme:\s*dark/);
      expect(shadow().querySelector("style"), "no style element to block").toBeNull();
    } finally {
      view["CSSStyleSheet"] = before;
      delete (ShadowRoot.prototype as unknown as Record<string, unknown>)["adoptedStyleSheets"];
    }
  });
});

/** 034 T1013 - the entry turns a press into a reply, and a rejected send into "no reply". */
describe("034 the entry's press", () => {
  it("resolves with the worker's reply and sends the press as the only message", async () => {
    const sent: unknown[] = [];
    const runtime = {
      id: "hallpass-test-extension",
      sendMessage: (message: unknown) => {
        sent.push(message);
        return Promise.resolve({ accepted: true });
      },
      onMessage: { addListener: () => undefined },
    };
    const reply = await indicatorHost(runtime, document).press?.({ type: "ui.agent.pill-stop" });

    expect(reply).toEqual({ accepted: true });
    expect(sent).toEqual([{ type: "ui.agent.pill-stop" }]);
  });

  it("045 hands back outcome nothing, and no other outcome", async () => {
    const answer = (reply: unknown) => indicatorHost({ sendMessage: () => Promise.resolve(reply) }, document);

    expect(await answer({ accepted: true, outcome: "nothing" }).press?.({ type: "ui.agent.pill-stop" })).toEqual({
      accepted: true,
      outcome: "nothing",
    });
    expect(await answer({ accepted: true, outcome: "other" }).press?.({ type: "ui.agent.pill-stop" })).toEqual({ accepted: true });
    expect(await answer({ accepted: false }).press?.({ type: "ui.agent.pill-hold" })).toEqual({ accepted: false });
  });

  it("045 sends the hold press as the only message", async () => {
    const sent: unknown[] = [];
    const runtime = { sendMessage: (message: unknown) => (sent.push(message), Promise.resolve({ accepted: true })) };
    await indicatorHost(runtime, document).press?.({ type: "ui.agent.pill-hold" });
    expect(sent).toEqual([{ type: "ui.agent.pill-hold" }]);
  });

  it("resolves as no reply when the send is rejected or throws", async () => {
    const rejecting = { sendMessage: () => Promise.reject(new Error("gone")) };
    const throwing = {
      sendMessage: () => {
        throw new Error("gone");
      },
    };

    expect(await indicatorHost(rejecting, document).press?.({ type: "ui.agent.pill-resume" })).toBeUndefined();
    expect(await indicatorHost(throwing, document).press?.({ type: "ui.agent.pill-resume" })).toBeUndefined();
  });

  it("resolves as no reply for an answer that is not a { accepted } reply", async () => {
    const runtime = { sendMessage: () => Promise.resolve("hello") };

    expect(await indicatorHost(runtime, document).press?.({ type: "ui.agent.pill-stop" })).toBeUndefined();
  });

  it("035 resolves the move press and the open press the same way", async () => {
    const sent: unknown[] = [];
    const runtime = {
      sendMessage: (message: unknown) => {
        sent.push(message);
        return Promise.resolve((message as { type: string }).type === "ui.agent.pill-open-panel" ? { opened: true } : { accepted: true });
      },
    };
    const entry = indicatorHost(runtime, document);

    expect(await entry.press?.({ type: "ui.agent.pill-move", to: "bottom" })).toEqual({ accepted: true });
    expect(await entry.openPanel?.()).toEqual({ opened: true });
    expect(sent).toEqual([{ type: "ui.agent.pill-move", to: "bottom" }, { type: "ui.agent.pill-open-panel" }]);

    const rejecting = indicatorHost({ sendMessage: () => Promise.reject(new Error("gone")) }, document);
    expect(await rejecting.openPanel?.()).toBeUndefined();
    const odd = indicatorHost({ sendMessage: () => Promise.resolve({ accepted: true }) }, document);
    expect(await odd.openPanel?.(), "a reply that is not { opened } is no reply").toBeUndefined();
  });
});

/**
 * 035, 045 - where the card sits: the owner's edge, stepping aside for what the agent points at, in every state.
 */
describe("035 the card's edge and place", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("T1033 the edge", () => {
    it("draws at top: 8px, right: 8px for edge top and for no edge", () => {
      applyIndicator(showMessage({ edge: "top" }), pillHost());
      expect(pill().style.top).toBe("8px");
      expect(pill().style.bottom).toBe("");
      expect(pill().style.right).toBe("8px");

      applyIndicator(showMessage(), pillHost());
      expect(pill().style.top).toBe("8px");
      expect(pill().style.bottom).toBe("");
    });

    it("draws at bottom: 8px, right: 8px for edge bottom", () => {
      applyIndicator(showMessage({ edge: "bottom" }), pillHost());
      expect(pill().style.bottom).toBe("8px");
      expect(pill().style.top).toBe("");
      expect(pill().style.right).toBe("8px");
    });
  });

  describe("T1035 placeFor", () => {
    const viewport = { width: 1000, height: 800 };
    // Top area: x 692..998, y 0..46. Bottom area: x 692..998, y 754..800.
    const pillBox = { x: 700, y: 8, width: 290, height: 30 };
    const at = (x: number, y: number) => ({ point: { x, y } });

    it("is the owner's edge with no points", () => {
      expect(placeFor("top", pillBox, viewport, undefined)).toBe("top");
      expect(placeFor("bottom", pillBox, viewport, undefined)).toBe("bottom");
    });

    it("steps to the other edge for a point inside the owner's area, grown by 8 px", () => {
      expect(placeFor("top", pillBox, viewport, at(800, 20))).toBe("bottom");
      expect(placeFor("top", pillBox, viewport, at(692, 46))).toBe("bottom");
      expect(placeFor("bottom", pillBox, viewport, at(800, 780))).toBe("top");
    });

    it("stays at the owner's edge for a point 1 px outside the grown area", () => {
      expect(placeFor("top", pillBox, viewport, at(800, 47))).toBe("top");
      expect(placeFor("top", pillBox, viewport, at(691, 20))).toBe("top");
      expect(placeFor("top", pillBox, viewport, at(999, 20))).toBe("top");
      expect(placeFor("bottom", pillBox, viewport, at(800, 753))).toBe("bottom");
    });

    it("counts a box that overlaps the area while its centre is outside", () => {
      const points = { point: { x: 550, y: 130 }, box: { x: 100, y: 30, width: 900, height: 200 } };
      expect(placeFor("top", pillBox, viewport, points)).toBe("bottom");
      expect(placeFor("top", pillBox, viewport, { point: points.point })).toBe("top");
    });

    it("stays at the owner's edge when the points overlap both areas", () => {
      const short = { width: 1000, height: 80 };
      // Top area y 0..46; bottom area y 34..80: y 40 is in both.
      expect(placeFor("top", pillBox, short, at(800, 40))).toBe("top");
      expect(placeFor("bottom", pillBox, short, at(800, 40))).toBe("bottom");
      const tall = { point: { x: 800, y: 400 }, box: { x: 750, y: 0, width: 100, height: 800 } };
      expect(placeFor("top", pillBox, viewport, tall)).toBe("top");
      expect(placeFor("bottom", pillBox, viewport, tall)).toBe("bottom");
    });
  });

  describe("T1036 the card's place on the page", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const box = this.hasAttribute(INDICATOR_PILL_ATTRIBUTE)
          ? { x: 700, y: 8, width: 290, height: 30 }
          : { x: 0, y: 0, width: 0, height: 0 };
        return { ...box, left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, toJSON: () => box };
      });
    });

    it("moves the host element in every state", () => {
      for (const mode of ["acting", "idle", "held"]) {
        applyIndicator(showMessage({ mode }), pillHost());
        expect(pill().style.top, `${mode} starts at the top`).toBe("8px");

        placePill(document, { point: { x: 800, y: 20 } });
        expect(pill().style.bottom, `${mode} steps aside`).toBe("8px");
        expect(pill().style.top).toBe("");
        expect(shadow().querySelector(".wrap")?.getAttribute("data-edge"), "and the menu follows").toBe("bottom");

        placePill(document, undefined);
        expect(pill().style.top, `${mode} comes back`).toBe("8px");
        expect(pill().style.bottom).toBe("");
        expect(shadow().querySelector(".wrap")?.getAttribute("data-edge")).toBe("top");
      }
    });

    it("names the edge the card is not at in the open menu, and presses it", async () => {
      const page = pillHost(async () => ({ accepted: true }));
      applyIndicator(showMessage({ mode: "idle" }), page);
      click(buttons()[0]);
      expect(menuItem(words.moveBottom)).toBeDefined();

      // US2 scenario 4: while stepped aside, the item names the edge the card is not at - and the menu stays open.
      placePill(document, { point: { x: 800, y: 20 } });
      expect(menuItem(words.moveBottom)).toBeUndefined();
      click(menuItem(words.moveTop));
      await vi.advanceTimersByTimeAsync(0);
      expect(page.pressed).toEqual([{ type: "ui.agent.pill-move", to: "top" }]);

      applyIndicator(showMessage({ mode: "idle" }), page);
      click(buttons()[0]);
      expect(menuItem(words.moveTop), "the redraw keeps the step aside").toBeDefined();
      placePill(document, undefined);
      expect(menuItem(words.moveBottom)).toBeDefined();
    });

    it("keeps the agent's last points across a redraw from a new indicator message", () => {
      applyIndicator(showMessage(), pillHost());
      placePill(document, { point: { x: 800, y: 20 } });

      applyIndicator(showMessage({ actingLabel: "Still working" }), pillHost());
      expect(pill().style.bottom, "the redraw does not undo the step aside").toBe("8px");

      // The owner moved to the bottom: the kept point at the top-right is clear of the bottom area.
      applyIndicator(showMessage({ edge: "bottom" }), pillHost());
      expect(pill().style.bottom).toBe("8px");
      placePill(document, { point: { x: 800, y: 750 } });
      expect(pill().style.top, "a point under the owner's bottom edge steps it to the top").toBe("8px");
    });

    it("forgets the points when the indicator is taken down", () => {
      applyIndicator(showMessage(), pillHost());
      placePill(document, { point: { x: 800, y: 20 } });
      applyIndicator({ type: "indicator", show: false }, pillHost());
      applyIndicator(showMessage(), pillHost());
      expect(pill().style.top).toBe("8px");
    });

    it("remembers points that arrive before the pill is drawn", () => {
      placePill(document, { point: { x: 800, y: 20 } });
      applyIndicator(showMessage(), pillHost());
      expect(pill().style.bottom).toBe("8px");
    });
  });
});
