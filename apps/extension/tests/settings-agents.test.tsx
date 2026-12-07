import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { settingsStateSchema } from "@hallpass/contracts";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, hashOf, okSend, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";


/**
 * 024 T756 / T772 - the Agents section from the projection alone: the agent's state (R-374), the
 * collapsed row, which cards start open, and the navigation's counts. The data is prototype A's.
 *
 * 044: the one card is Usher's; Claude Code's and Hermes' cards, the Enabled switch, Make default and
 * the default mark left with the side panel's agent choice (see `settings-usher-only-044.test.tsx`).
 *
 * 047 R-617: the cards are on the Usher tab (with the browser-tools table under them), and what the side
 * list counted is told by the tabs and the Overview.
 */
afterEach(cleanup);

/** The card's name button - the only one with aria-expanded. */
const disclosure = (cardElement: HTMLElement): HTMLElement => {
  const found = cardElement.querySelector<HTMLElement>("button[aria-expanded]");
  if (found === null) throw new Error("no disclosure button");
  return found;
};
const card = (container: HTMLElement, agent: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-agent="${agent}"]`);
  if (found === null) throw new Error(`no card for ${agent}`);
  return found;
};

const needsDownload = (state = prototypeAState(NOW)) =>
  withAgent(state, "usher", () => ({ agent: "usher", availability: "needs-install", accepts: { image: true, context: true } }));
const downloading = (state = prototypeAState(NOW)) =>
  withAgent(state, "usher", () => ({
    agent: "usher",
    availability: "needs-install",
    installing: "downloading",
    install: { phase: "downloading", percent: 42, etaSeconds: 191, startedAt: new Date(NOW).toISOString(), browserId: "browser-work" },
  }));
const preRelease = (state = prototypeAState(NOW)) => withAgent(state, "usher", (entry) => ({ ...entry, notes: ["pre-release"] }));

describe("T756 the fixture is a settings projection", () => {
  it("parses with the contract's own schema", () => {
    expect(() => settingsStateSchema.parse(prototypeAState(NOW))).not.toThrow();
  });
});

describe("T756 state mapping (R-374, D-024-14)", () => {
  it("shows the state of Usher's card, read from the overview entry", () => {
    const { container } = renderSettings();
    expect(card(container, "usher").getAttribute("data-state")).toBe("ready");
    expect(within(card(container, "usher")).getByText(ui("settings.state.ready"))).toBeTruthy();
    // 044: Usher is the only offered agent, so no other card is there.
    expect(container.querySelectorAll(".cards [data-agent]")).toHaveLength(1);
    const needs = renderSettings({ state: needsDownload() });
    expect(card(needs.container, "usher").getAttribute("data-state")).toBe("needsDownload");
    expect(within(card(needs.container, "usher")).getByText(ui("settings.state.needsDownload"))).toBeTruthy();
    needs.unmount();
    const busy = renderSettings({ state: downloading() });
    expect(card(busy.container, "usher").getAttribute("data-state")).toBe("downloading");
    expect(within(card(busy.container, "usher")).getByText(ui("settings.state.downloading"))).toBeTruthy();
  });

  it("maps a program that is not there, or whose version cannot be read, to Not installed", () => {
    const missing = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "missing" }));
    const first = renderSettings({ state: missing });
    expect(card(first.container, "usher").getAttribute("data-state")).toBe("notInstalled");
    expect(within(card(first.container, "usher")).getByText(ui("settings.state.notInstalled"))).toBeTruthy();
    first.unmount();

    const unreadable = withAgent(prototypeAState(NOW), "usher", () => ({
      agent: "usher",
      availability: "version-problem",
      detail: "Usher was found, but `--version` did not print a version number.",
    }));
    const second = renderSettings({ state: unreadable });
    expect(card(second.container, "usher").getAttribute("data-state")).toBe("notInstalled");
  });

  it("says a --version that did not answer in time (R-374 versionTimedOut), never 'did not report a version number'", () => {
    const slow = withAgent(prototypeAState(NOW), "usher", () => ({
      agent: "usher",
      availability: "version-problem",
      detail: "Usher was found, but did not answer `--version` within 5 s.",
      versionTimedOut: true,
    }));
    for (const locale of ["en-US", "zh-TW"] as const) {
      const { container, unmount } = renderSettings({ state: slow, appearance: { theme: "system", language: locale } });
      const usher = card(container, "usher");
      if (disclosure(usher).getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure(usher));
      expect(usher.getAttribute("data-state")).toBe("notInstalled");
      expect(within(usher).getByText(ui("settings.warning.versionTimedOut", { agent: "Usher" }, locale))).toBeTruthy();
      expect(within(usher).queryByText(ui("settings.warning.versionUnreadable", { agent: "Usher" }, locale))).toBeNull();
      unmount();
    }
  });

  it("#25 once the background retry timed out too, says the computer may be busy and to check again in a moment", () => {
    const busy = withAgent(prototypeAState(NOW), "usher", () => ({
      agent: "usher",
      availability: "version-problem",
      detail: "Usher was found, but did not answer `--version` within 30 s.",
      versionTimedOut: true,
      versionRetried: true,
    }));
    for (const locale of ["en-US", "zh-TW"] as const) {
      const { container, unmount } = renderSettings({ state: busy, appearance: { theme: "system", language: locale } });
      const usher = card(container, "usher");
      if (disclosure(usher).getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure(usher));
      expect(within(usher).getByText(ui("settings.warning.versionBusy", { agent: "Usher", seconds: 30 }, locale))).toBeTruthy();
      expect(within(usher).queryByText(ui("settings.warning.versionTimedOut", { agent: "Usher" }, locale))).toBeNull();
      unmount();
    }
  });

  it("says nothing is needed first for a ready Usher, and that the prerequisites wait for the download otherwise", () => {
    const missing = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "missing" }));
    const { container } = renderSettings({ state: missing });
    if (disclosure(card(container, "usher")).getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure(card(container, "usher")));
    const usher = within(card(container, "usher"));
    expect(usher.queryByText(ui("settings.check.helperMissing"))).toBeNull();
    expect(usher.getByText(ui("settings.check.afterDownload"))).toBeTruthy();

    const ready = renderSettings();
    fireEvent.click(disclosure(card(ready.container, "usher")));
    expect(within(card(ready.container, "usher")).getByText(ui("settings.check.nothingNeeded"))).toBeTruthy();
  });

  it("maps a ready agent with a note to Ready with warnings, and one without to Ready", () => {
    const { container } = renderSettings({ state: preRelease() });
    expect(card(container, "usher").getAttribute("data-state")).toBe("readyWarnings");
  });
});

describe("T756 the collapsed row and which cards start open (FR-377)", () => {
  it("starts a card that needs a download or carries warnings open, and a ready one closed", () => {
    const { container } = renderSettings();
    expect(disclosure(card(container, "usher")).getAttribute("aria-expanded")).toBe("false");
    const needs = renderSettings({ state: needsDownload() });
    expect(disclosure(card(needs.container, "usher")).getAttribute("aria-expanded")).toBe("true");
    const warned = renderSettings({ state: preRelease() });
    expect(disclosure(card(warned.container, "usher")).getAttribute("aria-expanded")).toBe("true");
  });

  it("shows on a collapsed row the name, the state and the download's bar", () => {
    const { container } = renderSettings();
    const usher = card(container, "usher");
    // Closed: the checks and the actions are not in the page.
    expect(within(usher).queryByText(ui("settings.check.version"))).toBeNull();

    const busy = renderSettings({ state: downloading() });
    const downloadingCard = card(busy.container, "usher");
    const bar = within(downloadingCard).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(within(downloadingCard).getByText("42 %")).toBeTruthy();
  });

  it("shows the warning count on a row that has a warning, in the singular for one", () => {
    const other = renderSettings({ state: preRelease() });
    const usher = card(other.container, "usher");
    fireEvent.click(disclosure(usher)); // a card with a warning starts open; closed, its row carries the count
    expect(within(usher).getByText(ui("settings.card.warningsOne", { count: 1 }))).toBeTruthy();
  });

  it("opens a collapsed card when its name is activated, and closes it when activated again", () => {
    const { container } = renderSettings();
    const usher = card(container, "usher");
    const name = disclosure(usher);
    fireEvent.click(name);
    expect(name.getAttribute("aria-expanded")).toBe("true");
    expect(within(usher).getByText(ui("settings.check.version"))).toBeTruthy();
    expect(within(usher).getAllByText(/0\.1\.0/).length).toBeGreaterThan(0);
    fireEvent.click(name);
    expect(name.getAttribute("aria-expanded")).toBe("false");
    expect(within(usher).queryByText(ui("settings.check.version"))).toBeNull();
  });

  it("keeps a card the owner opened open when the projection changes", () => {
    const harness = renderSettings();
    const usher = card(harness.container, "usher");
    fireEvent.click(disclosure(usher));
    harness.project(preRelease());
    expect(disclosure(card(harness.container, "usher")).getAttribute("aria-expanded")).toBe("true");
  });

  it("opens the card a route names (#agents/<agent>)", () => {
    const { container } = renderSettings({ route: { section: "usher", agent: "usher" } });
    expect(disclosure(card(container, "usher")).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("T756 the tabs and the Overview's Usher tile (FR-376; 047 FR-683, FR-685)", () => {
  const usherTile = (container: HTMLElement): HTMLElement => container.querySelector<HTMLElement>('[data-overview-tile="usher"]')!;

  it("names the five tabs, Usher current, and the site count on the Overview", () => {
    const usher = renderSettings({ state: preRelease() });
    const nav = screen.getByRole("navigation", { name: ui("settings.nav.label") });
    const tab = within(nav).getByRole("button", { name: new RegExp(ui("settings.tabs.usher")) });
    expect(tab.getAttribute("aria-current")).toBe("page");
    for (const id of ["overview", "outside", "sites", "connection"]) {
      expect(within(nav).getByRole("button", { name: new RegExp(ui(`settings.tabs.${id}`)) })).toBeTruthy();
    }
    usher.unmount();
    const { container } = renderSettings({ route: "overview", state: preRelease() });
    expect(container.querySelector('[data-overview-tile="sites"]')?.textContent).toContain(ui("settings.nav.siteCount", { count: 3 }));
    // A card with a warning is not counted ready.
    expect(usherTile(container).textContent).toContain(ui("settings.state.readyWarnings"));
  });

  it("tells ready, downloading, needing attention and warned on the Usher tile; only a needed step is an item", () => {
    const cases = [
      [prototypeAState(NOW), "settings.state.ready", 0],
      [preRelease(), "settings.state.readyWarnings", 0],
      [downloading(), "settings.state.downloading", 0],
      [needsDownload(), "settings.state.needsDownload", 1],
    ] as const;
    for (const [state, key, items] of cases) {
      const { container, unmount } = renderSettings({ route: "overview", state });
      expect(usherTile(container).textContent, key).toContain(ui(key));
      expect(container.querySelectorAll("[data-overview-item]"), key).toHaveLength(items);
      unmount();
    }
  });

  it("marks the Usher tab only when Usher needs a step from the owner", () => {
    const fine = renderSettings({ state: preRelease() });
    expect(fine.container.querySelector('[data-settings-tab="usher"] .tab-dot')).toBeNull();
    fine.unmount();
    const { container } = renderSettings({ state: needsDownload() });
    expect(container.querySelector('[data-settings-tab="usher"] .tab-dot')).not.toBeNull();
  });

  it("goes to a tab when it is pressed, and says so in the address", () => {
    const harness = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(ui("settings.tabs.connection")) }));
    expect(harness.routes.at(-1)).toEqual({ section: "connection" });
    expect(hashOf(harness.routes.at(-1)!)).toBe("#connection");
    expect(screen.getByRole("heading", { level: 2, name: ui("settings.tabs.connection") })).toBeTruthy();
  });
});

describe("T757 the open card and Check again", () => {
  // #94 item 2 (S5): a card that reads Checking is the one most likely to be stuck, and it offers the same button.
  it("#94 a card that reads Checking offers Check again, which sends for that agent and answers with the notice", async () => {
    const slow = withAgent(prototypeAState(NOW), "usher", () => ({
      agent: "usher",
      availability: "checking",
      versionTimedOut: true,
    }));
    for (const locale of ["en-US", "zh-TW"] as const) {
      const send = okSend();
      const { container, unmount } = renderSettings({ state: slow, send, appearance: { theme: "system", language: locale } });
      send.mockClear();
      const target = card(container, "usher");
      expect(target.getAttribute("data-state")).toBe("checking");
      if (disclosure(target).getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure(target));
      fireEvent.click(within(target).getByRole("button", { name: ui("settings.action.checkAgain", {}, locale) }));
      expect(send.mock.calls[0]?.[0]).toEqual({ type: "ui.conversation.check-agents", payload: { agent: "usher" } });
      expect(await screen.findByText(ui("settings.notice.checked", {}, locale))).toBeTruthy();
      expect(target.querySelector('[data-fid="recheck-usher"]')).not.toBeNull();
      unmount();
    }
  });

  it("sends Check again on a card that needs sign-in, and says what happened", async () => {
    const needsSignIn = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "needs-sign-in", version: "0.1.0" }));
    const send = okSend();
    const { container } = renderSettings({ state: needsSignIn, send });
    send.mockClear();
    fireEvent.click(within(card(container, "usher")).getByRole("button", { name: ui("settings.action.checkAgain") }));
    expect(send.mock.calls[0]?.[0]).toEqual({ type: "ui.conversation.check-agents", payload: { agent: "usher" } });
    expect(await screen.findByText(ui("settings.notice.checked"))).toBeTruthy();
  });

  it("says a command failed in the owner's words", async () => {
    const needsSignIn = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "needs-sign-in", version: "0.1.0" }));
    const send = okSend();
    send.mockImplementation(async () => ({ commandId: "t", ok: false, error: { code: "invalid-command" } }));
    const { container } = renderSettings({ state: needsSignIn, send });
    send.mockClear();
    fireEvent.click(within(card(container, "usher")).getByRole("button", { name: ui("settings.action.checkAgain") }));
    expect(await screen.findByText(ui("settings.error.generic"))).toBeTruthy();
  });
});
