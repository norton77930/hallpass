/**
 * The two texts an owner copies to register Hallpass's MCP server with an agent (047 FR-693, R-618).
 *
 * They are the ones the installers print (`scripts/package/install.ps1`, `install.sh`), built from the
 * server's absolute path, which the helper reports in `relay-started`. `tests/mcp-setup.test.ts` reads
 * both installers and fails when they say something else.
 */
export function mcpSetupTexts(path: string): { claudeCode: string; definition: string } {
  // A JSON string: a backslash is doubled and a quote escaped, in that order.
  const json = path.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return {
    claudeCode: `claude mcp add hallpass --scope user -- node "${path}"`,
    definition: `{ "command": "node", "args": ["${json}"] }`,
  };
}
