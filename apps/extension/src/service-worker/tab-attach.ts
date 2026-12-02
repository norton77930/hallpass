import {
  CONVERSATION_IMAGE_MAX_CHARS,
  CONVERSATION_TAB_TEXT_MAX_CHARS,
  CONVERSATION_TAB_TITLE_MAX_CHARS,
  CONVERSATION_TAB_URL_MAX_CHARS,
  type TabCaptureResult,
} from "@hallpass/contracts";
import { captureTab, CaptureNotInFront, type CaptureDeps } from "../chrome-adapters/capture.js";
import { classifyPageSupport } from "../chrome-adapters/tabs.js";
import { enumerateTabFrames } from "../chrome-adapters/scripting.js";
import { INDICATOR_MARKER_ATTRIBUTE } from "../content-runtime/indicator-marker.js";
import { visibleTextOf } from "../content-runtime/visible-text.js";
import { tabSupportInput } from "./content-broker.js";
import { mergePageText, tabFrames, type FrameEnumerator } from "./agent-tools/frames.js";

/**
 * The tab the owner is looking at, for an attachment in the composer (022 R-342, FR-329, FR-330).
 *
 * The owner's own action, so nothing here asks for site consent or consults a site mode (D-022-2,
 * D-022-3, spec Edge Cases): a site the agent site list blocks is still the owner's to attach. What
 * is refused is what the page binding refuses for everyone - browser pages, the Web Store, other
 * extensions, files, incognito - through the same classification (`tabSupportInput`), so the two
 * lists cannot drift.
 *
 * No session, no content-runtime binding: the page text is the content runtime's own visible-text
 * definition run through `chrome.scripting`, because a probe from a new conversation would drop
 * every ref an agent session holds on the same tab.
 */

export type TabCaptureRequest = { tabId: number; what: "screenshot" | "page" };

export type TabAttachDeps = {
  /** The picture's seams (`captureTab`'s); absent are the real `chrome.tabs` and canvas. */
  captureDeps?: CaptureDeps;
  enumerateFrames?: FrameEnumerator;
};

export type TabAttach = {
  capture(request: TabCaptureRequest): Promise<TabCaptureResult>;
};

function refuse(code: "restricted" | "not-active" | "too-large" | "pdf" | "failed", message: string): TabCaptureResult {
  return { ok: false, code, message: message.slice(0, 600) || code };
}

function describe(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : "the tab could not be captured";
}

/** Runs in the top document: what the browser says the document is. */
function documentContentType(): string {
  return document.contentType;
}

export function createTabAttach(deps: TabAttachDeps = {}): TabAttach {
  const enumerateFrames = deps.enumerateFrames ?? enumerateTabFrames;

  async function screenshot(tab: chrome.tabs.Tab): Promise<TabCaptureResult> {
    // `captureVisibleTab` photographs what the window shows; bringing another tab forward would
    // move the owner's window under them, so only the active tab is offered (R-342). The check is
    // repeated when the capture's turn starts (`onlyInFront`, #101): the capture may wait behind
    // another picture in the window while the owner switches tabs, and then it is refused, not
    // brought forward.
    if (!tab.active || tab.id === undefined) return refuse("not-active", "the tab is not the one its window shows");
    let image: Awaited<ReturnType<typeof captureTab>>;
    try {
      image = await captureTab(
        { tabId: tab.id, windowId: tab.windowId, isActive: true, onlyInFront: true },
        deps.captureDeps ?? {},
      );
    } catch (error) {
      if (error instanceof CaptureNotInFront) {
        return refuse("not-active", "the tab is no longer the one its window shows");
      }
      throw error;
    }
    if (image.width === undefined || image.height === undefined) {
      return refuse("failed", "the picture's size could not be read");
    }
    if (image.data.length > CONVERSATION_IMAGE_MAX_CHARS) {
      return refuse("too-large", "the picture is larger than one message can carry");
    }
    return { ok: true, kind: "image", mimeType: image.mimeType, data: image.data, width: image.width, height: image.height };
  }

  /** What the top document says it is; unknown when the page cannot be asked. */
  async function topContentType(tabId: number): Promise<string | undefined> {
    try {
      const [entry] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: "ISOLATED",
        func: documentContentType,
      });
      return typeof entry?.result === "string" ? entry.result : undefined;
    } catch {
      return undefined;
    }
  }

  async function frameText(tabId: number, frameId: number): Promise<{ text: string; truncated: boolean }> {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      world: "ISOLATED",
      func: visibleTextOf,
      args: [INDICATOR_MARKER_ATTRIBUTE],
    });
    const text = typeof entry?.result === "string" ? entry.result : "";
    return text.length > CONVERSATION_TAB_TEXT_MAX_CHARS
      ? { text: text.slice(0, CONVERSATION_TAB_TEXT_MAX_CHARS), truncated: true }
      : { text, truncated: false };
  }

  async function page(tab: chrome.tabs.Tab, tabId: number, url: URL): Promise<TabCaptureResult> {
    // A PDF by its path, else by what the document says it is (R-342). Only text can be attached
    // (042 R-568), so it is refused here, before anything is fetched; "Screenshot of this tab" still works.
    if (/\.pdf$/i.test(url.pathname) || (await topContentType(tabId)) === "application/pdf") {
      return refuse("pdf", "the tab is a PDF; only a page's text or a text file can be attached");
    }
    // The same frame merge `get_page_text` answers with, over the same text definition.
    const frames = await tabFrames(tabId, url.href, enumerateFrames);
    const top = frames.find((frame) => frame.parentFrameId < 0)?.frameId ?? 0;
    let topAnswered = false;
    const merged = await mergePageText(tabId, {
      enumerateFrames: async () => frames,
      readText: async ({ frameId }) => {
        const answer = await frameText(tabId, frameId);
        if (frameId === top) topAnswered = true;
        return answer;
      },
      maxChars: CONVERSATION_TAB_TEXT_MAX_CHARS,
    });
    if (!topAnswered) return refuse("failed", "the page did not answer");
    return {
      ok: true,
      kind: "page",
      url: url.href.slice(0, CONVERSATION_TAB_URL_MAX_CHARS),
      title: (tab.title ?? "").slice(0, CONVERSATION_TAB_TITLE_MAX_CHARS),
      text: merged.text,
      // The chip's "text was cut": the character bound, not a child frame that stayed quiet.
      cut: merged.truncatedBy === "chars",
    };
  }

  return {
    async capture(request) {
      try {
        const tab = await chrome.tabs.get(request.tabId);
        const { url, supportInput } = tabSupportInput(tab);
        // The binding's rule, with a PDF counted as a page: a PDF tab is photographed as what it
        // shows and refused as a page (`page`); only where the PDF lives (a file, a browser page) refuses both.
        if (classifyPageSupport({ ...supportInput, isPdf: false }) !== "supported") {
          return refuse("restricted", "this page cannot be attached");
        }
        return request.what === "screenshot" ? await screenshot(tab) : await page(tab, request.tabId, url);
      } catch (error) {
        return refuse("failed", describe(error));
      }
    },
  };
}
