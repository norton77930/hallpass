import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationAgentAvailability, ConversationPanelState, ConversationView } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { installAgentPort, project, renderShell, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_ID, CONVERSATION_READY, commandsSent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 044 US1, D-044-7 (T1233) - the side panel converses with Usher alone: with Usher ready the new
 * conversation has no agent chip and no agent menu, the header subtitle reads "Usher · <folder>", the
 * composer names Usher, and an open conversation shows no agent chip either.
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const usherReady: ConversationAgentAvailability = { agent: "usher", availability: "ready", version: "0.3.0" };
const ready = (extra: Partial<ConversationPanelState> = {}): ConversationPanelState => ({ ...CONVERSATION_READY, agents: [usherReady], ...extra });
const USHER_VIEW: ConversationView = {
  conversationId: CONVERSATION_ID,
  agent: "usher",
  title: "Summarise this table",
  folder: { kind: "scratch" },
  mode: "strict",
  createdAt: "2026-12-01T00:00:00.000Z",
  lastUsedAt: "2026-12-01T00:00:01.000Z",
  resumable: true,
  state: "idle",
};
const subtitle = () => document.querySelector(".agent-conversation-subtitle")?.textContent;

describe("T1233 the panel talks to Usher alone", () => {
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

  for (const locale of ["en-US", "zh-TW"] as const) {
    it(`a new conversation has no agent chip and no agent menu, and the header names Usher (${locale})`, async () => {
      await open(ready(), locale);

      expect(document.querySelector("[data-chip=agent]")).toBeNull();
      expect(document.querySelector("[data-chip=folder]")).not.toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(subtitle()).toBe(`Usher · ${lookup("conversation.folder.scratch", locale)}`);
      expect(screen.getByRole("textbox", { name: lookup("conversation.composer.label", locale).replace("{agent}", "Usher") })).toBeTruthy();
    });
  }

  it("an open conversation shows no agent chip, fixed or otherwise, and still names Usher in the header", async () => {
    await open(ready({ conversations: [USHER_VIEW], active: CONVERSATION_ID }));

    expect(document.querySelector("[data-chip=agent]")).toBeNull();
    expect(document.querySelector("[data-chip=folder]")).not.toBeNull();
    expect(subtitle()).toBe(`Usher · ${lookup("conversation.folder.scratch", "en-US")}`);
  });

  it("a message starts the conversation with Usher in the chosen folder", async () => {
    await open(ready());
    fireEvent.change(document.querySelector(".agent-conversation-composer textarea")!, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: lookup("conversation.composer.send", "en-US") }));

    const start = commandsSent(port).find((command) => (command as { type: string }).type === "ui.conversation.start") as { payload: Record<string, unknown> };
    expect(start.payload["agent"]).toBe("usher");
  });

  it("a header that names Usher in a state with nothing ready still reads Usher, not a prompt to choose an agent", async () => {
    await open(ready({ agents: [{ agent: "usher", availability: "needs-install" }] }));

    expect(subtitle()).toBe(`Usher · ${lookup("conversation.folder.scratch", "en-US")}`);
    expect(document.querySelector("[data-chip=agent]")).toBeNull();
  });
});
