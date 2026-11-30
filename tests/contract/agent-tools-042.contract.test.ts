import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contractExport, contractSchema, expectAccepted, expectRejected } from "./helpers.js";

/**
 * 042/T1138 - the tab tools name the tab (R-563, FR-608, contracts/tool-answers.md).
 *
 * `tabs_create` answers `{ tabId, url, title }` and its description says so, and the
 * `tabs_context` description names the fields its rows really carry. The `tabs_context` row is
 * registered by the host rather than from the contract's table, so its description is read from
 * the built server's own `tools/list` - what an agent is actually shown.
 */

type Descriptor = { name: string; description: string };

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MCP_SERVER_ENTRY = resolve(repoRoot, "packages/agent-host/dist/mcp-server.js");

function descriptionOf(name: string): string {
  const descriptors = contractExport<readonly Descriptor[]>("AGENT_TOOL_DESCRIPTORS");
  const found = descriptors.find((entry) => entry.name === name);
  expect(found, `AGENT_TOOL_DESCRIPTORS must carry '${name}'`).toBeDefined();
  return found!.description;
}

describe("T1138 tab tools name the tab (042 R-563)", () => {
  it("answers tabs_create with the tab's id, url and title", () => {
    const schema = contractSchema("agentTabsCreateResultSchema");
    expectAccepted(schema, { tabId: 7, url: "https://example.test/", title: "Example" }, "a committed tab");
    expectAccepted(schema, { tabId: 7, url: "about:blank", title: "" }, "a tab before its page commits");
    expectRejected(schema, { tabId: 7 }, "a tab id alone");
    expectRejected(schema, { tabId: 7, url: "about:blank", title: "", active: true }, "an undeclared field");
  });

  it("says in the tabs_create description that the answer carries url and title", () => {
    const description = descriptionOf("tabs_create");
    expect(description).toContain("{ tabId, url, title }");
    expect(description).toContain("about:blank");
  });

  describe("the tabs_context description the built server lists", () => {
    let dataDir: string;
    let client: Client;

    beforeAll(async () => {
      // A private bridge directory, so the server never dials the developer's own browser.
      dataDir = await mkdtemp(join(tmpdir(), "hallpass-042-contract-"));
      client = new Client({ name: "contract-042", version: "0.0.0" });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [MCP_SERVER_ENTRY],
          stderr: "pipe",
          env: { ...(process.env as Record<string, string>), LOCALAPPDATA: dataDir },
        }),
      );
    });

    afterAll(async () => {
      await client?.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    it("names the fields a row really carries", async () => {
      const listed = (await client.listTools()) as { tools: Array<{ name: string; description?: string }> };
      const description = listed.tools.find((tool) => tool.name === "tabs_context")?.description;

      expect(description).toContain("{ tabId, url, title, active, windowId, holder }");
      expect(description).toContain("every tab in the browser");
      // The pre-042 wording named two fields and only the session's own tabs.
      expect(description).not.toContain("as { tabId, url }");
    });
  });
});
