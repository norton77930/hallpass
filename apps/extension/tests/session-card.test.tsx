import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentPanelCommandSchema, type AgentPanelState } from "@hallpass/contracts";
import { lookup } from "../src/locales/catalog.js";
import { activityText } from "../src/side-panel/agent/SessionCard.js";
import {
  IDLE,
  installAgentPort,
  project,
  renderShell,
  ui,
  uninstallAgentPort,
  type FakeAgentPort,
} from "./helpers/agent-shell-harness.js";

/**
 * 006/T191 — one card per live session (FR-087, US3).
 *
 * The card answers the owner's three questions about an agent at work - which agent, where, and
 * is it waiting on me - and offers the two things they can do about it. Stop and Release tabs are
 * sent for the session the card is about and no other, which is the whole reason there is a card
 * per session rather than one Stop for the browser.
 */
describe("T191 session card", () => {
  let port: FakeAgentPort;
  /** 036: the activity list's rows; the sites section is a list as well. */
  const activityRows = (node: HTMLElement): HTMLElement[] => [...node.querySelectorAll<HTMLElement>(".agent-session-activity > li")];
  const SESSIONS: AgentPanelState = {
    ...IDLE,
    paired: [
      ...IDLE.paired,
      { agentId: "agent-2", displayName: "Second Agent", origin: "stdio:local", acceptedAt: "2026-09-13T00:00:00.000Z" },
    ],
    sessions: [
      {
        sessionId: "session-a",
        agentId: "agent-1",
        tabs: [
          { tabId: 7, url: "https://shop.test/cart", title: "Cart - Shop", active: false, holder: "this" },
          { tabId: 8, url: "https://shop.test/pay", title: "Pay - Shop", active: false, holder: "this" },
        ],
        sites: ["shop.test"],
        state: "working",
        lastActivityAt: "2026-09-13T00:00:02.000Z",
      },
      {
        sessionId: "session-b",
        agentId: "agent-2",
        tabs: [{ tabId: 9, url: "https://docs.test/", title: "Docs", active: true, holder: "this" }],
        sites: ["docs.test", "api.test"],
        state: "waiting",
        lastActivityAt: "2026-09-13T00:00:01.000Z",
      },
    ],
  };

  beforeEach(() => {
    port = installAgentPort();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  const card = (sessionId: string): HTMLElement => {
    const node = document.querySelector(`[data-session-id="${sessionId}"]`);
    if (!(node instanceof HTMLElement)) throw new Error(`no card for ${sessionId}`);
    return node;
  };

  it("names the agent and the session, and lists the sites it holds tabs on - never a title", () => {
    renderShell();
    project(port, SESSIONS);

    const a = card("session-a");
    expect(a.textContent).toContain("Claude Code");
    // 036 FR-541, FR-545: the held tabs are counted in the state line and every site is named once, in its own section.
    expect(a.querySelector(".agent-session-tabs")?.textContent).toBe("2 tabs");
    expect([...a.querySelectorAll(".agent-session-site-name")].map((node) => node.textContent)).toEqual(["shop.test"]);
    expect(a.textContent).not.toContain("Cart - Shop");
    expect(a.textContent).not.toContain("https://shop.test/cart");
    const b = card("session-b");
    expect(b.textContent).toContain("Second Agent");
    expect(b.querySelector(".agent-session-tabs")?.textContent).toBe("1 tab");
    expect([...b.querySelectorAll(".agent-session-site-name")].map((node) => node.textContent)).toEqual(["docs.test", "api.test"]);
  });

  it("puts the separator before the tab count inside the element that clips, so the two go together", () => {
    // Issue #79 follow-on: when the count has no room it clipped alone and left a dangling "·".
    renderShell();
    project(port, SESSIONS);

    const sub = card("session-a").querySelector(".agent-session-sub");
    const part = sub?.querySelector(".agent-session-subtail");
    expect(part).toBeInstanceOf(HTMLElement);
    expect(part?.parentElement).toBe(sub);
    const separator = part?.querySelector(".agent-session-sep");
    expect(separator?.getAttribute("aria-hidden")).toBe("true");
    expect(separator?.nextElementSibling?.classList.contains("agent-session-tabs")).toBe(true);
    // The one separator that is left outside is the one between the state and the agent.
    expect(sub?.querySelectorAll(":scope > .agent-session-sep")).toHaveLength(1);
  });

  it("names each session by its own greeting, and falls back to the paired name only when the projection carries none", () => {
    // One agent id serves every MCP client on the machine (FR-087 follow-up, measured 2026-09-14):
    // two sessions of agent-1 are Cursor and Claude Code, and the paired record says only one name.
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        { sessionId: "session-a", agentId: "agent-1", agentName: "Cursor", tabs: [], sites: [], state: "working" },
        { sessionId: "session-c", agentId: "agent-1", tabs: [], sites: [], state: "working" },
      ],
    });

    expect(within(card("session-a")).getByRole("heading").textContent).toContain("Cursor");
    expect(within(card("session-a")).getByRole("heading").textContent).not.toContain("Claude Code");
    expect(within(card("session-c")).getByRole("heading").textContent).toContain("Claude Code");
  });

  it("says working or waiting for you, from the projection", () => {
    renderShell();
    project(port, SESSIONS);

    expect(card("session-a").textContent).toContain(ui("agent.session.working"));
    expect(card("session-b").textContent).toContain(ui("agent.session.waiting"));
    expect(card("session-a").getAttribute("data-session-state")).toBe("working");
    expect(card("session-b").getAttribute("data-session-state")).toBe("waiting");
  });

  it("stops exactly the session whose card was pressed", () => {
    renderShell();
    project(port, SESSIONS);

    fireEvent.click(within(card("session-b")).getByRole("button", { name: ui("agent.session.stop") }));

    expect(port.sent).toEqual([{ type: "ui.agent.session-stop", payload: { sessionId: "session-b" } }]);
    expect(agentPanelCommandSchema.safeParse(port.sent[0]).success).toBe(true);
  });

  it("releases exactly the session whose card was pressed", () => {
    renderShell();
    project(port, SESSIONS);

    fireEvent.click(
      within(card("session-a")).getByRole("button", { name: ui("agent.session.takeBack").replace("{n}", "2") }),
    );

    expect(port.sent).toEqual([{ type: "ui.agent.session-release", payload: { sessionId: "session-a" } }]);
    expect(agentPanelCommandSchema.safeParse(port.sent[0]).success).toBe(true);
  });

  /**
   * 014/T358 — 中斷 beside 停止 (FR-178).
   *
   * Three claims, and the third is the one that is easy to get wrong. The control names one
   * session, as every control on this card does. It reads as available exactly when the worker
   * says that session has a call in flight. And it is *pressable* either way: the count is a
   * picture that can be a moment old, so a press that finds nothing running says so rather than
   * doing nothing at all (US1 scenario 5).
   */
  it("interrupts exactly the session whose card was pressed, while it has a call in flight", () => {
    renderShell();
    project(port, {
      ...SESSIONS,
      sessions: [
        { ...SESSIONS.sessions[0]!, inFlight: 1 },
        { ...SESSIONS.sessions[1]!, inFlight: 0 },
      ],
    });

    const button = within(card("session-a")).getByRole("button", { name: ui("agent.session.interrupt") });
    expect(button.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(button);

    expect(port.sent).toEqual([{ type: "ui.agent.session-interrupt", payload: { sessionId: "session-a" } }]);
    expect(agentPanelCommandSchema.safeParse(port.sent[0]).success).toBe(true);
  });

  it("says nothing was running rather than sending a command, when the session is idle", () => {
    renderShell();
    project(port, {
      ...SESSIONS,
      sessions: [{ ...SESSIONS.sessions[0]!, inFlight: 0 }],
    });

    const idle = within(card("session-a")).getByRole("button", { name: ui("agent.session.interrupt") });
    expect(idle.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(idle);

    expect(port.sent, "a session with nothing running was sent an interrupt").toEqual([]);
    expect(card("session-a").textContent).toContain(ui("agent.session.nothingToInterrupt"));
  });

  it("reads a projection from before the count as nothing in flight", () => {
    renderShell();
    project(port, SESSIONS);

    const button = within(card("session-a")).getByRole("button", { name: ui("agent.session.interrupt") });
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });

  it("says a session holds no tabs rather than listing nothing", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [{ sessionId: "session-c", agentId: "agent-1", tabs: [], sites: [], state: "working" }],
    });

    // 036: nothing is held and nothing is known, so the line has no count and there is no sites section to be empty.
    expect(card("session-c").querySelector(".agent-session-tabs")).toBeNull();
    expect(card("session-c").querySelector(".agent-session-sites")).toBeNull();
    expect(within(card("session-c")).queryByRole("heading", { name: ui("agent.session.sitesTitle") })).toBeNull();
  });

  /**
   * 008/T222 — the recording line (FR-108, FR-109).
   *
   * Three states and one silence. A card says how many frames while the recording runs, says the
   * cap is reached when it is - because "waiting for export" is the thing the owner can act on -
   * and names the file after the recording is gone, which is the only trace left of it. A session
   * that never recorded says nothing at all: a line reading "no recording" would be a fact about
   * nothing on every card the owner ever sees.
   */
  it("says how a session's recording stands, and nothing when there is none", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          sessionId: "session-r",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          recording: { state: "recording", frames: 12, skipped: 0, full: false },
        },
        {
          sessionId: "session-f",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          recording: { state: "stopped", frames: 200, skipped: 0, full: true },
        },
        {
          sessionId: "session-e",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          recording: { state: "none", frames: 0, skipped: 0, full: false, lastExport: "TC-1234.gif" },
        },
        { sessionId: "session-n", agentId: "agent-1", tabs: [], sites: [], state: "working" },
      ],
    });

    expect(card("session-r").textContent).toContain(ui("agent.session.recording").replace("{frames}", "12"));
    expect(card("session-f").textContent).toContain(ui("agent.session.recordingFull").replace("{frames}", "200"));
    expect(card("session-e").textContent).toContain(
      ui("agent.session.recordingExported").replace("{filename}", "TC-1234.gif"),
    );
    expect(card("session-n").querySelector(".agent-session-recording")).toBeNull();
  });

  /**
   * 008/T227 — the card's activity list (FR-113, US3 scenario 1).
   *
   * Every dialog is recorded here whatever the mode decided, because the owner may be looking
   * elsewhere when one is answered in a moment. The page's words are shown as the page wrote them,
   * and the outcome beside them is the panel's own reviewed sentence - never the worker's English.
   */
  it("lists what happened on the session's tabs, newest first, with the page's own words", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          sessionId: "session-x",
          agentId: "agent-1",
          tabs: [],
          sites: ["shop.test"],
          state: "working",
          activity: [
            { at: 1_700_000_002_000, kind: "dialog", outcome: "accepted-chained", site: "shop.test", message: "Delete 3 orders?" },
            { at: 1_700_000_001_000, kind: "dialog", outcome: "dismissed", site: "shop.test", message: "Leave without saving?" },
          ],
        },
        { sessionId: "session-none", agentId: "agent-1", tabs: [], sites: [], state: "working" },
      ],
    });

    const items = activityRows(card("session-x"));
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain(
      ui("agent.activity.dialog").replace("{site}", "shop.test").replace("{message}", "Delete 3 orders?"),
    );
    expect(items[0]?.textContent).toContain(ui("agent.activity.accepted-chained"));
    expect(items[1]?.textContent).toContain(ui("agent.activity.dismissed"));
    // A session nothing has happened on says nothing: an empty list is a fact about nothing.
    expect(card("session-none").querySelector(".agent-session-activity")).toBeNull();
  });

  /**
   * 008/T230 (S4 review): two things can happen in the same millisecond and end the same way - a
   * page that opens two dialogs at once, answered in one turn - and the timestamp and the outcome
   * were the whole of the key. React then has two children claiming the same identity, which it
   * reports and which makes what the owner sees depend on the order they arrived in.
   */
  it("keeps two items of the same millisecond and outcome apart", () => {
    const complaints: string[] = [];
    const seen = console.error;
    console.error = (...args: unknown[]) => void complaints.push(String(args[0]));
    try {
      renderShell();
      project(port, {
        ...IDLE,
        sessions: [
          {
            sessionId: "session-k",
            agentId: "agent-1",
            tabs: [],
            sites: ["shop.test"],
            state: "working",
            activity: [
              { at: 1_700_000_004_000, kind: "dialog", outcome: "accepted", site: "shop.test", message: "First?" },
              { at: 1_700_000_004_000, kind: "dialog", outcome: "accepted", site: "shop.test", message: "Second?" },
            ],
          },
        ],
      });

      const items = activityRows(card("session-k"));
      expect(items).toHaveLength(2);
      expect(items[0]?.textContent).toContain("First?");
      expect(items[1]?.textContent).toContain("Second?");
      expect(complaints.join(" ")).not.toContain("same key");
    } finally {
      console.error = seen;
    }
  });

  /**
   * 008/T232 — a restore is not a dialog, and the card may not read it as one (FR-119).
   *
   * The worker sends the pieces (the state word) and the panel writes the sentence, as every other
   * line of this card does; without its own template the item would come out as the dialog
   * sentence with two empty holes in it.
   */
  it("says a window was given back, in the panel's own words", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          sessionId: "session-w",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          activity: [{ at: 1_700_000_003_000, kind: "restore", outcome: "restored", message: "maximized" }],
        },
      ],
    });

    const item = activityRows(card("session-w"))[0];
    expect(item?.textContent).toContain(
      ui("agent.activity.restore").replace("{state}", ui("agent.activity.windowMaximized")),
    );
    expect(item?.textContent).toContain(ui("agent.activity.restored"));
    expect(item?.textContent).not.toContain("{site}");
  });

  /**
   * 012/T308 — the emulated viewport, on the card (FR-159).
   *
   * The owner has no other way of knowing: the window is untouched and the page simply looks
   * different, so the line is what tells them a session is laying one of their tabs out at a size
   * it chose - and that it gave the page back. The worker sends `"WxH"`, the panel writes the
   * sentence, as it does for every other kind.
   */
  it("says a tab was given an emulated viewport, and that it was cleared", () => {
    const t = (key: string): string => lookup(key, "en-US");
    // The two templates, written from the pieces the worker sends: a size for the set and nothing
    // at all for the clear, which is a fact about the tab rather than about a size.
    expect(activityText({ at: 1_700_000_003_000, kind: "viewport", outcome: "set", message: "375x812" }, t)).toBe(
      "Viewport set to 375x812",
    );
    expect(activityText({ at: 1_700_000_004_000, kind: "viewport", outcome: "cleared" }, t)).toBe("Viewport cleared");

    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          sessionId: "session-v",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          activity: [
            { at: 1_700_000_004_000, kind: "viewport", outcome: "cleared" },
            { at: 1_700_000_003_000, kind: "viewport", outcome: "set", message: "375x812" },
          ],
        },
      ],
    });

    const items = activityRows(card("session-v"));
    expect(items[0]?.textContent).toContain("Viewport cleared");
    expect(items[1]?.textContent).toContain("Viewport set to 375x812");
    expect(items[1]?.textContent).not.toContain("{size}");
  });

  /** 014/T358 — the line for the step the owner ended themselves (FR-182). */
  it("says the owner interrupted a step", () => {
    const t = (key: string): string => lookup(key, "en-US");
    const INTERRUPTED = { at: 1_700_000_006_000, kind: "interrupt", outcome: "interrupted" } as const;
    // No site and no message: the owner pressed a control on this card, and what the step was is
    // not something the panel should claim to know afterwards.
    expect(activityText(INTERRUPTED, t)).toBe("You interrupted a step");

    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        { sessionId: "session-i", agentId: "agent-1", tabs: [], sites: [], state: "working", activity: [INTERRUPTED] },
      ],
    });

    const item = activityRows(card("session-i"))[0];
    // 036 FR-549: the row says what the owner did, with no outcome word under it.
    expect(item?.textContent).toContain(ui("agent.activity.interrupt"));
    expect(item?.querySelector(".agent-activity-result")).toBeNull();
  });

  /**
   * 032/T972 — one sentence per settled consent question (FR-494, contracts/activity-consent.md):
   * the question, the site, and where and how it was answered, from the panel's own keys.
   */
  it("says what was asked, about which site, where it was answered and what the answer was", () => {
    const en = (key: string): string => lookup(key, "en-US");
    const zh = (key: string): string => lookup(key, "zh-TW");
    const WIKI = "https://www.wikipedia.org";
    const consent = {
      at: 1_700_000_007_000,
      kind: "consent",
      site: WIKI,
      question: "effect",
      channel: "client",
      answer: "session",
    } as const;

    expect(activityText(consent, zh)).toBe(`頁面操作 · ${WIKI} · 允許這個工作階段（在終端機）`);
    expect(activityText(consent, en)).toBe(`Page actions · ${WIKI} · Allowed for this session in the terminal`);
    expect(
      activityText({ ...consent, question: "transition", site: "https://zh.wikipedia.org", channel: "none", answer: "timed-out" }, zh),
    ).toBe("換網站 · https://zh.wikipedia.org · 沒有回答（逾時）");
    expect(activityText({ ...consent, channel: "none", answer: "timed-out" }, en)).toBe(
      `Page actions · ${WIKI} · No answer (timed out)`,
    );
    expect(activityText({ ...consent, channel: "browser", answer: "deny" }, zh)).toBe(`頁面操作 · ${WIKI} · 拒絕（在 Chrome）`);
    expect(activityText({ ...consent, channel: "browser", answer: "always", question: "site-plan" }, en)).toBe(
      `Site plan · ${WIKI} · Always allowed in Chrome`,
    );
    // #88: a page-script answer says page scripts, in both languages, and a click still says page actions.
    const script = { ...consent, question: "script", site: "http://localhost:3001" } as const;
    expect(activityText(script, en)).toBe("Page scripts · http://localhost:3001 · Allowed for this session in the terminal");
    expect(activityText(script, zh)).toBe("頁面腳本 · http://localhost:3001 · 允許這個工作階段（在終端機）");
    expect(activityText({ ...script, question: "effect" }, en)).toContain("Page actions");
    for (const question of ["effect", "script", "diagnostics", "transition", "site-plan", "plan", "upload-directory", "dialog"] as const) {
      for (const answer of ["once", "session", "always", "deny"] as const) {
        for (const channel of ["client", "browser"] as const) {
          const line = activityText({ ...consent, question, channel, answer }, en);
          expect(line, `${question} ${channel} ${answer}`).not.toMatch(/[{}]/);
          expect(line).toContain(WIKI);
        }
      }
    }

    renderShell("zh-TW");
    project(port, {
      ...IDLE,
      sessions: [
        { sessionId: "session-c", agentId: "agent-1", tabs: [], sites: [], state: "working", activity: [consent] },
      ],
    });
    const item = activityRows(card("session-c"))[0];
    // 036 FR-549: the question and the site in the row, the answer as its result, and where it was given as a place.
    expect(item?.querySelector(".agent-activity-text")?.textContent).toBe("頁面操作 www.wikipedia.org");
    expect(item?.querySelector(".agent-activity-result")?.textContent).toBe("允許這個工作階段");
    expect(item?.querySelector(".agent-session-place")?.textContent).toBe("終端機");
  });

  it("does not read a kind it has no sentence for as a dialog", () => {
    const t = (key: string): string => lookup(key, "en-US");
    const dialog = activityText({ at: 1, kind: "dialog", outcome: "accepted", site: "a.test", message: "Sure?" }, t);
    expect(dialog).toBe("a.test says: Sure?");
    const unknown = activityText({ at: 1, kind: "future-kind", outcome: "accepted", site: "a.test", message: "x" } as never, t);
    expect(unknown).not.toBe(dialog);
    expect(unknown).not.toContain("says");
  });

  /**
   * 013/T337 — the picture a session put into the owner's page, on the card (FR-174).
   *
   * FR-174 asks for it beside the consent card: an upload the owner waved through in `skip-checks`
   * is over in a moment, and this line is the only trace of it afterwards. Two sentences, because
   * a file handed to a form and a file dropped on a page are two different things to read about;
   * the worker sends the delivery word and the host name, and the panel writes both sentences.
   */
  it("says a file was put into a form, and that a screenshot was dropped on a page", () => {
    const t = (key: string): string => lookup(key, "en-US");
    const DELIVERED = { at: 1_700_000_005_000, kind: "upload", outcome: "delivered" } as const;
    /**
     * 014/T385: the `input` sentence is no longer only a screenshot's.
     *
     * `file_upload` earns the same line now (FR-196), and it puts one of the owner's *own* files
     * into the form - so a sentence that said "Screenshot" would be the panel telling them
     * something that is not true about their own upload. The drop sentence keeps the word: only
     * `upload_image` can drop, and what it drops is always a picture this session took.
     */
    expect(activityText({ ...DELIVERED, site: "fixtures.test", message: "input" }, t)).toBe(
      "File put into a form on fixtures.test",
    );
    expect(activityText({ ...DELIVERED, site: "fixtures.test", message: "drop" }, t)).toBe(
      "Screenshot dropped on fixtures.test",
    );
    // A site the worker could not name leaves no hole: the panel has its own word for the page.
    expect(activityText({ ...DELIVERED, message: "drop" }, t)).toBe("Screenshot dropped on the page");

    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          sessionId: "session-u",
          agentId: "agent-1",
          tabs: [],
          sites: [],
          state: "working",
          activity: [{ ...DELIVERED, site: "fixtures.test", message: "input" }],
        },
      ],
    });

    const item = activityRows(card("session-u"))[0];
    expect(item?.textContent).toContain("File put into a form on fixtures.test");
    expect(item?.textContent).toContain(ui("agent.activity.delivered"));
    expect(item?.textContent).not.toContain("{site}");
  });

  it("renders the card in zh-TW without English", () => {
    renderShell("zh-TW");
    project(port, SESSIONS);

    expect(screen.getAllByRole("button", { name: "結束工作階段" })).toHaveLength(2);
    expect(screen.queryByText(ui("agent.session.working"))).toBeNull();
    expect(card("session-b").textContent).toContain("等你回答");
  });
});

/**
 * 016/T437 — a card the owner can read (US2, FR-225 – FR-234, contracts/panel.md).
 *
 * The 0.8.0 card titled a session with eight hex characters and always offered three buttons, one
 * of them greyed out. This one says which agent and which folder, when it started, what it holds,
 * what it is doing now - and offers only the controls that would do something. The id is still
 * there for the owner who is asked for it, folded under technical details and nowhere else.
 */
describe("016 T437 session card", () => {
  let port: FakeAgentPort;
  /** Local wall-clock times, so the expected `HH:mm` is the one the card computes in any zone. */
  const STARTED = new Date(2026, 8, 27, 14, 2, 0).toISOString();
  const NOW = new Date(2026, 8, 27, 15, 0, 0).getTime();
  const ago = (ms: number): string => new Date(NOW - ms).toISOString();
  const MINUTE = 60_000;
  const TWO_TABS = [
    { tabId: 7, url: "https://shop.test/cart", title: "Cart", active: false, holder: "this" as const },
    { tabId: 8, url: "https://localhost:3100/", title: "Dev", active: false, holder: "this" as const },
  ];
  const base = {
    sessionId: "0123abcd-4567-89ef-0123-456789abcdef",
    agentId: "agent-1",
    tabs: TWO_TABS,
    sites: ["shop.test", "localhost:3100"],
    state: "working" as const,
    inFlight: 1,
    startedAt: STARTED,
    lastActivityAt: ago(0),
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    port = installAgentPort();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
    vi.useRealTimers();
  });

  const only = (): HTMLElement => {
    const node = document.querySelector("[data-session-id]");
    if (!(node instanceof HTMLElement)) throw new Error("no card");
    return node;
  };

  it("titles the card with its folder, the agent in the state line, as inert text (T606 B3, 036 FR-541)", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...base, label: "shop-frontend" }] });

    expect(within(only()).getByRole("heading", { level: 2 }).textContent).toBe("shop-frontend");
    expect(only().querySelector(".agent-session-agent")?.textContent).toBe("Claude Code");
    // FR-544: when it started is on the quiet last line, not under the name.
    expect(only().querySelector(".agent-session-tech summary")?.textContent).toBe("14:02 · Technical details");
  });

  it("cuts a long folder name with an ellipsis and keeps the full text in the title", () => {
    const long = "報表工具-quarterly-reconciliation-archive-2026";
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...base, label: long }] });

    const heading = within(only()).getByRole("heading", { level: 2 });
    expect(heading.textContent).not.toContain(long);
    expect(heading.textContent).toContain("…");
    expect(heading.querySelector(`[title="${long}"]`)).not.toBeNull();
  });

  it("falls back to the agent for the title, and says the start on the last line, in both locales", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [base] });
    expect(within(only()).getByRole("heading", { level: 2 }).textContent).toBe("Claude Code");
    expect(only().querySelector(".agent-session-tech summary")?.textContent).toBe("14:02 · Technical details");
    cleanup();

    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [base] });
    expect(within(only()).getByRole("heading", { level: 2 }).textContent).toBe("Claude Code");
    expect(only().querySelector(".agent-session-tech summary")?.textContent).toBe("14:02 開始 · 技術資訊");
  });

  it("says what it holds as a count in the state line and every site once, or nothing, in both locales", () => {
    // 036 FR-541, FR-545: the count is in the line under the name; the sites are their own section.
    const labelled = { ...base, label: "shop-frontend" };
    const tabs = () => only().querySelector(".agent-session-tabs")?.textContent;
    const siteNames = () => [...only().querySelectorAll(".agent-session-site-name")].map((node) => node.textContent);
    renderShell();
    project(port, { ...IDLE, sessions: [labelled] });
    expect(tabs()).toBe("2 tabs");
    expect(siteNames()).toEqual(["shop.test", "localhost:3100"]);
    cleanup();

    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [labelled] });
    expect(tabs()).toBe("2 個分頁");
    expect(siteNames()).toEqual(["shop.test", "localhost:3100"]);
    expect(only().querySelector(".agent-session-section h3")?.textContent).toBe("網站與權限");
    cleanup();

    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [{ ...labelled, tabs: [], sites: [] }] });
    expect(tabs()).toBeUndefined();
    expect(siteNames()).toEqual([]);
    cleanup();

    renderShell();
    project(port, { ...IDLE, sessions: [{ ...labelled, tabs: [TWO_TABS[0]!], sites: ["shop.test"] }] });
    expect(tabs()).toBe("1 tab");
  });

  it("marks a site a tab is on, and a site only the plan covers with the plan mark alone", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [{ ...base, tabs: [TWO_TABS[0]!], sites: ["shop.test"], sitePlan: { origins: ["https://shop.test", "https://api.test"] } }],
    });
    const rows = [...only().querySelectorAll<HTMLElement>(".agent-session-sites > li")];
    expect(rows.map((row) => row.querySelector(".agent-session-site-name")?.textContent)).toEqual(["shop.test", "api.test"]);
    expect(rows[0]?.querySelector('[data-mark="tab"]')?.textContent).toBe("Tab here");
    expect(rows[0]?.querySelector('[data-mark="plan"]')?.textContent).toBe("In site plan");
    expect(rows[1]?.querySelector('[data-mark="tab"]')).toBeNull();
    expect(rows[1]?.querySelector('[data-mark="plan"]')?.textContent).toBe("In site plan");
  });

  it("says working, waiting for you, or idle with the last action, and marks a waiting card", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [base] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Working");

    project(port, { ...IDLE, sessions: [{ ...base, state: "waiting" }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Waiting for you");
    expect(only().getAttribute("data-session-state")).toBe("waiting");

    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(30_000) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Idle · just now");
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(12 * MINUTE) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Idle · 12 min ago");
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(75 * MINUTE) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Idle · 1 h 15 min ago");
  });

  it("marks a waiting or page-held card with the shared attention badge before its state word, and no other card (047 R-616)", () => {
    renderShell();
    const badge = () => only().querySelector<HTMLElement>(".agent-session-sub > .attention-mark");
    project(port, { ...IDLE, sessions: [base] });
    expect(badge()).toBeNull();

    project(port, { ...IDLE, sessions: [{ ...base, state: "waiting" }] });
    expect(badge()?.getAttribute("data-severity")).toBe("warning");
    expect(badge()?.nextElementSibling?.classList.contains("agent-session-state")).toBe(true);

    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, heldAt: ago(MINUTE) }] });
    expect(badge()?.getAttribute("data-severity")).toBe("warning");

    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(12 * MINUTE) }] });
    expect(badge()).toBeNull();
  });

  it("says the three states and the last action in zh-TW", () => {
    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [base] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("正在操作");
    project(port, { ...IDLE, sessions: [{ ...base, state: "waiting" }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("等你回答");
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(10_000) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("待命中 · 剛剛");
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(12 * MINUTE) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("待命中 · 12 分鐘前");
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(75 * MINUTE) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("待命中 · 1 小時 15 分鐘前");
  });

  it("moves the last action on once a minute without a new projection", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, lastActivityAt: ago(30_000) }] });
    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Idle · just now");

    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });

    expect(only().querySelector(".agent-session-state")?.textContent).toBe("Idle · 1 min ago");
    expect(port.sent, "the clock is the panel's own; it asks the worker for nothing").toEqual([]);
  });

  it("shows the session id under technical details and nowhere else, in both locales", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...base, label: "hallpass" }] });

    const details = only().querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("14:02 · Technical details");
    expect(details?.textContent).toContain(`Session ID: ${base.sessionId}`);
    const rest = only().cloneNode(true) as HTMLElement;
    rest.querySelector("details")?.remove();
    expect(rest.textContent).not.toContain(base.sessionId);
    expect(rest.textContent).not.toContain(base.sessionId.slice(-8));
    cleanup();

    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [base] });
    expect(only().querySelector("details summary")?.textContent).toBe("14:02 開始 · 技術資訊");
    expect(only().querySelector("details")?.textContent).toContain(`工作階段 ID：${base.sessionId}`);
  });

  it("offers only the controls that would do something: the primary action in the header, the rest in the footer", () => {
    // The open/fold press is the title; the other button in the header is the primary action.
    const header = () =>
      within(only().querySelector<HTMLElement>(".agent-session-head")!)
        .queryAllByRole("button")
        .filter((button) => !button.classList.contains("agent-session-toggle"))
        .map((button) => button.textContent);
    const footer = () => within(only().querySelector<HTMLElement>(".agent-session-foot")!).getAllByRole("button").map((button) => button.textContent);
    renderShell();
    project(port, { ...IDLE, sessions: [base] });
    expect(header()).toEqual(["Interrupt"]);
    expect(footer()).toEqual(["Take back tabs (2)", "End session"]);

    project(port, { ...IDLE, sessions: [{ ...base, state: "waiting", tabs: [TWO_TABS[0]!] }] });
    expect(header()).toEqual(["Answer"]);
    expect(footer()).toEqual(["Take back tabs (1)", "End session"]);

    project(port, { ...IDLE, sessions: [{ ...base, state: "idle", inFlight: 0, tabs: [], sites: [] }] });
    expect(header()).toEqual([]);
    expect(footer()).toEqual(["End session"]);
  });

  it("names the controls in zh-TW", () => {
    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [base] });
    expect(within(only().querySelector<HTMLElement>(".agent-session-head")!).getByRole("button", { name: "中斷" })).toBeTruthy();
    expect(
      within(only().querySelector<HTMLElement>(".agent-session-foot")!).getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["收回分頁（2）", "結束工作階段"]);
  });

  it("ends and takes back tabs for exactly this session", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [base] });

    fireEvent.click(within(only()).getByRole("button", { name: "End session" }));
    fireEvent.click(within(only()).getByRole("button", { name: "Take back tabs (2)" }));

    expect(port.sent).toEqual([
      { type: "ui.agent.session-stop", payload: { sessionId: base.sessionId } },
      { type: "ui.agent.session-release", payload: { sessionId: base.sessionId } },
    ]);
  });

  it.each(["cyan", "green", "purple", "pink", "orange", "grey", "blue"] as const)(
    "draws a %s bar",
    (colour) => {
      renderShell();
      project(port, { ...IDLE, sessions: [{ ...base, colour }] });

      const bar = only().querySelector(".agent-session-bar");
      expect(bar?.getAttribute("data-colour")).toBe(colour);
      expect(bar?.getAttribute("aria-hidden")).toBe("true");
    },
  );

  it("draws no bar for a session the worker gave no colour", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [base] });

    expect(only().querySelector(".agent-session-bar")).toBeNull();
  });

  it("styles a waiting card's border and each bar from tokens, light and dark", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../src/side-panel/agent/agent.css"), "utf8");
    const tokens = readFileSync(resolve(here, "../src/side-panel/agent/tokens.css"), "utf8");
    // 036 FR-553, 047 FR-684: a card that needs the owner is outlined in the warning token, a 1 px edge and no ring.
    expect(css).toMatch(/\.agent-session\[data-attention="true"\]\s*\{[^}]*border-color:\s*var\(--warn\)/);
    expect(css.match(/\.agent-session\[data-attention="true"\]\s*\{[^}]*\}/)?.[0]).not.toMatch(/box-shadow/);
    const dark = tokens.indexOf("@media (prefers-color-scheme: dark)");
    for (const colour of ["cyan", "green", "purple", "pink", "orange", "grey", "blue"]) {
      expect(css).toMatch(new RegExp(`\\[data-colour="${colour}"\\]\\s*\\{[^}]*var\\(--group-${colour}\\)`));
      expect(tokens.slice(0, dark)).toMatch(new RegExp(`--group-${colour}:\\s*#[0-9a-f]{6};`));
      expect(tokens.slice(dark)).toMatch(new RegExp(`--group-${colour}:\\s*#[0-9a-f]{6};`));
    }
  });

  it("never lets the shell's column squeeze a card to nothing", () => {
    // Measured on the real panel 2026-09-27: with a question card and the site list in the same
    // column, both session cards rendered 0 px tall - a flex item whose overflow is not visible has
    // no content-based minimum height, so the column shrank it away. jsdom cannot lay out, so the
    // rule itself is the check.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../src/side-panel/agent/agent.css"), "utf8");
    expect(css).toMatch(/\.agent-shell \.agent-session\s*\{[^}]*flex-shrink:\s*0/);
  });

  it("keeps the agent's name whole on the header's second line and lets the tab count give way first", () => {
    // Issue #79: at the panel's default width "Claude Code" was cut to "Claud…" in en-US because the agent
    // name was the one flex item allowed to shrink. jsdom cannot lay out, so the rules that decide it are the check.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../src/side-panel/agent/agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string): string => {
      const found = css.match(new RegExp(`${selector.replace(/[.>]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
      if (found === null) throw new Error(`no rule for ${selector}`);
      return found[1] ?? "";
    };
    // The count of held tabs is what gives way first, ending in an ellipsis rather than a hard cut: its
    // shrink factor dwarfs the name's, so the name keeps its width while the count has any left.
    const tabs = rule(".agent-session-sub > .agent-session-subtail");
    const tabsShrink = Number(/flex:\s*0 (\d+) auto/.exec(tabs)?.[1]);
    expect(tabsShrink).toBeGreaterThanOrEqual(1000);
    expect(tabs).toMatch(/min-width:\s*0/);
    expect(tabs).toMatch(/text-overflow:\s*ellipsis/);
    // 047 (S5a capture, retheme-panel-narrow-320): with the attention badge on the same line, a name that
    // could not shrink was cut hard by the line ("· Clau"). Once the count is gone the name itself
    // shrinks and ends in an ellipsis - never a hard cut.
    const name = rule(".agent-session-sub > .agent-session-agent");
    expect(name).toMatch(/flex:\s*0 1 auto/);
    expect(name).toMatch(/min-width:\s*0/);
    expect(name).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("runs the header's second line under the primary action, so it has the card's whole inner width", () => {
    // 047 acceptance (047-final2/retheme-panel-sessions-en-light, 360 px): with the line beside the action
    // button, "Waiting for you · Claude Co…" cut the agent's name - issue #79 again. The button belongs
    // to the name row; the line below spans to the card's right edge. jsdom cannot lay out, so the rules are the check.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../src/side-panel/agent/agent.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string): string => {
      const found = css.match(new RegExp(`(?:^|\\n|\\})\\s*${selector.replace(/[.>]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
      if (found === null) throw new Error(`no rule for ${selector}`);
      return found[1] ?? "";
    };
    // One grid for the header: chevron, colour bar, name, action. The block that opens and folds spans it
    // and lays its children on the same tracks.
    const head = rule(".agent-session-head");
    expect(head).toMatch(/display:\s*grid/);
    expect(head).toMatch(/grid-template-columns:\s*16px auto minmax\(0,\s*1fr\) auto/);
    const main = rule(".agent-session-headmain");
    expect(main).toMatch(/grid-column:\s*1 \/ -1/);
    expect(main).toMatch(/grid-template-columns:\s*subgrid/);
    expect(main).toMatch(/grid-template-rows:\s*subgrid/);
    // The action sits on the name row, above the stretched open/fold press.
    const primary = rule(".agent-shell .agent-session-primary");
    expect(primary).toMatch(/grid-column:\s*4/);
    expect(primary).toMatch(/grid-row:\s*1/);
    expect(primary).toMatch(/z-index:\s*1/);
    // The line under it runs to the last track.
    expect(rule(".agent-shell .agent-session-sub")).toMatch(/grid-column:\s*3 \/ -1/);
  });
});

/**
 * 017/T484 — the session's active site plan, on its card (FR-259, FR-263, FR-264, R-252).
 *
 * Revocation lives where the grant is visible: a card that holds a plan says how many sites it
 * covers, unfolds to the list, and has a control that ends it at once while the session goes on.
 */
describe("017 T484 session card site plan", () => {
  let port: FakeAgentPort;
  const ORIGINS = ["https://shop.test", "https://docs.test:8443", "https://api.test"];
  const SESSION = {
    sessionId: "session-p",
    agentId: "agent-1",
    tabs: [],
    sites: [],
    state: "working" as const,
    inFlight: 0,
    lastActivityAt: "2026-09-13T00:00:02.000Z",
  };
  const only = (): HTMLElement => {
    const node = document.querySelector("[data-session-id]");
    if (!(node instanceof HTMLElement)) throw new Error("no card");
    return node;
  };
  const activityRows = (node: HTMLElement): HTMLElement[] => [...node.querySelectorAll<HTMLElement>(".agent-session-activity > li")];

  beforeEach(() => {
    port = installAgentPort();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  it("shows nothing about a plan while the session has none", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [SESSION] });
    expect(only().querySelector('[data-mark="plan"]')).toBeNull();
    expect(within(only()).queryByRole("button", { name: ui("agent.session.sitePlanWithdraw") })).toBeNull();
    expect(only().textContent).not.toContain("Site plan");
  });

  it("lists the plan's sites in the sites section, marked as in the plan, with Withdraw on the section title", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...SESSION, sitePlan: { origins: ORIGINS } }] });

    const rows = [...only().querySelectorAll<HTMLElement>(".agent-session-sites > li")];
    expect(rows.map((row) => row.querySelector(".agent-session-site-name")?.textContent)).toEqual([
      "shop.test",
      "docs.test:8443",
      "api.test",
    ]);
    for (const row of rows) expect(row.querySelector('[data-mark="plan"]')?.textContent).toBe("In site plan");
    // Withdraw sits on the section's title line, once, and not on any site row.
    const head = only().querySelector<HTMLElement>(".agent-session-section-head")!;
    expect(within(head).getByRole("button", { name: ui("agent.session.sitePlanWithdraw") })).toBeTruthy();
    expect(within(only()).getAllByRole("button", { name: ui("agent.session.sitePlanWithdraw") })).toHaveLength(1);

    // 017 follow-up: an IDN origin is listed in both forms.
    project(port, { ...IDLE, sessions: [{ ...SESSION, sitePlan: { origins: ["https://xn--r8jz45g.jp"] } }] });
    expect(only().querySelector(".agent-session-site-name")?.textContent).toBe("例え.jp (xn--r8jz45g.jp)");
  });

  it("withdraws the plan of exactly this session", () => {
    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        { ...SESSION, sitePlan: { origins: ORIGINS } },
        { ...SESSION, sessionId: "session-q", sitePlan: { origins: [ORIGINS[0] as string] } },
      ],
    });
    const card = document.querySelector<HTMLElement>('[data-session-id="session-p"]') as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: ui("agent.session.sitePlanWithdraw") }));

    expect(port.sent).toEqual([{ type: "ui.agent.site-plan-withdraw", payload: { sessionId: "session-p" } }]);
    expect(agentPanelCommandSchema.safeParse(port.sent[0]).success).toBe(true);
  });

  it("writes the activity sentence from the site count, with the outcome word", () => {
    const t = (key: string): string => lookup(key, "en-US");
    const item = (message: string) => ({ at: 1_700_000_007_000, kind: "site-plan", outcome: "approved", message }) as const;
    expect(activityText(item("3"), t)).toBe("Site plan for 3 sites");
    expect(activityText(item("1"), t)).toBe("Site plan for 1 site");
    expect(lookup("agent.activity.sitePlan", "zh-TW")).toMatch(/[一-鿿]/);

    renderShell();
    project(port, {
      ...IDLE,
      sessions: [
        {
          ...SESSION,
          activity: [
            { at: 1_700_000_009_000, kind: "site-plan", outcome: "withdrawn", message: "3" },
            { at: 1_700_000_008_000, kind: "site-plan", outcome: "replaced", message: "2" },
            { at: 1_700_000_007_000, kind: "site-plan", outcome: "approved", message: "3" },
            { at: 1_700_000_006_000, kind: "site-plan", outcome: "ended", message: "2" },
          ],
        },
      ],
    });
    const text = (entry: HTMLElement): string => entry.querySelector(".agent-activity-text")?.textContent ?? "";
    // The newest three show first (FR-550); the rest are one press away.
    expect(activityRows(only()).map((entry) => `${text(entry)} ${entry.querySelector(".agent-activity-result")?.textContent}`)).toEqual([
      `Site plan for 3 sites ${ui("agent.activity.withdrawn")}`,
      `Site plan for 2 sites ${ui("agent.activity.replaced")}`,
      `Site plan for 3 sites ${ui("agent.activity.approved")}`,
    ]);
    fireEvent.click(within(only()).getByRole("button", { name: ui("agent.session.showAll").replace("{n}", "4") }));
    const lines = activityRows(only()).map((entry) => `${text(entry)} ${entry.querySelector(".agent-activity-result")?.textContent}`);
    expect(lines).toEqual([
      `Site plan for 3 sites ${ui("agent.activity.withdrawn")}`,
      `Site plan for 2 sites ${ui("agent.activity.replaced")}`,
      `Site plan for 3 sites ${ui("agent.activity.approved")}`,
      `Site plan for 2 sites ${ui("agent.activity.ended")}`,
    ]);
  });

  it("renders the withdraw control and the plan mark in zh-TW", () => {
    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [{ ...SESSION, sitePlan: { origins: ORIGINS } }] });
    expect(within(only()).getByRole("button", { name: lookup("agent.session.sitePlanWithdraw", "zh-TW") })).toBeTruthy();
    expect(only().querySelector('[data-mark="plan"]')?.textContent).toBe(lookup("agent.session.markPlan", "zh-TW"));
  });
});

/**
 * 031 T925 (FR-475, R-458) — the session card lists the "This session" answers the owner gave it,
 * one line each: the site, what was allowed, that it lasts for this session, and where it was given.
 */
describe("031 T925 session card grants", () => {
  let port: FakeAgentPort;
  const SESSION = {
    sessionId: "session-g",
    agentId: "agent-1",
    tabs: [],
    sites: [],
    state: "working" as const,
    inFlight: 0,
    lastActivityAt: "2026-09-13T00:00:02.000Z",
  };
  const only = (): HTMLElement => {
    const node = document.querySelector("[data-session-id]");
    if (!(node instanceof HTMLElement)) throw new Error("no card");
    return node;
  };
  const GRANTS = [
    { site: "https://shop.test", kind: "page-actions" as const, source: "client" as const },
    { site: "https://docs.test:8443", kind: "diagnostics" as const, source: "browser" as const },
  ];

  beforeEach(() => {
    port = installAgentPort();
  });

  afterEach(() => {
    cleanup();
    uninstallAgentPort();
  });

  it("renders no grants when the session holds none", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [SESSION] });
    expect(only().querySelector(".agent-session-grant")).toBeNull();
  });

  it("puts each grant on its site's row with what was allowed and where it was given", () => {
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...SESSION, grants: GRANTS }] });
    const rows = [...only().querySelectorAll<HTMLElement>(".agent-session-sites > li")];
    expect(rows.map((row) => row.querySelector(".agent-session-site-name")?.textContent)).toEqual(["shop.test", "docs.test:8443"]);
    const grant = (row: HTMLElement | undefined): string | null | undefined => row?.querySelector(".agent-session-grant")?.textContent;
    expect(grant(rows[0])).toBe("page actions" + "Terminal");
    expect(grant(rows[1])).toBe("diagnostics" + "Chrome");
    // FR-547: where it was given is also a tooltip on the icon.
    expect(rows[0]?.querySelector(".agent-session-place")?.getAttribute("title")).toBe(
      ui("agent.session.grantPlace").replace("{place}", ui("agent.session.place.client")),
    );
  });

  it("says the same in zh-TW", () => {
    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [{ ...SESSION, grants: GRANTS }] });
    const grants = [...only().querySelectorAll(".agent-session-grant")].map((entry) => entry.textContent ?? "");
    expect(grants[0]).toContain("終端機");
    expect(grants[1]).toContain("Chrome");
    expect(grants.join("")).not.toMatch(/terminal|this session|page actions/);
  });

  // 043 T1212 (FR-628, R-583): a scripts grant is its own line, with where it was given.
  it("shows a scripts grant as its own line beside a page-actions grant on the same site", () => {
    const LOCAL = "http://localhost:3001";
    const local = [
      { site: LOCAL, kind: "page-actions" as const, source: "browser" as const },
      { site: LOCAL, kind: "scripts" as const, source: "client" as const },
    ];
    renderShell();
    project(port, { ...IDLE, sessions: [{ ...SESSION, grants: local }] });
    const rows = [...only().querySelectorAll<HTMLElement>(".agent-session-sites > li")];
    expect(rows).toHaveLength(1);
    const lines = [...(rows[0]?.querySelectorAll(".agent-session-grant") ?? [])].map((entry) => entry.textContent);
    expect(lines).toEqual(["page actions" + "Chrome", "page scripts" + "Terminal"]);
    cleanup();

    renderShell("zh-TW");
    project(port, { ...IDLE, sessions: [{ ...SESSION, grants: local }] });
    const zh = [...only().querySelectorAll(".agent-session-grant")].map((entry) => entry.textContent ?? "");
    expect(zh[1]).toBe("頁面腳本" + "終端機");
  });
});
