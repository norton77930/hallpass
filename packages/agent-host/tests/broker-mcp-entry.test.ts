import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserAccess } from "../src/broker/browser-token.js";
import { memoryConversationIndex, memoryFolderList } from "../src/broker/conversation-index.js";
import { ConversationPool } from "../src/broker/conversation.js";
import {
  TestClock,
  fakeAgentSpec,
  killLoggedPids,
  makeTempDir,
  readFakeLog,
  recorder,
  removeDir,
  requests,
  turnEnded,
  waitFor,
} from "./conversation-harness.js";

/**
 * 019/T565 (R-322, FR-305), 042: the panel's `hallpass` entry. Claude gets an entry named exactly
 * `hallpass`, so the session's replaces the owner's for that session, and the owner's first input is
 * sent as it is. The agent is the fake ACP agent as a real stdio process.
 */

const SESSION = "broker-entry-session";
const BROWSER = "chrome-7f3a";
const LAUNCH = { command: "C:\\node\\node.exe", args: ["C:\\hallpass\\host\\mcp-server.js"] };

let dir: string;
let logPath: string;
let pools: ConversationPool[];

beforeEach(async () => {
  dir = await makeTempDir("hallpass-entry-");
  logPath = join(dir, "fake-acp.log");
  pools = [];
});

afterEach(async () => {
  for (const pool of pools) await pool.shutdown().catch(() => undefined);
  await killLoggedPids(logPath);
  await removeDir(dir);
});

function setup() {
  const clock = new TestClock();
  const rec = recorder(clock);
  const grants: { conversationId: string; token: string | null }[] = [];
  const pool = new ConversationPool({
    dataDir: join(dir, "data"),
    browserRunId: "run-entry",
    brokerPid: process.pid,
    index: memoryConversationIndex(),
    folders: memoryFolderList(),
    clock,
    onEvent: rec.onEvent,
    resolveLaunch: async (agent) => ({
      ok: true,
      spec: fakeAgentSpec({
        FAKE_ACP_LOG: logPath,
        FAKE_ACP_STORE: join(dir, "fake-acp-store.json"),
        FAKE_ACP_SCENARIO: "claude",
      }),
      versions: { agent, tested: "1.0.0", found: "1.0.0" },
    }),
    browser: createBrowserAccess({
      sessionId: SESSION,
      browserId: BROWSER,
      launch: LAUNCH,
      send: (frame) => {
        const { conversationId, token } = frame as { conversationId: string; token: string | null };
        grants.push({ conversationId, token });
        return true;
      },
    }),
  });
  pools.push(pool);
  const start = async (agent: "claude-code"): Promise<string> => {
    const started = await pool.start(agent, { kind: "scratch" });
    if (!started.ok) throw new Error(`start failed: ${started.error.code} ${started.error.detail}`);
    return started.value!.conversationId!;
  };
  const turn = async (conversationId: string, text: string): Promise<void> => {
    const from = rec.events.length;
    const result = await pool.send(conversationId, text);
    if (!result.ok) throw new Error(`send failed: ${result.error.code} ${result.error.detail}`);
    await waitFor(() => turnEnded(rec.events.slice(from), conversationId), `the turn "${text}" to end`);
  };
  const tokenOf = (conversationId: string) => grants.find((grant) => grant.conversationId === conversationId && grant.token !== null)!.token!;
  return { clock, rec, pool, start, turn, tokenOf };
}

type Entry = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
const serversOf = (line: { params?: Record<string, unknown> } | undefined) => line?.params?.servers as Entry[];
const promptsOf = async () => requests(await readFakeLog(logPath), "session/prompt").map((line) => line.params?.text);

const identityEnv = (token: string, conversationId: string) => [
  { name: "HALLPASS_PANEL_TOKEN", value: token },
  { name: "HALLPASS_PANEL_BROWSER", value: BROWSER },
  { name: "HALLPASS_PANEL_CONVERSATION", value: conversationId },
];

describe("T565 Claude", () => {
  it("gets an entry named exactly `hallpass`, every field the adapter takes set", async () => {
    const h = setup();
    const id = await h.start("claude-code");

    const [created] = requests(await readFakeLog(logPath), "session/new");
    expect(serversOf(created)).toEqual([{ name: "hallpass", ...LAUNCH, env: identityEnv(h.tokenOf(id), id) }]);
    // Claude's first input is the owner's own: no rename (its adapter starts no title thread).
    await h.turn(id, "hello there");
    expect(await promptsOf()).toEqual(["hello there"]);
  });
});
