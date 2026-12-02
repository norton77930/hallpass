import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentPanelState } from "@hallpass/contracts";
import { LABEL_VISIBLE_CHARS } from "../src/side-panel/agent/SessionCard.js";
import {
  IDLE,
  installAgentPort,
  project,
  renderShell,
  ui,
  uninstallAgentPort,
  type FakeAgentPort,
} from "./helpers/agent-shell-harness.js";
import { CONVERSATION_ID, CONVERSATION_OPEN, VIEW, withConversation } from "./helpers/conversation-fixtures.js";

/**
 * 045/T1289 (US5, FR-662, FR-663, R-605): a side-panel conversation's session card is titled with the
 * conversation's title, from the overview the panel already receives; "Usher" without one; an outside
 * agent's card keeps the folder label it always had.
 */
describe("045 T1289 session card titles", () => {
  let port: FakeAgentPort;

  const panelSession = {
    sessionId: "session-panel",
    agentId: `panel:${CONVERSATION_ID}`,
    agentName: "Usher",
    conversationId: CONVERSATION_ID,
    tabs: [],
    sites: [],
    state: "working" as const,
  };
  const outsideSession = {
    sessionId: "session-outside",
    agentId: "agent-1",
    label: "billing-service",
    tabs: [],
    sites: [],
    state: "working" as const,
  };

  const projection = (title: string | undefined, sessions: AgentPanelState["sessions"] = [panelSession]): AgentPanelState =>
    withConversation(
      title === undefined
        ? { ...CONVERSATION_OPEN, conversations: [], active: undefined }
        : { ...CONVERSATION_OPEN, conversations: [{ ...VIEW, title }] },
      { ...IDLE, sessions },
    );

  const card = (sessionId: string): HTMLElement => {
    const node = document.querySelector(`[data-session-id="${sessionId}"]`);
    if (!(node instanceof HTMLElement)) throw new Error(`no card for ${sessionId}`);
    return node;
  };
  const nameOf = (sessionId: string): HTMLElement => {
    const node = card(sessionId).querySelector(".agent-session-name");
    if (!(node instanceof HTMLElement)) throw new Error(`no title on ${sessionId}`);
    return node;
  };

  beforeEach(() => {
    port = installAgentPort();
    renderShell("en-US");
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  const openSessions = (): void => {
    fireEvent.click(screen.getByRole("tab", { name: ui("agent.tabs.sessions") }));
  };

  it("shows the conversation's title", () => {
    project(port, projection("Summarise this table"));
    openSessions();
    expect(nameOf("session-panel").textContent).toBe("Summarise this table");
  });

  it("shows Usher when the conversation is not known", () => {
    project(port, projection(undefined));
    openSessions();
    expect(nameOf("session-panel").textContent).toBe("Usher");
  });

  it("follows a title change", () => {
    project(port, projection("Summarise this table"));
    openSessions();
    expect(nameOf("session-panel").textContent).toBe("Summarise this table");
    project(port, projection("Compare the two plans"));
    expect(nameOf("session-panel").textContent).toBe("Compare the two plans");
  });

  it("keeps one line and puts the whole title on hover", () => {
    const long = "Summarise every row of the quarterly sales table by region";
    expect([...long].length).toBeGreaterThan(LABEL_VISIBLE_CHARS);
    project(port, projection(long));
    openSessions();
    const shown = nameOf("session-panel").querySelector("[title]");
    expect(shown?.getAttribute("title")).toBe(long);
    expect(shown?.textContent).toBe(`${[...long].slice(0, LABEL_VISIBLE_CHARS).join("")}…`);
  });

  it("never shows the folder or the id for a panel conversation", () => {
    project(port, projection("Summarise this table"));
    openSessions();
    expect(card("session-panel").textContent).not.toContain(CONVERSATION_ID);
    expect(card("session-panel").textContent).not.toContain("scratch");
  });

  it("leaves an outside agent's card as it was", () => {
    project(port, projection("Summarise this table", [panelSession, outsideSession]));
    openSessions();
    expect(nameOf("session-outside").textContent).toBe("billing-service");
    expect(nameOf("session-panel").textContent).toBe("Summarise this table");
  });
});
