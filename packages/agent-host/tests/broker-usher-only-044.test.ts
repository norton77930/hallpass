import { afterEach, describe, expect, it } from "vitest";
import { conversationResultFrameSchema, type ConversationAgent, type ConversationAgentAvailability } from "@hallpass/contracts";
import type { AgentPorts } from "../src/broker/agents.js";
import { createAgentLauncher, createCommandHandler, type ConsentStore } from "../src/broker/commands.js";
import { memoryConversationIndex, memoryFolderList } from "../src/broker/conversation-index.js";
import { ConversationPool } from "../src/broker/conversation.js";
import type { FolderActions } from "../src/broker/folders.js";
import { makeTempDir, removeDir } from "./conversation-harness.js";

/**
 * 044 T1228 (R-590, FR-633): the side panel runs Usher alone. Claude Code and Hermes are retired: a
 * start, install, readiness check or Test naming either is refused `agent-retired` before anything of
 * that agent is looked up, run or launched, and the overview's availability list holds `usher` only.
 */

const RETIRED: readonly ConversationAgent[] = ["claude-code", "hermes"];

let dir: string | undefined;
let pool: ConversationPool | undefined;
afterEach(async () => {
  await pool?.shutdown().catch(() => undefined);
  pool = undefined;
  if (dir !== undefined) await removeDir(dir);
  dir = undefined;
});

/** Ports that throw on any look: whatever touches the machine for an agent fails the test. */
function untouchablePorts(looked: string[]): AgentPorts {
  return new Proxy({} as AgentPorts, {
    get(_target, name) {
      looked.push(String(name));
      throw new Error(`looked up ${String(name)}`);
    },
  });
}

async function handlerWith() {
  dir = await makeTempDir("hallpass-usher-only-");
  const looked: string[] = [];
  const launcher = createAgentLauncher({ ports: untouchablePorts(looked) });
  const index = memoryConversationIndex();
  const folders = memoryFolderList();
  const launches: ConversationAgent[] = [];
  pool = new ConversationPool({
    dataDir: dir,
    browserRunId: "run-usher-only",
    index,
    folders,
    resolveLaunch: async (agent) => {
      launches.push(agent);
      return launcher.resolveLaunch(agent);
    },
    onEvent: () => undefined,
  });
  const sent: Record<string, unknown>[] = [];
  const checks: ConversationAgent[] = [];
  const installs: ConversationAgent[] = [];
  const tests: ConversationAgent[] = [];
  const consent: ConsentStore = { read: async () => "granted", write: async () => undefined };
  const handler = createCommandHandler({
    sessionId: "usher-only",
    send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
    pool,
    index,
    folders,
    consent,
    folderActions: {} as FolderActions,
    availability: async (agent) => ({ agent, availability: "ready" }),
    checkAgent: async (agent) => {
      checks.push(agent);
      return { availability: { agent, availability: "ready", version: "0.3.0" } };
    },
    install: async (agent) => {
      installs.push(agent);
      return { ok: true, directory: "x" };
    },
    tests: {
      start: (agent, onDone) => {
        tests.push(agent);
        onDone();
      },
      running: () => false,
      latestRun: () => undefined,
    },
  });
  let counter = 0;
  const run = async (command: unknown) => {
    const commandId = `c-${++counter}`;
    await handler.handle({ type: "conversation-command", sessionId: "usher-only", commandId, command });
    const result = sent.find((frame) => frame.type === "conversation-result" && frame.commandId === commandId);
    expect(conversationResultFrameSchema.safeParse(result).success).toBe(true);
    return result as { ok: boolean; error?: { code: string } };
  };
  const overviews = () => sent.filter((frame) => frame.type === "conversation-overview");
  return { handler, run, looked, launches, checks, installs, tests, overviews };
}

const retired = { ok: false, error: { code: "agent-retired" } };

describe("044 T1228: the panel's commands name Usher only", () => {
  it("the overview's availability list holds usher alone", async () => {
    const { handler, overviews, checks } = await handlerWith();
    await handler.sendOverview();
    const agents = overviews().at(-1)?.agents as ConversationAgentAvailability[];
    expect(agents.map((entry) => entry.agent)).toEqual(["usher"]);
    expect(checks).toEqual(["usher"]);
  });

  for (const agent of RETIRED) {
    it(`start, install, check-agents and test naming ${agent} are refused agent-retired before anything of it runs`, async () => {
      const { handler, run, looked, launches, checks, installs, tests } = await handlerWith();
      // The overview is known first, so a check naming one agent would check that agent alone.
      await handler.sendOverview();
      checks.length = 0;

      expect(await run({ type: "ui.conversation.start", payload: { agent, folder: { kind: "scratch" } } })).toMatchObject(retired);
      expect(await run({ type: "ui.conversation.install", payload: { agent } })).toMatchObject(retired);
      expect(await run({ type: "ui.conversation.check-agents", payload: { agent } })).toMatchObject(retired);
      expect(await run({ type: "ui.conversation.test", payload: { agent } })).toMatchObject(retired);

      expect(looked).toEqual([]);
      expect(checks).toEqual([]);
      expect(installs).toEqual([]);
      expect(tests).toEqual([]);
      // The pool refuses a retired start before it asks for a launch.
      expect(launches).toEqual([]);
    });
  }
});
