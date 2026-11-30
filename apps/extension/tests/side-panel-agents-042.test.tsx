import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONVERSATION_TOOL_REASONS,
  agentPanelCommandSchema,
  panelAgentEntry,
  panelAgents,
  type AgentChoices,
  type ConversationAgentAvailability,
  type ConversationPanelState,
} from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { installAgentPort, project, renderShell, ui, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_ID, CONVERSATION_READY, VIEW, commandsSent, emitEvent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 042 US1, FR-593, FR-605, FR-607 (T1150, T1151, T1152) - the side panel reads the shipped agent
 * entries: the agent menu lists the offered entries with the entry's names and marks, there is no mode
 * choice and no "allow for this conversation", an agent that needs to sign in says what to do before
 * the first message, and a failed step says why in words.
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const agentChip = () => document.querySelector<HTMLButtonElement>("button[data-chip=agent]")!;
const sendButton = (locale: "en-US" | "zh-TW" = "en-US") =>
  screen.getByRole("button", { name: lookup("conversation.composer.send", locale) }) as HTMLButtonElement;
const rows = () => within(screen.getByRole("menu")).getAllByRole("menuitemradio");

const ready = (agent: ConversationAgentAvailability["agent"]): ConversationAgentAvailability => ({ agent, availability: "ready", version: "1.0.0" });
const everyAgent = (): ConversationAgentAvailability[] => [ready("claude-code"), ready("codex"), ready("hermes"), ready("deepseek")];
const ALL_ENABLED: AgentChoices = { enabled: { "claude-code": true, usher: true, codex: true, hermes: true, deepseek: true }, default: null };
const state = (extra: Partial<ConversationPanelState> = {}): ConversationPanelState => ({
  ...CONVERSATION_READY,
  agents: everyAgent(),
  choices: ALL_ENABLED,
  ...extra,
});

describe("T1150 the panel reads the entries", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  async function open(conversation: ConversationPanelState, locale: "en-US" | "zh-TW" = "en-US") {
    renderShell(locale);
    project(port, withConversation(conversation));
    await settle();
  }

  it("the agent menu lists the offered entries with the entry's name and mark, and no retired agent", async () => {
    await open(state());
    fireEvent.click(agentChip());

    const offered = panelAgents();
    expect(rows().map((row) => row.querySelector(".agent-conversation-agent-name")?.textContent)).toEqual(offered.map((entry) => entry.names["en-US"]));
    expect(rows().map((row) => row.querySelector(".agent-conversation-agent-badge")?.textContent)).toEqual(offered.map((entry) => entry.mark));
    for (const retired of ["Codex", "DeepSeek"]) expect(screen.queryByText(retired)).toBeNull();
  });

  it("says the agent's name from the entry in the other locale too", async () => {
    await open(state(), "zh-TW");
    fireEvent.click(agentChip());

    expect(rows().map((row) => row.querySelector(".agent-conversation-agent-name")?.textContent)).toEqual(
      panelAgents().map((entry) => entry.names["zh-TW"]),
    );
  });

  it("offers no mode choice: no mode chip in a new conversation or an open one", async () => {
    await open(state());
    expect(document.querySelector("button[data-chip=mode]")).toBeNull();
    cleanup();

    await open(state({ conversations: [VIEW], active: CONVERSATION_ID }));
    expect(document.querySelector("button[data-chip=mode]")).toBeNull();
    expect(document.querySelector("[role=menu]")).toBeNull();
  });

  it("a new conversation starts without a mode, in the folder and agent on the chips", async () => {
    await open(state());
    fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
    fireEvent.click(sendButton());

    const start = commandsSent(port).find((command) => (command as { type: string }).type === "ui.conversation.start") as { payload: Record<string, unknown> };
    expect(start.payload["agent"]).toBe("claude-code");
    expect("mode" in start.payload).toBe(false);
    for (const command of port.sent) expect(agentPanelCommandSchema.safeParse(command).success).toBe(true);
    expect(commandsSent(port).some((command) => (command as { type: string }).type === "ui.conversation.set-mode")).toBe(false);
  });

  it("a first use says the entry's own notes instead of the general sentence", async () => {
    await open(state({ consent: "unknown", choices: { ...ALL_ENABLED, default: "hermes" } }));
    fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hi" } });
    fireEvent.click(sendButton());

    const [note] = panelAgents().find((entry) => entry.id === "hermes")!.notes["en-US"];
    expect(screen.getByText(note!)).toBeTruthy();
    expect(screen.queryByText(ui("conversation.firstUse.settings").replace("{agent}", "Hermes"))).toBeNull();
  });
});

describe("T1150 an agent that needs to sign in says what to do first (FR-593)", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  for (const locale of ["en-US", "zh-TW"] as const) {
    it(`shows the entry's next step beside the agent and keeps Send off (${locale})`, async () => {
      renderShell(locale);
      project(
        port,
        withConversation(
          state({
            agents: [{ agent: "claude-code", availability: "needs-sign-in" }, ready("hermes")],
            choices: { ...ALL_ENABLED, default: "claude-code" },
          }),
        ),
      );
      await settle();

      const step = panelAgentEntry("claude-code").signIn.nextStep[locale];
      expect(screen.getByText(step)).toBeTruthy();
      fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
      expect(sendButton(locale).disabled).toBe(true);
      expect(commandsSent(port).some((command) => (command as { type: string }).type === "ui.conversation.start")).toBe(false);
    });
  }

  it("the menu lists it greyed with its reason, not chosen", async () => {
    renderShell("en-US");
    project(port, withConversation(state({ agents: [ready("claude-code"), { agent: "hermes", availability: "needs-sign-in" }] })));
    await settle();
    fireEvent.click(agentChip());

    const hermes = rows().find((row) => row.textContent?.includes("Hermes"))!;
    expect(hermes.hasAttribute("disabled")).toBe(true);
    expect(document.querySelector("li[data-agent=hermes] .agent-conversation-reason")?.textContent).toBe(
      ui("conversation.agentMenu.notReady.signIn").replace("{agent}", "Hermes"),
    );
  });
});

describe("T1150 a failed step says why (FR-607)", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  for (const locale of ["en-US", "zh-TW"] as const) {
    for (const reason of CONVERSATION_TOOL_REASONS) {
      it(`says the ${reason} reason in words (${locale})`, async () => {
        renderShell(locale);
        project(port, withConversation(state({ conversations: [VIEW], active: CONVERSATION_ID })));
        await settle();
        emitEvent(port, 1, { type: "tool", toolCallId: "call-1", kind: "other", title: "click", inputSummary: "", status: "failed", reason });

        const words = lookup(`conversation.action.reason.${reason}`, locale);
        expect(words).not.toBe(lookup("workspace.title", locale));
        const row = document.querySelector<HTMLElement>("li[data-status=failed]")!;
        expect(row.textContent).toContain(words);
      });
    }
  }

  it("a failed row without a reason says only that it failed", async () => {
    renderShell("en-US");
    project(port, withConversation(state({ conversations: [VIEW], active: CONVERSATION_ID })));
    await settle();
    emitEvent(port, 1, { type: "tool", toolCallId: "call-1", kind: "other", title: "click", inputSummary: "", status: "failed" });

    const row = document.querySelector<HTMLElement>("li[data-status=failed]")!;
    expect(row.querySelector(".agent-conversation-action-reason")).toBeNull();
    expect(within(row).getByText(ui("conversation.action.status.failed"))).toBeTruthy();
  });
});
