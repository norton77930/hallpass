import {
  applyPointerStep,
  isCursorMessage,
  isPointerStep,
  moveCursor,
  removeCursor,
  type CursorHost,
} from "./cursor.js";
import {
  applyIndicator,
  isIndicatorHide,
  placePill,
  type IndicatorHost,
  type PillOpenPress,
  type PillOpenReply,
  type PillPress,
  type PillPressReply,
} from "./indicator.js";
import { applyMarks } from "./marks.js";

/**
 * The agent build's declared content script (004 T107, FR-062).
 *
 * It is deliberately small: it hosts the in-page indicator and nothing else today. The declaration
 * that carries it (`all_frames`, `match_about_blank`, `document_start`) is what a held tab needs
 * for the indicator to be there from the first paint, and it is the same entry the frame reading
 * of S3 will run in.
 *
 * Only the extension's own messages are answered - `sender.id` is Chrome's own attribution and a
 * page cannot forge it - and the only thing this script ever sends is the one message a *trusted*
 * click on the indicator's control produces.
 */
type ChromeAgentRuntime = {
  id?: string;
  sendMessage?: (message: unknown) => unknown;
  onMessage?: {
    addListener(
      listener: (message: unknown, sender: { id?: string }, sendResponse: (response: unknown) => void) => boolean | void,
    ): void;
    removeListener?(
      listener: (message: unknown, sender: { id?: string }, sendResponse: (response: unknown) => void) => boolean | void,
    ): void;
  };
};

type AgentEntryListener = Parameters<NonNullable<ChromeAgentRuntime["onMessage"]>["addListener"]>[0];

/** What this script ever sends: the trusted click, and the "I am here" of a freshly loaded page. */
type AgentContentMessage = { type: "ui.agent.focus-main" } | { type: "ui.agent.announce" };

function post(runtime: ChromeAgentRuntime, message: AgentContentMessage): void {
  // A closed port is what a worker restart looks like from here; the next `indicator` message
  // re-establishes everything, so there is nothing to report and nobody to report it to.
  try {
    const answer = runtime.sendMessage?.(message);
    void (answer as { catch?: (handler: () => void) => void } | undefined)?.catch?.(() => {});
  } catch {
    /* the worker is not listening right now */
  }
}

/**
 * A pill press (034/R-517): sent, and the worker's `{ accepted }` reply handed back, with `outcome:
 * "nothing"` (045/R-601: a Stop with nothing to stop) when the worker said so and no other outcome. A
 * rejected or throwing send, and any answer of another shape, resolve as `undefined` - "no reply" - which
 * the pill answers with its resend and its not-delivered words.
 */
async function press(runtime: ChromeAgentRuntime, message: PillPress): Promise<PillPressReply | undefined> {
  try {
    const reply = await runtime.sendMessage?.(message);
    const { accepted, outcome } = (reply ?? {}) as { accepted?: unknown; outcome?: unknown };
    if (typeof accepted !== "boolean") return undefined;
    return outcome === "nothing" ? { accepted, outcome } : { accepted };
  } catch {
    return undefined;
  }
}

/**
 * The Open side panel press (035/R-527): sent once, the worker's `{ opened }` reply handed back. A
 * rejected or throwing send, and any answer of another shape, resolve as `undefined` - "no reply" -
 * which the pill answers with its not-opened words. Never resent: a resend carries no user gesture.
 */
async function openPanel(runtime: ChromeAgentRuntime): Promise<PillOpenReply | undefined> {
  try {
    const message: PillOpenPress = { type: "ui.agent.pill-open-panel" };
    const reply = await runtime.sendMessage?.(message);
    const opened = (reply as { opened?: unknown } | undefined | null)?.opened;
    return typeof opened === "boolean" ? { opened } : undefined;
  } catch {
    return undefined;
  }
}

export function indicatorHost(runtime: ChromeAgentRuntime, doc: Document): IndicatorHost {
  return {
    doc,
    send: (message) => post(runtime, message),
    press: (message) => press(runtime, message),
    openPanel: () => openPanel(runtime),
    // The same answer the pointer gets: the browser's, not the page's.
    isTopFrame: cursorHost(doc).isTopFrame,
  };
}

/** Which document this is, asked of the browser: a frame's `window.top` is not the frame's to set. */
export function cursorHost(doc: Document): CursorHost {
  const view = globalThis as { top?: unknown };
  return { doc, isTopFrame: view.top === undefined || view.top === globalThis };
}

export function bindAgentContentRuntime(runtime: ChromeAgentRuntime, doc: Document): void {
  if (!runtime.id || !runtime.onMessage) return;
  const host = indicatorHost(runtime, doc);
  const guard = globalThis as typeof globalThis & { __pocAgentContentListener?: AgentEntryListener };
  const previous = guard.__pocAgentContentListener;
  if (previous && runtime.onMessage.removeListener) runtime.onMessage.removeListener(previous);
  const listener: AgentEntryListener = (message, sender, sendResponse) => {
    // Anything that did not come from this extension is not this extension's message, whoever it
    // claims to be: a page can post into its own frame all day and never gain an indicator.
    if (sender.id !== runtime.id) return false;
    if (applyIndicator(message, host)) {
      // The tab left the session: the pointer that was drawn for that session leaves with the banner.
      if (isIndicatorHide(message)) removeCursor(doc);
      return false;
    }
    // The pointer's words and rest spot (033/R-491). Fire-and-forget: the worker never waits on a
    // step, so there is no reply and the channel is not kept open. A malformed step is not owned
    // here and falls through to the cursor check, which does not own it either.
    // 035/R-525: a rest step brings the pill back to the owner's edge - the rest spot is at the bottom-left.
    if (isPointerStep(message) && message.mode === "rest" && cursorHost(doc).isTopFrame) placePill(doc, undefined);
    if (applyPointerStep(message, cursorHost(doc))) return false;
    // Hide the marks for a capture the agent will see, and bring them back (033/R-499). A hide is
    // answered once the hidden state has been painted, a show once the marks are painted back, so the
    // channel stays open for either. A channel the worker has let go of (its 250 ms cap) throws on reply.
    const reply = (): void => {
      try {
        sendResponse({ painted: true });
      } catch {
        /* the worker stopped waiting */
      }
    };
    const marks = applyMarks(message, doc, reply);
    if (marks !== "not-mine") return marks === "answering";
    // The pointer mark (T127). The browser's own answer decides which document draws it, never the
    // page's - `window.top` is the one fact a frame cannot lie about itself.
    // 035/R-524: the pill's place is decided and applied here, synchronously, before the glide starts and
    // so before the arrival reply below - the worker dispatches the agent's press only after that reply,
    // which is what keeps the press off the pill. A hide or a malformed message does not point anywhere.
    if (isCursorMessage(message) && cursorHost(doc).isTopFrame) {
      placePill(
        doc,
        message.hide === true || message.x === undefined || message.y === undefined
          ? undefined
          : { point: { x: message.x, y: message.y }, ...(message.box ? { box: message.box } : {}) },
      );
    }
    const arrival = moveCursor(message, cursorHost(doc));
    if (arrival === undefined) return false;
    // Answered when the travel has ended, so the worker's press lands where the owner watched the
    // pointer stop. `true` keeps the channel open for that reply; a channel the worker has already
    // let go of (its own arrival cap ran out first) throws here, and that is nothing to report.
    void arrival.then(() => {
      try {
        sendResponse({ arrived: true });
      } catch {
        /* the worker stopped waiting */
      }
    });
    return true;
  };
  guard.__pocAgentContentListener = listener;
  runtime.onMessage.addListener(listener);
  /**
   * The page asks (004/T107b). This script is reloaded at `document_start` on every navigation and
   * the indicator went with the document it was drawn in, so the worker is told the page is here
   * and answers with this tab's state - a raise if the tab is held, "no indicator" if it is not.
   *
   * Announced *after* the listener is registered, so the answer has somewhere to arrive. Nothing
   * is awaited: the answer comes back as an ordinary `indicator` message, not as a reply.
   */
  post(runtime, { type: "ui.agent.announce" });
}

const runtime = (globalThis as { chrome?: { runtime?: ChromeAgentRuntime } }).chrome?.runtime;
if (runtime && typeof document !== "undefined") {
  bindAgentContentRuntime(runtime, document);
}
