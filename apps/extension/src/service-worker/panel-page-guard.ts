import { LOCAL_PAGE_HINT, type AgentNativeRequest, type AgentNativeResponse, type AgentToolName } from "@hallpass/contracts";

/**
 * 042 FR-610, R-569 (owner ruling A, 2026-11-30): a side-panel agent cannot reach, capture, read or
 * act on a local-file or browser-internal page.
 *
 * The T1178 live lock probe found the gap: a locked panel agent - no file or shell tools of its own
 * (SC-269) - read a local file by sending its own tab to `file:///…` and photographing it. The reads
 * already refused that page (`not-readable`, FR-039); the picture did not, because a screenshot only
 * asks Chrome whether it *can* capture, and Chrome can. One rule here, applied at the dispatch point
 * every call and every batch step passes through, so a capture tool added later cannot forget it:
 *
 * - **Where a call may send a tab.** `navigate` and `tabs_create` to anything but a web page, a
 *   blank tab or a scheme-less `host:port` address are refused before Chrome is asked, and the tab
 *   each names - `tabs_create` in its answer - is checked again after it (review round 2).
 * - **Which tab a call may touch.** Any call that names a tab - and `gif_recorder start`, which
 *   photographs the session's main tab - is refused before its runner when the tab is not on a web
 *   page or blank, and its `ok` answer is withheld when the tab is no longer on one once the call
 *   is done. Reading the address on both sides brackets the call - but not because a web page can
 *   never reach a local one: a page cannot *navigate* itself to `file:`/`chrome:`, yet session
 *   history can (the page's own `history.back()`, or the agent's `navigate` back, onto an entry the
 *   owner left there; review round 1). What keeps a tab from flipping to a local page and back
 *   around a picture is that the host runs one call per tab at a time, and that every call on a tab
 *   that is not a web page - `navigate` included - is refused here. So `PAGE_FREE_TOOLS` must never
 *   gain a tool that moves a tab between documents.
 * - **Recording frames**, which are taken after the call answered (008 FR-101), are bracketed the
 *   same way around each picture by `capture`.
 * - **The picture itself** is of the named tab and no other - checked where it is taken, for every
 *   session (`captureTab`, review round 1 CR-I1), because `captureVisibleTab` photographs a window.
 *
 * Panel sessions only. An outside agent connects from a terminal that already reads files, and its
 * calls are exactly what they were (rejected option B, R-569). The refusal is absolute: no consent
 * card is raised for it, which is why the check precedes everything that could raise one.
 */

/**
 * A web page, or a tab that has loaded nothing (`about:blank`, what `tabs_create` opens without a
 * url). A blank tab is reachable because it holds nothing to leak, and refusing it would refuse the
 * first call on every new tab. Everything else is not: `file:`, `view-source:` and `filesystem:` are
 * how the owner's files are shown, and `chrome:`, `chrome-untrusted:`, `devtools:`,
 * `chrome-extension:` and the other `about:` pages show the owner's history, downloads, settings or
 * this extension's own pages. A url that does not parse is not reachable either.
 */
export function isPanelReachableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return true;
  return parsed.protocol === "about:" && parsed.pathname === "blank";
}

/**
 * An address typed as `host:port` with no scheme (review round 1): `localhost:3000`,
 * `example.com:8080/x`. `new URL` reads the host name as the scheme, so the reachable-page rule would
 * refuse it, and telling the agent it asked for a local file would be false. Such an address goes on
 * to the navigation exactly as an outside agent's does.
 *
 * The exact shape (review round 2), read from the text and not from what `new URL` makes of it:
 * `localhost`, or a dotted name (two or more labels of letters, digits and hyphens), then `:`, then
 * one to five digits, then the end or a `/`, `?` or `#`. The dot is what keeps every scheme a browser
 * knows out of it - `file:3000` and `chrome:80` are those schemes, and a one-letter `C:` is a Windows
 * drive - and nothing but a path, query or fragment may follow the port (no `\`, no `@`).
 */
const HOST_PORT_ADDRESS = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):[0-9]{1,5}(?:[/?#]|$)/i;

/**
 * Where a panel agent may send a tab (review round 2: an allow-list again). A web page or a blank tab,
 * as for the tab a call touches, or the scheme-less `host:port` address above. Everything else is
 * refused with the local-page hint before Chrome is asked. Round 1's deny-list of schemes let
 * `C:/Windows/win.ini` through: `new URL` reads it as scheme `c:`, and Chrome's address fix-up opens
 * a drive spec as `file:///C:/…`. A share (`\\server\share`, `//server/share`) or a bare path does
 * not parse at all, and is refused for the same reason.
 *
 * Wherever the tab ends up is checked again after the call: `navigate` names its tab, and
 * `tabs_create`'s answer names the tab it made. A new tab still on `about:blank` when the call answers
 * (004/T167) and on a local page later is refused on every call after, by the check before each.
 */
export function isPanelDestination(url: string): boolean {
  return isPanelReachableUrl(url) || HOST_PORT_ADDRESS.test(url);
}

/**
 * #92 (owner decision 2026-12-03): what a panel agent's `tabs_context` row says of a tab the rule
 * above keeps it off. The agent cannot use such a tab, and its path or title may carry a name the
 * owner did not mean to share, so the row keeps the tab's id and browser facts and loses the rest.
 * `agentTabViewSchema` takes any string for both, so the contract needs no change; the address is
 * not a url on purpose, so nothing reads it as one.
 */
export const LOCAL_PAGE_URL = "(local page)";
export const LOCAL_PAGE_TITLE = "A local page";

/** The tools that send a tab somewhere by url; their destination is checked before Chrome is asked. */
const DESTINATION_TOOLS = new Set<AgentToolName>(["navigate", "tabs_create"]);

/**
 * The tools that name a tab without touching its page: listing tabs, and letting one go or closing
 * it. A session must still be able to give back a tab the owner took to a local page.
 */
const PAGE_FREE_TOOLS = new Set<AgentToolName>(["tabs_context", "tabs_release", "tabs_close"]);

/** The reads, refused as `not-readable` like FR-039's restricted page; every other tool `not-actionable`. */
const READ_TOOLS = new Set<AgentToolName>(["get_page_text", "read_page", "find", "screenshot", "read_console", "read_network"]);

export type PanelPageGuardDeps = {
  /** Whether the session is a side-panel conversation's (019 R-321); read per call. */
  isPanelSession(sessionId: string): boolean;
  /** The tab's committed address now, or `undefined` when Chrome no longer has the tab. */
  tabUrl(tabId: number): Promise<string | undefined>;
  mainTabId(sessionId: string): Promise<number | undefined>;
};

export type PanelPageGuard = {
  /** Synchronous, so an outside session's call goes on exactly as before - not one await added. */
  applies(sessionId: string): boolean;
  /** The refusal for a call that may not run, or `undefined`. Call only when `applies`. */
  before(request: AgentNativeRequest): Promise<AgentNativeResponse | undefined>;
  /** The answer, or the refusal that replaces it when the call left its tab off the web. */
  after(request: AgentNativeRequest, response: AgentNativeResponse): Promise<AgentNativeResponse>;
  /**
   * `tabs_context`'s answer with each tab this guard keeps the agent off listed without its address
   * and title (#92); any other answer, and a list with no such tab, is returned as it came. Call only
   * when `applies`. Synchronous: the rule needs only the address already in the row.
   */
  hideLocalTabs(request: AgentNativeRequest, response: AgentNativeResponse): AgentNativeResponse;
  /** One recording frame, taken only while the tab is a web page; `refused` otherwise. */
  capture<T>(tabId: number, take: () => Promise<T>, refused: T): Promise<T>;
};

/** The calls whose `ok` answer is a picture of the tab. */
function takesPicture(request: AgentNativeRequest): boolean {
  if (request.tool === "screenshot") return true;
  const action = (request.args as { action?: unknown }).action;
  return request.tool === "computer" && (action === "screenshot" || action === "zoom");
}

export function localPageRefusal(request: AgentNativeRequest): AgentNativeResponse {
  return {
    callId: request.callId,
    outcome: READ_TOOLS.has(request.tool) ? "not-readable" : "not-actionable",
    reason: "restricted-page",
    refusal: { reason: "restricted-page" },
    hint: LOCAL_PAGE_HINT,
  };
}

export function createPanelPageGuard(deps: PanelPageGuardDeps): PanelPageGuard {
  /** The tab whose page the call is about, or `undefined` for a call about no page. */
  async function pageTabOf(request: AgentNativeRequest): Promise<number | undefined> {
    if (PAGE_FREE_TOOLS.has(request.tool)) return undefined;
    const args = request.args as { tabId?: unknown; action?: unknown };
    if (typeof args.tabId === "number") return args.tabId;
    if (request.tabId !== undefined) return request.tabId;
    // The one tool that photographs a tab it does not name (008/T221).
    if (request.tool === "gif_recorder" && args.action === "start") return deps.mainTabId(request.sessionId);
    return undefined;
  }

  /**
   * The tab a `tabs_create` answer names (review round 2). Its request names no tab, so without this
   * the check after it had nothing to read: a destination Chrome turned into a local page - a form the
   * check before it does not know - is withheld by where the new tab is now.
   */
  function createdTabOf(request: AgentNativeRequest, response: AgentNativeResponse): number | undefined {
    if (request.tool !== "tabs_create") return undefined;
    const tabId = (response.result as { tabId?: unknown } | undefined)?.tabId;
    return typeof tabId === "number" ? tabId : undefined;
  }

  /**
   * Where the call's tab is now: off the web, on it, or gone. A tab Chrome no longer has is left to
   * its runner before the call; after it, it decides only whether a picture may go back.
   */
  async function pageOf(request: AgentNativeRequest, response?: AgentNativeResponse): Promise<"local" | "web" | "gone" | "none"> {
    const tabId = response === undefined ? await pageTabOf(request).catch(() => undefined) : createdTabOf(request, response);
    if (tabId === undefined) return "none";
    const url = await deps.tabUrl(tabId).catch(() => undefined);
    if (url === undefined) return "gone";
    return isPanelReachableUrl(url) ? "web" : "local";
  }

  /**
   * The sessions judged panel sessions so far (review round 1). Once a session was one, its calls and
   * its recording's frames stay covered even if its record is deleted or re-greeted without the
   * token while they run - the rule fails closed rather than turning a panel call into an outside one.
   */
  const panelSessions = new Set<string>();

  return {
    applies(sessionId) {
      if (panelSessions.has(sessionId)) return true;
      if (!deps.isPanelSession(sessionId)) return false;
      panelSessions.add(sessionId);
      return true;
    },

    async before(request) {
      if (DESTINATION_TOOLS.has(request.tool)) {
        const url = (request.args as { url?: unknown }).url;
        // No url is `navigate`'s history step (checked after it) or `tabs_create`'s blank tab.
        if (url !== undefined && (typeof url !== "string" || !isPanelDestination(url))) return localPageRefusal(request);
      }
      return (await pageOf(request)) === "local" ? localPageRefusal(request) : undefined;
    },

    async after(request, response) {
      // Only an `ok` answer carries anything of the page; a refusal or a failure is a code.
      if (response.outcome !== "ok") return response;
      const page = await pageOf(request, request.tool === "tabs_create" ? response : undefined);
      if (page === "local") return localPageRefusal(request);
      // A picture of a tab that is gone by now cannot be vouched for (review round 1, CR-I1): what
      // Chrome showed in its place is not the tab the call named. The photograph's own answer for it.
      if (page === "gone" && takesPicture(request)) return { callId: request.callId, outcome: "stale", reason: "tab-gone" };
      return response;
    },

    hideLocalTabs(request, response) {
      if (request.tool !== "tabs_context" || response.outcome !== "ok" || !Array.isArray(response.result)) return response;
      const rows = response.result as Array<{ url?: unknown }>;
      const local = (row: { url?: unknown }) => typeof row.url === "string" && !isPanelReachableUrl(row.url);
      if (!rows.some(local)) return response;
      return { ...response, result: rows.map((row) => (local(row) ? { ...row, url: LOCAL_PAGE_URL, title: LOCAL_PAGE_TITLE } : row)) };
    },

    async capture(tabId, take, refused) {
      const reachable = async () => {
        const url = await deps.tabUrl(tabId).catch(() => undefined);
        return url !== undefined && isPanelReachableUrl(url);
      };
      if (!(await reachable())) return refused;
      const taken = await take();
      return (await reachable()) ? taken : refused;
    },
  };
}
