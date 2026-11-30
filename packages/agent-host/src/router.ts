import {
  agentCallBoundMs,
  AGENT_CALL_TIMEOUT_MS,
  type AgentNativeRequest,
  type AgentNativeResponse,
  type AgentToolOutcome,
  type PromptRaisedFrame,
  type PromptWaitingFrame,
} from "@hallpass/contracts";

/**
 * Correlation between the agent's MCP calls and the frames that answer them.
 *
 * The link is one duplex stream carrying interleaved frames, so "which answer belongs to which
 * call" is the router's whole job, and it is decided by `callId` rather than by arrival order: two
 * calls on two tabs finish in whichever order the pages allow, and an order-based router would hand
 * one tab's answer to the other tab's caller.
 *
 * The router holds no policy. Pairing, tab ownership and the per-site gate are all decided in the
 * worker, where the owner's decisions live; everything here is about not losing or mixing up an
 * answer.
 */

/**
 * The host's backstop for a call the worker never answers.
 *
 * It is a backstop and nothing else (003 D-M3-1). Every deadline that means something to the owner
 * belongs to the worker: a question's own bound is 120 s there (031 R-453), and its raise and ticks
 * hold this one off for that long, so a prompt nobody answers is reported as the worker's
 * `timed-out` with the tool's own reason rather than as the transport giving up. This one only
 * exists because an MV3 worker torn down mid-call, a
 * page that never settles, and a relay whose socket died without an EOF all look identical from
 * here, and a promise that never settles turns any of them into a hung agent session. When it does
 * fire, the host also sends a `stop` naming the call, so the worker cancels whatever it was still
 * holding for it instead of prompting the owner about a call that has already been answered.
 *
 * It is the bound for every call whose duration its arguments do not state. A `wait` and a
 * `browser_batch` do state theirs, and are given what they asked for up to a cap
 * (`agentCallBoundMs`): they are the two calls that legitimately outlive this, and cutting them off
 * here would report a call doing exactly what the agent asked for as a transport failure.
 */
export const CALL_TIMEOUT_MS = AGENT_CALL_TIMEOUT_MS;

/**
 * The round trip the backstop leaves after the prompt's own bound (011 R-162).
 *
 * A `prompt-waiting` tick says how much of the question's bound is left; the backstop is re-armed
 * to that plus this. The slack is what makes the *worker's* `timed-out` the answer the agent gets:
 * the worker ends the question at its own bound and sends a real outcome, and this backstop only
 * fires if that answer never arrives at all, which is the transport failure it exists for.
 */
export const KEEP_ALIVE_SLACK_MS = 10_000;

/**
 * The longest a question may hold a call, from the moment it was raised (011 R-162, 031 R-453).
 *
 * The one 120 s question bound plus the slack, and not a millisecond more. It is measured from when
 * the call's latest question was shown - its `prompt-raised`, or a tick's `now - waitedMs` for a
 * question only Chrome shows (032 R-486) - since a `browser_batch` asks one question per step, each
 * with its own two minutes (T929 I2), and from the call's admission until a question is shown.
 * Without a cap the ticks would be a way for the far side to hold a call open indefinitely - a
 * worker with a stuck prompt, whose ticks' `waitedMs` grows with the clock and so never moves the
 * point - and the one promise this router makes is that every call ends. A call whose own
 * arguments asked for longer (`wait`, `browser_batch`) keeps what it asked for: the cap bounds what
 * a tick may *add*, never what the agent already stated.
 */
export const KEEP_ALIVE_CAP_MS = 130_000;

/**
 * How many calls may wait behind the one in flight on a tab (042 R-561, FR-606).
 *
 * An agent that sends one turn's calls in parallel sends a handful, not dozens; a fifth waiting
 * call is refused `busy` / `tab-in-flight` as every second call was before 042, so a runaway caller
 * still hears "busy" rather than queueing without end.
 */
export const MAX_WAITING_PER_TAB = 4;

/**
 * The longest a call waits for its tab before it is sent (042 R-561).
 *
 * A wait, not the call's own bound: that starts when the call is sent, so a call that waited is
 * given its whole bound on the page. A call still waiting at this point is answered `busy` /
 * `queue-timeout` and removed, so it can never reach the worker after its agent was answered.
 */
export const QUEUE_WAIT_MS = 60_000;

export type CallRouterOptions = {
  /** Writes one frame towards the worker. Throwing here fails the call rather than the router. */
  send: (frame: AgentNativeRequest) => void;
  /**
   * Told when the backstop fired for one call (003 D-M3-1). The agent has already been answered, so
   * whatever the worker is still holding for that call - an `ask` prompt in particular - is a
   * question about a call that is over, and the worker is asked to drop it.
   */
  onTimeout?: (callId: string) => void;
  /**
   * One bound for every call, overriding the per-call one. For tests that need a shorter wait than
   * a real agent would; nothing in the host sets it.
   */
  timeoutMs?: number;
};

type PendingCall = {
  tabKey: number | undefined;
  settle: (response: AgentNativeResponse) => void;
  timer: ReturnType<typeof setTimeout>;
  /**
   * The cap's fixed point (011, 031 R-453, 032 R-486): the latest of the call's admission, each
   * `prompt-raised`, and each tick's `now - waitedMs` - when the question it is about was shown. It
   * only ever moves later.
   */
  shownAt: number;
  /** When the backstop is armed to fire, so a tick can only ever move it later. */
  deadline: number;
  /** Fires the backstop; held so a tick can re-arm the same ending rather than describe it twice. */
  expire: () => void;
};

/** A call waiting for its tab (042 R-561): not sent, so it holds no call bound - only its wait bound. */
type WaitingCall = {
  request: AgentNativeRequest;
  resolve: (response: AgentNativeResponse) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class CallRouter {
  readonly #send: (frame: AgentNativeRequest) => void;
  readonly #onTimeout: ((callId: string) => void) | undefined;
  readonly #timeoutMs: number | undefined;
  readonly #pending = new Map<string, PendingCall>();
  /** The tabs with a call in flight, so a later call on a busy tab waits without a round trip. */
  readonly #busyTabs = new Set<number>();
  /** 042 R-561: each busy tab's waiting calls, oldest first; a tab with none has no entry. */
  readonly #waiting = new Map<number, WaitingCall[]>();

  constructor(options: CallRouterOptions) {
    this.#send = options.send;
    this.#onTimeout = options.onTimeout;
    this.#timeoutMs = options.timeoutMs;
  }

  get inFlight(): number {
    return this.#pending.size;
  }

  /** How many calls are waiting for their tab (042 R-561); none of them has reached the worker. */
  get waiting(): number {
    let count = 0;
    for (const queue of this.#waiting.values()) count += queue.length;
    return count;
  }

  /**
   * Sends one call and resolves with its single answer.
   *
   * The promise always resolves - never rejects - because every ending of a tool call is one of the
   * contract's outcomes, and a rejection would make the transport's failures a different shape from
   * the page's failures for the agent to handle.
   */
  call(request: AgentNativeRequest): Promise<AgentNativeResponse> {
    const { callId, tabId } = request;
    if (this.#pending.has(callId) || this.#isWaiting(callId)) {
      return Promise.resolve({ callId, outcome: "failed", reason: "duplicate-call-id" });
    }
    if (tabId !== undefined && this.#busyTabs.has(tabId)) {
      // FR-043: one call in flight per tab. Calls that name no tab concern no page, so two of them
      // (a `tabs_context` while another is outstanding) do not contend and never wait here.
      return this.#enqueue(tabId, request);
    }
    return new Promise<AgentNativeResponse>((resolve) => this.#dispatch(request, resolve));
  }

  /**
   * 042 R-561 (FR-606): a call for a busy tab waits its turn instead of being refused.
   *
   * FIFO, at most `MAX_WAITING_PER_TAB` deep, and bounded by `QUEUE_WAIT_MS`: a waiter whose bound
   * passes is answered `queue-timeout` and taken out of the queue in the same step, so the tab
   * freeing up later cannot send it to the worker after its agent was already answered.
   */
  #enqueue(tabId: number, request: AgentNativeRequest): Promise<AgentNativeResponse> {
    const { callId } = request;
    const queue = this.#waiting.get(tabId) ?? [];
    if (queue.length >= MAX_WAITING_PER_TAB) {
      return Promise.resolve({ callId, outcome: "busy", reason: "tab-in-flight" });
    }
    return new Promise<AgentNativeResponse>((resolve) => {
      const waiter: WaitingCall = {
        request,
        resolve,
        timer: setTimeout(() => {
          if (!this.#unqueue(tabId, waiter)) return;
          resolve({ callId, outcome: "busy", reason: "queue-timeout" });
        }, QUEUE_WAIT_MS),
      };
      (waiter.timer as { unref?: () => void }).unref?.();
      queue.push(waiter);
      this.#waiting.set(tabId, queue);
    });
  }

  /** Takes one waiter out of its tab's queue; false when it was no longer there. */
  #unqueue(tabId: number, waiter: WaitingCall): boolean {
    const queue = this.#waiting.get(tabId);
    const at = queue?.indexOf(waiter) ?? -1;
    if (queue === undefined || at < 0) return false;
    queue.splice(at, 1);
    if (queue.length === 0) this.#waiting.delete(tabId);
    clearTimeout(waiter.timer);
    return true;
  }

  #isWaiting(callId: string): boolean {
    for (const queue of this.#waiting.values()) {
      if (queue.some((waiter) => waiter.request.callId === callId)) return true;
    }
    return false;
  }

  /**
   * The tab's call has ended (answered, failed to send, timed out): its oldest waiter is sent now,
   * once. Called only after the ended call's own answer and its `stop`, so the worker hears the
   * previous call dropped before the next one on that tab arrives.
   */
  #advance(tabId: number | undefined): void {
    if (tabId === undefined || this.#busyTabs.has(tabId)) return;
    const next = this.#waiting.get(tabId)?.[0];
    if (next === undefined || !this.#unqueue(tabId, next)) return;
    this.#dispatch(next.request, next.resolve);
  }

  /** Puts one call on the link. Its own bound starts here, when it is sent (042 R-561). */
  #dispatch(request: AgentNativeRequest, resolve: (response: AgentNativeResponse) => void): void {
    const { callId, tabId } = request;
    const expire = (): void => {
      const pending = this.#take(callId);
      if (!pending) return;
      pending.settle({ callId, outcome: "timed-out", reason: "no-answer" });
      // Only after the answer: the agent is never left waiting on the worker acknowledging this.
      this.#onTimeout?.(callId);
      this.#advance(pending.tabKey);
    };
    // The bound comes from the call's own validated arguments, so a wait or a batch is given the
    // time it stated and every other call keeps the flat backstop.
    const boundMs = this.#timeoutMs ?? agentCallBoundMs(request.tool, request.args);
    const admittedAt = Date.now();
    const timer = setTimeout(expire, boundMs);
    // `unref` where the runtime has it: a pending call must not be the reason the process refuses
    // to exit after its streams have closed.
    (timer as { unref?: () => void }).unref?.();
    this.#pending.set(callId, {
      tabKey: tabId,
      settle: resolve,
      timer,
      shownAt: admittedAt,
      deadline: admittedAt + boundMs,
      expire,
    });
    if (tabId !== undefined) {
      this.#busyTabs.add(tabId);
    }
    try {
      this.#send(request);
    } catch {
      // The link went away underneath the call. 004: `bridge-unavailable` means there is no relay
      // at all, and a call that reached the router had one a moment ago.
      this.#take(callId)?.settle({ callId, outcome: "failed", reason: "bridge-lost" });
      this.#advance(tabId);
    }
  }

  /**
   * Delivers one answer. Returns whether it matched a call still waiting, so a caller can log a
   * frame that names a call that already timed out instead of silently dropping it.
   */
  settle(response: AgentNativeResponse): boolean {
    const pending = this.#take(response.callId);
    if (!pending) {
      return false;
    }
    pending.settle(response);
    this.#advance(pending.tabKey);
    return true;
  }

  /**
   * The worker says one of its questions is still waiting, so the backstop steps back (011 FR-150).
   *
   * The only reason a call is held longer than the flat backstop is that a person is being asked
   * something - a consent card, or the same question in the agent's client - and every question has
   * one 120 s bound from its raise (031 R-453). The worker fixed that bound when it raised it and
   * repeats the arithmetic in every tick, so a tick needs nothing remembered here but the cap's
   * fixed point: the new ending is "the rest of the bound, plus a round trip", and the worker's own
   * `timed-out` is expected to arrive inside that slack.
   *
   * Three things it deliberately does not do. It never extends a call this router is not holding -
   * a tick naming another session's call, or the pairing tick that names no call at all, is not
   * this router's business. It never moves an ending *earlier*, so a `browser_batch` that asked for
   * five minutes and raised a prompt on the way does not end at two. And it never postpones past
   * `KEEP_ALIVE_CAP_MS` from when the question was shown, so a stuck prompt cannot hold a call open
   * for as long as it likes.
   *
   * 032 R-486 (#61): "when the question was shown" is the tick's own `now - waitedMs`, not only the
   * latest `prompt-raised` - a question shown only in Chrome sends none, and a late one in a long call
   * was cut at admission + cap, before its two minutes. A stuck question's ticks grow `waitedMs` with
   * the clock, so its point stays where it was shown; the worker's tick at `waitedMs: 0` the moment a
   * question is armed is what moves it.
   */
  noteWaiting(frame: PromptWaitingFrame): void {
    if (frame.callId === undefined) {
      return;
    }
    this.#shownAt(frame.callId, Date.now() - frame.waitedMs);
    this.#holdFor(frame.callId, frame.boundMs - frame.waitedMs);
  }

  /**
   * 031 R-453: a question was raised for one of this router's calls. It is the tick that has waited
   * nothing yet - the same arithmetic, the same "never earlier" - so the backstop cannot fire between
   * the raise and the worker's first `prompt-waiting`. It also moves the cap's fixed point to now: a
   * batch's later step asks its own question, which gets its own whole bound (T929 I2).
   */
  noteRaised(frame: PromptRaisedFrame): void {
    if (!this.#pending.has(frame.callId)) {
      return;
    }
    this.#shownAt(frame.callId, Date.now());
    this.#holdFor(frame.callId, frame.boundMs);
  }

  /** Moves the cap's fixed point to `at` when that is later than it is (032 R-486); never earlier. */
  #shownAt(callId: string, at: number): void {
    const pending = this.#pending.get(callId);
    if (pending !== undefined && at > pending.shownAt) {
      pending.shownAt = at;
    }
  }

  #holdFor(callId: string, remainingMs: number): void {
    const pending = this.#pending.get(callId);
    if (!pending) {
      return;
    }
    const now = Date.now();
    const asked = now + Math.max(0, remainingMs) + KEEP_ALIVE_SLACK_MS;
    const cap = pending.shownAt + KEEP_ALIVE_CAP_MS;
    const deadline = Math.max(pending.deadline, Math.min(asked, cap));
    if (deadline <= pending.deadline) {
      return;
    }
    clearTimeout(pending.timer);
    pending.deadline = deadline;
    pending.timer = setTimeout(pending.expire, deadline - now);
    (pending.timer as { unref?: () => void }).unref?.();
  }

  /**
   * Ends every call in flight with one outcome; used when the link closes or the session stops.
   *
   * 042 R-561: the waiting calls end first and with it, so none of them is sent as the calls ahead
   * of it end. They never left this process, so `waiting` may give them a different answer from
   * the calls that did (a dropped link's `call-unconfirmed` is not true of a call never sent); a
   * session stop gives both the same stopped answer.
   */
  failAll(
    outcome: AgentToolOutcome,
    reason: string,
    waiting: { outcome: AgentToolOutcome; reason: string } = { outcome, reason },
  ): void {
    const dropped = [...this.#waiting.values()].flat();
    this.#waiting.clear();
    for (const waiter of dropped) {
      clearTimeout(waiter.timer);
      waiter.resolve({ callId: waiter.request.callId, ...waiting });
    }
    for (const callId of [...this.#pending.keys()]) {
      this.#take(callId)?.settle({ callId, outcome, reason });
    }
  }

  #take(callId: string): PendingCall | undefined {
    const pending = this.#pending.get(callId);
    if (!pending) {
      return undefined;
    }
    this.#pending.delete(callId);
    clearTimeout(pending.timer);
    if (pending.tabKey !== undefined) {
      this.#busyTabs.delete(pending.tabKey);
    }
    return pending;
  }
}
