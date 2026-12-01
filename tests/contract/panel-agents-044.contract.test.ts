import { describe, expect, it } from "vitest";
import { CONVERSATION_AGENTS } from "../../packages/contracts/src/conversation.js";
import { PANEL_AGENT_ENTRIES, panelAgentEntry, panelAgents, validateEntries } from "../../packages/contracts/src/panel-agents.js";

/**
 * 044 T1222 (R-590) - the side panel keeps only Usher: Claude Code and Hermes are retired to the MCP
 * route the way Codex and DeepSeek were in 0.28.0, and every id stays in the enum so a stored
 * conversation still parses. Reads the source module, so it runs without a build.
 */

describe("044 the panel offers Usher only", () => {
  it("offers Usher alone", () => {
    expect(panelAgents().map((entry) => entry.id)).toEqual(["usher"]);
  });

  it.each(["claude-code", "hermes"])("%s is retired to the MCP route", (id) => {
    expect(panelAgentEntry(id as never).retired).toEqual({ since: "0.29.0", route: "mcp" });
  });

  it("keeps Codex and DeepSeek retired as of 0.28.0", () => {
    expect(panelAgentEntry("codex").retired).toEqual({ since: "0.28.0", route: "mcp" });
    expect(panelAgentEntry("deepseek").retired).toEqual({ since: "0.28.0", route: "mcp" });
  });

  it("T1253: Usher's sign-in step carries its terminal command once, and both sentences name it", () => {
    const { signIn } = panelAgentEntry("usher");
    expect(signIn.command).toBe("npx @norton77930/usher@0.3.0 login anthropic");
    for (const locale of ["en-US", "zh-TW"] as const) expect(signIn.nextStep[locale]).toContain(signIn.command);
    // An entry that is signed in by its own program has no command to copy.
    for (const id of CONVERSATION_AGENTS.filter((candidate) => candidate !== "usher")) expect(panelAgentEntry(id).signIn.command, id).toBeUndefined();
  });

  it("T1253: the command's package and version are the entry's own", () => {
    const entry = panelAgentEntry("usher");
    if (entry.obtain.kind !== "fetched") throw new Error("usher is fetched");
    expect(entry.signIn.command).toContain(`${entry.obtain.package}@${entry.obtain.version}`);
  });

  it("keeps every id in the enum and every entry sound", () => {
    expect([...CONVERSATION_AGENTS]).toEqual(PANEL_AGENT_ENTRIES.map((entry) => entry.id));
    expect([...CONVERSATION_AGENTS]).toEqual(expect.arrayContaining(["claude-code", "usher", "codex", "hermes", "deepseek"]));
    expect(validateEntries(PANEL_AGENT_ENTRIES)).toEqual([]);
  });
});
