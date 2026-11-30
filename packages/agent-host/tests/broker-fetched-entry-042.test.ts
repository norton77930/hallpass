import { win32 } from "node:path";
import {
  conversationOverviewFrameSchema,
  panelAgentEntry,
  type ConversationAgent,
  type ConversationAgentAvailability,
  type PanelAgentEntry,
} from "@hallpass/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  READINESS_EXEC_BOUND_MS,
  SIGN_IN_CHECK_BOUND_MS,
  adapterDirectory,
  adapterLaunchSpec,
  checkAgentReadiness,
  injectTestAgentEntry,
  usableProviders,
  type AgentPorts,
  type ExecOptions,
  type ExecResult,
} from "../src/broker/agents.js";
import { createCommandHandler } from "../src/broker/commands.js";
import { memoryConversationIndex, memoryFolderList } from "../src/broker/conversation-index.js";
import { CONVERSATION_IDLE_MS, ConversationPool } from "../src/broker/conversation.js";
import type { FolderActions } from "../src/broker/folders.js";
import { fakeBrowserAccess, poolHarness, sleep, waitFor } from "./conversation-harness.js";

/**
 * 042 T1145 / T1146 (R-553, R-559): an entry shape no shipped entry has yet - fetched, with the
 * browser tools, a `usher-status` sign-in, continued with `session/load` - injected through the
 * test-only hook, driven through the same lookup every caller uses. Its package name is made up.
 */

vi.setConfig({ testTimeout: 60_000 });

const AGENT = "fetched-test" as ConversationAgent;
const PACKAGE = "@example/fetched-test";
const VERSION = "1.2.3";
const NEXT_STEP = "Run fetched-test login in a terminal, then check again.";

const ENTRY: PanelAgentEntry = {
  id: AGENT,
  names: { "en-US": "Fetched Test", "zh-TW": "Fetched Test" },
  notes: { "en-US": [], "zh-TW": [] },
  mark: "F",
  obtain: { kind: "fetched", package: PACKAGE, version: VERSION, downloadSize: "1 MB", installTimeoutMs: 60_000 },
  start: { launchArgs: ["acp"], expectedAccepts: { image: true, context: false } },
  continueWith: "load",
  lock: { kind: "browser-only-by-build" },
  takesBrowserTools: true,
  signIn: { check: "usher-status", nextStep: { "en-US": NEXT_STEP, "zh-TW": NEXT_STEP } },
};

let undo: (() => void) | undefined;
afterEach(() => {
  undo?.();
  undo = undefined;
});

const DATA = "C:\\data\\hallpass";
const NODE = "C:\\node\\node.exe";

type StatusAnswer = ExecResult | "throws";

function ports(installed: boolean, status?: StatusAnswer) {
  const files: Record<string, string> = {};
  const calls: { file: string; args: readonly string[]; options?: ExecOptions }[] = [];
  const packageDir = () => win32.join(adapterDirectory(DATA, AGENT), "node_modules", "@example", "fetched-test");
  const machine: AgentPorts & { calls: typeof calls } = {
    calls,
    dataDir: DATA,
    env: { USERPROFILE: "C:\\Users\\someone" },
    nodePath: NODE,
    fs: {
      exists: async (path) => path in files,
      readText: async (path) => {
        if (!(path in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return files[path]!;
      },
      writeText: async (path, text) => {
        files[path] = text;
      },
    },
    exec: async (file, args, options) => {
      calls.push({ file, args, ...(options === undefined ? {} : { options }) });
      if (file === NODE && args[1] === "status") {
        if (status === undefined || status === "throws") throw new Error("spawn failed");
        return status;
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  if (installed) {
    files[win32.join(packageDir(), "package.json")] = JSON.stringify({ name: PACKAGE, version: VERSION, bin: { "fetched-test": "./dist/cli.js" } });
  }
  return { machine, binEntry: win32.join(packageDir(), "dist", "cli.js") };
}

const answer = (stdout: string, code = 0): ExecResult => ({ code, stdout, stderr: "" });

describe("an injected fetched entry with the browser tools (T1145, R-559)", () => {
  it("needs the download until its package is there, and then gets the browser tools", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const before = await checkAgentReadiness(AGENT, ports(false).machine);
    expect(before.availability).toMatchObject({ agent: AGENT, availability: "needs-install", browserTools: "needs-helper" });

    const after = await checkAgentReadiness(AGENT, ports(true, answer(JSON.stringify({ providers: [{ name: "anthropic", usable: true }] }))).machine);
    expect(after.availability).toMatchObject({ agent: AGENT, availability: "ready", version: VERSION, browserTools: "available" });
  });

  it("launches its package's bin entry with the entry's launch arguments", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const { machine, binEntry } = ports(true);
    const spec = await adapterLaunchSpec(AGENT, undefined, machine);
    expect(spec).toEqual({ command: NODE, args: [binEntry, "acp"], env: {} });
  });
});

describe("usher-status sign-in check (T1146, R-559)", () => {
  it("asks `<cli> status --json` once, bounded at the readiness bound (5 s); its background retry at 30 s", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const { machine, binEntry } = ports(true, answer(JSON.stringify({ providers: [{ name: "anthropic", usable: true }] })));
    await checkAgentReadiness(AGENT, machine);
    await checkAgentReadiness(AGENT, machine, { boundMs: SIGN_IN_CHECK_BOUND_MS });
    const asked = machine.calls.filter((call) => call.args[1] === "status");
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ file: NODE, args: [binEntry, "status", "--json"], options: { timeoutMs: READINESS_EXEC_BOUND_MS } });
    expect(asked[1]).toMatchObject({ options: { timeoutMs: 30_000 } });
    expect(SIGN_IN_CHECK_BOUND_MS).toBe(30_000);
  });

  it("a status command slower than 5 s says the sign-in check timed out; at the retry's 30 s it reads ready (a just-downloaded Usher took 10.4 s cold)", async () => {
    undo = injectTestAgentEntry(ENTRY);
    vi.useFakeTimers();
    try {
      const { machine } = ports(true, answer(JSON.stringify({ providers: [{ name: "anthropic", usable: true }] })));
      const instant = machine.exec;
      machine.exec = async (file, args, options) => {
        if (args[1] === "status") {
          // As run-command.ts does: the command ends at its bound, timed out.
          const bound = options?.timeoutMs ?? 0;
          await new Promise((done) => setTimeout(done, Math.min(bound, 12_000)));
          if (bound < 12_000) return { code: null, stdout: "", stderr: "", timedOut: true };
        }
        return instant(file, args, options);
      };
      const inline = checkAgentReadiness(AGENT, machine);
      // Past the command's 12 s, so the check ends whatever bound it used.
      await vi.advanceTimersByTimeAsync(13_000);
      const first = await inline;
      expect(first.signInTimedOut).toBe(true);
      const retried = checkAgentReadiness(AGENT, machine, { boundMs: SIGN_IN_CHECK_BOUND_MS });
      await vi.advanceTimersByTimeAsync(12_000);
      const second = await retried;
      expect(second.availability).toMatchObject({ agent: AGENT, availability: "ready", version: VERSION });
      expect(second.signInTimedOut).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is needs-sign-in with the entry's next step when no provider is usable", async () => {
    undo = injectTestAgentEntry(ENTRY);
    for (const stdout of [
      JSON.stringify({ providers: [] }),
      JSON.stringify({ providers: [{ name: "anthropic", usable: false }] }),
      JSON.stringify([]),
    ]) {
      const result = await checkAgentReadiness(AGENT, ports(true, answer(stdout)).machine);
      expect(result.availability.availability, stdout).toBe("needs-sign-in");
      expect(result.availability.detail, stdout).toContain(NEXT_STEP);
      expect(result.availability.detail, stdout).not.toContain("could not check");
    }
  });

  it("is needs-sign-in 'could not check' on a timeout, a failed or missing command, or an unreadable answer", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const answers: StatusAnswer[] = [
      { code: null, stdout: "", stderr: "", timedOut: true },
      answer(JSON.stringify({ providers: [{ name: "anthropic" }] }), 1),
      "throws",
      answer("Signed in as someone@example.com with key sk-ant-REALLYSECRET0123456789"),
      answer(JSON.stringify({ signedIn: true })),
    ];
    for (const status of answers) {
      const result = await checkAgentReadiness(AGENT, ports(true, status).machine);
      const label = JSON.stringify(status);
      expect(result.availability.availability, label).toBe("needs-sign-in");
      expect(result.availability.detail, label).toContain("could not check");
      expect(result.availability.detail, label).toContain(NEXT_STEP);
    }
  });

  it("shows nothing of the command's output", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const secret = "sk-ant-REALLYSECRET0123456789";
    for (const stdout of [
      `oops ${secret}`,
      JSON.stringify({ providers: [], account: "someone@example.com", key: secret }),
      JSON.stringify({ providers: [{ name: secret.slice(0, 6), usable: false, key: secret }] }),
    ]) {
      const result = await checkAgentReadiness(AGENT, ports(true, answer(stdout)).machine);
      const shown = JSON.stringify(result.availability);
      expect(shown).not.toContain("REALLYSECRET");
      expect(shown).not.toContain("someone@example.com");
    }
  });

  it("reads provider names only, in the shapes the command may answer", () => {
    expect(usableProviders(JSON.stringify({ providers: [{ name: "anthropic", usable: true }, { name: "openai", usable: false }] }))).toEqual(["anthropic"]);
    expect(usableProviders(JSON.stringify({ providers: ["anthropic", "has a space"] }))).toEqual(["anthropic"]);
    expect(usableProviders(JSON.stringify([{ provider: "openrouter", signedIn: true }]))).toEqual(["openrouter"]);
    expect(usableProviders(JSON.stringify({ providers: [{ name: "x".repeat(80) }] }))).toEqual([]);
    expect(usableProviders("not json")).toBeUndefined();
    expect(usableProviders(JSON.stringify({ ok: true }))).toBeUndefined();
  });

  it("an entry whose sign-in check is `none` is ready without running anything", async () => {
    undo = injectTestAgentEntry({ ...ENTRY, signIn: { ...ENTRY.signIn, check: "none" } });
    const { machine } = ports(true);
    const result = await checkAgentReadiness(AGENT, machine);
    expect(result.availability.availability).toBe("ready");
    expect(machine.calls.filter((call) => call.args[1] === "status")).toEqual([]);
  });
});

describe("a panel conversation with the injected entry (T1145)", () => {
  it("is handed the browser server, carries no Claude lock options, and continues with session/load", async () => {
    undo = injectTestAgentEntry(ENTRY);
    const { access } = fakeBrowserAccess();
    const h = await poolHarness({ browser: access });
    try {
      const id = await h.start(AGENT);
      await h.turn(id, "hello");
      const created = (await h.log()).find((entry) => entry.method === "session/new");
      expect(created?.params?.mcpServers).toEqual(["hallpass"]);
      expect(created?.params?.meta).toBeNull();
      // No ACP mode for an entry without a host mode hook: nothing is set.
      expect((await h.requests()).some((entry) => entry.method === "session/set_mode")).toBe(false);

      h.clock.advance(CONVERSATION_IDLE_MS);
      await waitFor(() => h.pool.state(id) === "stopped", "the idle stop");
      await waitFor(async () => (await h.index.get(id))?.lease === undefined, "the lease cleared");
      await h.turn(id, "again");
      const methods = (await h.requests()).map((entry) => entry.method);
      expect(methods).toContain("session/load");
      expect(methods).not.toContain("session/resume");
    } finally {
      await h.cleanup();
    }
  });
});

/**
 * 042 R-559 with 024 R-374 / #25: the overview is never held by Usher's sign-in check. The check runs
 * inline at the readiness bound (5 s); a status command slower than that (Usher 0.1.0 took 10.4 s cold; 0.3.0 about 1.4-2.7 s, but a busy machine can still miss 5 s)
 * leaves Usher `checking` - not Needs sign-in - while one background retry at SIGN_IN_CHECK_BOUND_MS
 * runs, and the retry's answer comes as an overview of its own. Usher is the shipped entry; its status
 * command answers only when the test says so, unless its bound is shorter than the command (12 s), when
 * it ends at once, timed out - so nothing sleeps for real.
 */
describe("042 the agents overview with a slow Usher status command", () => {
  const usher = panelAgentEntry("usher");
  if (usher.obtain.kind !== "fetched") throw new Error("Usher is a fetched entry");
  const pin = { name: usher.obtain.package, version: usher.obtain.version };
  type StatusCall = { timeoutMs: number | undefined; signal: AbortSignal | undefined; answer: (stdout: string) => void };
  type Check = NonNullable<Parameters<typeof createCommandHandler>[0]["checkAgent"]>;

  const usherFiles: AgentPorts["fs"] = {
    exists: async () => false,
    readText: async (path) => {
      if (path.endsWith("package.json")) return JSON.stringify({ ...pin, bin: { usher: "./dist/cli.js" } });
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    writeText: async () => undefined,
  };

  function usherMachine() {
    const calls: StatusCall[] = [];
    /** Set: the status command answers this at once (a Check again on a warm machine). */
    let quick: string | undefined;
    const machine: AgentPorts = {
      dataDir: DATA,
      env: { USERPROFILE: "C:\\Users\\someone" },
      nodePath: NODE,
      fs: usherFiles,
      exec: async (file, args, options) => {
        if (file !== NODE || args[1] !== "status") return { code: 1, stdout: "", stderr: "" };
        if (quick !== undefined) return answer(quick);
        if ((options?.timeoutMs ?? 0) < 12_000) return { code: null, stdout: "", stderr: "", timedOut: true };
        return new Promise<ExecResult>((done) => {
          calls.push({ timeoutMs: options?.timeoutMs, signal: options?.signal, answer: (stdout) => done(answer(stdout)) });
        });
      },
    };
    const check: Check = async (agent, attempt) => {
      if (agent === "usher") return checkAgentReadiness(agent, machine, attempt === undefined ? {} : { boundMs: attempt.boundMs, signal: attempt.signal });
      return agent === "claude-code"
        ? { availability: { agent, availability: "ready", version: "2.1.330" } }
        : { availability: { agent, availability: "missing" } };
    };
    return {
      calls,
      check,
      answerQuickly: (stdout: string) => {
        quick = stdout;
      },
    };
  }

  function handlerWith(check: Check) {
    const sent: Record<string, unknown>[] = [];
    const index = memoryConversationIndex();
    const folders = memoryFolderList();
    const pool = new ConversationPool({
      dataDir: DATA,
      browserRunId: "run-usher",
      index,
      folders,
      resolveLaunch: async () => ({ ok: false, error: { code: "agent-missing", detail: "no launches in this test" } }),
      onEvent: () => undefined,
    });
    const handler = createCommandHandler({
      sessionId: "broker-usher",
      send: (frame) => sent.push(frame as Record<string, unknown>) > 0,
      pool,
      index,
      folders,
      consent: { read: async () => "granted", write: async () => undefined },
      folderActions: {} as FolderActions,
      availability: async (agent) => ({ agent, availability: "ready" }),
      checkAgent: check,
      install: async () => ({ ok: true, directory: "x" }),
    });
    let counter = 0;
    const run = (command: unknown) => handler.handle({ type: "conversation-command", sessionId: "broker-usher", commandId: `u-${++counter}`, command });
    const overviews = () => sent.filter((frame) => frame.type === "conversation-overview");
    const entryOf = (agent: ConversationAgent) =>
      (overviews().at(-1)?.agents as ConversationAgentAvailability[] | undefined)?.find((entry) => entry.agent === agent);
    return { handler, run, overviews, entryOf, pool };
  }

  const SIGNED_IN = JSON.stringify({ providers: [{ name: "anthropic", usable: true }] });

  it("the first overview names Claude Code ready while Usher's status command still runs, and Usher is checking, not Needs sign-in", async () => {
    const { calls, check } = usherMachine();
    const { handler, overviews, entryOf, pool } = handlerWith(check);
    try {
      void handler.sendOverview();
      await waitFor(() => overviews().length > 0, "the first overview, before the status command answers");
      expect(entryOf("claude-code")).toMatchObject({ availability: "ready" });
      expect(entryOf("usher")).toMatchObject({ availability: "checking", version: pin.version });
      expect(entryOf("usher")?.detail).toBeUndefined();
      expect(conversationOverviewFrameSchema.safeParse(overviews().at(-1)).success).toBe(true);
      // The retry runs in the background, at the sign-in check's own bound.
      await waitFor(() => calls.length === 1, "the retry under way");
      expect(calls[0]?.timeoutMs).toBe(SIGN_IN_CHECK_BOUND_MS);
    } finally {
      handler.stopChecks();
      await pool.shutdown();
    }
  });

  it("FR-599: Usher reads ready once the retry says signed in, in an overview of its own - no Check again", async () => {
    const { calls, check } = usherMachine();
    const { handler, overviews, entryOf, pool } = handlerWith(check);
    try {
      void handler.sendOverview();
      await waitFor(() => calls.length === 1, "the retry under way");
      await waitFor(() => overviews().length > 0, "the first overview");
      const before = overviews().length;
      calls[0]?.answer(SIGNED_IN);
      await waitFor(() => entryOf("usher")?.availability === "ready", "the retry's overview");
      expect(overviews().length).toBeGreaterThan(before);
      expect(entryOf("usher")).toMatchObject({ availability: "ready", version: pin.version, browserTools: "available" });
      expect(conversationOverviewFrameSchema.safeParse(overviews().at(-1)).success).toBe(true);
      // Once: nothing started a second retry.
      await sleep(50);
      expect(calls).toHaveLength(1);
    } finally {
      handler.stopChecks();
      await pool.shutdown();
    }
  });

  it("a retry that times out as well reads Needs sign-in 'could not check' - after the retry's bound, not before", async () => {
    const { check } = usherMachine();
    const timesOut: AgentPorts = {
      dataDir: DATA,
      env: {},
      nodePath: NODE,
      fs: usherFiles,
      exec: async () => ({ code: null, stdout: "", stderr: "", timedOut: true }),
    };
    const { handler, overviews, entryOf, pool } = handlerWith(async (agent, attempt) =>
      agent === "usher" && attempt !== undefined ? checkAgentReadiness(agent, timesOut, { boundMs: attempt.boundMs, signal: attempt.signal }) : check(agent, attempt),
    );
    try {
      void handler.sendOverview();
      await waitFor(() => entryOf("usher")?.availability === "needs-sign-in", "the retry's overview");
      expect(entryOf("usher")?.detail).toContain("could not check");
      // The first overview said checking.
      const first = (overviews()[0]?.agents as ConversationAgentAvailability[]).find((entry) => entry.agent === "usher");
      expect(first?.availability).toBe("checking");
    } finally {
      handler.stopChecks();
      await pool.shutdown();
    }
  });

  it("a timed-out check that a newer check has superseded is held as checking, not as the definite Needs sign-in", async () => {
    const gates: Array<() => void> = [];
    const { calls, check } = usherMachine();
    const { handler, run, overviews, entryOf, pool } = handlerWith(async (agent, attempt) => {
      if (agent === "usher" && attempt === undefined) await new Promise<void>((go) => gates.push(go));
      return check(agent, attempt);
    });
    try {
      // The first overview's check and a settings page's connect-time check overlap.
      void handler.sendOverview();
      await waitFor(() => gates.length === 1, "the first check under way");
      void run({ type: "ui.conversation.check-agents", payload: {} });
      await waitFor(() => gates.length === 2, "the second check under way");
      gates[0]?.();
      await waitFor(() => overviews().length > 0, "the first overview");
      expect(entryOf("usher")?.availability).toBe("checking");
      expect(entryOf("usher")?.detail).toBeUndefined();
      // The older check starts no retry of its own: the newer check is the one that answers.
      await sleep(50);
      expect(calls).toHaveLength(0);
    } finally {
      for (const go of gates) go();
      handler.stopChecks();
      await pool.shutdown();
    }
  });

  it("an older check's retry that answers late does not overwrite a newer check's answer", async () => {
    const { calls, check, answerQuickly } = usherMachine();
    const { handler, run, entryOf, pool } = handlerWith(check);
    try {
      void handler.sendOverview();
      await waitFor(() => calls.length === 1, "the first retry under way");

      // Check again: the status command now answers at once, with no usable provider.
      answerQuickly(JSON.stringify({ providers: [] }));
      await run({ type: "ui.conversation.check-agents", payload: { agent: "usher" } });
      await waitFor(() => entryOf("usher")?.availability === "needs-sign-in", "the newer check's overview");
      expect(calls[0]?.signal?.aborted).toBe(true);

      calls[0]?.answer(SIGNED_IN);
      await sleep(100);
      await handler.sendOverview();
      expect(entryOf("usher")).toMatchObject({ availability: "needs-sign-in" });
      expect(entryOf("usher")?.detail).not.toContain("could not check");
    } finally {
      handler.stopChecks();
      await pool.shutdown();
    }
  });
});
