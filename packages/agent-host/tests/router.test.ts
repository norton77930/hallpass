import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentNativeRequest, PromptRaisedFrame, PromptWaitingFrame } from "@hallpass/contracts";
import {
  AGENT_CALL_TIMEOUT_SLACK_MS as SLACK_MS,
  AGENT_MAX_CALL_TIMEOUT_MS as MAX_CALL_TIMEOUT_MS,
} from "@hallpass/contracts";
import {
  CallRouter,
  CALL_TIMEOUT_MS,
  KEEP_ALIVE_CAP_MS,
  KEEP_ALIVE_SLACK_MS,
  MAX_WAITING_PER_TAB,
  QUEUE_WAIT_MS,
} from "../src/router.js";

function request(callId: string, overrides: Partial<AgentNativeRequest> = {}): AgentNativeRequest {
  return { callId, sessionId: "session-1", tool: "tabs_context", args: {}, ...overrides };
}

describe("call router", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the call and answers the promise that carries its callId", async () => {
    const sent: unknown[] = [];
    const router = new CallRouter({ send: (frame) => sent.push(frame) });

    const first = router.call(request("call-1", { tabId: 7 }));
    const second = router.call(request("call-2", { tabId: 9 }));

    expect(sent).toEqual([
      // 004: the session travels with every call, so the relay can route several servers' calls.
      { callId: "call-1", sessionId: "session-1", tool: "tabs_context", tabId: 7, args: {} },
      { callId: "call-2", sessionId: "session-1", tool: "tabs_context", tabId: 9, args: {} },
    ]);

    // Out of order on purpose: correlation is by callId, never by arrival order.
    router.settle({ callId: "call-2", outcome: "ok", result: [] });
    router.settle({ callId: "call-1", outcome: "failed", reason: "page-gone" });

    await expect(first).resolves.toEqual({ callId: "call-1", outcome: "failed", reason: "page-gone" });
    await expect(second).resolves.toEqual({ callId: "call-2", outcome: "ok", result: [] });
  });

  /**
   * 042 R-561 (FR-606) - a call on a tab that already has one in flight waits its turn.
   *
   * Until 042 the second call was refused `busy`, and an agent that sends one turn's calls in
   * parallel (Pi, Claude Code in a terminal) saw a failure for a call that only had to wait. One call
   * per tab still reaches the worker at a time (FR-043); the rest wait here, in the order they came.
   */
  describe("per-tab queue (042 R-561)", () => {
    function sentIds(sent: Array<{ callId?: string; type?: string }>): string[] {
      return sent.map((frame) => (frame.type === undefined ? frame.callId! : `${frame.type}:${frame.callId}`));
    }

    it("sends a second call on a busy tab when the first settles, and both complete in arrival order", async () => {
      const sent: AgentNativeRequest[] = [];
      const router = new CallRouter({ send: (frame) => sent.push(frame) });
      const completed: string[] = [];

      const first = router.call(request("call-1", { tabId: 7 })).then((answer) => {
        completed.push(answer.callId);
        return answer;
      });
      const second = router.call(request("call-2", { tabId: 7 })).then((answer) => {
        completed.push(answer.callId);
        return answer;
      });
      // The waiting call has not reached the worker: one call per tab is still decided here.
      expect(sentIds(sent)).toEqual(["call-1"]);

      router.settle({ callId: "call-1", outcome: "ok", result: [] });
      expect(sentIds(sent)).toEqual(["call-1", "call-2"]);
      router.settle({ callId: "call-2", outcome: "ok", result: [] });

      await expect(first).resolves.toEqual({ callId: "call-1", outcome: "ok", result: [] });
      await expect(second).resolves.toEqual({ callId: "call-2", outcome: "ok", result: [] });
      expect(completed).toEqual(["call-1", "call-2"]);
    });

    it("refuses a fifth waiting call as busy, and leaves other tabs alone", async () => {
      const sent: AgentNativeRequest[] = [];
      const router = new CallRouter({ send: (frame) => sent.push(frame) });

      void router.call(request("call-1", { tabId: 7 }));
      for (const callId of ["call-2", "call-3", "call-4", "call-5"]) void router.call(request(callId, { tabId: 7 }));
      const fifth = await router.call(request("call-6", { tabId: 7 }));

      expect(fifth).toEqual({ callId: "call-6", outcome: "busy", reason: "tab-in-flight" });
      expect(MAX_WAITING_PER_TAB).toBe(4);
      // Another tab, and a call naming none, do not contend with tab 7's queue.
      void router.call(request("call-7", { tabId: 8 }));
      void router.call(request("call-8"));
      expect(sentIds(sent)).toEqual(["call-1", "call-7", "call-8"]);
    });

    it("answers a call that waited over 60 s busy/queue-timeout and never sends it afterwards", async () => {
      const sent: AgentNativeRequest[] = [];
      // A first call that is legitimately long (a question on screen), so the wait bound is what ends.
      const router = new CallRouter({ send: (frame) => sent.push(frame), timeoutMs: 300_000 });

      void router.call(request("call-1", { tabId: 7 }));
      const stuck = router.call(request("call-2", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(30_000);
      const later = router.call(request("call-3", { tabId: 7 }));

      await vi.advanceTimersByTimeAsync(QUEUE_WAIT_MS - 30_000 - 1);
      expect(router.waiting).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(stuck).resolves.toEqual({ callId: "call-2", outcome: "busy", reason: "queue-timeout" });
      expect(QUEUE_WAIT_MS).toBe(60_000);

      // The first call ends: the timed-out waiter is gone, and the next one in line is the one sent.
      router.settle({ callId: "call-1", outcome: "ok" });
      expect(sentIds(sent)).toEqual(["call-1", "call-3"]);
      router.settle({ callId: "call-3", outcome: "ok" });
      await expect(later).resolves.toEqual({ callId: "call-3", outcome: "ok" });
      expect(router.settle({ callId: "call-2", outcome: "ok" })).toBe(false);
      expect(sentIds(sent)).toEqual(["call-1", "call-3"]);
    });

    it("drops waiting calls with the stopped answer when the session stops, sending none of them", async () => {
      const sent: AgentNativeRequest[] = [];
      const router = new CallRouter({ send: (frame) => sent.push(frame) });

      const first = router.call(request("call-1", { tabId: 7 }));
      const waiting = [router.call(request("call-2", { tabId: 7 })), router.call(request("call-3", { tabId: 7 }))];
      router.failAll("stopped", "owner-stopped");

      await expect(first).resolves.toEqual({ callId: "call-1", outcome: "stopped", reason: "owner-stopped" });
      await expect(Promise.all(waiting)).resolves.toEqual([
        { callId: "call-2", outcome: "stopped", reason: "owner-stopped" },
        { callId: "call-3", outcome: "stopped", reason: "owner-stopped" },
      ]);
      expect(sentIds(sent)).toEqual(["call-1"]);
      expect(router.inFlight).toBe(0);
      expect(router.waiting).toBe(0);
      // No wait bound is left to fire into a session that is over.
      expect(vi.getTimerCount()).toBe(0);
    });

    it("tells a waiting call it never left this process when the link drops under the one in flight", async () => {
      const router = new CallRouter({ send: () => undefined });

      const first = router.call(request("call-1", { tabId: 7 }));
      const waiting = router.call(request("call-2", { tabId: 7 }));
      router.failAll("failed", "call-unconfirmed", { outcome: "failed", reason: "bridge-lost" });

      await expect(first).resolves.toEqual({ callId: "call-1", outcome: "failed", reason: "call-unconfirmed" });
      await expect(waiting).resolves.toEqual({ callId: "call-2", outcome: "failed", reason: "bridge-lost" });
    });

    it("starts a queued call's own bound when it is sent, not when it arrived", async () => {
      const router = new CallRouter({ send: () => undefined });

      void router.call(request("call-1", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(20_000);
      const queued = router.call(request("call-2", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(5_000);
      router.settle({ callId: "call-1", outcome: "ok" });

      // Its arrival plus the bound (50 s) has passed; its sending plus the bound (55 s) has not.
      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(queued).resolves.toEqual({ callId: "call-2", outcome: "timed-out", reason: "no-answer" });
    });

    it("sends the next call exactly once after the one in flight times out, after its stop", async () => {
      const frames: Array<{ callId?: string; type?: string }> = [];
      const router = new CallRouter({
        send: (frame) => frames.push(frame),
        onTimeout: (callId) => frames.push({ type: "stop", callId }),
      });

      const first = router.call(request("call-1", { tabId: 7 }));
      void router.call(request("call-2", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);

      await expect(first).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
      // The worker is told to drop the old call before the next one on that tab reaches it.
      expect(sentIds(frames)).toEqual(["call-1", "stop:call-1", "call-2"]);
      // A late answer for the timed-out call sends nothing more.
      expect(router.settle({ callId: "call-1", outcome: "ok" })).toBe(false);
      expect(sentIds(frames)).toEqual(["call-1", "stop:call-1", "call-2"]);
    });

    it("refuses a call id that is already waiting", async () => {
      const router = new CallRouter({ send: () => undefined });

      void router.call(request("call-1", { tabId: 7 }));
      void router.call(request("call-2", { tabId: 7 }));

      await expect(router.call(request("call-2", { tabId: 8 }))).resolves.toEqual({
        callId: "call-2",
        outcome: "failed",
        reason: "duplicate-call-id",
      });
    });
  });

  it("lets calls that name no tab run alongside each other", () => {
    const sent: unknown[] = [];
    const router = new CallRouter({ send: (frame) => sent.push(frame) });

    void router.call(request("call-1"));
    void router.call(request("call-2"));

    expect(sent).toHaveLength(2);
  });

  it("times a call out rather than leaving the agent waiting", async () => {
    const router = new CallRouter({ send: () => undefined });

    const pending = router.call(request("call-1", { tabId: 7 }));
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    expect(CALL_TIMEOUT_MS).toBe(30_000);
    // The timed-out call released its tab; a late answer names a call nobody is waiting for.
    expect(router.settle({ callId: "call-1", outcome: "ok" })).toBe(false);
    void router.call(request("call-2", { tabId: 7 }));
  });

  /**
   * 003/T051 — a wait and a batch legitimately outlive the flat backstop, so the backstop is read
   * from the call's own arguments (`agentCallBoundMs`). Without this, the transport would give up on
   * a call that is doing exactly what the agent asked for.
   */
  it("gives a wait the bound its own arguments asked for, and not the flat one", async () => {
    const router = new CallRouter({ send: () => undefined });

    const pending = router.call(request("call-1", { tool: "wait", tabId: 7, args: { tabId: 7, forMs: 12_000 } }));
    await vi.advanceTimersByTimeAsync(12_000 + SLACK_MS - 1);
    // The bound the arguments named, plus the round trip - shorter than the flat backstop, which
    // would have left the agent waiting eighteen seconds past the wait it asked for.
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
  });

  it("lets a batch outlive the flat backstop, but never the cap", async () => {
    const router = new CallRouter({ send: () => undefined });

    const steps = Array.from({ length: 20 }, () => ({ tool: "wait", args: { forMs: 15_000 } }));
    const pending = router.call(
      request("call-1", { tool: "browser_batch", tabId: 7, args: { tabId: 7, steps } }),
    );
    // A batch of twenty full waits asks for far more than this; it is still running.
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
    router.settle({ callId: "call-2", outcome: "ok" });
    expect(router.inFlight).toBe(1);

    await vi.advanceTimersByTimeAsync(MAX_CALL_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
  });

  /**
   * 011/T285 — the backstop yields to a question the person has not seen yet (FR-148, FR-150).
   *
   * A pairing or consent card raised into a closed side panel waits two minutes, and the person has
   * to walk to their browser inside it. The backstop above is 30 s: without the worker's ticks it
   * would answer the agent `timed-out` while the card was still on screen, and the owner's answer a
   * minute later would land on a call nobody was waiting for. The tick carries the arithmetic
   * (`boundMs - waitedMs`) so nothing here has to remember what the worker decided.
   */
  describe("keep-alive from the worker's prompt-waiting ticks", () => {
    function tick(overrides: Record<string, unknown> = {}): PromptWaitingFrame {
      return {
        type: "prompt-waiting",
        sessionId: "session-1",
        callId: "call-1",
        kind: "ask",
        panelConnected: false,
        waitedMs: 5_000,
        boundMs: 60_000,
        ...overrides,
      } as PromptWaitingFrame;
    }

    it("holds a call past the flat backstop and ends it when the prompt's own bound does", async () => {
      const router = new CallRouter({ send: () => undefined });

      const pending = router.call(request("call-1", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(5_000);
      router.noteWaiting(tick());

      // The moment the old backstop would have fired. The card is still on screen.
      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS - 5_000);
      expect(router.inFlight).toBe(1);

      // What the tick asked for: the rest of the prompt's bound (55 s of it), plus a round trip so
      // the worker's own `timed-out` arrives first - which is the answer the agent should get.
      const rearmed = 5_000 + (60_000 - 5_000) + KEEP_ALIVE_SLACK_MS;
      await vi.advanceTimersByTimeAsync(rearmed - CALL_TIMEOUT_MS - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    it("never holds a call longer than the cap, whatever the ticks say", async () => {
      const router = new CallRouter({ send: () => undefined });

      const pending = router.call(request("call-1", { tabId: 7 }));
      await vi.advanceTimersByTimeAsync(5_000);
      // A worker that asked for ten minutes - a bug, or a frame from somewhere else. The host's
      // own promise is that a call always ends; the ticks may postpone it, never remove it.
      router.noteWaiting(tick({ boundMs: 600_000 }));

      // Measured from the call's admission, not from the tick: five seconds of the cap are already
      // spent by the time the first tick arrives.
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_CAP_MS - 5_000 - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
      expect(KEEP_ALIVE_CAP_MS).toBe(130_000);
    });

    it("changes nothing for a call it does not hold, or a tick that names none", async () => {
      const router = new CallRouter({ send: () => undefined });

      const pending = router.call(request("call-1", { tabId: 7 }));
      // A tick for another session's call, and the pairing tick that names no call at all: neither
      // may extend a call this router is holding, or one session could hold another's open.
      router.noteWaiting(tick({ callId: "call-other" }));
      const { callId: _callId, ...pairing } = tick({ kind: "pairing" });
      router.noteWaiting(pairing as PromptWaitingFrame);

      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    it("never shortens a bound the call's own arguments asked for", async () => {
      const router = new CallRouter({ send: () => undefined });

      const steps = Array.from({ length: 20 }, () => ({ tool: "wait", args: { forMs: 15_000 } }));
      const pending = router.call(request("call-1", { tool: "browser_batch", tabId: 7, args: { tabId: 7, steps } }));
      // A batch legitimately outlives both the flat backstop and the cap. A tick raised mid-batch -
      // one of its steps asked the owner something - must not pull its ending forward.
      router.noteWaiting(tick());

      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_CAP_MS);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(MAX_CALL_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    /**
     * 011 review H1 — the tick a batch step raises names the batch, and the batch is what is held.
     *
     * A step runs under a call id derived from the batch's, so the worker's question is *about* the
     * step and the call this router is holding is the batch. The tick therefore names the batch,
     * and the ordinary arithmetic applies to it: a short batch whose step asked the owner something
     * is held for the question's own two minutes instead of ending while the card is on screen.
     */
    it("holds a short batch for the bound a step's question named", async () => {
      const router = new CallRouter({ send: () => undefined });

      // One click: the flat backstop plus the round-trip slack, and no longer - 35 s.
      const steps = [{ tool: "click", args: { target: { ref: "t_one" } } }];
      const pending = router.call(request("call-1", { tool: "browser_batch", tabId: 7, args: { tabId: 7, steps } }));
      await vi.advanceTimersByTimeAsync(5_000);
      router.noteWaiting(tick({ boundMs: 120_000 }));

      // The bound the arguments stated has passed and the card is still up.
      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS + SLACK_MS - 5_000);
      expect(router.inFlight).toBe(1);

      // What the tick asked for, measured from the call's admission and stopped at the cap: the
      // rest of the two minutes plus a round trip is 130 s, which is exactly the cap.
      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_CAP_MS - CALL_TIMEOUT_MS - SLACK_MS - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    /**
     * 031 R-453 - `prompt-raised` is the first word that a question is holding the call, so it
     * counts as a tick that has waited nothing: the backstop steps out to the question's bound plus
     * the slack, inside the same cap, for a call this router holds and no other.
     */
    it("treats a prompt-raised frame as a tick at the start of the question's bound", async () => {
      const router = new CallRouter({ send: () => undefined });
      const raised = (callId: string): PromptRaisedFrame => ({
        type: "prompt-raised",
        sessionId: "session-1",
        callId,
        promptId: "prompt-1",
        kind: "effect",
        site: "https://example.test",
        action: "click the Submit button",
        choices: ["once", "session", "deny"],
        boundMs: 60_000,
      });

      const pending = router.call(request("call-1", { tabId: 7 }));
      const other = router.call(request("call-2", { tabId: 8 }));
      await vi.advanceTimersByTimeAsync(5_000);
      router.noteRaised(raised("call-1"));
      router.noteRaised(raised("call-other"));

      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS - 5_000);
      // The call nobody raised a question for ends at the flat backstop; the raised one does not.
      await expect(other).resolves.toEqual({ callId: "call-2", outcome: "timed-out", reason: "no-answer" });
      expect(router.inFlight).toBe(1);

      const rearmed = 5_000 + 60_000 + KEEP_ALIVE_SLACK_MS;
      await vi.advanceTimersByTimeAsync(rearmed - CALL_TIMEOUT_MS - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    /**
     * 031 T929 I2 - a batch's later step raises its own question, and that question gets its whole
     * bound from its own raise. Anchoring the cap at admission cut it short: the agent got the
     * transport's bare `timed-out` instead of the worker's, which carries the consent hint.
     */
    it("holds a later step's question for its full bound from its own raise", async () => {
      const router = new CallRouter({ send: () => undefined });
      const raised: PromptRaisedFrame = {
        type: "prompt-raised",
        sessionId: "session-1",
        callId: "call-1",
        promptId: "prompt-1",
        kind: "effect",
        site: "https://example.test",
        action: "click the Submit button",
        choices: ["once", "session", "deny"],
        boundMs: 120_000,
      };

      const steps = [{ tool: "click", args: { target: { ref: "t_one" } } }];
      const pending = router.call(request("call-1", { tool: "browser_batch", tabId: 7, args: { tabId: 7, steps } }));
      await vi.advanceTimersByTimeAsync(5_000);
      router.noteRaised(raised);
      // Step 1's question was answered; step 2 asks its own at 40 s.
      await vi.advanceTimersByTimeAsync(35_000);
      router.noteRaised({ ...raised, promptId: "prompt-2" });

      await vi.advanceTimersByTimeAsync(90_000);
      expect(router.inFlight, "cut before the second question's own bound").toBe(1);
      await vi.advanceTimersByTimeAsync(120_000 + KEEP_ALIVE_SLACK_MS - 90_000 - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    /**
     * 032 T960 (R-486, FR-488, #61) - a question shown only in Chrome sends no `prompt-raised`, so
     * until 032 its cap counted from the call's admission and a question raised late in a long call
     * was cut before its two minutes. Each tick now says when its own question was shown
     * (`now - waitedMs`), and the worker's first tick (`waitedMs: 0`) comes the moment it is armed.
     */
    it("holds a card-only question raised late in a call for its full bound from when it was shown", async () => {
      const router = new CallRouter({ send: () => undefined });
      const pending = router.call(request("call-1", { tabId: 7 }));

      // The first question, shown at 5 s and answered on its card at 100 s; its ticks kept the call.
      await vi.advanceTimersByTimeAsync(5_000);
      router.noteWaiting(tick({ waitedMs: 0, boundMs: 120_000 }));
      for (let waited = 5_000; waited < 95_000; waited += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000);
        router.noteWaiting(tick({ waitedMs: waited, boundMs: 120_000 }));
      }
      await vi.advanceTimersByTimeAsync(5_000);
      // The second question (a second site change, a plan card) is armed at 100 s.
      router.noteWaiting(tick({ waitedMs: 0, boundMs: 120_000 }));
      for (let waited = 5_000; waited < 120_000; waited += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000);
        router.noteWaiting(tick({ waitedMs: waited, boundMs: 120_000 }));
      }

      // 215 s now. The question is withdrawn at 220 s; the slack lets its own answer arrive first.
      await vi.advanceTimersByTimeAsync(225_000 - 215_000);
      expect(router.inFlight, "cut before the second question's 120 s").toBe(1);
      await vi.advanceTimersByTimeAsync(230_000 - 225_000 - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    it("never holds a stuck question past its own raise plus the cap, however its ticks grow", async () => {
      const router = new CallRouter({ send: () => undefined });
      const pending = router.call(request("call-1", { tabId: 7 }));

      await vi.advanceTimersByTimeAsync(20_000);
      // A question shown at 20 s whose worker claims ten minutes and keeps ticking: every tick's
      // `now - waitedMs` is still 20 s, so its fixed point never moves.
      router.noteWaiting(tick({ waitedMs: 0, boundMs: 600_000 }));
      for (let waited = 5_000; waited < KEEP_ALIVE_CAP_MS; waited += 5_000) {
        await vi.advanceTimersByTimeAsync(5_000);
        router.noteWaiting(tick({ waitedMs: waited, boundMs: 600_000 }));
      }

      // 145 s now; the question's own raise plus the cap is 150 s.
      await vi.advanceTimersByTimeAsync(5_000 - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });

    it("moves the fixed point only later: a tick claiming a wait from before admission adds nothing", async () => {
      const router = new CallRouter({ send: () => undefined });
      const pending = router.call(request("call-1", { tabId: 7 }));

      await vi.advanceTimersByTimeAsync(5_000);
      // Shown "100 s ago", before this call existed: the cap stays measured from admission.
      router.noteWaiting(tick({ waitedMs: 100_000, boundMs: 600_000 }));

      await vi.advanceTimersByTimeAsync(KEEP_ALIVE_CAP_MS - 5_000 - 1);
      expect(router.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ callId: "call-1", outcome: "timed-out", reason: "no-answer" });
    });
  });

  it("fails every call in flight when the link goes away", async () => {
    const router = new CallRouter({ send: () => undefined });

    const first = router.call(request("call-1", { tabId: 7 }));
    const second = router.call(request("call-2", { tabId: 8 }));
    router.failAll("failed", "bridge-closed");

    await expect(first).resolves.toEqual({ callId: "call-1", outcome: "failed", reason: "bridge-closed" });
    await expect(second).resolves.toEqual({ callId: "call-2", outcome: "failed", reason: "bridge-closed" });
    // Nothing is left holding a timer that would fire into a dead link.
    expect(router.inFlight).toBe(0);
  });
});
