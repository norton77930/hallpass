import { afterEach, describe, expect, it, vi } from "vitest";

// Every test here starts real fake-agent processes: seconds alone, far longer under the full parallel run.
vi.setConfig({ testTimeout: 60_000 });
import { requestedBrowserTool } from "../src/broker/conversation.js";
import { poolHarness, type FakeLogLine } from "./conversation-harness.js";

/**
 * 042 T1139 (R-555, contracts/permission-answers.md): the broker answers a panel agent's permission
 * request itself. A request naming a tool of the session's `hallpass` server - `mcp__hallpass__<tool>`
 * in `_meta`, or the title `hallpass - <tool> (MCP)`, `<tool>` in the contracts tool list - gets the
 * request's allow-once option and no card; consent is the site gate's. Anything else gets its reject
 * option, is logged `permission.non-browser`, and shows as a refused row `not-a-browser-tool`.
 */

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;

afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const answers = (log: FakeLogLine[]) => log.filter((line) => line.event === "permission-answer");
const enc = encodeURIComponent;

describe("T1139 a request for a hallpass tool is answered allow-once, with no card", () => {
  it.each([
    ["the adapter's _meta name", `ask:meta:${enc("mcp__hallpass__get_page_text")}`],
    ["the title form", `ask:title:${enc("hallpass - get_page_text (MCP)")}`],
  ])("%s: allow_once, no permission event, the row ends done without a reason", async (_form, prompt) => {
    h = await poolHarness();
    const id = await h.start();
    await h.turn(id, prompt);

    expect(answers(await h.log())).toMatchObject([{ outcome: "selected", optionId: "allow-once", optionKind: "allow_once" }]);
    const events = h.rec.of(id).map((entry) => entry.event);
    expect(events.map((event) => event.type)).not.toContain("permission");
    expect(h.pool.state(id)).not.toBe("waiting-for-owner");
    const rows = events.filter((event) => event.type === "tool");
    expect(rows.at(-1)).toMatchObject({ type: "tool", status: "done" });
    expect(rows.some((row) => "reason" in row)).toBe(false);
  });

  it("with Hermes' own option ids (allow_once / deny) the allow-once one is chosen", async () => {
    h = await poolHarness();
    const id = await h.start("hermes");
    await h.turn(id, `ask:title:${enc("hallpass - screenshot (MCP)")}`);
    expect(answers(await h.log())).toMatchObject([{ outcome: "selected", optionId: "allow_once", optionKind: "allow_once" }]);
  });
});

describe("T1139 any other request is refused, logged and shown as not a browser tool", () => {
  it.each([
    ["an edit", "tool:edit"],
    ["a command", "tool:execute"],
    ["a tool that is not in the list", `ask:title:${enc("hallpass - evil (MCP)")}`],
    ["another server whose name starts like hallpass", `ask:meta:${enc("mcp__hallpass_x__click")}`],
    ["another server", `ask:meta:${enc("mcp__other__click")}`],
    ["another server's title", `ask:title:${enc("other - click (MCP)")}`],
    ["an agent tool", `ask:meta:${enc("Bash")}`],
    ["a plain title", `ask:title:${enc("Read file C:\\notes.txt")}`],
  ])("%s: the reject option, no card, `permission.non-browser`, a refused row `not-a-browser-tool`", async (_what, prompt) => {
    const lines: string[] = [];
    h = await poolHarness({ log: (code, detail) => lines.push(`${code} ${detail ?? ""}`) });
    const id = await h.start();
    await h.turn(id, prompt);

    expect(answers(await h.log())).toMatchObject([{ outcome: "selected", optionId: "reject-once", optionKind: "reject_once" }]);
    const events = h.rec.of(id).map((entry) => entry.event);
    expect(events.map((event) => event.type)).not.toContain("permission");
    expect(lines.some((line) => line.startsWith(`permission.non-browser ${id}`))).toBe(true);
    const rows = events.filter((event) => event.type === "tool");
    expect(rows.at(-1)).toMatchObject({ type: "tool", status: "refused", reason: "not-a-browser-tool" });
    // The agent heard no and went on: its turn ended on its own words.
    expect(events.some((event) => event.type === "text" && event.role === "agent" && event.text.includes("refused:"))).toBe(true);
  });

  it("a request with no reject-once option is answered cancelled: an always option is never chosen", async () => {
    h = await poolHarness();
    const id = await h.start();
    await h.turn(id, `ask:always:${enc("Read file C:\notes.txt")}`);
    expect(answers(await h.log())).toMatchObject([{ outcome: "cancelled", optionId: null, optionKind: null }]);
  });

  it("the log line names the conversation and the kind, never the action's title", async () => {
    const lines: string[] = [];
    h = await poolHarness({ log: (code, detail) => lines.push(`${code} ${detail ?? ""}`) });
    const id = await h.start();
    await h.turn(id, `ask:title:${enc("Read C:\\secret-folder\\notes.txt")}`);
    const line = lines.find((entry) => entry.startsWith("permission.non-browser"));
    expect(line).toBeDefined();
    expect(line).not.toMatch(/secret-folder|notes/u);
  });
});

describe("T1139 the match is exact", () => {
  const tool = (fields: { title?: string; toolName?: string }) => ({
    toolCallId: "call-1",
    ...(fields.title === undefined ? {} : { title: fields.title }),
    ...(fields.toolName === undefined ? {} : { _meta: { claudeCode: { toolName: fields.toolName } } }),
  });

  it.each([
    [{ toolName: "mcp__hallpass__click" }, "click"],
    [{ title: "hallpass - find (MCP)" }, "find"],
    [{ title: "get_page_text", toolName: "mcp__hallpass__get_page_text" }, "get_page_text"],
  ])("%o names %s", (fields, expected) => {
    expect(requestedBrowserTool(tool(fields), "hallpass")).toBe(expected);
  });

  it.each([
    { toolName: "mcp__hallpass__evil" },
    { toolName: "mcp__hallpass_x__click" },
    { toolName: "mcp__hallpass__click__x" },
    { toolName: "mcp__HALLPASS__click" },
    { title: "hallpass - evil (MCP)" },
    { title: "hallpass - click (MCP) " },
    { title: " hallpass - click (MCP)" },
    { title: "hallpass_x - click (MCP)" },
    { title: "hallpass - click" },
    // A name that is there decides: a hallpass title does not carry another tool's name.
    { title: "hallpass - click (MCP)", toolName: "Bash" },
    {},
  ])("%o names no browser tool", (fields) => {
    expect(requestedBrowserTool(tool(fields), "hallpass")).toBeUndefined();
  });

  it("only the Claude adapter's `_meta.claudeCode.toolName` names a tool; another namespace's name is not read", () => {
    const other = { toolCallId: "call-1", title: "Run Bash", _meta: { otherAgent: { toolName: "mcp__hallpass__click" } } };
    expect(requestedBrowserTool(other, "hallpass")).toBeUndefined();
    expect(requestedBrowserTool({ ...other, title: "hallpass - click (MCP)" }, "hallpass")).toBe("click");
  });

  it("the server is the session's own entry name", () => {
    expect(requestedBrowserTool(tool({ toolName: "mcp__hallpass_panel__click" }), "hallpass_panel")).toBe("click");
    expect(requestedBrowserTool(tool({ toolName: "mcp__hallpass__click" }), "hallpass_panel")).toBeUndefined();
  });
});
