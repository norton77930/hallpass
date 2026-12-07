import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mcpSetupTexts } from "../src/ui-shared/mcp-setup.js";

/**
 * 047 T1345 (R-618, contracts/relay-started-mcp-path.md): the two texts the panel and settings print
 * for an agent's MCP setup are the ones the installers print. The templates are read out of
 * `scripts/package/install.ps1` and `install.sh` as text, so an installer change that is not made here
 * too fails this test rather than letting the two drift.
 */

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "package");
const PS1 = readFileSync(join(PACKAGE_DIR, "install.ps1"), "utf8");
const SH = readFileSync(join(PACKAGE_DIR, "install.sh"), "utf8");

const WINDOWS_PATH = "D:\\hallpass\\host\\mcp-server.js";
const POSIX_PATH = "/home/u/.local/share/hallpass/mcp-server.js";
/** A path that needs both escapes in the JSON line. */
const AWKWARD_PATH = 'D:\\my "tools"\\mcp-server.js';

/** The one line of a script that starts with `prefix` (after indentation); it must exist exactly once. */
function lineStarting(script: string, prefix: string): string {
  const found = script.split(/\r?\n/u).filter((line) => line.trimStart().startsWith(prefix));
  if (found.length !== 1) throw new Error(`expected one line starting with ${prefix}, found ${found.length}`);
  return found[0]!.trim();
}

/** The text between the first and last double quote of a line. */
function quoted(line: string): string {
  return line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'));
}

/** What install.ps1 prints for a server path: its two templates with the variables filled in. */
function powershellOutput(serverPath: string): { claudeCode: string; definition: string } {
  // `$serverPathJson = $serverPath.Replace("\", "\\")` - the only escape this line applies.
  expect(lineStarting(PS1, "$serverPathJson")).toBe('$serverPathJson = $serverPath.Replace("\\", "\\\\")');
  const serverPathJson = serverPath.replaceAll("\\", "\\\\");
  // In a PowerShell double-quoted string a backtick escapes the quote that follows it.
  const fill = (line: string): string =>
    quoted(line)
      .replaceAll("`\"", '"')
      .replaceAll("$serverPathJson", () => serverPathJson)
      .replaceAll("$serverPath", () => serverPath);
  return {
    definition: fill(lineStarting(PS1, "$definition")),
    claudeCode: fill(lineStarting(PS1, "$claudeAddLine")),
  };
}

/** What install.sh prints for a server path. */
function shellOutput(serverPath: string): { claudeCode: string; definition: string } {
  // `sed 's/\\/\\\\/g; s/"/\\"/g'` - a backslash doubled, then a quote escaped.
  expect(lineStarting(SH, "SERVER_JSON=")).toContain(`sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g'`);
  const serverJson = serverPath.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  // In a shell double-quoted string `\"` is a quote.
  const fill = (text: string): string =>
    text
      .replaceAll('\\"', '"')
      .replaceAll("$SERVER_JSON", () => serverJson)
      .replaceAll("$SERVER", () => serverPath);
  const definition = fill(quoted(lineStarting(SH, "DEFINITION=")));
  // The echo that prints the one-liner: `echo "   claude mcp add ..."`, three spaces of indent.
  const echoed = fill(quoted(lineStarting(SH, 'echo "   claude mcp add')));
  return { definition, claudeCode: echoed.trim() };
}

describe("047 mcpSetupTexts", () => {
  it("equals what install.ps1 prints for a Windows path", () => {
    expect(mcpSetupTexts(WINDOWS_PATH)).toEqual(powershellOutput(WINDOWS_PATH));
  });

  it("equals what install.sh prints for a POSIX path", () => {
    expect(mcpSetupTexts(POSIX_PATH)).toEqual(shellOutput(POSIX_PATH));
  });

  it("states the two texts the contract names", () => {
    expect(mcpSetupTexts(WINDOWS_PATH)).toEqual({
      claudeCode: 'claude mcp add hallpass --scope user -- node "D:\\hallpass\\host\\mcp-server.js"',
      definition: '{ "command": "node", "args": ["D:\\\\hallpass\\\\host\\\\mcp-server.js"] }',
    });
  });

  it("escapes a quote as well as a backslash in the JSON definition, as install.sh does", () => {
    expect(mcpSetupTexts(AWKWARD_PATH).definition).toBe(shellOutput(AWKWARD_PATH).definition);
    expect(JSON.parse(mcpSetupTexts(AWKWARD_PATH).definition)).toEqual({ command: "node", args: [AWKWARD_PATH] });
  });
});
