import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Every test here starts real fake-agent processes: seconds alone, far longer under the full parallel run.
vi.setConfig({ testTimeout: 60_000 });
import { conversationEventSchema, type ConversationAgent, type PanelAgentEntry } from "@hallpass/contracts";
import { injectTestAgentEntry } from "../src/broker/agents.js";
import { spawnAgentProcess } from "../src/broker/conversation.js";
import {
  isAlive,
  makeTempDir,
  poolHarness,
  removeDir,
  requests,
  turnEnded,
  waitFor,
  type FakeLogLine,
} from "./conversation-harness.js";

/**
 * 021 S2 - Hermes in the broker (R-352..R-354, R-356; FR-353..FR-357), and the paths a fetched agent
 * takes. The fake agent's `hermes` scenario answers the way the measured agent does (T653): Hermes
 * sets its own mode after `session/new` and asks with a title and kind. 042: DeepSeek is retired
 * (R-554) and never started; the `session/resume` continuation it used is driven through an injected
 * fetched entry run by the fake agent's `deepseek` scenario. Modes, restarts and permission cards are
 * gone (R-555, R-556): the broker answers permission requests itself.
 */

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
let extra: Harness | undefined;
let undo: (() => void) | undefined;

afterEach(async () => {
  await extra?.cleanup();
  await h?.cleanup();
  undo?.();
  h = undefined;
  extra = undefined;
  undo = undefined;
});

const methods = (log: FakeLogLine[]) => log.filter((line) => line.method !== undefined).map((line) => line.method);
const modeIds = (log: FakeLogLine[]) => requests(log, "session/set_mode").map((line) => line.params?.modeId);
const answers = (log: FakeLogLine[]) => log.filter((line) => line.event === "permission-answer");
const starts = (log: FakeLogLine[]) => log.filter((line) => line.event === "start");

/** A fetched entry continued with `session/resume`, run by the fake agent's `deepseek` scenario. */
const RESUMING = "resume-test" as ConversationAgent;
const RESUMING_ENTRY: PanelAgentEntry = {
  id: RESUMING,
  names: { "en-US": "Resume Test", "zh-TW": "Resume Test" },
  notes: { "en-US": [], "zh-TW": [] },
  mark: "R",
  obtain: { kind: "fetched", package: "@example/resume-test", version: "1.0.0", downloadSize: "1 MB", installTimeoutMs: 60_000 },
  start: { launchArgs: ["acp"], expectedAccepts: { image: true, context: false } },
  continueWith: "resume",
  lock: { kind: "browser-only-by-build" },
  takesBrowserTools: true,
  signIn: { check: "none", nextStep: { "en-US": "Sign in.", "zh-TW": "Sign in." } },
};
const DEEPSEEK_SCENARIO = { FAKE_ACP_SCENARIO: "deepseek" };

describe("T654 Hermes (042 R-555, R-558)", () => {
  it.runIf(process.platform === "win32")("starts with the one managed layer named in its environment, sets `default`; an edit is refused with `deny`, no card", async () => {
    h = await poolHarness();
    const id = await h.start("hermes");
    expect(h.pool.state(id)).toBe("idle");

    const managed = join(h.dataDir, "agents", "hermes", "managed", "browser-only");
    const log = await h.log();
    expect(starts(log)[0]?.launch).toEqual({ HERMES_MANAGED_DIR: managed });
    expect(await readFile(join(managed, "config.yaml"), "utf8")).toBe('platform_toolsets:\n  acp: ["no_mcp"]\n');
    expect(methods(log)).toEqual(["initialize", "session/new", "session/set_mode"]);
    expect(modeIds(log)).toEqual(["default"]);

    await h.turn(id, "tool:edit");
    expect(h.rec.of(id).some((entry) => entry.event.type === "permission")).toBe(false);
    expect(answers(await h.log())).toMatchObject([{ outcome: "selected", optionId: "deny", optionKind: "reject_once" }]);
  });
});

describe("T658 stop while starting (R-354, SC-159)", () => {
  it.runIf(process.platform === "win32")("kills the starting agent's process tree, ends the start `start-cancelled`, frees the cap slot; nothing is left within 5 s", async () => {
    // Read at each launch: the first start hangs at `session/new` with a child process; later ones do not.
    const env: Record<string, string> = { FAKE_ACP_HANG_AT: "new", FAKE_ACP_SPAWN_CHILD: "1" };
    h = await poolHarness({ cap: 1, env });
    let outcome: Awaited<ReturnType<Harness["pool"]["start"]>> | undefined;
    void h.pool.start("claude-code", { kind: "scratch" }).then((result) => (outcome = result));

    let id = "";
    await waitFor(() => {
      const starting = h!.rec.events.find((entry) => entry.event.type === "state" && entry.event.state === "starting");
      id = starting?.conversationId ?? "";
      return id !== "";
    }, "the starting state");
    await waitFor(async () => (await h!.log()).some((line) => line.event === "hang"), "the agent to hang at session/new");
    const pids = (await h.log()).filter((line) => line.event === "start" || line.event === "child").map((line) => line.pid as number);
    expect(pids).toHaveLength(2);
    expect(h.pool.state(id)).toBe("starting");

    const stoppedAt = Date.now();
    expect(await h.pool.stop(id)).toEqual({ ok: true });
    await waitFor(() => outcome !== undefined, "the start to end", 5_000);
    expect(outcome?.ok).toBe(false);
    if (outcome?.ok === false) expect(outcome.error.code).toBe("start-cancelled");
    await waitFor(() => pids.every((pid) => !isAlive(pid)), "the agent and its child to be gone", 5_000);
    expect(Date.now() - stoppedAt).toBeLessThan(5_000);

    const states = h.rec.of(id).flatMap((entry) => (entry.event.type === "state" ? [entry.event] : []));
    expect(states.at(-1)).toEqual({ type: "state", state: "stopped", code: "start-cancelled" });
    for (const entry of h.rec.of(id)) expect(conversationEventSchema.safeParse(entry.event).success).toBe(true);
    // Back to not started: no list entry, no live conversation.
    expect(h.pool.state(id)).toBeUndefined();
    expect(await h.pool.views()).toEqual([]);

    // The slot is free: with a cap of one, the next start goes.
    delete env.FAKE_ACP_HANG_AT;
    delete env.FAKE_ACP_SPAWN_CHILD;
    const next = await h.pool.start("claude-code", { kind: "scratch" });
    expect(next.ok).toBe(true);
  });
});

describe("T660 model unreachable (R-356, FR-355, SC-161)", () => {
  /** A value no redaction pattern knows: only the environment says it is a key. */
  const KEY = "plain7x9k2m";

  it.each([
    [RESUMING, "connect ECONNREFUSED 127.0.0.1:8443 (key {env:DEEPSEEK_API_KEY})", /Resume Test's own settings/u],
    // T692: the same place the panel names (%LOCALAPPDATA%\hermes, or HERMES_HOME if set).
    ["hermes", "HTTP 401 Unauthorized: the key {env:DEEPSEEK_API_KEY} was refused", /Hermes' own settings \(run `hermes model` in a terminal; they live in %LOCALAPPDATA%\\hermes, or HERMES_HOME if set\)/u],
    [RESUMING, "upstream answered 403 Forbidden", /Resume Test's own settings/u],
    [RESUMING, "DEEPSEEK_API_KEY is not set", /Resume Test's own settings/u],
  ] as const)("%s: %s -> agent-model-unreachable, where its setting lives, no value of any variable", async (agent, said, hint) => {
    undo = injectTestAgentEntry(RESUMING_ENTRY);
    const lines: string[] = [];
    h = await poolHarness({
      env: { FAKE_ACP_TURN_ERROR: said, DEEPSEEK_API_KEY: KEY },
      log: (code, detail) => lines.push(`${code} ${detail ?? ""}`),
    });
    const id = await h.start(agent);
    await h.turn(id, "fail:turn");

    const notices = h.rec.of(id).flatMap((entry) => (entry.event.type === "notice" ? [entry.event] : []));
    expect(notices.map((notice) => notice.code)).toEqual(["agent-model-unreachable"]);
    expect(notices[0]!.text).toMatch(hint);
    expect(notices[0]!.text).not.toMatch(/enter|paste/iu);
    const logged = lines.filter((line) => line.startsWith("conversation.model-unreachable"));
    expect(logged).toHaveLength(1);
    if (said.includes("{env:")) expect(logged[0]).toContain("DEEPSEEK_API_KEY");
    expect(JSON.stringify(h.rec.events)).not.toContain(KEY);
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("any other turn error stays `turn-failed`", async () => {
    h = await poolHarness({ env: { FAKE_ACP_TURN_ERROR: "the tool crashed" } });
    const id = await h.start("claude-code");
    await h.turn(id, "fail:turn");
    const codes = h.rec.of(id).flatMap((entry) => (entry.event.type === "notice" ? [entry.event.code] : []));
    expect(codes).toEqual(["turn-failed"]);
  });
});

describe("FR-356 what Hermes and a fetched agent say they accept reaches the + menu, and the broker holds to it", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64");

  // 023 D-023-3 (R-366): the page is no longer refused - it goes as a text file, like the file beside it.
  it.each(["hermes", RESUMING] as const)("%s: pictures yes, the page no, as said at initialize; the page goes as a file, a file goes", async (agent) => {
    undo = injectTestAgentEntry(RESUMING_ENTRY);
    h = await poolHarness(agent === RESUMING ? { env: DEEPSEEK_SCENARIO } : {});
    const id = await h.start(agent);
    const said = { image: true, context: false };
    expect((await h.pool.views()).find((view) => view.conversationId === id)?.accepts).toEqual(said);
    expect(h.pool.agentAccepts(agent)).toEqual(said);

    const page = "visible words";
    const tab = { url: "https://example.test/a", title: "A page", cut: true };
    expect(
      await h.pool.attach(id, { attachmentId: "t1", index: 0, final: true, kind: "tab", name: "A page", size: page.length, tab, data: b64(page) }),
    ).toEqual({ ok: true });
    expect(await h.pool.attach(id, { attachmentId: "f1", index: 0, final: true, kind: "file", name: "a.txt", size: 1, data: b64("x") })).toEqual({
      ok: true,
    });
    const from = h.rec.events.length;
    expect(await h.pool.send(id, "see", undefined, undefined, ["t1", "f1"])).toEqual({ ok: true });
    await waitFor(() => turnEnded(h!.rec.events.slice(from), id), "the end of the turn");
  });
});

describe("T665 reopening an old conversation (R-352, FR-357)", () => {
  const texts = (harness: Harness, id: string) =>
    harness.rec.of(id).flatMap((entry) => (entry.event.type === "text" ? [entry.event.text] : []));

  it("a fetched agent continued with resume uses session/resume, nothing replayed, and the conversation is marked `replay: none`", async () => {
    undo = injectTestAgentEntry(RESUMING_ENTRY);
    h = await poolHarness({ browserRunId: "run-a", env: DEEPSEEK_SCENARIO });
    const id = await h.start(RESUMING);
    await h.turn(id, "first");
    expect((await h.pool.views())[0]?.replay).toBeUndefined();
    await h.pool.shutdown();

    extra = await poolHarness({ dir: h.dir, index: h.index, browserRunId: "run-b", env: DEEPSEEK_SCENARIO });
    expect((await extra.pool.open(id)).ok).toBe(true);
    const log = await extra.log();
    const tail = methods(log).slice(methods(log).lastIndexOf("initialize"));
    expect(tail).toEqual(["initialize", "session/resume"]);
    expect(texts(extra, id)).toEqual([]);
    const view = (await extra.pool.views()).find((entry) => entry.conversationId === id);
    expect(view).toMatchObject({ state: "idle", replay: "none" });

    await extra.turn(id, "second");
    expect(texts(extra, id).join("")).toBe("secondecho:second");
  });

  it("resume: an agent that no longer has the session -> cannot-resume, as for a load", async () => {
    undo = injectTestAgentEntry(RESUMING_ENTRY);
    h = await poolHarness({ browserRunId: "run-a", store: false, env: DEEPSEEK_SCENARIO });
    const id = await h.start(RESUMING);
    await h.pool.shutdown();

    // No transcript store: the next agent process knows no session.
    extra = await poolHarness({ dir: h.dir, index: h.index, browserRunId: "run-b", store: false, env: DEEPSEEK_SCENARIO });
    const opened = await extra.pool.open(id);
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.error.code).toBe("cannot-resume");
    expect((await extra.index.get(id))?.resumable).toBe(false);
    expect(methods(await extra.log())).toContain("session/resume");
  });

  it("Hermes continues with session/load and replays the earlier turns; no `replay: none`", async () => {
    h = await poolHarness({ browserRunId: "run-a" });
    const id = await h.start("hermes");
    await h.turn(id, "first");
    await h.pool.shutdown();

    extra = await poolHarness({ dir: h.dir, index: h.index, browserRunId: "run-b" });
    expect((await extra.pool.open(id)).ok).toBe(true);
    const log = await extra.log();
    expect(methods(log).slice(methods(log).lastIndexOf("initialize"))).toEqual(["initialize", "session/load", "session/set_mode"]);
    // Text goes out at most once per 50 ms (R-318): the replayed reply follows the replayed message.
    await waitFor(() => texts(extra!, id).join("") === "firstecho:first", "the replayed turn");
    const view = (await extra.pool.views()).find((entry) => entry.conversationId === id);
    expect(view?.replay).toBeUndefined();
  });
});

describe("R-354 a new conversation is listed while its first start runs", () => {
  it("is in the list as `starting` from the start on; Stop by the listed id cancels it and leaves no entry", async () => {
    let changes = 0;
    h = await poolHarness({ env: { FAKE_ACP_HANG_AT: "new" }, onChange: () => (changes += 1) });
    let outcome: Awaited<ReturnType<Harness["pool"]["start"]>> | undefined;
    void h.pool.start("claude-code", { kind: "scratch" }).then((result) => (outcome = result));
    await waitFor(async () => (await h!.log()).some((line) => line.event === "hang"), "the agent to hang at session/new");

    // The panel knows the conversation only from the list (the overview), not from the start's result.
    expect(changes).toBeGreaterThan(0);
    const views = await h.pool.views();
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ agent: "claude-code", folder: { kind: "scratch" }, mode: "strict", state: "starting", resumable: false });
    const id = views[0]!.conversationId;
    const pid = starts(await h.log())[0]!.pid as number;

    expect(await h.pool.stop(id)).toEqual({ ok: true });
    await waitFor(() => outcome !== undefined, "the start to end", 5_000);
    if (outcome?.ok === false) expect(outcome.error.code).toBe("start-cancelled");
    expect(outcome?.ok).toBe(false);
    await waitFor(() => !isAlive(pid), "the agent to be gone", 5_000);
    expect(await h.pool.views()).toEqual([]);
    expect(await h.index.get(id)).toBeUndefined();
    expect(await h.index.list()).toEqual([]);
  });

  it("a first start that fails leaves nothing in the list", async () => {
    h = await poolHarness({ env: { FAKE_ACP_FAIL_AT: "new" } });
    const started = await h.pool.start("claude-code", { kind: "scratch" });
    expect(started.ok).toBe(false);
    expect(await h.pool.views()).toEqual([]);
    expect(await h.index.list()).toEqual([]);
  });

  it("a first start that succeeds is listed once, from the index", async () => {
    h = await poolHarness();
    const id = await h.start("claude-code");
    const views = await h.pool.views();
    expect(views.map((view) => [view.conversationId, view.state, view.resumable])).toEqual([[id, "idle", true]]);
  });
});

describe("installed agents behind a batch file (Hermes' hermes-acp.cmd)", () => {
  it.runIf(process.platform === "win32")("spawnAgentProcess keeps a verbatim cmd.exe command line as it is, a path with a space included", async () => {
    const dir = await makeTempDir("hallpass-verbatim-");
    try {
      const folder = join(dir, "with space");
      await mkdir(folder);
      const file = join(folder, "agent.cmd");
      await writeFile(file, "@echo off\r\necho arg=%1\r\n", "utf8");
      // As agents.ts builds it for a .cmd: cmd.exe /d /s /c "<file> <args>" with verbatim arguments.
      const child = spawnAgentProcess(
        { command: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `""${file}" acp"`], env: {}, windowsVerbatimArguments: true },
        dir,
      );
      child.stdin?.end();
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      const code = await new Promise<number | null>((done) => child.once("exit", done));
      expect(out.trim()).toBe("arg=acp");
      expect(code).toBe(0);
    } finally {
      await removeDir(dir);
    }
  });
});

describe("T668 review: Stop on a listed first start that waits for its slot (R-354)", () => {
  it("cap full, the victim slow to close: Stop by the listed id ends the start `start-cancelled`; no agent is spawned and nothing is indexed", async () => {
    let first = true;
    h = await poolHarness({
      cap: 1,
      // The victim ignores the end of its input, so its close waits out the 3 s stop bound.
      spawnAgent: (spec, cwd) => {
        const child = spawnAgentProcess(spec, cwd);
        const input = child.stdin;
        if (first && input !== null) {
          first = false;
          input.end = (() => input) as typeof input.end;
        }
        return child;
      },
    });
    const victim = await h.start("claude-code");
    expect(starts(await h.log())).toHaveLength(1);

    let outcome: Awaited<ReturnType<Harness["pool"]["start"]>> | undefined;
    void h.pool.start("claude-code", { kind: "scratch" }).then((result) => (outcome = result));
    let id = "";
    await waitFor(async () => {
      id = (await h!.pool.views()).find((view) => view.conversationId !== victim)?.conversationId ?? "";
      return id !== "";
    }, "the new start to be listed");
    // Admission is still waiting for the victim to close.
    expect(starts(await h.log())).toHaveLength(1);

    expect(await h.pool.stop(id)).toEqual({ ok: true });
    await waitFor(() => outcome !== undefined, "the start to end", 10_000);
    expect(outcome?.ok).toBe(false);
    if (outcome?.ok === false) expect(outcome.error.code).toBe("start-cancelled");
    expect(starts(await h.log())).toHaveLength(1);
    expect(h.pool.state(id)).toBeUndefined();
    expect(await h.index.get(id)).toBeUndefined();
    expect((await h.pool.views()).map((view) => view.conversationId)).not.toContain(id);
  });
});

describe("T668 review: an ordinary turn error shows no value of any variable (SC-161)", () => {
  it("`turn-failed` and the broker log name the variable, never its value", async () => {
    const VALUE = "plain7x9k2m";
    const lines: string[] = [];
    h = await poolHarness({
      env: { FAKE_ACP_TURN_ERROR: "the tool crashed reading {env:HALLPASS_TEST_SECRET}", HALLPASS_TEST_SECRET: VALUE },
      log: (code, detail) => lines.push(`${code} ${detail ?? ""}`),
    });
    const id = await h.start("claude-code");
    await h.turn(id, "fail:turn");
    const notices = h.rec.of(id).flatMap((entry) => (entry.event.type === "notice" ? [entry.event] : []));
    expect(notices.map((notice) => notice.code)).toEqual(["turn-failed"]);
    expect(notices[0]!.text).toContain("HALLPASS_TEST_SECRET");
    expect(JSON.stringify(h.rec.events)).not.toContain(VALUE);
    expect(lines.join("\n")).not.toContain(VALUE);
  });
});

describe("T692 re-review: a failed mode reset shows no value of any variable (SC-161)", () => {
  it("`mode-reset-failed` names the variable, never its value", async () => {
    const VALUE = "plain7x9k2m";
    const harness = await poolHarness({
      env: { FAKE_ACP_RESET_ERROR: "mode locked by key {env:HALLPASS_TEST_SECRET}", HALLPASS_TEST_SECRET: VALUE },
    });
    h = harness;
    const id = await harness.start("claude-code");
    await harness.turn(id, "drift:auto chunks:1");
    await vi.waitFor(() => {
      const codes = harness.rec.of(id).flatMap((entry) => (entry.event.type === "notice" ? [entry.event.code] : []));
      expect(codes).toContain("mode-reset-failed");
    });
    const notice = harness.rec.of(id).flatMap((entry) => (entry.event.type === "notice" && entry.event.code === "mode-reset-failed" ? [entry.event] : []))[0]!;
    expect(notice.text).toContain("HALLPASS_TEST_SECRET");
    expect(JSON.stringify(h.rec.events)).not.toContain(VALUE);
  });
});

describe("T692 review: a start that fails shows no value of any variable, and a 401 is the model (SC-161, R-356)", () => {
  const VALUE = "plain7x9k2m";
  /** The agent's own error carries the value; only the launch environment says it is one. */
  const failingWith = (step: "initialize" | "new", message: string) => ({
    env: { HALLPASS_TEST_SECRET: VALUE },
    spawnAgent: (spec: Parameters<typeof spawnAgentProcess>[0], cwd: string) =>
      spawnAgentProcess({ ...spec, env: { ...spec.env, FAKE_ACP_FAIL_AT: step, FAKE_ACP_FAIL_MESSAGE: message } }, cwd),
  });

  it("a 401 at session/new is agent-model-unreachable with where the agent's setting lives, the variable named, never its value", async () => {
    const lines: string[] = [];
    h = await poolHarness({ ...failingWith("new", `HTTP 401 Unauthorized: key ${VALUE} refused`), log: (code, detail) => lines.push(`${code} ${detail ?? ""}`) });
    const started = await h.pool.start("claude-code", { kind: "scratch" });

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe("agent-model-unreachable");
    expect(started.error.detail).toMatch(/Claude Code's own sign-in and model settings/u);
    expect(started.error.detail).toContain("%HALLPASS_TEST_SECRET%");
    expect(JSON.stringify(started)).not.toContain(VALUE);
    expect(JSON.stringify(h.rec.events)).not.toContain(VALUE);
    expect(lines.join("\n")).not.toContain(VALUE);
    expect(await h.pool.views()).toEqual([]);
  });

  it("any other start failure of another version keeps its version message, with the variable named instead of its value", async () => {
    h = await poolHarness({ ...failingWith("initialize", `the adapter crashed reading ${VALUE}`), foundVersion: "2.0.0" });
    const started = await h.pool.start("hermes", { kind: "scratch" });

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe("agent-version");
    expect(started.error.detail).toContain("Tested with Hermes 1.0.0, found 2.0.0.");
    expect(started.error.detail).toContain("%HALLPASS_TEST_SECRET%");
    expect(JSON.stringify(started)).not.toContain(VALUE);
  });

  it("the same failure of the tested version is no version problem: the start failure with the agent's words, still without the value", async () => {
    h = await poolHarness(failingWith("initialize", `the adapter crashed reading ${VALUE}`));
    const started = await h.pool.start("hermes", { kind: "scratch" });

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe("agent-exited");
    expect(started.error.detail).toMatch(/^Hermes 1\.0\.0 could not start\. The agent said \(initialize\): /u);
    expect(started.error.detail).not.toMatch(/Tested with/u);
    expect(started.error.detail).toContain("%HALLPASS_TEST_SECRET%");
    expect(JSON.stringify(started)).not.toContain(VALUE);
  });
});

describe("R-358: a start failure of the tested version is not called a version problem (owner's live run)", () => {
  it("Claude Code closing the connection at initialize is a start failure, not agent-version", async () => {
    h = await poolHarness({ env: { FAKE_ACP_EXIT_AT: "initialize" } });
    const started = await h.pool.start("claude-code", { kind: "scratch" });

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe("agent-exited");
    expect(started.error.detail).toMatch(/^Claude Code 1\.0\.0 could not start\. The agent said \(initialize\): \S/u);
    expect(await h.pool.views()).toEqual([]);
  });

  it("Hermes without a provider at session/new is agent-model-unreachable, with the agent's own words", async () => {
    const message = "Internal error: Hermes is not connected to any AI provider yet. Run `hermes model` to choose a provider and model.";
    // The message goes to the fake agent alone: in the harness environment it would be scrubbed as a value (SC-161).
    h = await poolHarness({
      spawnAgent: (spec, cwd) => spawnAgentProcess({ ...spec, env: { ...spec.env, FAKE_ACP_FAIL_AT: "new", FAKE_ACP_FAIL_MESSAGE: message } }, cwd),
    });
    const started = await h.pool.start("hermes", { kind: "scratch" });

    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.error.code).toBe("agent-model-unreachable");
    expect(started.error.detail).toMatch(/^Hermes could not reach its model\. Check Hermes' own settings \(run `hermes model` in a terminal/u);
    expect(started.error.detail).toContain("The agent said (session/new): Internal error: Hermes is not connected to any AI provider yet.");
  });
});
