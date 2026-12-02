import { describe, expect, it } from "vitest";
import type { ConversationState } from "@hallpass/contracts";
import {
  ACTING_LINGER_MS,
  createActivityWatch,
  type ActivityWatch,
} from "../src/service-worker/agent-activity-watch.js";
import { createAgentStopSignals } from "../src/service-worker/agent-tools/stop.js";

/**
 * 045/T1272 - what the page indicator says a session is doing (R-599, R-600, FR-646 - FR-648).
 *
 * A session is `held` while the 034 hold has it; otherwise `acting` while one of its browser calls is
 * in flight, for 5 s after its last call ended, or - a side-panel conversation's session - while its
 * conversation is starting, running or waiting for the owner; otherwise `idle`. The watcher tells the
 * indicator only when that answer changes, so a busy agent does not flood the pages it holds.
 */

function fakeClock() {
  let at = 0;
  let nextId = 1;
  const timers = new Map<number, { due: number; run: () => void }>();
  return {
    now: () => at,
    setTimer: (run: () => void, delayMs: number) => {
      const id = nextId++;
      timers.set(id, { due: at + delayMs, run });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    advance(ms: number) {
      const until = at + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.due <= until).sort((a, b) => a[1].due - b[1].due)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        at = due[1].due;
        due[1].run();
      }
      at = until;
    },
    pending: () => timers.size,
  };
}

function setUp() {
  const clock = fakeClock();
  const stops = createAgentStopSignals();
  const holds = new Set<string>();
  const states = new Map<string, ConversationState>();
  /** session -> conversation, for side-panel sessions only. */
  const panel = new Map<string, string>();
  const raised: string[] = [];
  const watch: ActivityWatch = createActivityWatch({
    inFlight: (sessionId) => stops.inFlight(sessionId),
    held: (sessionId) => holds.has(sessionId),
    conversationOf: (sessionId) => panel.get(sessionId),
    conversationState: (conversationId) => states.get(conversationId),
    sessionsOf: (conversationId) => [...panel].filter(([, id]) => id === conversationId).map(([sessionId]) => sessionId),
    raise: (sessionId) => void raised.push(sessionId),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  stops.onChange((sessionId) => watch.callsChanged(sessionId));
  /** One call of `sessionId`, begun now; answers its end. */
  let calls = 0;
  const call = (sessionId: string) => {
    const handle = stops.begin(`call-${++calls}`, sessionId);
    return () => handle.end();
  };
  return { clock, stops, holds, states, panel, raised, watch, call };
}

describe("045/T1272 the activity watcher", () => {
  it("lingers 5000 ms", () => {
    expect(ACTING_LINGER_MS).toBe(5000);
  });

  it("is idle with nothing going on", () => {
    const { watch } = setUp();
    expect(watch.modeOf("session-a")).toBe("idle");
  });

  it("is acting while a call is in flight, and raises the session once", () => {
    const { watch, raised, call } = setUp();

    call("session-a");

    expect(watch.modeOf("session-a")).toBe("acting");
    expect(raised).toEqual(["session-a"]);
  });

  it("stays acting for 5000 ms after the last call ended, then turns idle and raises again", () => {
    const { watch, raised, call, clock } = setUp();
    const end = call("session-a");

    end();
    expect(watch.modeOf("session-a")).toBe("acting");
    clock.advance(ACTING_LINGER_MS - 1);
    expect(watch.modeOf("session-a")).toBe("acting");
    expect(raised).toEqual(["session-a"]);

    clock.advance(1);
    expect(watch.modeOf("session-a")).toBe("idle");
    expect(raised).toEqual(["session-a", "session-a"]);
  });

  it("raises nothing when a new call begins inside the linger, and lingers from that call's end", () => {
    const { watch, raised, call, clock } = setUp();
    call("session-a")();
    clock.advance(3000);

    const end = call("session-a");
    clock.advance(3000);
    expect(raised).toEqual(["session-a"]);
    end();
    clock.advance(ACTING_LINGER_MS - 1);
    expect(watch.modeOf("session-a")).toBe("acting");
    expect(raised).toEqual(["session-a"]);

    clock.advance(1);
    expect(raised).toEqual(["session-a", "session-a"]);
  });

  it("keeps sessions apart", () => {
    const { watch, call } = setUp();
    call("session-a");
    expect(watch.modeOf("session-b")).toBe("idle");
  });

  for (const state of ["starting", "running", "waiting-for-owner"] as const) {
    it(`is acting for a panel session whose conversation is ${state}`, () => {
      const { watch, raised, states, panel } = setUp();
      panel.set("session-p", "conversation-0001-abcd");

      states.set("conversation-0001-abcd", state);
      watch.conversationChanged("conversation-0001-abcd");

      expect(watch.modeOf("session-p")).toBe("acting");
      expect(raised).toEqual(["session-p"]);
    });
  }

  for (const state of ["idle", "stopped", "crashed", "gone"] as const) {
    it(`is idle for a panel session whose conversation is ${state}`, () => {
      const { watch, states, panel } = setUp();
      panel.set("session-p", "conversation-0001-abcd");
      states.set("conversation-0001-abcd", state);
      expect(watch.modeOf("session-p")).toBe("idle");
    });
  }

  /** FR-647, FR-648: the 5 s linger is an outside agent's; a panel session follows its turn (SC-291). */
  for (const state of ["idle", "stopped"] as const) {
    it(`does not linger a panel session whose last call ended and whose conversation is ${state}`, () => {
      const { watch, raised, states, panel, call } = setUp();
      panel.set("session-p", "conversation-0001-abcd");
      states.set("conversation-0001-abcd", "running");
      const end = call("session-p");

      end();
      states.set("conversation-0001-abcd", state);
      watch.conversationChanged("conversation-0001-abcd");

      expect(watch.modeOf("session-p")).toBe("idle");
      expect(raised).toEqual(["session-p", "session-p"]);
    });
  }

  it("turns a panel session idle as soon as an owner's Stop ends its turn, without waiting out a linger", () => {
    const { watch, raised, states, panel, call, stops, clock } = setUp();
    panel.set("session-p", "conversation-0001-abcd");
    states.set("conversation-0001-abcd", "running");
    const end = call("session-p");
    expect(raised).toEqual(["session-p"]);

    // The owner's Stop: the browser step is interrupted and its runner answers at once; the broker
    // ends the turn a moment later.
    stops.interruptSession("session-p");
    end();
    expect(watch.modeOf("session-p")).toBe("acting");
    clock.advance(200);
    states.set("conversation-0001-abcd", "idle");
    watch.conversationChanged("conversation-0001-abcd");

    expect(watch.modeOf("session-p")).toBe("idle");
    expect(raised).toEqual(["session-p", "session-p"]);
    clock.advance(ACTING_LINGER_MS);
    expect(raised).toEqual(["session-p", "session-p"]);
  });

  it("turns a panel session idle, and raises it, when its turn ends", () => {
    const { watch, raised, states, panel } = setUp();
    panel.set("session-p", "conversation-0001-abcd");
    states.set("conversation-0001-abcd", "running");
    watch.conversationChanged("conversation-0001-abcd");

    states.set("conversation-0001-abcd", "idle");
    watch.conversationChanged("conversation-0001-abcd");

    expect(watch.modeOf("session-p")).toBe("idle");
    expect(raised).toEqual(["session-p", "session-p"]);
  });

  it("raises nothing when the derived mode did not change", () => {
    const { watch, raised, states, panel, call } = setUp();
    panel.set("session-p", "conversation-0001-abcd");
    states.set("conversation-0001-abcd", "running");
    watch.conversationChanged("conversation-0001-abcd");

    // Still acting: a call inside a running turn, a repeat overview, another running state.
    call("session-p");
    watch.conversationChanged("conversation-0001-abcd");
    states.set("conversation-0001-abcd", "waiting-for-owner");
    watch.conversationChanged("conversation-0001-abcd");
    // An overview about a conversation no session belongs to.
    watch.conversationChanged("conversation-9999-zzzz");

    expect(raised).toEqual(["session-p"]);
  });

  it("an outside session ignores conversation states", () => {
    const { watch, states } = setUp();
    states.set("conversation-0001-abcd", "running");
    expect(watch.modeOf("session-a")).toBe("idle");
  });

  it("reports a held session as held, whatever its calls do", () => {
    const { watch, holds, call } = setUp();
    call("session-a");
    holds.add("session-a");
    expect(watch.modeOf("session-a")).toBe("held");
  });

  it("forgets an ended session: its linger raises nothing", () => {
    const { watch, raised, call, clock } = setUp();
    call("session-a")();

    watch.end("session-a");
    clock.advance(ACTING_LINGER_MS);

    expect(raised).toEqual(["session-a"]);
    expect(clock.pending()).toBe(0);
  });
});
