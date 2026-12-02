import type { ConversationState } from "@hallpass/contracts";

/**
 * What the page indicator says a session is doing (045 R-599, R-600, FR-646 - FR-648).
 *
 * - `held`: the 034 hold has the session.
 * - `acting`: one of its browser calls is in flight, its last call ended less than
 *   `ACTING_LINGER_MS` ago, or - a side-panel conversation's session - its conversation is starting,
 *   running or waiting for the owner.
 * - `idle`: otherwise.
 *
 * Nothing in the worker hears all of that at once: the stop registry counts calls, the conversation
 * relay hears the broker's overview, the hold mirror is the runtime's. So the watcher is told by the
 * first two and asks all three, and it tells the indicator only when a session's answer changes - a
 * busy agent's calls do not each redraw every page it holds.
 *
 * It knows neither the relay nor the runtime: which conversation a session belongs to, and which
 * sessions a conversation has, are asked through its deps, so the module imports neither side.
 *
 * Kept in memory. A worker that restarts starts every session from what its calls and its
 * conversation say now; a lost linger shows `idle` at most `ACTING_LINGER_MS` early (R-600).
 */

/** How long a session stays acting after its last call ended (045 Q1, FR-648: "about 5 s"). */
export const ACTING_LINGER_MS = 5000;

export type ActivityMode = "acting" | "idle" | "held";

/** The conversation states in which a side-panel session is acting (R-599, FR-647). */
const ACTING_CONVERSATION_STATES: ReadonlySet<ConversationState> = new Set<ConversationState>([
  "starting",
  "running",
  "waiting-for-owner",
]);

export type ActivityWatchDeps = {
  /** The session's in-flight call count, as the stop registry counts it. */
  inFlight: (sessionId: string) => number;
  /** Whether the 034 hold has the session. */
  held: (sessionId: string) => boolean;
  /** The conversation a side-panel session belongs to; `undefined` for an outside agent's session. */
  conversationOf: (sessionId: string) => string | undefined;
  /** The broker's last word on a conversation's state; `undefined` when no overview lists it. */
  conversationState: (conversationId: string) => ConversationState | undefined;
  /** The live sessions that belong to a conversation. */
  sessionsOf: (conversationId: string) => Iterable<string>;
  /** The session's mode changed: every tab it holds redraws. */
  raise: (sessionId: string) => void;
  now?: () => number;
  setTimer?: (run: () => void, delayMs: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  lingerMs?: number;
};

export type ActivityWatch = {
  /** The mode, derived now. */
  modeOf: (sessionId: string) => ActivityMode;
  /** The stop registry says this session's call count moved. */
  callsChanged: (sessionId: string) => void;
  /** The broker's overview may have moved this conversation's state. */
  conversationChanged: (conversationId: string) => void;
  /** Something else the mode reads may have moved (a panel token arrived): raise on a change. */
  refresh: (sessionId: string) => void;
  /** The session is over: forget it, linger and all. */
  end: (sessionId: string) => void;
};

type Tracked = {
  lastCallEndedAt?: number;
  linger?: unknown;
  /** The mode last told to the indicator; a session nobody told yet was idle. */
  told: ActivityMode;
};

export function createActivityWatch(deps: ActivityWatchDeps): ActivityWatch {
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((run: () => void, delayMs: number): unknown => {
      const timer = setTimeout(run, delayMs) as unknown as { unref?: () => void };
      timer.unref?.();
      return timer;
    });
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const lingerMs = deps.lingerMs ?? ACTING_LINGER_MS;
  const tracked = new Map<string, Tracked>();

  const entry = (sessionId: string): Tracked => {
    let found = tracked.get(sessionId);
    if (found === undefined) {
      found = { told: "idle" };
      tracked.set(sessionId, found);
    }
    return found;
  };

  function modeOf(sessionId: string): ActivityMode {
    if (deps.held(sessionId)) return "held";
    if (deps.inFlight(sessionId) > 0) return "acting";
    const conversationId = deps.conversationOf(sessionId);
    if (conversationId !== undefined) {
      // FR-647: a side-panel session follows its turn, with no linger - when the turn ends, or the
      // owner's Stop ends it, the card turns idle at once (SC-291).
      const state = deps.conversationState(conversationId);
      return state !== undefined && ACTING_CONVERSATION_STATES.has(state) ? "acting" : "idle";
    }
    // FR-648: an outside agent stays acting for the linger after its last call ended.
    const endedAt = tracked.get(sessionId)?.lastCallEndedAt;
    if (endedAt !== undefined && now() - endedAt < lingerMs) return "acting";
    return "idle";
  }

  function check(sessionId: string): void {
    const state = entry(sessionId);
    const mode = modeOf(sessionId);
    if (mode === state.told) return;
    state.told = mode;
    deps.raise(sessionId);
  }

  return {
    modeOf,
    callsChanged(sessionId) {
      const state = entry(sessionId);
      if (state.linger !== undefined) clearTimer(state.linger);
      state.linger = undefined;
      if (deps.inFlight(sessionId) === 0) {
        // The count moved to zero: a call ended. The session stays acting for the linger.
        state.lastCallEndedAt = now();
        state.linger = setTimer(() => {
          if (tracked.get(sessionId) !== state) return;
          state.linger = undefined;
          check(sessionId);
        }, lingerMs);
      }
      check(sessionId);
    },
    conversationChanged(conversationId) {
      for (const sessionId of deps.sessionsOf(conversationId)) check(sessionId);
    },
    refresh: check,
    end(sessionId) {
      const state = tracked.get(sessionId);
      if (state?.linger !== undefined) clearTimer(state.linger);
      tracked.delete(sessionId);
    },
  };
}
