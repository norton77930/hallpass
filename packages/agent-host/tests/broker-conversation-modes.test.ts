import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every test here starts real fake-agent processes: seconds alone, far longer under the full parallel run.
vi.setConfig({ testTimeout: 60_000 });
import { MODED, injectModedAgent, poolHarness, requests, waitFor, type FakeLogLine } from "./conversation-harness.js";

/**
 * 019/T535 - the agent's mode (R-316). 042 R-556: a side-panel conversation has one mode - its agent's
 * mode id is set *and confirmed* after every `session/new` and `session/load` (the idle resume
 * included) before the owner's first message goes out; and any mode change the owner did not cause
 * cancels what is pending, puts that mode back and says so. The agent is the fake ACP agent as a
 * real stdio process.
 */

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
let extra: Harness | undefined;
// 044: no shipped entry has ACP modes any more; an injected one drives the mode path.
let undo: (() => void) | undefined;

beforeEach(() => {
  undo = injectModedAgent();
});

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
const modeEvents = (harness: Harness, id: string) =>
  harness.rec.of(id).flatMap((entry) => (entry.event.type === "mode" ? [entry.event] : []));

describe("T535 the agent's mode before the first prompt", () => {
  it("new: set_mode default is sent and confirmed before session/prompt", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);

    // Confirmed at start: the conversation is idle, and says so.
    expect(h.pool.state(id)).toBe("idle");
    expect(modeEvents(h, id)).toEqual([{ type: "mode", mode: "strict" }]);

    await h.turn(id, "hello");
    const log = await h.log();
    expect(methods(log)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
    expect(modeIds(log)).toEqual(["default"]);
  });

  it("load: a conversation opened from the list is set to its mode again before its first prompt", async () => {
    h = await poolHarness({ browserRunId: "run-a" });
    const id = await h.start(MODED);
    await h.turn(id, "first");
    await h.pool.shutdown();

    // Another broker (the next browser run) opens it from the shared index.
    extra = await poolHarness({ dir: h.dir, index: h.index, browserRunId: "run-b" });
    const opened = await extra.pool.open(id);
    expect(opened.ok).toBe(true);
    await extra.turn(id, "second");

    const log = await extra.log();
    const tail = methods(log).slice(methods(log).lastIndexOf("initialize"));
    expect(tail).toEqual(["initialize", "session/load", "session/set_mode", "session/prompt"]);
    expect(modeIds(log).at(-1)).toBe("default");
    expect(modeEvents(extra, id)[0]).toEqual({ type: "mode", mode: "strict" });
  });

  it("idle resume: after the 10-minute stop the next message loads, sets the mode, then prompts", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);
    await h.turn(id, "first");

    h.clock.advance(10 * 60_000);
    await waitFor(() => h!.pool.state(id) === "stopped", "the idle stop");

    await h.turn(id, "second");
    const log = await h.log();
    const tail = methods(log).slice(methods(log).lastIndexOf("initialize"));
    expect(tail).toEqual(["initialize", "session/load", "session/set_mode", "session/prompt"]);
    expect(modeIds(log)).toEqual(["default", "default"]);
    expect(modeEvents(h, id).at(-1)).toEqual({ type: "mode", mode: "strict" });
  });

  it("an agent whose modes lack its mode id is refused before any prompt", async () => {
    // A Codex-shaped mode set under the Claude agent: there is no `default` to set.
    h = await poolHarness({ env: { FAKE_ACP_SCENARIO: "codex" } });
    const started = await h.pool.start(MODED, { kind: "scratch" });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.code).toBe("agent-version");
    expect(methods(await h.log())).not.toContain("session/prompt");
  });
});

describe("T535 mode drift", () => {
  it("an agent switching itself to another mode (default -> auto) is cancelled, reset and told", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);
    await h.turn(id, "drift:auto chunks:1");

    const log = await h.log();
    expect(modeIds(log)).toEqual(["default", "default"]);
    expect(methods(log)).toContain("session/cancel");
    const last = modeEvents(h, id).at(-1)!;
    expect(last.mode).toBe("strict");
    expect(last.note).toMatch(/auto/u);
  });

  it("an agent switching itself to bypassPermissions gets its mode back", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);
    await h.turn(id, "drift:bypassPermissions");

    expect(modeIds(await h.log())).toEqual(["default", "default"]);
    expect(modeEvents(h, id).at(-1)?.note).toMatch(/bypassPermissions/u);
  });

  it("the action pending behind a drift is never allowed", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);
    await h.turn(id, "drift:auto tool:edit");

    const log = await h.log();
    // 042 R-555: an edit is no browser tool - refused, or cancelled with the turn; never allowed.
    for (const answer of log.filter((line) => line.event === "permission-answer")) {
      expect(answer.outcome === "cancelled" || String(answer.optionKind).startsWith("reject")).toBe(true);
    }
    // The edit never ran, and no card was raised.
    const text = h.rec.of(id).flatMap((entry) => (entry.event.type === "text" ? [entry.event.text] : [])).join("");
    expect(text).not.toMatch(/done:/u);
    expect(h.rec.of(id).some((entry) => (entry.event.type as string) === "permission")).toBe(false);
    expect(h.rec.of(id).some((entry) => entry.event.type === "tool" && entry.event.status === "done")).toBe(false);
    expect(h.pool.state(id)).toBe("idle");
  });

  it("a mode update to the agent's own mode is no drift", async () => {
    h = await poolHarness();
    const id = await h.start(MODED);
    await h.turn(id, "drift:default chunks:1");
    const log = await h.log();
    expect(modeIds(log)).toEqual(["default"]);
    expect(methods(log)).not.toContain("session/cancel");
    expect(modeEvents(h, id)).toEqual([{ type: "mode", mode: "strict" }]);
  });
});
