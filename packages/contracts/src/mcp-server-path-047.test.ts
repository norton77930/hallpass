import { describe, expect, it } from "vitest";
import { agentLinkFrameSchema, agentPanelStateSchema } from "./index.js";

/**
 * 047 T1339 - the relay reports where its `mcp-server.js` is (R-618, contracts/relay-started-mcp-path.md).
 * Additive: a helper that does not know the field still greets, and the worker projects what it kept.
 */

const SERVER = "D:\\hallpass\\host\\mcp-server.js";
const STARTED = { type: "relay-started", relayPid: 4242 };

describe("047 relay-started carries the MCP server location", () => {
  it("parses with the field", () => {
    expect(agentLinkFrameSchema.safeParse({ ...STARTED, mcpServerPath: SERVER }).success).toBe(true);
  });

  it("parses without it, so an older helper still greets", () => {
    expect(agentLinkFrameSchema.safeParse(STARTED).success).toBe(true);
    expect(agentLinkFrameSchema.safeParse({ ...STARTED, recordPath: "C:\\data\\browsers" }).success).toBe(true);
  });

  it("refuses an empty string and one over 4096 characters", () => {
    expect(agentLinkFrameSchema.safeParse({ ...STARTED, mcpServerPath: "" }).success).toBe(false);
    expect(agentLinkFrameSchema.safeParse({ ...STARTED, mcpServerPath: "x".repeat(4096) }).success).toBe(true);
    expect(agentLinkFrameSchema.safeParse({ ...STARTED, mcpServerPath: "x".repeat(4097) }).success).toBe(false);
  });

  it("the bridge diagnostics accept it, under the same bounds", () => {
    const diagnostics = agentPanelStateSchema.shape.diagnostics;
    expect(diagnostics.safeParse({ mcpServerPath: SERVER }).success).toBe(true);
    expect(diagnostics.safeParse({}).success).toBe(true);
    expect(diagnostics.safeParse({ mcpServerPath: "" }).success).toBe(false);
    expect(diagnostics.safeParse({ mcpServerPath: "x".repeat(4097) }).success).toBe(false);
  });
});
