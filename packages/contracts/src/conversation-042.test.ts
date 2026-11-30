import { describe, expect, it } from "vitest";
import {
  CONVERSATION_AGENTS,
  conversationAgentAvailabilitySchema,
  conversationEntrySchema,
  conversationEventSchema,
} from "./conversation.js";
import { PANEL_AGENT_IDS } from "./panel-agents.js";

/**
 * 042 T1131 - what S1 changes in the conversation contracts: retired agents still parse in stored
 * data (R-554), both stored modes still parse (R-556), `needs-sign-in` is an availability (R-559),
 * and a tool row may carry a reason from a closed set (R-562).
 */

const ENTRY = {
  conversationId: "c0a8f3d2-6b1e-4d7a-9c2f-0d4e5b6a7c81",
  agent: "claude-code",
  agentSessionId: "agent-session-1",
  title: "Tidy the invoices",
  folder: { kind: "scratch" },
  mode: "strict",
  createdAt: "2026-11-22T08:00:00.000Z",
  lastUsedAt: "2026-11-22T08:00:00.000Z",
  resumable: true,
};

const TOOL = {
  type: "tool",
  toolCallId: "call-1",
  kind: "read",
  title: "get_page_text",
  inputSummary: "",
  status: "refused",
};

describe("042 conversation contracts", () => {
  it("CONVERSATION_AGENTS is the entries' ids", () => {
    expect(CONVERSATION_AGENTS).toBe(PANEL_AGENT_IDS);
  });

  it.each(["codex", "deepseek"])("a stored index entry naming retired %s parses", (agent) => {
    expect(conversationEntrySchema.safeParse({ ...ENTRY, agent }).success).toBe(true);
  });

  it.each(["strict", "agent-review"])("a stored mode %s parses", (mode) => {
    expect(conversationEntrySchema.safeParse({ ...ENTRY, mode }).success).toBe(true);
  });

  it("availability needs-sign-in parses", () => {
    expect(conversationAgentAvailabilitySchema.safeParse({ agent: "claude-code", availability: "needs-sign-in" }).success).toBe(true);
  });

  it("availability checking parses (a check that ran out of time, retried in the background)", () => {
    expect(conversationAgentAvailabilitySchema.safeParse({ agent: "usher", availability: "checking" }).success).toBe(true);
    expect(conversationAgentAvailabilitySchema.safeParse({ agent: "hermes", availability: "checking", versionTimedOut: true }).success).toBe(true);
    expect(conversationAgentAvailabilitySchema.safeParse({ agent: "usher", availability: "not-known" }).success).toBe(false);
  });

  it.each(["tab-busy", "queue-timeout", "refused-by-site", "not-a-browser-tool", "other"])(
    "a tool row reason %s parses",
    (reason) => {
      expect(conversationEventSchema.safeParse({ ...TOOL, reason }).success).toBe(true);
    },
  );

  it("a tool row without a reason parses, and an unknown reason is refused", () => {
    expect(conversationEventSchema.safeParse(TOOL).success).toBe(true);
    expect(conversationEventSchema.safeParse({ ...TOOL, reason: "busy" }).success).toBe(false);
  });
});
