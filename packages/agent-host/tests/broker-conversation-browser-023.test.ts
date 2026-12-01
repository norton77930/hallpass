import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { panelAgentEntry, type ConversationAgent, type ConversationEvent, type PanelAgentEntry } from "@hallpass/contracts";
import { injectTestAgentEntry } from "../src/broker/agents.js";
import { CONVERSATION_IDLE_MS } from "../src/broker/conversation.js";
import { fakeBrowserAccess, poolHarness, waitFor, type PoolHarnessOptions } from "./conversation-harness.js";

/**
 * 023 T714 (R-365, D-023-2, FR-364, FR-374): whether an agent took Hallpass's browser tools. The worker
 * says when a conversation's `hallpass` server greets (`conversation-browser-attached`, handed to the
 * pool as `browserAttached`). An agent whose entry says it starts its servers before it answers
 * `session/new` / `session/load` (it was Hermes; 044: an injected entry stands in) did not take them
 * when no greeting came 10 s after that: one `browser-tools-missing` notice per conversation - a later
 * run does not say it again. An agent whose entry takes no browser tools (042: DeepSeek is retired; an
 * injected fetched entry stands in) hears the notice at once. Usher is not checked (no false alarms).
 * Without a browser connection nothing was offered, so nothing is missing.
 */

const harnesses: Awaited<ReturnType<typeof poolHarness>>[] = [];
let undo: (() => void) | undefined;
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.cleanup();
  undo?.();
  undo = undefined;
});

async function setup(options: PoolHarnessOptions = {}, browser = true) {
  const fake = fakeBrowserAccess();
  const h = await poolHarness({ ...(browser ? { browser: fake.access } : {}), ...options });
  harnesses.push(h);
  return { h, grants: fake.grants };
}

const browserNotices = (h: Awaited<ReturnType<typeof poolHarness>>, id: string) =>
  h.rec
    .of(id)
    .map((entry) => entry.event)
    .filter((event): event is Extract<ConversationEvent, { type: "notice" }> => event.type === "notice" && event.code === "browser-tools-missing");

const TEN_SECONDS = 10_000;
const BOUNDARY_MARGIN = 2_000;

/**
 * 044: no shipped entry checks the greeting any more (Hermes did); an injected one - Usher's data with
 * the `checksBrowserTools` host hook - drives the generic check (042 T1145).
 */
const CHECKING = "checking-test" as ConversationAgent;
function injectChecking(): () => void {
  const { retired: _retired, ...usher } = panelAgentEntry("usher");
  return injectTestAgentEntry({ ...usher, id: CHECKING, names: { "en-US": "Checking Test", "zh-TW": "Checking Test" } }, { checksBrowserTools: true });
}

describe("023 T714 an agent that starts its servers first: a greeting within 10 s, or one notice", () => {
  beforeEach(() => {
    undo = injectChecking();
  });

  it("says nothing when the conversation's server greeted", async () => {
    const { h } = await setup();
    const id = await h.start(CHECKING);
    h.pool.browserAttached(id);
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });

  it("says nothing when the greeting came before the session existed", async () => {
    const { h, grants } = await setup({ env: { FAKE_ACP_NEW_DELAY_MS: "400" } });
    const starting = h.pool.start(CHECKING, { kind: "scratch" });
    await waitFor(() => grants.some((grant) => grant.token !== null), "the run's token");
    h.pool.browserAttached(grants[0]!.conversationId);
    const started = await starting;
    if (!started.ok) throw new Error(`start failed: ${started.error.code}`);
    const id = started.value!.conversationId;
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });

  it("says browser-tools-missing once, 10 s after session/new, and not again later", async () => {
    const { h } = await setup();
    const id = await h.start(CHECKING);
    // TestClock keeps real time under its offset, so the real milliseconds since session/new count
    // too: a 1 ms boundary fails on a slow machine (macOS CI 0.18.0). A 2 s margin keeps the claim.
    h.clock.advance(TEN_SECONDS - BOUNDARY_MARGIN);
    expect(browserNotices(h, id)).toEqual([]);
    h.clock.advance(BOUNDARY_MARGIN);
    const notices = browserNotices(h, id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "notice", code: "browser-tools-missing", agent: CHECKING });

    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toHaveLength(1);
  });

  it("checks again after session/load, once per conversation", async () => {
    const { h } = await setup();
    const id = await h.start(CHECKING);
    h.pool.browserAttached(id);
    // The idle limit ends the run; opening the conversation continues it with session/load.
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h.pool.state(id) === "stopped", "the idle stop");
    expect(await h.pool.open(id)).toEqual({ ok: true });
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toHaveLength(1);
  });

  it("says nothing when the run ended before the 10 s were up", async () => {
    const { h } = await setup();
    const id = await h.start(CHECKING);
    expect(await h.pool.send(id, "crash")).toEqual({ ok: true });
    await waitFor(() => h.pool.state(id) === "crashed", "the crash");
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });

  it("says nothing when the owner withdrew the browser before the 10 s were up", async () => {
    const { h } = await setup();
    const id = await h.start(CHECKING);
    h.pool.revokeBrowserTokens();
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });

  it("says nothing without a browser connection (no tools were offered)", async () => {
    const { h } = await setup({}, false);
    const id = await h.start(CHECKING);
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });
});

/** A fetched entry that takes no browser tools (042 R-559: `takesBrowserTools: false`). */
const NO_TOOLS = "no-tools-test" as ConversationAgent;
const NO_TOOLS_ENTRY: PanelAgentEntry = {
  id: NO_TOOLS,
  names: { "en-US": "No Tools Test", "zh-TW": "No Tools Test" },
  notes: { "en-US": [], "zh-TW": [] },
  mark: "N",
  obtain: { kind: "fetched", package: "@example/no-tools-test", version: "1.0.0", downloadSize: "1 MB", installTimeoutMs: 60_000 },
  start: { launchArgs: ["acp"], expectedAccepts: { image: true, context: false } },
  continueWith: "load",
  lock: { kind: "browser-only-by-build" },
  takesBrowserTools: false,
  signIn: { check: "none", nextStep: { "en-US": "Sign in.", "zh-TW": "Sign in." } },
};

describe("023 T714 an agent that takes no browser tools: the notice at once", () => {
  it("comes with the start, without waiting, and once", async () => {
    undo = injectTestAgentEntry(NO_TOOLS_ENTRY);
    const { h } = await setup();
    const id = await h.start(NO_TOOLS);
    const notices = browserNotices(h, id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "notice", code: "browser-tools-missing", agent: NO_TOOLS });
    // The injected id is no contract agent id, so the event is not checked against the schema here.
    expect(notices[0]!.text).toMatch(/No Tools Test/u);
    h.pool.browserAttached(id);
    h.clock.advance(TEN_SECONDS);
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h.pool.state(id) === "stopped", "the idle stop");
    expect(await h.pool.open(id)).toEqual({ ok: true });
    expect(browserNotices(h, id)).toHaveLength(1);
  });
});

describe("023 T714 an agent whose entry does not check is not checked (FR-374)", () => {
  it.each<ConversationAgent>(["usher"])("%s: never a notice", async (agent) => {
    const { h } = await setup();
    const id = await h.start(agent);
    h.clock.advance(TEN_SECONDS);
    expect(browserNotices(h, id)).toEqual([]);
  });

  it("a greeting for a conversation this pool does not know is ignored", async () => {
    const { h } = await setup();
    expect(() => h.pool.browserAttached("no-such-conversation")).not.toThrow();
  });
});
