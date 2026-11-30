import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentPanelCommandSchema, type ConversationPanelState, type ConversationView } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { ConversationTab } from "../src/side-panel/agent/conversation/ConversationTab.js";
import { installAgentPort, project, renderShell, ui, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_ID, CONVERSATION_READY, VIEW, commandsSent, emitEvent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 042 US4, FR-600, FR-601, R-554 (T1167, T1168) - a conversation of a retired agent (Codex, DeepSeek)
 * stays listed and cannot be continued. Owner ruling A (2026-11-22): Hallpass stores no message
 * content, so it usually opens with no messages - the composer is replaced by the explanation and the
 * link to the MCP route. Events this broker still holds from an earlier run show read-only. The
 * retired agent is never in the agent menu.
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const codexConversation = (extra: Partial<ConversationView> = {}): ConversationView => ({ ...VIEW, agent: "codex", title: "Fix the table", ...extra });
const withOpen = (view: ConversationView): ConversationPanelState => ({
  ...CONVERSATION_READY,
  agents: [{ agent: "claude-code", availability: "ready", version: "2.1.0" }],
  conversations: [view],
  active: view.conversationId,
});

describe("T1167 a retired agent's conversation is listed and explained, not continued", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  /** Opens it with two events this broker still held from an earlier run (the less usual case). */
  async function open(view: ConversationView, locale: "en-US" | "zh-TW" = "en-US") {
    renderShell(locale);
    project(port, withConversation(withOpen(view)));
    await settle();
    emitEvent(port, 1, { type: "text", role: "owner", text: "Please tidy the table" });
    emitEvent(port, 2, { type: "text", role: "agent", text: "Done, the rows are sorted." });
  }

  for (const resumable of [true, false]) {
    it(`events this broker still holds show read-only: no composer, the explanation and the MCP-route link (resumable: ${resumable})`, async () => {
      await open(codexConversation({ resumable }));

      const log = screen.getByRole("log", { name: ui("conversation.messages.label") });
      expect(within(log).getByText("Please tidy the table")).toBeTruthy();
      expect(within(log).getByText("Done, the rows are sorted.")).toBeTruthy();
      expect(document.querySelector(".agent-conversation-composer")).toBeNull();
      expect(document.querySelector("textarea")).toBeNull();
      const retired = document.querySelector<HTMLElement>("[data-retired]")!;
      expect(retired.textContent).toContain(ui("conversation.retired.body").replace(/\{agent\}/g, "Codex"));
      expect(within(retired).getByRole("button", { name: ui("conversation.mcpRoute.link") })).toBeTruthy();
    });
  }

  // Owner ruling A (2026-11-22): Hallpass keeps no transcript, so usually nothing comes back - the
  // explanation is the whole view, never an empty log that looks like it is still loading.
  for (const state of ["stopped", "starting"] as const) {
    it(`opened with no events (${state}): the explanation alone, no empty log, nothing that looks like loading`, async () => {
      renderShell("en-US");
      project(port, withConversation(withOpen(codexConversation({ state }))));
      await settle();

      const retired = document.querySelector<HTMLElement>("[data-retired]")!;
      expect(retired.textContent).toContain(ui("conversation.retired.body").replace(/\{agent\}/g, "Codex"));
      expect(retired.hasAttribute("data-alone")).toBe(true);
      expect(screen.queryByRole("log", { name: ui("conversation.messages.label") })).toBeNull();
      expect(document.querySelector("[aria-busy='true']")).toBeNull();
      const words = document.body.textContent ?? "";
      expect(words).not.toContain(ui("conversation.output.loading"));
      expect(words).not.toMatch(/Loading|Starting/u);
    });
  }

  it("the link opens the settings page at the outside agents", async () => {
    await open(codexConversation());
    fireEvent.click(screen.getByRole("button", { name: ui("conversation.mcpRoute.link") }));

    expect(commandsSent(port).filter((command) => (command as { type: string }).type === "ui.agent.open-settings")).toEqual([
      { type: "ui.agent.open-settings", payload: { route: "#sites" } },
    ]);
    for (const command of port.sent) expect(agentPanelCommandSchema.safeParse(command).success).toBe(true);
  });

  it("sends nothing to the agent: no start, send or set-mode leaves for it", async () => {
    await open(codexConversation());

    const sent = commandsSent(port).map((command) => (command as { type: string }).type);
    expect(sent.filter((type) => type !== "ui.conversation.diagnostics")).toEqual([]);
  });

  it("says it in zh-TW", async () => {
    await open(codexConversation(), "zh-TW");

    const retired = document.querySelector<HTMLElement>("[data-retired]")!;
    expect(retired.textContent).toContain(lookup("conversation.retired.body", "zh-TW").replace(/\{agent\}/g, "Codex"));
    expect(within(retired).getByRole("button", { name: lookup("conversation.mcpRoute.link", "zh-TW") })).toBeTruthy();
  });

  it("a conversation of an offered agent keeps its composer", async () => {
    await open({ ...VIEW, conversationId: CONVERSATION_ID });

    expect(document.querySelector("[data-retired]")).toBeNull();
    expect(document.querySelector(".agent-conversation-composer textarea")).not.toBeNull();
  });

  it("the drawer still lists it, and the agent menu never offers its agent", async () => {
    await open(codexConversation());
    fireEvent.click(screen.getByRole("button", { name: ui("conversation.header.list") }));
    const drawer = screen.getByRole("dialog", { name: ui("conversation.list.label") });
    expect(within(drawer).getByText("Fix the table")).toBeTruthy();
    expect(drawer.querySelector(".agent-conversation-agent-badge")?.textContent).toBe("X");
  });

  // Owner ruling A (2026-11-22), FR-600, SC-273: the explanation is said once - the retired section, in
  // the panel's words. The refusal that opened this view (`agent-retired`) is not said again as an error
  // title and as the broker's English sentence.
  describe("said once (SC-273)", () => {
    const count = (text: string, part: string): number => text.split(part).length - 1;
    const BROKER_SENTENCE = "This agent is no longer offered in the side panel; this conversation cannot be continued.";

    for (const locale of ["en-US", "zh-TW"] as const) {
      it(`a retired view refused with agent-retired shows the retired section alone (${locale})`, () => {
        render(
          <ConversationTab
            conversation={withOpen(codexConversation())}
            logs={{}}
            locale={locale}
            send={() => undefined}
            lastError={{ code: "agent-retired", detail: BROKER_SENTENCE }}
          />,
        );

        expect(document.querySelector("[data-notice-code='agent-retired']")).toBeNull();
        const words = document.body.textContent ?? "";
        expect(words).not.toContain(lookup("conversation.error.agent-retired", locale));
        expect(words).not.toContain("no longer offered");
        expect(count(words, lookup("conversation.retired.body", locale).replace(/\{agent\}/gu, "Codex"))).toBe(1);
        const retired = document.querySelector<HTMLElement>("[data-retired]")!;
        expect(within(retired).getByRole("button", { name: lookup("conversation.mcpRoute.link", locale) })).toBeTruthy();
      });
    }
  });

  // The sign-in refusal's detail is the broker's English sentence plus the next step; the panel says the
  // title and the entry's step in the locale, and not the English sentence a second time.
  describe("sign-in-needed says the step once, in the locale", () => {
    const count = (text: string, part: string): number => text.split(part).length - 1;
    const DETAIL = "Hermes has no provider it can use yet. Set up Hermes' model in a terminal with hermes model, then check again.";
    for (const locale of ["en-US", "zh-TW"] as const) {
      it(`the title and the entry's step, no broker sentence (${locale})`, () => {
        render(
          <ConversationTab
            conversation={{ ...withOpen({ ...VIEW, agent: "hermes" }), agents: [{ agent: "hermes", availability: "needs-sign-in" }] }}
            logs={{}}
            locale={locale}
            send={() => undefined}
            lastError={{ code: "sign-in-needed", detail: DETAIL }}
          />,
        );

        const box = document.querySelector<HTMLElement>("[data-notice-code='sign-in-needed']")!;
        const words = box.textContent ?? "";
        expect(words).toContain(lookup("conversation.error.sign-in-needed", locale));
        expect(words).not.toContain("has no provider it can use yet");
        expect(count(words, locale === "zh-TW" ? "請在終端機用 hermes model" : "Set up Hermes' model in a terminal with hermes model")).toBe(1);
      });
    }

  });
});
