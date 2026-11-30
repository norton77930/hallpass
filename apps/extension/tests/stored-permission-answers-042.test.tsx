import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONVERSATION_PERMISSION_CLOSURES } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { installAgentPort, project, renderShell, ui, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_OPEN, commandsSent, emitEvent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 042 R-555 (S5, T1172) - the panel has no permission card any more: the broker answers a request for
 * a Hallpass tool itself and refuses the rest. A conversation stored before that still holds
 * `permission` and `permission-closed` events, and they stay readable: the request raises no card
 * and blocks nothing, and the close leaves the one line that says how it was answered, in both
 * languages.
 */

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const ask = (port: FakeAgentPort, seq = 1) =>
  emitEvent(port, seq, { type: "permission", requestId: "r-1", toolCallId: "t-9", kind: "edit", title: "Write table.csv", detail: "+3 lines" });

describe("stored permission events are read-only", () => {
  let port: FakeAgentPort;

  beforeEach(async () => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  async function open(locale: "en-US" | "zh-TW" = "en-US") {
    renderShell(locale);
    project(port, withConversation(CONVERSATION_OPEN));
    await settle();
  }

  it("a request raises no card and leaves the message box as it was", async () => {
    await open();
    ask(port);

    expect(screen.queryByRole("group", { name: /Write table\.csv/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /allow/i })).toBeNull();
    expect(screen.getByRole("button", { name: ui("conversation.composer.send") })).toBeTruthy();
    expect(commandsSent(port)).toEqual([]);
  });

  it.each(CONVERSATION_PERMISSION_CLOSURES)("records a request closed as %s with one line in the conversation", async (answer) => {
    await open();
    ask(port);
    emitEvent(port, 2, { type: "permission-closed", requestId: "r-1", answer });

    const log = screen.getByRole("log", { name: ui("conversation.messages.label") });
    const lines = log.querySelectorAll(".agent-conversation-answer");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toBe(ui(`conversation.answered.${answer}`).replace("{title}", "Write table.csv"));
  });

  it("says the same line in zh-TW", async () => {
    await open("zh-TW");
    ask(port);
    emitEvent(port, 2, { type: "permission-closed", requestId: "r-1", answer: "reject" });

    const line = document.querySelector(".agent-conversation-answer");
    expect(line?.textContent).toBe(lookup("conversation.answered.reject", "zh-TW").replace("{title}", "Write table.csv"));
  });

  it("records nothing for a close of a request it never saw", async () => {
    await open();
    emitEvent(port, 1, { type: "permission-closed", requestId: "r-elsewhere", answer: "reject" });
    expect(document.querySelectorAll(".agent-conversation-answer")).toHaveLength(0);
  });
});
