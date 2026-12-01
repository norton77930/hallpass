import { describe, expect, it } from "vitest";
import {
  CONVERSATION_AGENT_NOTES,
  CONVERSATION_SETUP_STEPS,
  conversationEntrySchema,
  conversationPanelStateSchema,
} from "./conversation.js";
import { agentLinkFrameSchema } from "./index.js";
import { panelAgents } from "./panel-agents.js";

/**
 * 044 T1222 / T1224 - what S1 changes in the conversation contracts: the panel offers Usher alone
 * (R-590), a stored index entry naming any agent the panel ever ran still parses (R-554, so the
 * conversations.json schema keeps every id), and the pieces only the removed agents and the stored
 * choices used are gone (R-592, R-594).
 */

const ENTRY = {
  conversationId: "c0a8f3d2-6b1e-4d7a-9c2f-0d4e5b6a7c81",
  agent: "usher",
  agentSessionId: "agent-session-1",
  title: "Tidy the invoices",
  folder: { kind: "scratch" },
  mode: "strict",
  createdAt: "2026-11-22T08:00:00.000Z",
  lastUsedAt: "2026-11-22T08:00:00.000Z",
  resumable: true,
};

const PANEL_STATE = { available: true, consent: "granted", conversations: [], agents: [], folders: [] };

describe("044 conversation contracts", () => {
  it("the offered list is Usher alone", () => {
    expect(panelAgents().map((entry) => entry.id)).toEqual(["usher"]);
  });

  it.each(["claude-code", "hermes", "codex", "deepseek", "usher"])("a stored index entry naming %s parses", (agent) => {
    expect(conversationEntrySchema.safeParse({ ...ENTRY, agent }).success).toBe(true);
  });

  it("the panel state has no stored choices field", () => {
    expect(conversationPanelStateSchema.safeParse(PANEL_STATE).success).toBe(true);
    const enabled = { "claude-code": true, usher: true, codex: true, hermes: true, deepseek: true };
    expect(conversationPanelStateSchema.safeParse({ ...PANEL_STATE, choices: { enabled, default: null } }).success).toBe(false);
  });

  // R-597: a 0.28.x host with a new extension still sends Hermes' five steps and the Git Bash note.
  it("an older host's Hermes setup steps and git-missing note are still accepted on read", () => {
    expect([...CONVERSATION_SETUP_STEPS]).toEqual(["git", "hermes", "mcp-component", "key-variable", "browser-restart"]);
    expect([...CONVERSATION_AGENT_NOTES]).toContain("git-missing");
  });

  it("a 0.28.7-shaped conversation-overview parses (the panel must not go blank)", () => {
    const setupSteps = ["git", "hermes", "mcp-component", "key-variable", "browser-restart"].map((step) => ({ step, found: false }));
    const frame = {
      type: "conversation-overview",
      sessionId: "s",
      conversations: [],
      folders: [],
      agents: [
        { agent: "claude-code", availability: "ready", version: "2.1.340", notes: ["git-missing"] },
        { agent: "hermes", availability: "missing", setupSteps },
        { agent: "usher", availability: "ready", version: "0.3.0" },
      ],
    };
    const result = agentLinkFrameSchema.safeParse(frame);
    expect(result.success, result.success ? "" : JSON.stringify(result.error.issues[0])).toBe(true);
  });
});
