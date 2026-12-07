import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentPanelState } from "@hallpass/contracts";
import {
  IDLE,
  NOT_PAIRED,
  PAIRED,
  installAgentPort,
  project,
  renderShell,
  ui,
  uninstallAgentPort,
  type FakeAgentPort,
} from "./helpers/agent-shell-harness.js";

/**
 * 006/T198 — the panel is operable and readable (FR-092, FR-093, R-129, R-130).
 *
 * Two halves. The first renders every composition the shell can land on and asks, per control,
 * the two things a screen reader and a keyboard need: a name, and a place in the tab sequence.
 * The names come from testing-library's own role queries, so a control counts as named only if
 * `getByRole` would find it by that name - which is how the e2e fixtures find it too.
 *
 * The second half reads `tokens.css` as text, resolves the light and the dark theme, and checks the
 * contrast of every (text, surface) pair `agent.css` puts on screen with the WCAG formula written
 * out below. The pairs are listed here on purpose: a token added to the stylesheet without a line
 * in this list is not a pair this test vouches for.
 */

const SHOP = "https://shop.test";
const LONG_SITE = "https://a-very-long-host-name.documentation.example.test:8443";
const TWO_SITES: AgentPanelState["sites"] = [
  { site: SHOP, mode: "skip-checks", diagnosticsGranted: false },
  { site: LONG_SITE, mode: "ask", diagnosticsGranted: true },
];

const TWO_SESSIONS: AgentPanelState = {
  ...IDLE,
  paired: [PAIRED, { agentId: "agent-2", displayName: "Second Agent", origin: "stdio:local", acceptedAt: "2026-09-13T00:00:00.000Z" }],
  sessions: [
    {
      sessionId: "sess-aaaa1111",
      agentId: "agent-1",
      tabs: [{ tabId: 3, url: "https://shop.test/", title: "Shop", active: true, holder: "this" }],
      sites: ["shop.test"],
      state: "waiting",
      label: "shop-frontend",
      colour: "cyan",
      startedAt: "2026-09-13T00:00:00.000Z",
      lastActivityAt: "2026-09-13T00:00:02.000Z",
    },
    { sessionId: "sess-bbbb2222", agentId: "agent-2", tabs: [], sites: [], state: "working", inFlight: 1, lastActivityAt: "2026-09-13T00:00:01.000Z" },
  ],
  sites: TWO_SITES,
};

const PENDING = { agentId: "agent-9", displayName: "New Agent", origin: "stdio:local" };
const SITE = "https://fixtures.test:19443";
const PROMPT = { promptId: "prompt-1", site: SITE, tool: "click" as const, argsSummary: "click", targetLabel: "Save", targetRole: "button" };
const PLAN = { planId: "plan-1", site: SITE, steps: [{ tool: "click" as const, summary: "click" }, { tool: "type" as const, summary: "type" }] };

const CONTROL_SELECTOR = "button, select, input, summary, a, textarea";
/** The roles the shell's controls take: a `<select>` is a combobox, a menu's button a menuitem. */
const CONTROL_ROLES = ["button", "menuitem", "combobox", "checkbox", "link", "textbox"];

function controls(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)];
}

/** Every control testing-library can find by a non-empty accessible name. */
function namedControls(): Set<Element> {
  const named = new Set<Element>();
  for (const role of CONTROL_ROLES) {
    for (const element of screen.queryAllByRole(role, { name: /\S/ })) named.add(element);
  }
  return named;
}

function expectNamedAndReachable(): void {
  const all = controls();
  expect(all.length).toBeGreaterThan(0);
  const named = namedControls();
  for (const control of all) {
    const label = `${control.tagName.toLowerCase()} "${control.textContent?.trim() ?? ""}"`;
    if (control.tagName === "SUMMARY") {
      // `<summary>` has no ARIA role testing-library maps; its name is its content.
      expect(control.textContent?.trim(), label).not.toBe("");
    } else {
      expect(named.has(control), `${label} has no accessible name`).toBe(true);
    }
    expect(control.tabIndex, `${label} is out of the tab sequence`).toBeGreaterThanOrEqual(0);
    expect(control.getAttribute("tabindex"), label).not.toBe("-1");
    expect((control as HTMLButtonElement).disabled, label).not.toBe(true);
  }
}

describe("T198 every control has a name and a place in the tab order", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  it("not-paired page", () => {
    renderShell();
    project(port, NOT_PAIRED);
    expectNamedAndReachable();
  });

  it("bridge-lost page", () => {
    renderShell();
    project(port, { ...IDLE, bridge: "disconnected", diagnostics: { relayPid: 1, lastDisconnect: { at: "2026-09-13T01:02:03.000Z", reason: "gone" } } });
    expectNamedAndReachable();
  });

  it("idle: status row with its menu open, and the empty-state link", () => {
    renderShell();
    project(port, { ...IDLE, sites: TWO_SITES });
    // 024 R-381: the empty state names a place to go, as a button.
    expect(screen.getByRole("button", { name: ui("agent.sessions.openSettings") })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ui("agent.status.menu") }));
    // 024: the menu's one entry is Settings; the site list and the unpair rows are on the settings page.
    expect(screen.getByRole("menuitem", { name: ui("agent.status.settings") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: `What the agent may do on ${SHOP}` })).toBeNull();
    expectNamedAndReachable();
  });

  it("two session cards, each a labelled section with an expanded-state press and only the controls that apply (036 FR-541 - FR-551)", () => {
    renderShell();
    project(port, TWO_SESSIONS);
    expectNamedAndReachable();
    const card = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-session-id="${id}"]`) as HTMLElement;
    for (const id of ["sess-aaaa1111", "sess-bbbb2222"]) {
      expect(card(id).getAttribute("aria-labelledby")).toBeTruthy();
      // Both need the owner or are working, so both are open and say so on their one open/fold press.
      const toggle = card(id).querySelector<HTMLElement>(".agent-session-toggle")!;
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.getAttribute("aria-label")).toMatch(/^Hide details for /);
      expect(toggle.getAttribute("aria-describedby")).toBeTruthy();
      expect(within(card(id)).getByRole("button", { name: ui("agent.session.stop") })).toBeTruthy();
    }
    // Waiting and holding one tab: Answer, take back, no interrupt. Working and holding none: the reverse.
    expect(within(card("sess-aaaa1111")).getByRole("button", { name: ui("agent.session.takeBack").replace("{n}", "1") })).toBeTruthy();
    expect(within(card("sess-aaaa1111")).getByRole("button", { name: ui("agent.session.answer") })).toBeTruthy();
    expect(within(card("sess-aaaa1111")).queryByRole("button", { name: ui("agent.session.interrupt") })).toBeNull();
    expect(within(card("sess-bbbb2222")).getByRole("button", { name: ui("agent.session.interrupt") })).toBeTruthy();
    expect(within(card("sess-bbbb2222")).queryByRole("button", { name: /Take back/ })).toBeNull();
    // The bar and the chevron are decoration, out of the accessibility tree.
    expect(card("sess-aaaa1111").querySelector(".agent-session-bar")?.getAttribute("aria-hidden")).toBe("true");
    expect(card("sess-aaaa1111").querySelector(".agent-session-chevron")?.getAttribute("aria-hidden")).toBe("true");
  });

  it.each([
    ["pairing", { ...NOT_PAIRED, pending: PENDING }, ui("agent.pairingTitle")],
    ["consent", { ...IDLE, prompt: PROMPT }, ui("agent.promptTitle")],
    ["plan", { ...IDLE, plan: PLAN }, ui("agent.planTitle")],
  ] as const)("the %s prompt is a named dialog whose first control takes focus", (_kind, state, title) => {
    renderShell();
    project(port, state);
    const dialog = screen.getByRole("dialog", { name: title });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expectNamedAndReachable();
    const first = dialog.querySelector<HTMLElement>(CONTROL_SELECTOR);
    expect(first).toBeTruthy();
    expect(document.activeElement).toBe(first);
  });
});

/* ---------- contrast (FR-092): tokens.css parsed as text, WCAG 2.x relative luminance ---------- */

type Theme = Record<string, string>;

function readTokens(): { light: Theme; dark: Theme } {
  // A plain path: under jsdom `new URL()` yields the page's URL class, which `fileURLToPath` rejects.
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/side-panel/agent/tokens.css"), "utf8");
  const marker = "@media (prefers-color-scheme: dark)";
  const at = css.indexOf(marker);
  expect(at, "tokens.css declares a dark theme under prefers-color-scheme").toBeGreaterThan(0);
  const parse = (block: string): Theme =>
    Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1] ?? "", (m[2] ?? "").toLowerCase()]));
  const light = parse(css.slice(0, at));
  // The dark block only overrides; anything it leaves alone keeps its light value.
  const dark = { ...light, ...parse(css.slice(at)) };
  return { light, dark };
}

function luminance(hex: string): number {
  const channel = (index: number): number => {
    const c = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every (text, surface) pair agent.css paints. Text first, the surface it sits on second. */
const TEXT_ON_SURFACE: ReadonlyArray<[text: string, surface: string, where: string]> = [
  ["text", "bg", "body copy on the panel ground"],
  ["text", "surface", "body copy on a card"],
  ["text", "surface-2", "body copy on a nested surface (menu, pill, details)"],
  ["text-2", "bg", "secondary copy on the panel ground"],
  ["text-2", "surface", "secondary copy on a card"],
  ["text-2", "surface-2", "secondary copy on a nested surface"],
  ["accent-text", "accent", "label of a filled (primary) button"],
  ["accent", "surface", "accent used as text on a card (outlined button, link)"],
  ["warn", "surface", "a waiting card's state line (016 FR-230)"],
  ["danger", "surface", "the outlined Stop button on a card"],
  ["ok", "surface", "the connected state on a card"],
  ["ok", "bg", "the connected state on the panel ground"],
  // 020 FR-322, D-020-2: the indigo set. Meta copy (text-3) is held to the same bar as body copy.
  ["text-3", "bg", "meta copy and placeholders on the panel ground"],
  ["text-3", "surface", "meta copy on a card"],
  ["text-3", "surface-2", "meta copy on a bubble, chip or hover ground"],
  ["accent", "bg", "accent used as text on the panel ground"],
  ["accent", "accent-soft", "accent used as text on its own soft ground (selected chip)"],
  ["warn", "bg", "a warning line on the panel ground"],
  ["warn", "warn-soft", "a warning banner"],
  // 020 FR-320 (T597): the agent's own review, on, in the mode chip and its menu.
  ["text", "warn-soft", "the mode chip while the agent's own review is on"],
  ["text-2", "warn-soft", "a mode's explanation while the agent's own review is on"],
  ["danger", "bg", "an error line on the panel ground"],
  ["danger", "danger-soft", "an error banner"],
  // T602: a disabled primary button (Send with an empty box); above the 3:1 asked of it.
  ["text-3", "surface-2", "the label of a disabled primary button"],
  // 047 FR-681, R-616, R-620: the attention badge's glyph on its ground, and the text on the header band.
  ["on-warn", "warn", "the \"!\" of a warning attention badge"],
  ["on-danger", "danger", "the \"!\" of an error attention badge"],
  ["text", "header-bg", "tab labels and the status row on the header band"],
  ["text-2", "header-bg", "secondary copy on the header band"],
  ["accent", "header-bg", "the selected tab on the header band"],
];

const REQUIRED_TOKENS = [
  "bg", "surface", "surface-2", "text", "text-2", "line", "accent", "accent-text", "ok", "warn", "danger", "focus",
  // 020 FR-322: the indigo set's extra names.
  "code", "line-strong", "text-3", "accent-soft", "accent-line", "warn-soft", "danger-soft",
  // 036 R-539: the hairline inside a session card (a separator, never text).
  "line-soft",
  // 047 FR-678, R-616: the header band's ground and the attention badge's glyph colours.
  "header-bg", "on-warn", "on-danger",
  // 016 FR-225: the session stripes, Chrome's tab-group palette in each theme (decoration, not text).
  "group-cyan", "group-green", "group-purple", "group-pink", "group-orange", "group-grey", "group-blue",
];

describe("T198 contrast of every text/surface token pair, both themes", () => {
  let themes: ReturnType<typeof readTokens>;

  beforeAll(() => {
    themes = readTokens();
  });

  it.each(["light", "dark"] as const)("%s theme declares every colour token as a 6-digit hex", (name) => {
    for (const token of REQUIRED_TOKENS) {
      expect(themes[name][token], `--${token} (${name})`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it.each(["light", "dark"] as const)("%s theme keeps every text/surface pair at 4.5:1 or better", (name) => {
    const theme = themes[name];
    for (const [text, surface, where] of TEXT_ON_SURFACE) {
      const ratio = contrast(theme[text] ?? "#000000", theme[surface] ?? "#000000");
      expect(ratio, `${where}: --${text} ${theme[text]} on --${surface} ${theme[surface]} (${name}) = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the focus ring stands out from both the ground and a card in both themes (3:1, non-text)", () => {
    for (const name of ["light", "dark"] as const) {
      const theme = themes[name];
      for (const surface of ["bg", "surface"]) {
        expect(contrast(theme.focus ?? "#000000", theme[surface] ?? "#000000"), `--focus on --${surface} (${name})`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
