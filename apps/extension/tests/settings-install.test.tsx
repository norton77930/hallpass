import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ConversationAgentAvailability } from "@hallpass/contracts";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";


/**
 * 024 T764 (US2, FR-379, FR-380, FR-299, D-024-9): download, cancel and try again from the card; the
 * progress with its percent and time-left estimate; the lines about what closing does.
 *
 * 044: the one offered agent is Usher, fetched by Hallpass (about 19 MB, "Download and install"), so
 * every download here is Usher's. Claude Code's helper download and Hermes' owner-installed steps left
 * with the side panel.
 */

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

/** Usher needs its download, with none running. */
const needsDownload = (state = prototypeAState(NOW)) =>
  withAgent(state, "usher", () => ({ agent: "usher", availability: "needs-install" }));
const downloadingUsher = (install: NonNullable<ConversationAgentAvailability["install"]>, installing: "downloading" | "preparing" = "downloading") =>
  withAgent(prototypeAState(NOW), "usher", () => ({ agent: "usher", availability: "needs-install", installing, install }));
const FORTY_TWO = { phase: "downloading", percent: 42, etaSeconds: 191, startedAt: NOW.toISOString(), browserId: "browser-work" } as const;

describe("T764 download from the card (FR-379)", () => {
  it("offers Download and install on a needs-download card and sends the install command", () => {
    const { container, send, commands } = renderSettings({ state: needsDownload() });
    const usher = card(container, "usher");
    const button = within(usher).getByRole("button", { name: ui("settings.action.downloadAgent", { size: "19 MB" }) });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);
    expect(commands()[0]).toMatchObject({ type: "ui.conversation.install", payload: { agent: "usher" } });
  });

  it("explains that Usher is downloaded by Hallpass, with its size and the first-download wait", () => {
    const { container } = renderSettings({ state: needsDownload() });
    expect(within(card(container, "usher")).getByText(ui("settings.note.notInstalled", { size: "19 MB", estimate: "5–6" }))).toBeTruthy();
  });
});

describe("T764 progress (FR-379, R-376 addendum)", () => {
  it("shows the percent, a time-left estimate and Cancel while downloading", () => {
    const { container, commands } = renderSettings({ state: downloadingUsher(FORTY_TWO) });
    const usher = card(container, "usher");
    fireEvent.click(disclosure(usher));
    const bar = within(usher).getByRole("progressbar", { name: ui("settings.progress.agent", { agent: "Usher" }) });
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(within(usher).getByText("42 %")).toBeTruthy();
    // 191 s is about three minutes - and it says it is an estimate.
    expect(within(usher).getByText(ui("settings.progress.timeLeft", { minutes: 3 }))).toBeTruthy();
    expect(within(usher).getByText(ui("settings.progress.keepsGoing"))).toBeTruthy();
    expect(within(usher).getByText(ui("settings.progress.firstDownload", { estimate: "5–6" }))).toBeTruthy();
    expect(within(usher).queryByRole("button", { name: /Download/ })).toBeNull();
    fireEvent.click(within(usher).getByRole("button", { name: ui("settings.action.cancel") }));
    expect(commands()[0]).toMatchObject({ type: "ui.conversation.install-cancel", payload: { agent: "usher" } });
  });

  it("says a cancelled download was cancelled", async () => {
    const { container } = renderSettings({ state: downloadingUsher(FORTY_TWO) });
    const usher = card(container, "usher");
    fireEvent.click(disclosure(usher));
    await act(async () => {
      fireEvent.click(within(usher).getByRole("button", { name: ui("settings.action.cancel") }));
    });
    expect(screen.getByText(ui("settings.toast.downloadCancelled"))).toBeTruthy();
  });

  it("says Preparing, with no percent, before the first bytes", () => {
    const state = downloadingUsher({ phase: "preparing", percent: null, etaSeconds: null, startedAt: NOW.toISOString(), browserId: "b1" }, "preparing");
    const { container } = renderSettings({ state });
    const usher = card(container, "usher");
    fireEvent.click(disclosure(usher));
    const bar = within(usher).getByRole("progressbar", { name: ui("settings.progress.agent", { agent: "Usher" }) });
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(within(usher).getAllByText(ui("settings.progress.preparing")).length).toBeGreaterThan(0);
    expect(usher.textContent).not.toMatch(/\d+ %/u);
    expect(usher.textContent).not.toContain("left");
  });

  it("says under a minute for a short estimate", () => {
    const state = downloadingUsher({ phase: "downloading", percent: 95, etaSeconds: 20, startedAt: NOW.toISOString(), browserId: "b1" });
    const { container } = renderSettings({ state });
    const usher = card(container, "usher");
    fireEvent.click(disclosure(usher));
    expect(within(usher).getByText(ui("settings.progress.timeLeftShort"))).toBeTruthy();
  });

  it("shows a small bar and the percent on the collapsed row, which Cancel is not on", () => {
    const { container } = renderSettings({ state: downloadingUsher(FORTY_TWO) });
    const usher = card(container, "usher");
    // A downloading card starts closed: its row carries the small bar and the percent.
    const sub = usher.querySelector(".acard-sub");
    expect(sub).not.toBeNull();
    expect(within(sub as HTMLElement).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(within(sub as HTMLElement).getByText("42 %")).toBeTruthy();
    expect(within(usher).queryByRole("button", { name: ui("settings.action.cancel") })).toBeNull();
    // Opened, the row gives way to the full block.
    fireEvent.click(disclosure(usher));
    expect(usher.querySelector(".acard-sub")).toBeNull();
    expect(within(usher).getByRole("button", { name: ui("settings.action.cancel") })).toBeTruthy();
  });
});

describe("T764 interrupted, failed and try again (FR-379)", () => {
  const withInstall = (install: NonNullable<ConversationAgentAvailability["install"]>) =>
    withAgent(needsDownload(), "usher", (entry) => {
      const { installing: _installing, ...rest } = entry;
      return { ...rest, install };
    });

  it("says an interrupted download stopped and offers Try again", () => {
    const state = withInstall({ phase: "interrupted", percent: 30, etaSeconds: null, startedAt: NOW.toISOString(), endedAt: NOW.toISOString(), browserId: "b1" });
    const { container, commands } = renderSettings({ state });
    const usher = card(container, "usher");
    expect(within(usher).getByText(ui("settings.progress.interrupted"))).toBeTruthy();
    fireEvent.click(within(usher).getByRole("button", { name: ui("settings.action.tryAgain") }));
    expect(commands()[0]).toMatchObject({ type: "ui.conversation.install", payload: { agent: "usher" } });
  });

  it("says why a failed download failed and offers Try again", () => {
    const state = withInstall({
      phase: "failed",
      percent: null,
      etaSeconds: null,
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
      browserId: "b1",
      error: "The download was cut off.",
    });
    const { container } = renderSettings({ state });
    const usher = card(container, "usher");
    expect(within(usher).getByText(ui("settings.progress.failed", { reason: "The download was cut off." }))).toBeTruthy();
    expect(within(usher).getByText(ui("settings.progress.failedHint"))).toBeTruthy();
    expect(within(usher).getByRole("button", { name: ui("settings.action.tryAgain") })).toBeTruthy();
  });
});

describe("T764 the download toast is shown once (FR-379)", () => {
  it("shows a done toast once and not again on a re-render with the same one", () => {
    const harness = renderSettings();
    harness.update({ toast: { kind: "install-done", agent: "usher", seq: 1 } });
    expect(screen.getAllByText(ui("settings.toast.downloadDone", { agent: "Usher" }))).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: ui("settings.toast.dismiss") }));
    expect(screen.queryByText(ui("settings.toast.downloadDone", { agent: "Usher" }))).toBeNull();
    harness.update({ toast: { kind: "install-done", agent: "usher", seq: 1 } });
    harness.project(prototypeAState(NOW));
    expect(screen.queryByText(ui("settings.toast.downloadDone", { agent: "Usher" }))).toBeNull();
    harness.update({ toast: { kind: "install-failed", agent: "usher", seq: 2 } });
    expect(screen.getByText(ui("settings.toast.downloadFailed", { agent: "Usher" }))).toBeTruthy();
  });
});

describe("T764 consent not granted (FR-299)", () => {
  it("offers the side-panel-agent switch first and waits for it before the download", () => {
    const state = { ...needsDownload(), consent: "unknown" as const };
    const { container, commands } = renderSettings({ state });
    const usher = card(container, "usher");
    const download = within(usher).getByRole("button", { name: ui("settings.action.downloadAgent", { size: "19 MB" }) }) as HTMLButtonElement;
    expect(download.disabled).toBe(true);
    fireEvent.click(within(usher).getByRole("switch", { name: ui("settings.tools.switchTitle") }));
    expect(commands()[0]).toMatchObject({ type: "ui.conversation.consent", payload: { granted: true } });
  });

  it("does not show the switch once consent is granted", () => {
    const { container } = renderSettings({ state: needsDownload() });
    expect(within(card(container, "usher")).queryByRole("switch", { name: ui("settings.tools.switchTitle") })).toBeNull();
  });
});
