import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationAgent, SettingsState } from "@hallpass/contracts";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, renderSettings } from "./fixtures/settings-harness.js";

/**
 * 042 US5, FR-596, SC-271 (T1171) - adding a shipped agent is one entry. A test-only entry is injected
 * where the extension reads the entries (`panelAgents`, `panelAgentEntry` of the contracts module) and
 * nothing else changes: the settings page then shows its card with its name in both locales.
 * 044 D-044-7: the side panel runs the first offered entry alone and has no picker, so what this test
 * once said about the panel (the agent menu, a start on the added entry) went with the picker.
 */

const FAKE = vi.hoisted(() => ({
  id: "fake-agent",
  names: { "en-US": "Fakey", "zh-TW": "假代理" },
  notes: { "en-US": ["Fakey keeps its own notes."], "zh-TW": ["假代理有它自己的說明。"] },
  mark: "F",
  obtain: { kind: "installed" },
  start: {},
  continueWith: "load",
  lock: { kind: "browser-only-by-build" },
  takesBrowserTools: true,
  signIn: { check: "none", nextStep: { "en-US": "Sign in to Fakey.", "zh-TW": "請登入假代理。" } },
}));

vi.mock("@hallpass/contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@hallpass/contracts")>();
  return {
    ...actual,
    panelAgents: () => [...actual.panelAgents(), FAKE],
    panelAgentEntry: (id: string) => (id === FAKE.id ? FAKE : actual.panelAgentEntry(id as never)),
  };
});

afterEach(cleanup);

const fakeId = FAKE.id as ConversationAgent;

describe("T1171 a test-only entry appears on the settings page", () => {
  const withFake = (): SettingsState => {
    const state = prototypeAState(NOW);
    return {
      ...state,
      agents: [...state.agents, { agent: fakeId, availability: "ready", version: "1.0.0", browserTools: "available", checkedAt: NOW.toISOString() }],
    } as SettingsState;
  };

  for (const language of ["en-US", "zh-TW"] as const) {
    it(`has a card with the entry's name (${language})`, () => {
      const { container } = renderSettings({ state: withFake(), appearance: { theme: "system", language } });

      const card = container.querySelector<HTMLElement>("[data-agent=fake-agent]")!;
      expect(card.textContent).toContain(FAKE.names[language]);
      expect(card.querySelector(".avatar")?.textContent).toBe(Array.from(FAKE.names[language])[0]);
    });
  }
});
