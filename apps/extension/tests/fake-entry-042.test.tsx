import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationAgent, ConversationAgentAvailability, ConversationPanelState, SettingsState } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { ConversationTab } from "../src/side-panel/agent/conversation/ConversationTab.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";
import { NOW, renderSettings } from "./fixtures/settings-harness.js";

/**
 * 042 US5, FR-596, SC-271 (T1171) - adding a shipped agent is one entry. A test-only entry is injected
 * where the extension reads the entries (`panelAgents`, `panelAgentEntry` of the contracts module) and
 * nothing else changes: the panel and the settings page then show its names in both locales, its
 * notes at the first use, and a new conversation starts on it.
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
const fakeReady: ConversationAgentAvailability = { agent: fakeId, availability: "ready", version: "1.0.0" };
const claudeReady: ConversationAgentAvailability = { agent: "claude-code", availability: "ready", version: "2.1.0" };

const panelState = (extra: Partial<ConversationPanelState> = {}): ConversationPanelState => ({
  available: true,
  consent: "granted",
  conversations: [],
  agents: [claudeReady, fakeReady],
  folders: [],
  choices: { enabled: { "claude-code": true, usher: false, codex: false, hermes: false, deepseek: false, [fakeId]: true }, default: null },
  ...extra,
});

function renderPanel(locale: "en-US" | "zh-TW", conversation: ConversationPanelState, send = vi.fn()) {
  render(<ConversationTab conversation={conversation} logs={{}} locale={locale} send={send} />);
  return send;
}

describe("T1171 a test-only entry appears in the panel", () => {
  for (const locale of ["en-US", "zh-TW"] as const) {
    it(`the agent menu shows its name and mark (${locale})`, () => {
      renderPanel(locale, panelState());
      fireEvent.click(document.querySelector<HTMLButtonElement>("button[data-chip=agent]")!);

      const row = document.querySelector<HTMLElement>("li[data-agent=fake-agent]")!;
      expect(row.querySelector(".agent-conversation-agent-name")?.textContent).toBe(FAKE.names[locale]);
      expect(row.querySelector(".agent-conversation-agent-badge")?.textContent).toBe("F");
    });
  }

  it("choosing it and sending starts a conversation on it, without a mode", () => {
    const send = renderPanel("en-US", panelState());
    fireEvent.click(document.querySelector<HTMLButtonElement>("button[data-chip=agent]")!);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /Fakey/ }));
    fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: lookup("conversation.composer.send", "en-US") }));

    const start = send.mock.calls.map(([command]) => command as { type: string; payload: Record<string, unknown> }).find((command) => command.type === "ui.conversation.start")!;
    expect(start.payload["agent"]).toBe("fake-agent");
    expect("mode" in start.payload).toBe(false);
  });

  for (const locale of ["en-US", "zh-TW"] as const) {
    it(`its notes are said at the first use (${locale})`, () => {
      renderPanel(locale, panelState({ consent: "unknown", choices: { ...panelState().choices!, default: fakeId } }));
      fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
      fireEvent.click(screen.getByRole("button", { name: lookup("conversation.composer.send", locale) }));

      expect(screen.getByText(FAKE.notes[locale][0]!)).toBeTruthy();
    });
  }
});

describe("T1171 a test-only entry appears on the settings page", () => {
  const withFake = (): SettingsState => {
    const state = prototypeAState(NOW);
    return {
      ...state,
      agents: [...state.agents, { agent: fakeId, availability: "ready", version: "1.0.0", browserTools: "available", checkedAt: NOW.toISOString() }],
      choices: { enabled: { ...state.choices.enabled, [fakeId]: true }, default: state.choices.default },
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
