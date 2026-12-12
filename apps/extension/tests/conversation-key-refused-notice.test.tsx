import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { panelAgentEntry, type ConversationEvent, type ConversationPanelState, type ConversationView } from "@hallpass/contracts";
import { ConversationTab } from "../src/side-panel/agent/conversation/ConversationTab.js";
import { lookup } from "../src/locales/catalog.js";
import { installAgentPort, project, renderShell, uninstallAgentPort, type FakeAgentPort } from "./helpers/agent-shell-harness.js";
import { CONVERSATION_ID, CONVERSATION_READY, VIEW, emitEvent, installTabStorage, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * Owner chat 2026-12-12 (layout V1, usability statements U1-U4): a model that refused the agent's key
 * is said as the title, one next step, the entry's sign-in command to copy and the agent's own text
 * folded away - in the timeline and in a command's failure alike.
 */

const READY: ConversationPanelState = {
  ...CONVERSATION_READY,
  agents: [
    { agent: "usher", availability: "ready", version: "0.3.0" },
    { agent: "claude-code", availability: "ready", version: "2.1.0" },
  ],
};
const withView = (view: Partial<ConversationView>): ConversationPanelState => ({
  ...READY,
  conversations: [{ ...VIEW, ...view }],
  active: CONVERSATION_ID,
});

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const SAID = `401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`;
/** The broker's English sentence (the locale's own title says "model refused its key" too, so the broker's tail is the mark). */
const SENTENCE = "The agent said";
const noticeBox = () => document.querySelector<HTMLElement>("[data-notice-code='agent-key-refused']")!;
const usherCommand = panelAgentEntry("usher").signIn.command!;

/** The notice's text with the fold taken out. */
const outsideFold = (box: HTMLElement): string => {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("details").forEach((fold) => fold.remove());
  return copy.textContent ?? "";
};

function expectFolded(box: HTMLElement): void {
  const fold = box.querySelector("details")!;
  expect(fold).not.toBeNull();
  expect(fold.open).toBe(false);
  expect(fold.querySelector("summary")).not.toBeNull();
  expect(fold.textContent).toContain("invalid x-api-key");
  expect(outsideFold(box)).not.toContain(SENTENCE);
  expect(outsideFold(box)).not.toContain("invalid x-api-key");
}

describe("agent-key-refused notice (layout V1)", () => {
  let port: FakeAgentPort;

  beforeEach(() => {
    port = installAgentPort();
    installTabStorage();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  const refused = (agent: string, text: string): ConversationEvent =>
    ({ type: "notice", code: "agent-key-refused", text, agent }) as ConversationEvent;

  describe("in the timeline", () => {
    it("zh-TW, Usher: title, next step, the entry's command with Copy, the agent's text folded", async () => {
      renderShell("zh-TW");
      project(port, withConversation(withView({ agent: "usher" })));
      await settle();
      emitEvent(port, 1, refused("usher", `Usher's model refused its key. The agent said: ${SAID}`));

      const box = noticeBox();
      expect(box.textContent).toContain(lookup("conversation.error.agent-key-refused", "zh-TW"));
      expect(box.textContent).toContain(lookup("conversation.notice.key-refused.next", "zh-TW"));
      expect(box.textContent).toContain("在終端機執行下面這行");
      const code = box.querySelector("pre.agent-usher-command code");
      expect(code?.textContent).toBe(usherCommand);
      expect(Array.from(box.querySelectorAll("button")).map((button) => button.textContent)).toContain("複製");
      expect(box.querySelector("details summary")?.textContent).toBe("顯示原文");
      expectFolded(box);
    });

    it("an agent with no sign-in command: the settings sentence naming it, no command block, the fold stays", async () => {
      renderShell("en-US");
      project(port, withConversation(withView({ agent: "claude-code" })));
      await settle();
      emitEvent(port, 1, refused("claude-code", `Claude Code's model refused its key. The agent said: ${SAID}`));

      const box = noticeBox();
      expect(box.textContent).toContain("Replace the key in Claude Code's own settings, then send your message again.");
      expect(box.querySelector("code")).toBeNull();
      expect(box.querySelector("pre.agent-usher-command")).toBeNull();
      expect(box.querySelectorAll("button")).toHaveLength(0);
      expectFolded(box);
    });
  });

  describe("as a command's failure", () => {
    it("en-US, Usher, a failed first start: title, next step, command with Copy, the text after the step folded", () => {
      render(
        <ConversationTab
          conversation={withView({ agent: "usher" })}
          logs={{}}
          locale="en-US"
          send={() => undefined}
          lastError={{ code: "agent-key-refused", detail: `Usher's model refused its key. The agent said (session/new): ${SAID}` }}
        />,
      );

      const box = noticeBox();
      expect(box.textContent).toContain(lookup("conversation.error.agent-key-refused", "en-US"));
      expect(box.textContent).toContain("Run this line in a terminal to give it a new key (or use openai or google instead). Then send your message again.");
      expect(box.querySelector("pre.agent-usher-command code")?.textContent).toBe(usherCommand);
      expect(Array.from(box.querySelectorAll("button")).map((button) => button.textContent)).toContain("Copy");
      expect(box.querySelector("details summary")?.textContent).toBe("Show the agent's own words");
      expectFolded(box);
      expect(box.querySelector("details")!.textContent).not.toContain("session/new");
    });

    it("a detail that is not the broker's sentence is folded whole", () => {
      render(
        <ConversationTab
          conversation={withView({ agent: "usher" })}
          logs={{}}
          locale="en-US"
          send={() => undefined}
          lastError={{ code: "agent-key-refused", detail: "something else entirely: invalid x-api-key" }}
        />,
      );
      const box = noticeBox();
      expect(box.querySelector("details")!.textContent).toBe("Show the agent's own wordssomething else entirely: invalid x-api-key");
      expect(outsideFold(box)).not.toContain("something else entirely");
    });
  });

  it("agent-model-unreachable keeps its own rendering: no command, no fold", () => {
    render(
      <ConversationTab
        conversation={withView({ agent: "usher" })}
        logs={{}}
        locale="en-US"
        send={() => undefined}
        lastError={{ code: "agent-model-unreachable", detail: "The model did not answer." }}
      />,
    );
    const box = document.querySelector("[data-notice-code='agent-model-unreachable']")!;
    expect(box.querySelector("details")).toBeNull();
    expect(box.querySelector("pre")).toBeNull();
    expect(box.textContent).toContain("The model did not answer.");
  });
});
