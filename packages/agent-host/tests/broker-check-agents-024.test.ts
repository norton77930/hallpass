import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  panelAgents,
  conversationOverviewFrameSchema,
  type AgentTestResult,
  type ConversationAgent,
  type ConversationAgentAvailability,
} from "@hallpass/contracts";
import { defaultAgentPorts } from "../src/broker/agents.js";
import { SHARED_STATE_WATCH_IDLE_MS, createCommandHandler, type ConsentStore, type ReadinessResult } from "../src/broker/commands.js";
import type { InstallResult } from "../src/broker/install.js";
import { writeInstallState, writeLastTest } from "../src/broker/shared-agent-state.js";
import { memoryConversationIndex, memoryFolderList } from "../src/broker/conversation-index.js";
import { ConversationPool } from "../src/broker/conversation.js";
import type { FolderActions } from "../src/broker/folders.js";
import { makeTempDir, removeDir, sleep, waitFor } from "./conversation-harness.js";

/**
 * 024 T754 (R-374, D-024-19, FR-397, SC-177): `ui.conversation.check-agents` re-runs each offered
 * agent's local check in parallel; the result is kept until Check again, a finished install or the
 * next settings-page connect (which sends `check-agents`). No model is called.
 *
 * 044: Usher is the one offered agent. The checks of an owner-installed program - found by
 * `where.exe`, its `--version` and the retry of a slow one, Hermes' setup steps - went with Claude
 * Code and Hermes; Usher's sign-in check and its background retry are in
 * `broker-fetched-entry-042.test.ts`.
 */

let dir: string;
let data: string;
beforeEach(async () => {
  dir = await makeTempDir("hallpass-check-");
  data = join(dir, "data");
});
afterEach(async () => {
  await removeDir(dir);
});

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** 042 R-554: the overview checks the offered agents only (a retired one is never listed). */
const OFFERED = () => panelAgents().map((entry) => entry.id).sort();

describe("024 T755 check-agents in the broker", () => {
  function handlerWith(check: (agent: ConversationAgent) => Promise<ConversationAgentAvailability>) {
    const sent: Record<string, unknown>[] = [];
    const calls: ConversationAgent[] = [];
    const index = memoryConversationIndex();
    const folders = memoryFolderList();
    const pool = new ConversationPool({
      dataDir: data,
      browserRunId: "run-check",
      index,
      folders,
      resolveLaunch: async () => ({ ok: false, error: { code: "agent-missing", detail: "no launches in this test" } }),
      onEvent: () => undefined,
    });
    const consent: ConsentStore = { read: async () => "granted", write: async () => undefined };
    const handler = createCommandHandler({
      sessionId: "broker-check",
      send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
      pool,
      index,
      folders,
      consent,
      folderActions: {} as FolderActions,
      availability: async (agent) => ({ agent, availability: "ready" }),
      checkAgent: async (agent) => {
        calls.push(agent);
        return { availability: await check(agent) };
      },
      install: async () => ({ ok: true, directory: "x" }),
    });
    let counter = 0;
    const run = async (command: unknown) => {
      const commandId = `c-${++counter}`;
      await handler.handle({ type: "conversation-command", sessionId: "broker-check", commandId, command });
      return sent.find((frame) => frame.type === "conversation-result" && frame.commandId === commandId) as { ok: boolean };
    };
    const overviews = () => sent.filter((frame) => frame.type === "conversation-overview");
    return { handler, run, calls, overviews, pool };
  }

  it("answers with a fresh overview, keeps the result until asked again, and re-checks one agent alone", async () => {
    let version = "0.163.0";
    const { handler, run, calls, overviews, pool } = handlerWith(async (agent) => ({
      agent,
      availability: "ready",
      version: agent === "usher" ? version : "1.0.0",
      checkedAt: new Date().toISOString(),
    }));
    try {
      await handler.sendOverview();
      await handler.sendOverview();
      expect(calls.sort()).toEqual(OFFERED());

      calls.length = 0;
      version = "0.164.0";
      expect(await run({ type: "ui.conversation.check-agents", payload: {} })).toMatchObject({ ok: true });
      expect(calls.sort()).toEqual(OFFERED());
      const usherVersion = () =>
        (overviews().at(-1)?.agents as ConversationAgentAvailability[] | undefined)?.find((entry) => entry.agent === "usher")?.version;
      await waitFor(() => usherVersion() === "0.164.0", "the overview after the check");
      const latest = overviews().at(-1)!;
      expect(conversationOverviewFrameSchema.safeParse(latest).success).toBe(true);
      expect((latest.agents as ConversationAgentAvailability[]).find((entry) => entry.agent === "usher")?.version).toBe("0.164.0");

      calls.length = 0;
      expect(await run({ type: "ui.conversation.check-agents", payload: { agent: "usher" } })).toMatchObject({ ok: true });
      expect(calls).toEqual(["usher"]);
      // Overviews in between do not check again.
      await handler.sendOverview();
      expect(calls).toEqual(["usher"]);
    } finally {
      await pool.shutdown();
    }
  });

  it("re-checks the agent after its install finishes", async () => {
    const { run, calls, pool } = handlerWith(async (agent) => ({ agent, availability: "needs-install" }));
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      calls.length = 0;
      expect(await run({ type: "ui.conversation.install", payload: { agent: "usher" } })).toMatchObject({ ok: true });
      expect(calls).toContain("usher");
    } finally {
      await pool.shutdown();
    }
  });
});

describe("024 T755 / R-375 how long the shared files are watched", () => {
  const lastTest = (ranAt: string): AgentTestResult => ({ outcome: "passed", start: "ok", model: { answered: true, ms: 10 }, browserTools: "available", ranAt });

  /** A handler sharing the files in `data`, its install the test's; the clock's Date is the test's to move. */
  function sharedHandler(install: () => Promise<InstallResult> = async () => ({ ok: true, directory: "x" }), isAlive?: (pid: number) => boolean) {
    const sent: Record<string, unknown>[] = [];
    const index = memoryConversationIndex();
    const folders = memoryFolderList();
    const pool = new ConversationPool({
      dataDir: data,
      browserRunId: "run-watch",
      index,
      folders,
      resolveLaunch: async () => ({ ok: false, error: { code: "agent-missing", detail: "no launches in this test" } }),
      onEvent: () => undefined,
    });
    const consent: ConsentStore = { read: async () => "granted", write: async () => undefined };
    const handler = createCommandHandler({
      sessionId: "broker-watch",
      send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
      pool,
      index,
      folders,
      consent,
      folderActions: {} as FolderActions,
      availability: async (agent) => ({ agent, availability: "ready" }),
      checkAgent: async (agent) => ({ availability: { agent, availability: "ready" } }),
      install,
      shared: { dataDir: data, browserId: "chrome-a1", pid: process.pid, ...(isAlive === undefined ? {} : { isAlive }) },
    });
    let counter = 0;
    const run = (command: unknown) => handler.handle({ type: "conversation-command", sessionId: "broker-watch", commandId: `w-${++counter}`, command });
    const overviews = () => sent.filter((frame) => frame.type === "conversation-overview");
    return { handler, run, overviews, pool };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends by itself once no check-agents came for the bound and nothing runs here; the next check-agents watches again", async () => {
    const { handler, run, overviews, pool } = sharedHandler();
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => overviews().length >= 1, "the check's overview");
      await sleep(200);
      // Watched: another broker's test result arrives as an overview.
      let before = overviews().length;
      await writeLastTest(data, "usher", lastTest("2026-10-24T08:00:00.000Z"));
      await waitFor(() => overviews().length > before, "the other broker's change", 3_000);

      // No check-agents for longer than the bound: the next look ends the watch instead.
      vi.setSystemTime(Date.now() + SHARED_STATE_WATCH_IDLE_MS + 1_000);
      await sleep(1_300);
      before = overviews().length;
      await writeLastTest(data, "usher", lastTest("2026-10-24T08:01:00.000Z"));
      await sleep(1_500);
      expect(overviews().length).toBe(before);

      // The page's next connect sends check-agents, which watches again.
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => overviews().length > before, "the second check's overview");
      await sleep(200);
      before = overviews().length;
      await writeLastTest(data, "usher", lastTest("2026-10-24T08:02:00.000Z"));
      await waitFor(() => overviews().length > before, "the change after the second check", 3_000);
    } finally {
      handler.stopWatching();
      await pool.shutdown();
    }
  }, 30_000);

  it("goes on past the bound while another browser's broker runs a download, and ends once it is done", async () => {
    const OTHER_PID = 4_000_001;
    const { handler, run, overviews, pool } = sharedHandler(undefined, (pid) => pid === OTHER_PID || pid === process.pid);
    const other = (phase: "downloading" | "done", percent: number) =>
      writeInstallState(data, "usher", {
        phase,
        percent,
        etaSeconds: phase === "done" ? null : 30,
        startedAt: "2026-10-24T08:00:00.000Z",
        browserId: "edge-b1",
        pid: OTHER_PID,
      });
    const usherInstall = (frame: Record<string, unknown>) =>
      (frame.agents as { agent: string; install?: { phase: string; percent: number | null } }[]).find((entry) => entry.agent === "usher")?.install;
    const shown = (phase: string, percent: number) =>
      overviews().some((frame) => usherInstall(frame)?.phase === phase && usherInstall(frame)?.percent === percent);
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => overviews().length >= 1, "the check's overview");
      await sleep(200);
      await other("downloading", 10);
      await waitFor(() => shown("downloading", 10), "the other browser's download", 3_000);

      // The page stays open past the bound with no check-agents: the other download still shows its progress here.
      vi.setSystemTime(Date.now() + SHARED_STATE_WATCH_IDLE_MS + 1_000);
      await sleep(1_300);
      await other("downloading", 60);
      await waitFor(() => shown("downloading", 60), "the other download's progress past the bound", 3_000);
      // And its end, from which the page tells the owner the download is done.
      await other("done", 100);
      await waitFor(() => shown("done", 100), "the other download's end past the bound", 3_000);

      // Nothing runs any more and no check-agents came: the watch ends by itself as before.
      await sleep(1_300);
      const before = overviews().length;
      await writeLastTest(data, "usher", lastTest("2026-10-24T08:03:00.000Z"));
      await sleep(1_500);
      expect(overviews().length).toBe(before);
    } finally {
      handler.stopWatching();
      await pool.shutdown();
    }
  }, 30_000);

  it("goes on past the bound while this broker's install runs, with one overview for each change of its own state", async () => {
    let release: ((result: InstallResult) => void) | undefined;
    const { handler, run, overviews, pool } = sharedHandler(() => new Promise<InstallResult>((done) => (release = done)));
    const preparing = () =>
      overviews().filter((frame) =>
        (frame.agents as { agent: string; install?: { phase: string } }[]).some((entry) => entry.agent === "usher" && entry.install?.phase === "preparing"),
      );
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => overviews().length >= 1, "the check's overview");
      const download = run({ type: "ui.conversation.install", payload: { agent: "usher" } });
      await waitFor(() => preparing().length >= 1, "the overview of the state this broker wrote");
      // The watch reads the same file a moment later: not a change the page has not been sent.
      await sleep(1_500);
      expect(preparing()).toHaveLength(1);

      vi.setSystemTime(Date.now() + SHARED_STATE_WATCH_IDLE_MS + 1_000);
      await sleep(1_300);
      const before = overviews().length;
      await writeLastTest(data, "usher", lastTest("2026-10-24T08:00:00.000Z"));
      await waitFor(() => overviews().length > before, "another broker's change during the install", 3_000);

      await waitFor(() => release !== undefined, "the install under way");
      release?.({ ok: true, directory: "x" });
      await download;
    } finally {
      handler.stopWatching();
      await pool.shutdown();
    }
  }, 30_000);
});

/**
 * 024 R-374 / 042 R-559: a check whose sign-in command ran out of time is retried once in the
 * background. What stays of the 024 version-retry cases with Usher's sign-in check (044).
 */
describe("024 R-374 the background retry of a timed-out check", () => {
  type Attempt = { boundMs: number; signal: AbortSignal };
  type Retry = { attempt: Attempt; answer: (result: ReadinessResult) => void };

  function retryHandler(retry: (agent: ConversationAgent, attempt: Attempt) => Promise<ReadinessResult>) {
    const sent: Record<string, unknown>[] = [];
    const index = memoryConversationIndex();
    const folders = memoryFolderList();
    const pool = new ConversationPool({
      dataDir: data,
      browserRunId: "run-retry",
      index,
      folders,
      resolveLaunch: async () => ({ ok: false, error: { code: "agent-missing", detail: "no launches in this test" } }),
      onEvent: () => undefined,
    });
    const handler = createCommandHandler({
      sessionId: "broker-retry",
      send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
      pool,
      index,
      folders,
      consent: { read: async () => "granted", write: async () => undefined },
      folderActions: {} as FolderActions,
      availability: async (agent) => ({ agent, availability: "ready" }),
      // The first check times out; the retry is the test's.
      checkAgent: async (agent, attempt) =>
        attempt === undefined
          ? { availability: { agent, availability: "needs-sign-in", version: "0.3.0", detail: "could not check" }, signInTimedOut: true }
          : retry(agent, attempt),
      install: async () => ({ ok: true, directory: "x" }),
    });
    let counter = 0;
    const run = (command: unknown) => handler.handle({ type: "conversation-command", sessionId: "broker-retry", commandId: `r-${++counter}`, command });
    const usher = () =>
      (sent.filter((frame) => frame.type === "conversation-overview").at(-1)?.agents as ConversationAgentAvailability[] | undefined)?.find(
        (entry) => entry.agent === "usher",
      );
    return { handler, run, usher, pool };
  }

  it("a retry that fails outright leaves the first answer, not checking", async () => {
    const { handler, run, usher, pool } = retryHandler(async () => {
      throw new Error("the retry could not run");
    });
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => usher()?.availability === "needs-sign-in", "the failed retry's overview");
      expect(usher()).toMatchObject({ availability: "needs-sign-in", detail: "could not check" });
    } finally {
      handler.stopChecks();
      await pool.shutdown();
    }
  });

  it("stopChecks (the broker's shutdown) ends a running retry, and its late answer is not applied", async () => {
    const retries: Retry[] = [];
    const { handler, run, usher, pool } = retryHandler(
      (_agent, attempt) => new Promise<ReadinessResult>((answer) => retries.push({ attempt, answer })),
    );
    try {
      await run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => retries.length === 1, "the retry under way");
      handler.stopChecks();
      expect(retries[0]?.attempt.signal.aborted).toBe(true);
      retries[0]?.answer({ availability: { agent: "usher", availability: "ready", version: "0.3.0" } });
      await sleep(100);
      await handler.sendOverview();
      expect(usher()).toMatchObject({ availability: "needs-sign-in", detail: "could not check" });
    } finally {
      await pool.shutdown();
    }
  });

  it("defaultAgentPorts.exec hands its signal to the command: aborted, a sleeping child ends at once", async () => {
    const pidFile = join(dir, "child.pid");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`;
    const ports = defaultAgentPorts();
    const controller = new AbortController();
    const started = Date.now();
    // A bound well inside the test's: without the signal the run would end only there, timed out.
    const exec = ports.exec(process.execPath, ["-e", script], { timeoutMs: 20_000, signal: controller.signal });
    await waitFor(() => exists(pidFile), "the child under way");
    const pid = Number(await readFile(pidFile, "utf8"));
    controller.abort();
    const result = await exec;
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(result.timedOut).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow();
  }, 30_000);
});
