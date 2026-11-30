import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PANEL_AGENT_ENTRIES, panelAgents, type PanelAgentEntry, type SettingsState } from "@hallpass/contracts";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { agentState } from "../src/settings/agent-model.js";
import { signInStepOf } from "../src/agent-entries.js";

/**
 * 042 US4, FR-589, FR-600, FR-609, R-554, R-565 (T1169) - the settings page offers cards for the
 * offered entries only, says where Codex and DeepSeek went (the MCP route), and no longer has the
 * extra MCP servers for side-panel conversations (spec 027) - only a one-line pointer.
 */
afterEach(cleanup);

const OFFERED = panelAgents().map((entry) => entry.id);
const state = (): SettingsState => prototypeAState(NOW);
const cardIds = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>(".cards [data-agent]")].map((card) => card.getAttribute("data-agent") ?? "");

describe("T1169 the Agents section", () => {
  it("has a card for each offered entry, in entry order, and none for a retired agent", () => {
    const { container } = renderSettings();

    expect(cardIds(container)).toEqual(OFFERED);
    expect(container.querySelector("[data-agent=codex]")).toBeNull();
    expect(container.querySelector("[data-agent=deepseek]")).toBeNull();
  });

  for (const language of ["en-US", "zh-TW"] as const) {
    it(`names the retired agents from their entries and points to the MCP route (${language})`, () => {
      const { container, routes } = renderSettings({ appearance: { theme: "system", language } });

      const note = container.querySelector<HTMLElement>("[data-note=retired-agents]")!;
      const retired = (PANEL_AGENT_ENTRIES as readonly PanelAgentEntry[]).filter((entry) => entry.retired !== undefined);
      expect(retired.length).toBeGreaterThan(0);
      for (const entry of retired) expect(note.textContent).toContain(entry.names[language]);
      expect(note.textContent).toContain("Codex");
      expect(note.textContent).toContain("DeepSeek");
      fireEvent.click(within(note).getByRole("button", { name: ui("settings.agents.mcpLink", {}, language) }));
      expect(routes).toEqual([{ section: "sites" }]);
    });
  }

  it("counts only the offered agents in the navigation summary", () => {
    const { container } = renderSettings();

    const nav = container.querySelector<HTMLElement>("[data-section=agents]")!;
    expect(nav.textContent).toContain(`/${OFFERED.length}`);
    expect(container.querySelector(".side-sum")?.textContent).toContain(ui("settings.summary.ready", { ready: 2, total: OFFERED.length }));
  });

  it("a route to a retired agent's card opens the section without a card", () => {
    const { container } = renderSettings({ route: { section: "agents" } });

    expect(container.querySelector("[data-agent=codex]")).toBeNull();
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
    expect(routes).toEqual([{ section: "sites" }]);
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
    it(`the card says so, gives the entry's sign-in step, and offers neither Make default nor Test (${language})`, () => {
      const { container } = renderSettings({ state: signedOut(), appearance: { theme: "system", language } });

      const card = usherCard(container);
      expect(card.getAttribute("data-state")).toBe("needsSignIn");
      expect(within(card).getByText(ui("settings.state.needsSignIn", {}, language))).toBeTruthy();
      // The attention rule opens a card that needs the owner, so its notes are on show.
      expect(card.textContent).toContain(signInStepOf("usher", language));
      expect((within(card).getByRole("button", { name: ui("settings.card.makeDefaultLabel", { agent: "Usher" }, language) }) as HTMLButtonElement).disabled).toBe(true);
      expect((card.querySelector("[data-fid=test-usher]") as HTMLButtonElement).disabled).toBe(true);
    });
  }

  it("is not counted as ready in the navigation summary", () => {
    const { container } = renderSettings({ state: signedOut() });

    expect(container.querySelector(".side-sum")?.textContent).toContain(ui("settings.summary.ready", { ready: 1, total: OFFERED.length }));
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
    expect(container.querySelector(".side-sum")?.textContent).toContain(ui("settings.summary.ready", { ready: 1, total: OFFERED.length }));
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
    const checking = withAgent(state(), "hermes", () => ({ agent: "hermes", availability: "checking", versionTimedOut: true }));
    const { container } = renderSettings({ state: checking });
    const card = cardOf(container, "hermes");
    expect(card.getAttribute("data-state")).toBe("checking");
    const disclosure = card.querySelector<HTMLButtonElement>("[data-fid=disc-hermes]")!;
    if (disclosure.getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure);
    expect(card.textContent).toContain(ui("settings.warning.versionTimedOut", { agent: "Hermes" }));
  });
});
