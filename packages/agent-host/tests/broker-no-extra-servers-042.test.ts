import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Every test here starts real fake-agent processes: seconds alone, far longer under the full parallel run.
vi.setConfig({ testTimeout: 60_000 });
import { CONVERSATION_IDLE_MS } from "../src/broker/conversation.js";
import { fakeBrowserAccess, poolHarness, requests, waitFor, type FakeLogLine } from "./conversation-harness.js";

/**
 * 042 FR-609 (Q-042-1 option A): a side-panel session is handed the hallpass server and nothing else -
 * the spec 027 extra servers saved in the settings page no longer reach a panel run, on `session/new`
 * or on the `session/load` of a later run, and the session's start never writes that list.
 */

/** Where spec 027 kept the owner's saved list; nothing reads or writes it any more (FR-609). */
const PANEL_MCP_FILE = "panel-mcp-servers.json";

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;

afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const names = (line: FakeLogLine | undefined) => ((line?.params?.servers ?? []) as Array<{ name: string }>).map((server) => server.name);
const SAVED = `${JSON.stringify({ version: 1, servers: [{ name: "github", command: "npx", args: ["x"], variables: [], agents: ["claude-code", "hermes"] }] }, null, 2)}\n`;

describe("042 FR-609 panel sessions get only the hallpass server", () => {
  it("with a saved list of extra servers, new and the next run's load carry hallpass alone; the list is left as it was", async () => {
    h = await poolHarness({ browser: fakeBrowserAccess().access });
    const list = join(h.dataDir, PANEL_MCP_FILE);
    await mkdir(h.dataDir, { recursive: true });
    await writeFile(list, SAVED, "utf8");

    const id = await h.start("claude-code");
    expect(names(requests(await h.log(), "session/new")[0])).toEqual(["hallpass"]);

    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h!.pool.state(id) === "stopped", "the idle stop");
    await h.turn(id, "again");
    expect(names(requests(await h.log(), "session/load").at(-1))).toEqual(["hallpass"]);

    expect(await readFile(list, "utf8")).toBe(SAVED);
  });

  it("without a browser connection the session carries no server at all", async () => {
    h = await poolHarness();
    await h.start("claude-code");
    expect(names(requests(await h.log(), "session/new")[0])).toEqual([]);
  });
});
