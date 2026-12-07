import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { panelAgents, type SettingsState } from "@hallpass/contracts";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { agentState } from "../src/settings/agent-model.js";
import { overviewModel } from "../src/settings/overview-model.js";
import { makeTranslate } from "../src/settings/settings-text.js";
import { signInStepOf } from "../src/agent-entries.js";

/**
 * 042 US4, FR-589, FR-600, FR-609, R-554, R-565 (T1169) - the settings page offers cards for the
 * offered entries only, says where coding agents reach Hallpass instead (the MCP route), and no longer
 * has the extra MCP servers for side-panel conversations (spec 027) - only a one-line pointer.
 * 044: the one offered entry is Usher, and the note on the section says the MCP route in general terms.
 * 047 R-617: that note is now the Outside agents tab's description, the pointer opens that tab, and what the
 * side list's summary counted is the Overview's (`overviewModel`).
 */
afterEach(cleanup);

const overviewOf = (value: SettingsState) => overviewModel(value, makeTranslate("en-US"), (agent) => (agent === "usher" ? "Usher" : agent));

const OFFERED = panelAgents().map((entry) => entry.id);
const state = (): SettingsState => prototypeAState(NOW);
const cardIds = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>(".cards [data-agent]")].map((card) => card.getAttribute("data-agent") ?? "");

describe("T1169 the Agents section", () => {
  it("has a card for each offered entry, in entry order, and none for a retired agent", () => {
    const { container } = renderSettings();

    expect(cardIds(container)).toEqual(OFFERED);
    expect(OFFERED).toEqual(["usher"]);
    for (const retired of ["claude-code", "hermes", "codex", "deepseek"]) expect(container.querySelector(`[data-agent=${retired}]`)).toBeNull();
  });

  for (const language of ["en-US", "zh-TW"] as const) {
    it(`says coding agents reach Hallpass over MCP, as the Outside agents tab's description (${language})`, () => {
      const usher = renderSettings({ appearance: { theme: "system", language } });
      // No note box on the Usher tab any more (047 R-617, R-621).
      expect(usher.container.querySelector(".note[data-note=mcp-route]")).toBeNull();
      usher.unmount();

      const { container } = renderSettings({ route: "outside", appearance: { theme: "system", language } });
      expect(container.querySelector(".sec-head p")?.textContent).toBe(ui("settings.tabs.outside.desc", {}, language));
      expect(ui("settings.tabs.outside.desc", {}, language)).toMatch(/MCP/u);
    });
  }

  it("counts only the offered agents on the Overview", () => {
    const withRetired: SettingsState = { ...state(), agents: [...state().agents, { agent: "claude-code", availability: "needs-install" }] };
    const overview = overviewOf(withRetired);
    expect(overview.verdict).toBe("fine");
    expect(overview.tiles.find((tile) => tile.id === "usher")?.valueText).toBe(ui("settings.state.ready"));
  });

  it("a route to a retired agent's card opens the section without a card", () => {
    const { container } = renderSettings({ route: { section: "usher", agent: "claude-code" } });

    expect(container.querySelector("[data-agent=claude-code]")).toBeNull();
  });
});

describe("T1169 no extra servers for side-panel agents (FR-609)", () => {
  it("the Browser tools section has no extra MCP servers block", () => {
    const { container } = renderSettings({ route: "tools", state: state() });

    expect(container.querySelector("[data-section='mcp-servers']")).toBeNull();
    expect(screen.queryByRole("button", { name: ui("settings.mcp.add") })).toBeNull();
  });

  it("says in one line where more tools come from: the MCP route", () => {
    const { container, routes } = renderSettings({ route: "tools", state: state() });

    const pointer = container.querySelector<HTMLElement>("[data-note=mcp-route]")!;
    expect(pointer.textContent).toContain(ui("settings.tools.mcpRoute"));
    fireEvent.click(within(pointer).getByRole("button", { name: ui("settings.agents.mcpLink") }));
    expect(routes).toEqual([{ section: "outside" }]);
  });

  it("the tools table lists the offered agents only", () => {
    const { container } = renderSettings({ route: "tools" });

    expect([...container.querySelectorAll("table.tools tbody tr")].map((row) => row.getAttribute("data-agent"))).toEqual(OFFERED);
  });
});

describe("an agent that needs sign-in (042 R-559, FR-593)", () => {
  const signedOut = (): SettingsState =>
    withAgent(state(), "usher", () => ({ agent: "usher", availability: "needs-sign-in", version: "0.1.0", accepts: { image: false, context: false } }));
  const usherCard = (container: HTMLElement): HTMLElement => container.querySelector<HTMLElement>('[data-agent="usher"]')!;

  it("is a state of its own, not a ready one", () => {
    expect(agentState({ agent: "usher", availability: "needs-sign-in" }, "Usher")).toBe("needsSignIn");
  });

  for (const language of ["en-US", "zh-TW"] as const) {
    it(`the card says so, gives the entry's sign-in step, and offers no Test (${language})`, () => {
      const { container } = renderSettings({ state: signedOut(), appearance: { theme: "system", language } });

      const card = usherCard(container);
      expect(card.getAttribute("data-state")).toBe("needsSignIn");
      expect(within(card).getByText(ui("settings.state.needsSignIn", {}, language))).toBeTruthy();
      // The attention rule opens a card that needs the owner, so its notes are on show.
      expect(card.textContent).toContain(signInStepOf("usher", language));
      expect((card.querySelector("[data-fid=test-usher]") as HTMLButtonElement).disabled).toBe(true);
    });
  }

  it("is not counted as ready on the Overview: it is a thing that needs the owner", () => {
    const overview = overviewOf(signedOut());
    expect(overview.items.map((item) => [item.id, item.titleKey])).toEqual([["usher", "settings.overview.item.signIn.title"]]);
    expect(overview.tiles.find((tile) => tile.id === "usher")?.valueText).toBe(ui("settings.state.needsSignIn"));
  });
});

describe("an agent the broker is still checking (042 `checking`)", () => {
  const cardOf = (container: HTMLElement, agent: string): HTMLElement => container.querySelector<HTMLElement>(`[data-agent="${agent}"]`)!;

  it("is Checking, not Needs sign-in or Not installed, and the Usher card offers no sign-in step yet", () => {
    const checking = withAgent(state(), "usher", () => ({ agent: "usher", availability: "checking", version: "0.1.0" }));
    const { container } = renderSettings({ state: checking });
    const card = cardOf(container, "usher");
    expect(card.getAttribute("data-state")).toBe("checking");
    expect(within(card).getByText(ui("settings.state.checking"))).toBeTruthy();
    expect(card.textContent).not.toContain(signInStepOf("usher", "en-US"));
    // Not ready, and not a thing the owner must do yet.
    expect(overviewOf(checking).items).toEqual([]);
    expect(overviewOf(checking).tiles.find((tile) => tile.id === "usher")?.valueText).toBe(ui("settings.state.checking"));
  });

  it("a card first seen as checking opens when the answer needs the owner (Needs sign-in): its sign-in step is on show", () => {
    const checking = withAgent(state(), "usher", () => ({ agent: "usher", availability: "checking", version: "0.1.0" }));
    const { container, project } = renderSettings({ state: checking });
    project(withAgent(state(), "usher", () => ({ agent: "usher", availability: "needs-sign-in", version: "0.1.0" })));
    const card = cardOf(container, "usher");
    expect(card.getAttribute("data-state")).toBe("needsSignIn");
    expect(card.querySelector("[data-fid=disc-usher]")?.getAttribute("aria-expanded")).toBe("true");
    expect(card.textContent).toContain(signInStepOf("usher", "en-US"));
  });

  it("a --version still being asked again says so on the card", () => {
    const checking = withAgent(state(), "usher", () => ({ agent: "usher", availability: "checking", versionTimedOut: true }));
    const { container } = renderSettings({ state: checking });
    const card = cardOf(container, "usher");
    expect(card.getAttribute("data-state")).toBe("checking");
    const disclosure = card.querySelector<HTMLButtonElement>("[data-fid=disc-usher]")!;
    if (disclosure.getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure);
    expect(card.textContent).toContain(ui("settings.warning.versionTimedOut", { agent: "Usher" }));
  });
});
