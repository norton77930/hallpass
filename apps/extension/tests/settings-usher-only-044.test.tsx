import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { downloadSizeOf } from "../src/agent-entries.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";

/**
 * 044 US3, D-044-8, FR-639, FR-640 (T1243) - the agents section lists Usher alone: its state, its next
 * step, *Check again* and *Test*; no *Make default*, no *Enabled* switch; Download needs the consent and
 * nothing else; and a short section points coding agents to the pairing steps (the MCP route).
 * 047 R-617: the browser-tools table shares the Usher tab (its rows carry `data-agent` too), and the
 * pointer opens the Outside agents tab, where the pairing steps now are.
 */
afterEach(cleanup);

const usherCard = (container: HTMLElement): HTMLElement => {
  const found = container.querySelector<HTMLElement>('[data-agent="usher"]');
  if (found === null) throw new Error("no card for usher");
  return found;
};
const open = (card: HTMLElement): void => {
  const disclosure = card.querySelector<HTMLElement>("button[aria-expanded]")!;
  if (disclosure.getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure);
};

describe("T1243 one Usher card, nothing to choose", () => {
  for (const locale of ["en-US", "zh-TW"] as const) {
    it(`lists Usher alone, with its state and Test, and no Make default or Enabled switch (${locale})`, () => {
      const { container } = renderSettings({ appearance: { theme: "system", language: locale } });

      expect([...container.querySelectorAll(".cards [data-agent]")].map((card) => card.getAttribute("data-agent"))).toEqual(["usher"]);
      const card = usherCard(container);
      expect(card.getAttribute("data-state")).toBe("ready");
      open(card);
      expect(within(card).getByRole("button", { name: ui("settings.test.label", { agent: "Usher" }, locale) })).toBeTruthy();
      expect(within(card).queryByText(ui("settings.card.makeDefault", {}, locale))).toBeNull();
      expect(within(card).queryByRole("switch")).toBeNull();
      expect(screen.queryByText(ui("settings.agents.defaultHint", {}, locale))).toBeNull();
      expect(container.querySelector(".mkdef, .badge.def")).toBeNull();
    });
  }

  it("a card that needs sign-in says the next step and offers Check again", () => {
    const state = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "needs-sign-in" }));
    const { container } = renderSettings({ state });
    const card = usherCard(container);
    open(card);

    expect(card.getAttribute("data-state")).toBe("needsSignIn");
    expect(within(card).getByRole("button", { name: ui("settings.action.checkAgain") })).toBeTruthy();
    expect(within(card).queryByRole("switch")).toBeNull();
  });

  it("Download is enabled by the consent alone, and asks for the consent first when it is not given", () => {
    const needs = withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "needs-install" }));
    const size = downloadSizeOf("usher") ?? "";
    const label = ui("settings.action.downloadAgent", { size });

    const granted = renderSettings({ state: { ...needs, consent: "granted" } });
    open(usherCard(granted.container));
    expect((within(usherCard(granted.container)).getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(false);
    granted.unmount();

    const unknown = renderSettings({ state: { ...needs, consent: "unknown" } });
    open(usherCard(unknown.container));
    const card = usherCard(unknown.container);
    expect((within(card).getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(true);
    // The one switch on the card is the consent's, not an Enabled switch.
    expect(within(card).getAllByRole("switch").map((item) => item.getAttribute("aria-label"))).toEqual([ui("settings.tools.switchTitle")]);
  });
});

describe("T1243 the MCP pointer (FR-640)", () => {
  it("a short section points coding agents to the pairing steps, and the retired-agents note is gone", () => {
    const { container, routes } = renderSettings();

    expect(container.querySelector('[data-note="retired-agents"]')).toBeNull();
    const pointer = container.querySelector<HTMLElement>('[data-note="mcp-route"]');
    expect(pointer).not.toBeNull();
    fireEvent.click(within(pointer!).getByRole("button", { name: ui("settings.agents.mcpLink") }));
    expect(routes.at(-1)).toEqual({ section: "outside" });
  });
});
