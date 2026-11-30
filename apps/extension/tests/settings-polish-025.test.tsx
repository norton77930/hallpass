import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { lookup } from "../src/locales/catalog.js";
import { SETTINGS_KEYS } from "../src/settings/settings-keys.js";
import { NOW, refusedSend, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";


/**
 * 025 R-409 (#18, #19): DeepSeek's download size on its card, and the settings page's polish points -
 * the time left on a collapsed download row, a toast close button that can be seen and hit, "Not known
 * yet" for input types an agent has not reported, visible Theme / Language labels, and 代理程式 for
 * "Agent" in the zh-TW running text.
 */

const SHEET = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/settings/settings.css"), "utf8");

const card = (container: HTMLElement, agent: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-agent="${agent}"]`);
  if (found === null) throw new Error(`no card for ${agent}`);
  return found;
};
const disclosure = (cardElement: HTMLElement): HTMLElement => {
  const found = cardElement.querySelector<HTMLElement>("button[aria-expanded]");
  if (found === null) throw new Error("no disclosure button");
  return found;
};

describe("#18 an agent names its download size (042: Claude Code's helper; the DeepSeek 730 MB test went with DeepSeek)", () => {
  it("says about 60 MB on the download button and in the note", () => {
    const state = withAgent(prototypeAState(NOW), "claude-code", () => ({ agent: "claude-code", availability: "needs-install" }));
    const { container } = renderSettings({ state });
    const claude = card(container, "claude-code");
    expect(within(claude).getByRole("button", { name: ui("settings.action.downloadHelper", { size: "60 MB" }) })).toBeTruthy();
    expect(within(claude).getByText(ui("settings.note.helperWhy", { agent: "Claude Code", size: "60 MB" }))).toBeTruthy();
    expect(claude.textContent).toContain("60 MB");
  });
});

describe("#19 time left while downloading", () => {
  it("shows the estimate on the collapsed row too, and nothing when the worker has none", () => {
    const downloading = (etaSeconds: number | null) =>
      withAgent(prototypeAState(NOW), "claude-code", () => ({
        agent: "claude-code",
        availability: "needs-install",
        installing: "downloading",
        install: { phase: "downloading", percent: 42, etaSeconds, startedAt: new Date(NOW).toISOString(), browserId: "browser-work" },
      }));
    const { container, project } = renderSettings({ state: downloading(191) });
    // 191 s: about three minutes.
    expect(within(card(container, "claude-code")).getByText(ui("settings.progress.timeLeft", { minutes: 3 }))).toBeTruthy();
    project(downloading(40));
    expect(within(card(container, "claude-code")).getByText(ui("settings.progress.timeLeftShort"))).toBeTruthy();
    project(downloading(null));
    expect(within(card(container, "claude-code")).queryByText(/left/u)).toBeNull();
    expect(within(card(container, "claude-code")).queryByText(/剩/u)).toBeNull();
  });

  it("words it for zh-TW", () => {
    expect(ui("settings.progress.timeLeft", { minutes: 3 }, "zh-TW")).toBe("預估約剩 3 分鐘");
    expect(ui("settings.progress.timeLeftShort", {}, "zh-TW")).toBe("預估不到 1 分鐘");
  });
});

describe("#19 the toast's close button", () => {
  it("is a dedicated control with a name, a 24 px hit area and its own focus ring", async () => {
    renderSettings({ send: refusedSend() });
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: ui("settings.card.enabledLabel", { agent: "Hermes" }) }));
    });
    const region = document.querySelector(".toast-region") as HTMLElement;
    const close = within(region).getByRole("button", { name: ui("settings.toast.dismiss") });
    expect(close.classList.contains("toast-close")).toBe(true);
    expect(SHEET).toMatch(/\.settings-page \.toast \.toast-close\s*\{[^}]*min-width:\s*24px[^}]*\}/u);
    expect(SHEET).toMatch(/\.settings-page \.toast \.toast-close\s*\{[^}]*min-height:\s*24px[^}]*\}/u);
    expect(SHEET).toMatch(/\.settings-page \.toast \.toast-close:focus-visible\s*\{[^}]*outline:\s*2px solid[^}]*\}/u);
  });
});

describe("#19 the Accepts row", () => {
  it("says a tab and text files are accepted whatever the agent takes: Hallpass puts their text in the prompt (042 R-568)", () => {
    const state = withAgent(prototypeAState(NOW), "claude-code", (entry) => ({ ...entry, accepts: { image: false, context: false } }));
    const { container } = renderSettings({ state });
    const claude = card(container, "claude-code");
    fireEvent.click(disclosure(claude));
    const chips = [...(within(claude).getByText(ui("settings.check.attach")).nextElementSibling?.querySelectorAll(".chip") ?? [])];
    const byLabel = (label: string) => chips.find((chip) => chip.textContent?.includes(label));
    expect(byLabel(ui("settings.attach.images"))?.classList.contains("no")).toBe(true);
    expect(byLabel(ui("settings.attach.tab"))?.classList.contains("no")).toBe(false);
    expect(byLabel(ui("settings.attach.files"))?.classList.contains("no")).toBe(false);
  });

  it("says Not known yet for an agent that has not reported its input types", () => {
    const state = withAgent(prototypeAState(NOW), "claude-code", (entry) => {
      const { accepts: _accepts, ...rest } = entry;
      return rest;
    });
    const { container } = renderSettings({ state });
    const claude = card(container, "claude-code");
    fireEvent.click(disclosure(claude));
    const label = within(claude).getByText(ui("settings.check.attach"));
    expect(label.nextElementSibling?.textContent).toBe("Not known yet");
    expect(ui("settings.attach.unknown", {}, "zh-TW")).toBe("尚未得知");
  });
});

describe("#19 the Theme and Language selects", () => {
  it("show their labels, with System as a value only", () => {
    renderSettings({ appearance: { theme: "system", language: "system" } });
    for (const [id, text] of [
      ["settings-theme", "Theme"],
      ["settings-language", "Language"],
    ] as const) {
      const label = document.querySelector<HTMLLabelElement>(`label[for="${id}"]`)!;
      expect(label.textContent).toBe(text);
      expect(label.classList.contains("sr-only")).toBe(false);
      expect(screen.getByLabelText(text)).toBe(document.getElementById(id));
    }
    expect(ui("settings.themeLabel", {}, "zh-TW")).toBe("主題");
    expect(ui("settings.languageLabel", {}, "zh-TW")).toBe("語言");
    expect(ui("settings.theme.system", {}, "zh-TW")).toBe("跟隨系統");
  });
});

describe("#19 zh-TW says 代理程式, not Agent, in running text", () => {
  // Labels of one word (the navigation entry and the tools table column), and the site row text shared with the panel, keep the English word.
  const LABELS = new Set([
    "settings.nav.agents",
    "settings.tools.col.agent",
    // Pinned to the side panel row (agent.siteChangedBy.panel-agent), whose words the 019 gate reads.
    "settings.sites.changedBy.panel-agent",
    "settings.sites.changedBy.external-agent",
  ]);
  it("has no English 'agent' in a settings sentence", () => {
    const offenders = SETTINGS_KEYS.filter((key) => !LABELS.has(key)).filter((key) =>
      /agent/iu.test(lookup(key, "zh-TW").replace(/\{[a-zA-Z]+\}/gu, "")),
    );
    expect(offenders).toEqual([]);
  });
});

describe("FR-412 the settings page gains no model or effort setting (D-025-10)", () => {
  it("shows nothing of a remembered model list or choice the overview carries", () => {
    const offer = {
      source: "config" as const,
      configIds: { model: "model", effort: "effort" },
      models: [
        { value: "default", name: "Default (recommended)" },
        { value: "model-beta", name: "Model Beta" },
      ],
      efforts: [
        { value: "default", name: "Default" },
        { value: "high", name: "High" },
      ],
      defaultModel: "default",
      defaultEffort: "default",
    };
    const state = withAgent(prototypeAState(NOW), "claude-code", (entry) => ({
      ...entry,
      models: { offer, choice: { model: "model-beta", effort: "high" } },
    }));
    const { container } = renderSettings({ state });
    expect(container.textContent).not.toContain("Model Beta");
    expect(screen.queryByRole("radiogroup", { name: ui("conversation.model.label") })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: ui("conversation.model.effortLabel") })).toBeNull();
    expect(container.querySelector('[data-chip="model"], .agent-conversation-model')).toBeNull();
  });
});
