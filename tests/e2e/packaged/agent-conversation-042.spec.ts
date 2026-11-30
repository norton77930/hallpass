import { execFile } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import { hostDataDirectory } from "@hallpass/agent-host";
import { conversationEntrySchema } from "@hallpass/contracts";
import { agentNameOf } from "../../../apps/extension/src/agent-entries.js";
import { lookup } from "../../../apps/extension/src/locales/catalog.js";
import { openSettingsPage, settingsPages } from "../fixtures/settings-page-driver.js";
import { copyFor, localeFromEnv, openSidePanel, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, readLiveBrowserRecords, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

/**
 * 042 T1176 - the packaged fake-agent gate (quickstart "Fake-agent packaged gate", five gates, one test each):
 *
 * 1. a permission request for `hallpass - get_page_text (MCP)` is answered without a card; the row shows (R-555);
 * 2. a permission request for a tool that is not a browser tool is refused, the row says so, the tool does not run;
 * 3. a click on an `ask` site raises Hallpass's own consent card, exactly one (SC-274, FR-605);
 * 4. two calls on one tab at once both complete, in order, neither answered busy (SC-275, FR-606);
 * 5. a stored Codex conversation is listed with its title and date; opened, it shows no messages and no loading
 *    state, and the composer is replaced by the explanation and the MCP-route link (SC-273, as reworded 2026-11-22).
 *
 * The acceptance gates it closes are fake-gate-permission (1, 2), fake-gate-consent-single (3), fake-gate-queue (4)
 * and fake-gate-retired (5) of `.claude/acceptance/042-browser-only-agents.json`.
 *
 * The fake ACP agent (`tests/harness/fake-acp-agent.ts`) stands in for the owner's agent, set up the way
 * `agent-conversation.spec.ts` sets it up: under `HALLPASS_TEST_MODE=1` the browser's relay starts the broker with
 * `HALLPASS_BROKER_TEST_AGENT` (a JSON argv), and the broker, the fake and this runner must share the private
 * `LOCALAPPDATA` and the `FAKE_ACP_LOG` / `FAKE_ACP_STORE` files. Every claim is read off the rendered side panel
 * (through its own CDP session), the fixture page, the host's files under the shared `LOCALAPPDATA`, or the fake's
 * request log - never off a worker internal. The fixture pages are the test pages at https://localhost:19443.
 *
 * Each test saves one panel screenshot into its own output directory under the run's `test-results/<run-id>/`,
 * named by the gate id.
 *
 * Attach mode only.
 */
const locale = localeFromEnv();
const copy = copyFor(locale);
const ui = (key: string): string => lookup(key, locale);
const agentName = (agent: string): string => agentNameOf(agent, locale);
const SITE = "https://localhost:19443";
const execFileAsync = promisify(execFile);
const FAKE_LOG = process.env.FAKE_ACP_LOG;
const FAKE_STORE = process.env.FAKE_ACP_STORE;
const CLAUDE_CODE = agentName("claude-code");

const configured =
  Boolean(process.env.HALLPASS_CDP_ENDPOINT) &&
  process.env.HALLPASS_TEST_MODE === "1" &&
  Boolean(process.env.HALLPASS_BROKER_TEST_AGENT) &&
  Boolean(FAKE_LOG) &&
  Boolean(FAKE_STORE);
const SKIP_REASON =
  "attach mode with the fake agent: HALLPASS_CDP_ENDPOINT, HALLPASS_TEST_MODE=1, HALLPASS_BROKER_TEST_AGENT, " +
  "FAKE_ACP_LOG and FAKE_ACP_STORE, set alike for the browser under test and this runner";

// The next test's broker starts at its fixture reset and reads the index then: leave it nothing.
test.afterEach(async () => {
  if (!configured) return;
  await stopBrokers();
  await clearHostFiles();
});

type FakeLogLine = { method?: string; event?: string; params?: Record<string, unknown>; [key: string]: unknown };
type ActionRow = { title: string; status: string | null; reason: string | null; reasonWords: string | null };

test.describe("042 browser-only panel agents - the fake-agent gate (T1176)", () => {
  test.skip(!configured, SKIP_REASON);

  test("gate 1 (fake-gate-permission): a request for a hallpass tool is answered with no card; the row shows and the page text comes back", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.setTimeout(180_000);
    await resetHostConversationState(extensionWorker);
    const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/ordinary" });
    await startConversation(panel);

    // The title form (`hallpass - <tool> (MCP)`): the agent asks first, then runs the tool on the session's server.
    await sendMessage(panel, 'ask:mcp:get_page_text:{"tabId":"$this"}');
    await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:get_page_text:ok:");
    expect(await logText(panel), "the page's text came back").toContain("Ordinary page");

    // Nobody answered: the broker did, with the request's own allow-once option, and no card was raised.
    const answers = (await fakeLog()).filter((line) => line.event === "permission-answer");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      title: "hallpass - get_page_text (MCP)",
      outcome: "selected",
      optionId: "allow-once",
      optionKind: "allow_once",
    });
    expect(await ownerCards(panel), "no card of any kind for a read").toEqual({ hallpass: 0, agent: 0 });
    expect((await actionRows(panel)).map((row) => [row.title, row.status])).toEqual([["hallpass - get_page_text (MCP)", "done"]]);
    await shootPanel(panel, testInfo, "fake-gate-permission-allowed");
  });

  test("gate 2 (fake-gate-permission): a request for a tool that is not a browser tool is refused, the row says why, and the tool does not run", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.setTimeout(180_000);
    await resetHostConversationState(extensionWorker);
    const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/ordinary" });
    await startConversation(panel);

    // A file read, and a tool of the hallpass server that the contracts do not list: neither is a browser tool.
    await sendMessage(panel, "ask:title:Read%20notes.txt ask:mcp:evil");
    await expect
      .poll(async () => countMatches(await logText(panel), /refused:call-\d+/g), { timeout: 30_000 })
      .toBe(2);
    expect(await logText(panel)).not.toMatch(/done:call-\d+/);

    const reasonWords = ui("conversation.action.reason.not-a-browser-tool");
    expect((await actionRows(panel)).map((row) => [row.title, row.status, row.reason, row.reasonWords])).toEqual([
      ["Read notes.txt", "refused", "not-a-browser-tool", reasonWords],
      ["hallpass - evil (MCP)", "refused", "not-a-browser-tool", reasonWords],
    ]);
    // The broker answered each with the request's reject option, never allow; and nothing reached the browser.
    const log = await fakeLog();
    expect(log.filter((line) => line.event === "permission-answer").map((line) => [line.title, line.optionKind])).toEqual([
      ["Read notes.txt", "reject_once"],
      ["hallpass - evil (MCP)", "reject_once"],
    ]);
    expect(log.filter((line) => line.event === "mcp-call"), "the refused tool never ran").toEqual([]);
    expect(await ownerCards(panel), "a refusal raises no card").toEqual({ hallpass: 0, agent: 0 });
    await shootPanel(panel, testInfo, "fake-gate-permission-refused");
  });

  test("gate 3 (fake-gate-consent-single): a click on an ask site raises exactly one Hallpass card; approved, the click lands", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.setTimeout(180_000);
    await resetHostConversationState(extensionWorker);
    const { panel, ownerPage } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/ordinary" });
    await startConversation(panel);
    await expect(ownerPage.locator("#clicked")).toHaveText("not clicked yet");

    // The agent asks to run the click (answered without a card), then clicks: the site is `ask`, so the
    // browser's own gate raises the one card.
    await sendMessage(panel, 'ask:mcp:click:{"tabId":"$this","target":"$ref:Safe%20action"}');
    await expect.poll(() => ownerCards(panel), { timeout: 30_000 }).toEqual({ hallpass: 1, agent: 0 });
    expect(await pinnedPrompt(panel)).toMatchObject({ prompt: "consent" });
    expect(await panel.panelText()).toContain(ui("agent.promptTitle"));
    // Still one, and still only that one, once the rest of the turn has had time to raise a second.
    await sleep(2_500);
    expect(await ownerCards(panel), "exactly one consent card for one action (SC-274)").toEqual({ hallpass: 1, agent: 0 });
    expect((await fakeLog()).filter((line) => line.event === "permission-answer"), "the agent's own ask was answered once").toHaveLength(1);
    // Nothing ran before the answer.
    await expect(ownerPage.locator("#clicked")).toHaveText("not clicked yet");
    await shootPanel(panel, testInfo, "fake-gate-consent-single");

    await panel.clickButton(ui("agent.allowOnce"));
    await expect(ownerPage.locator("#clicked")).toHaveText(/^clicked at /, { timeout: 20_000 });
    await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:click:ok:");
    // The card is gone and no second one followed it.
    await sleep(1_500);
    expect(await ownerCards(panel)).toEqual({ hallpass: 0, agent: 0 });
    expect((await actionRows(panel)).map((row) => [row.title, row.status])).toEqual([["hallpass - click (MCP)", "done"]]);
  });

  test("gate 4 (fake-gate-queue): two calls on one tab at once both complete, in order, and neither is answered busy", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.setTimeout(180_000);
    await resetHostConversationState(extensionWorker);
    const { panel, ownerTabId } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/ordinary" });
    await startConversation(panel);

    // The viewed tab is the session's first (a tabs_context lists it as held by this session).
    await sendMessage(panel, "mcp:tabs_context");
    await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:tabs_context:ok:");
    await waitComposerReady(panel);
    const listed = JSON.parse(String(mcpCalls(await fakeLog())[0]!.text)) as Array<{ tabId: number; holder: unknown }>;
    expect(listed.find((tab) => tab.holder === "this")?.tabId, "the call goes to the tab the owner was viewing").toBe(ownerTabId);

    // A read and a find, on that one tab, sent together; the first one first.
    const before = mcpCalls(await fakeLog()).length;
    await sendMessage(panel, `mcp-par:get_page_text:{"tabId":${ownerTabId}};find:{"tabId":${ownerTabId},"query":"Safe"}`);
    await expect
      .poll(async () => {
        const text = await logText(panel);
        return text.includes("mcp:get_page_text:") && text.includes("mcp:find:");
      }, { timeout: 30_000 })
      .toBe(true);
    await waitComposerReady(panel);

    const calls = mcpCalls(await fakeLog()).slice(before);
    expect(calls.map((call) => [call.tool, call.isError]), JSON.stringify(calls)).toEqual([
      ["get_page_text", false],
      ["find", false],
    ]);
    expect(JSON.stringify(calls), "neither call was answered busy").not.toMatch(/busy|tab-in-flight|queue-timeout/u);
    expect(await logText(panel)).not.toMatch(/mcp:(?:get_page_text|find):error:/u);
    expect((await actionRows(panel)).map((row) => [row.title, row.status])).toEqual([
      ["hallpass - tabs_context (MCP)", "done"],
      ["hallpass - get_page_text (MCP)", "done"],
      ["hallpass - find (MCP)", "done"],
    ]);
    await shootPanel(panel, testInfo, "fake-gate-queue");
  });

  test("gate 5 (fake-gate-retired): a stored Codex conversation is listed with its title; opened, it shows no messages, no loading state and no composer, only the explanation and the MCP-route link", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.setTimeout(180_000);
    await resetHostConversationState(extensionWorker);

    // The conversations index the broker reads, as an earlier release left it: one Codex conversation.
    const codexName = agentName("codex");
    const lastUsedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const entry = conversationEntrySchema.parse({
      conversationId: "retired-codex-conversation-01",
      agent: "codex",
      agentSessionId: "codex-session-from-0-26",
      title: "Plan the billing refactor",
      folder: { kind: "scratch" },
      mode: "strict",
      createdAt: lastUsedAt,
      lastUsedAt,
      resumable: true,
    });
    await writeFile(join(hostDataDirectory(), "conversations.json"), JSON.stringify({ version: 1, entries: [entry] }), "utf8");
    // The settings page's connect asks the broker for a fresh overview, which reads the index again.
    await (await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" })).close();

    const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker });
    await expect.poll(() => selectedTab(panel), { timeout: 15_000 }).toBe("conversation");
    await showList(panel);
    await expect
      .poll(async () => (await listEntries(panel)).map((item) => item.id), { timeout: 30_000, message: await hostStateForMessage(panel) })
      .toContain(entry.conversationId);
    const listed = (await listEntries(panel)).find((item) => item.id === entry.conversationId)!;
    expect(listed.title).toBe(entry.title);
    expect(listed.meta, "the agent that ran it is named").toContain(codexName);
    expect(listed.datetime, "its date is listed").toBe(entry.lastUsedAt);
    expect(listed.timeText.length, "its date is shown").toBeGreaterThan(0);

    // Open it: the retired view, with nothing to wait for.
    expect(
      await panel.evaluatePanel(
        `(()=>{const b=document.querySelector('.agent-conversation-entries li[data-conversation-id=${JSON.stringify(entry.conversationId)}] button.agent-conversation-entry');if(!b)return false;b.click();return true})()`,
        true,
      ),
    ).toBe(true);
    await expect.poll(() => openConversationId(panel), { timeout: 15_000 }).toBe(entry.conversationId);
    const explanation = ui("conversation.retired.body").replace(/\{agent\}/gu, () => codexName);
    // Read at the first moment the view is there, and again once everything the open sends has arrived.
    for (const moment of ["when it first shows", "after it settled"]) {
      if (moment === "after it settled") await sleep(2_500);
      const view = await retiredView(panel);
      expect(view.explanation, `the explanation, ${moment}`).toBe(explanation);
      expect(view.link, `the MCP-route link, ${moment}`).toBe(ui("conversation.mcpRoute.link"));
      expect(view.messages, `no message, ${moment}`).toBe(0);
      expect(view.composer, `no composer, ${moment}`).toBe(false);
      expect(view.loading, `no spinner, loading text or busy state, ${moment}`).toEqual([]);
    }
    await shootPanel(panel, testInfo, "fake-gate-retired");

    // The link goes where the explanation says the agent went: the settings page at the outside agents.
    expect(await panel.clickIfPresent(ui("conversation.mcpRoute.link"))).toBe(true);
    await expect.poll(() => settingsPages(extensionContext, extensionId).map((page) => new URL(page.url()).hash), { timeout: 15_000 }).toContain("#sites");
  });
});

/* ------------------------------------------------------------------------------------------- */
/* Helpers (the same seams as agent-conversation.spec.ts; each packaged spec keeps its own)       */
/* ------------------------------------------------------------------------------------------- */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The panel as the owner sees it, through the panel's own CDP session, into this test's output directory. */
async function shootPanel(panel: SidePanelDriver, testInfo: TestInfo, gate: string): Promise<void> {
  const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
  const data = (shot.result as { data?: string } | undefined)?.data;
  expect(data, JSON.stringify(shot).slice(0, 300)).toBeTruthy();
  const saved = testInfo.outputPath(`${gate}.png`);
  writeFileSync(saved, Buffer.from(data ?? "", "base64"));
  await testInfo.attach(gate, { path: saved, contentType: "image/png" });
  // eslint-disable-next-line no-console -- where the owner finds the picture.
  console.log(`[T1176] ${gate} -> ${saved}`);
}

/** What the failure message of a missing list entry needs: the index, the brokers, and what the drawer shows. */
async function hostStateForMessage(panel: SidePanelDriver): Promise<string> {
  const data = hostDataDirectory();
  const index = await readFile(join(data, "conversations.json"), "utf8").catch((error: unknown) => String(error));
  const kept = (await readdir(data).catch(() => [] as string[])).filter((name) => name.startsWith("conversations.json."));
  const listed = await panel.evaluatePanel(
    "[...document.querySelectorAll('.agent-conversation-entries li')].map(li=>li.getAttribute('data-conversation-id')+' '+li.textContent).join(' | ')",
  );
  return JSON.stringify({ index, keptAside: kept, live: await readLiveBrowserRecords(), listed });
}

/**
 * Each test starts with no consent, no list and an empty agent log. The reset fixture clears the extension's
 * storage (a new browser run, so a new broker); the broker's own files live under the shared `LOCALAPPDATA` and
 * are cleared here, after every other broker is stopped (see `agent-conversation.spec.ts`).
 */
async function resetHostConversationState(worker: PackagedWorker): Promise<void> {
  const ownIdentity = () =>
    worker.evaluate(async () => {
      const stored = (await chrome.storage.local.get("agentBrowserIdentity")).agentBrowserIdentity as { browserId?: string } | undefined;
      return stored?.browserId ?? null;
    });
  await expect.poll(ownIdentity, { timeout: 30_000, message: "this browser's identity" }).not.toBeNull();
  const current = (await ownIdentity())!;
  await expect
    .poll(async () => (await readLiveBrowserRecords()).some((record) => record.browserId === current), {
      timeout: 30_000,
      message: "this browser's relay record",
    })
    .toBe(true);
  await stopBrokers(current);
  await clearHostFiles();
  await writeFile(FAKE_LOG!, "");
}

/**
 * Stops every broker a sidecar names, except `keep`'s, and returns once they are gone. A pid is stopped only
 * while its command line is still that broker's (`broker.js --browser-id <the sidecar's name>`): Windows hands a
 * dead broker's pid to the next process.
 */
async function stopBrokers(keep?: string): Promise<void> {
  const data = hostDataDirectory();
  const named = new Map<number, string>();
  for (const name of await readdir(join(data, "brokers")).catch(() => [] as string[])) {
    if (!name.endsWith(".json") || name === `${keep}.json`) continue;
    try {
      const pid = (JSON.parse(await readFile(join(data, "brokers", name), "utf8")) as { pid?: unknown }).pid;
      if (typeof pid === "number" && alive(pid)) named.set(pid, name.slice(0, -".json".length));
    } catch {
      // gone or being rewritten
    }
  }
  const commandLines = await commandLinesOf([...named.keys()]);
  const pids = [...named]
    .filter(([pid, browserId]) => {
      const line = commandLines.get(pid) ?? "";
      return /broker\.js/u.test(line) && line.includes(`--browser-id ${browserId}`);
    })
    .map(([pid]) => pid);
  for (const pid of pids) {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  }
  await expect.poll(() => pids.filter(alive).length, { timeout: 15_000, message: "the stopped brokers exit" }).toBe(0);
}

/** The command lines of the given live pids (Windows, one CIM query); a pid that is gone is absent. */
async function commandLinesOf(pids: number[]): Promise<Map<number, string>> {
  const lines = new Map<number, string>();
  if (pids.length === 0) return lines;
  const filter = pids.map((pid) => `ProcessId=${pid}`).join(" OR ");
  const script = `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { [Console]::Out.WriteLine(('{0}' -f $_.ProcessId) + [char]9 + $_.CommandLine) }`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 30_000 });
  for (const row of stdout.split(/\r?\n/u)) {
    const tab = row.indexOf("\t");
    if (tab > 0) lines.set(Number(row.slice(0, tab)), row.slice(tab + 1));
  }
  return lines;
}

async function clearHostFiles(): Promise<void> {
  const data = hostDataDirectory();
  for (const name of ["conversation-consent", "conversation-consent.json", "conversations.json", "folders.json"]) {
    await rm(join(data, name), { recursive: true, force: true });
  }
}

/** The broker's record of the panel consent: one file per browser (`conversation-consent\<browserId>.json`), or the single earlier one. */
async function readConsentFile(): Promise<boolean | undefined> {
  const data = hostDataDirectory();
  const perBrowser = (await readdir(join(data, "conversation-consent")).catch(() => [] as string[]))
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(data, "conversation-consent", name));
  const single = join(data, "conversation-consent.json");
  for (const path of existsSync(single) ? [...perBrowser, single] : perBrowser) {
    try {
      return (JSON.parse(await readFile(path, "utf8")) as { granted: boolean }).granted;
    } catch {
      // being rewritten
    }
  }
  return undefined;
}

async function fakeLog(): Promise<FakeLogLine[]> {
  const raw = await readFile(FAKE_LOG!, "utf8").catch(() => "");
  return raw
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as FakeLogLine);
}

/** The calls the fake made to the session's hallpass server, in the order they ended. */
function mcpCalls(log: FakeLogLine[]): FakeLogLine[] {
  return log.filter((line) => line.event === "mcp-call");
}

async function ownerPanel(fixtures: {
  extensionContext: BrowserContext;
  extensionId: string;
  extensionWorker: PackagedWorker;
  path?: string;
}): Promise<{ panel: SidePanelDriver; ownerPage: Page; ownerTabId: number }> {
  const { extensionContext, extensionId, extensionWorker } = fixtures;
  const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
  await ownerPage.goto(`${SITE}${fixtures.path ?? "/waiting"}`);
  await ownerPage.bringToFront();
  const ownerTabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({ context: extensionContext, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy, tab: "as-remembered" });
  await waitForAgentPanel(panel);
  await expect.poll(() => panel.evaluatePanel("document.querySelector('[role=tablist]') !== null"), { timeout: 20_000 }).toBe(true);
  return { panel, ownerPage, ownerTabId };
}

async function selectedTab(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[role=tab][aria-selected=true]')?.id?.replace('agent-tab-','') ?? null")) as string | null;
}

async function setupCard(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[data-setup]')?.getAttribute('data-setup') ?? null")) as string | null;
}

/** The question slot's card (Hallpass's own consent card), and whether it sits above the tab bar. */
async function pinnedPrompt(panel: SidePanelDriver): Promise<{ prompt: string | null; aboveTabs: boolean } | null> {
  return (await panel.evaluatePanel(
    `(()=>{const card=document.querySelector('.agent-prompt');if(!card)return null;const bar=document.querySelector('[role=tablist]');` +
      `return {prompt:card.getAttribute('data-prompt'),aboveTabs:bar!==null&&!!(card.compareDocumentPosition(bar)&Node.DOCUMENT_POSITION_FOLLOWING)}})()`,
  )) as { prompt: string | null; aboveTabs: boolean } | null;
}

/**
 * The cards waiting for the owner: Hallpass's own (`.agent-prompt`, the site gate) and the agent's (the
 * conversation's permission and question cards, `.agent-conversation-permission`). 042 raises the first only.
 */
async function ownerCards(panel: SidePanelDriver): Promise<{ hallpass: number; agent: number }> {
  return (await panel.evaluatePanel(
    "({hallpass:document.querySelectorAll('.agent-prompt').length,agent:document.querySelectorAll('.agent-conversation-permission').length})",
  )) as { hallpass: number; agent: number };
}

/** 020 FR-313: the agent is chosen on the agent chip under the message box (a menu button). */
const AGENT_CHIP = ".agent-conversation-chips button.agent-conversation-chip[aria-haspopup=menu]";
/** The open conversation's first message (020 FR-314: a conversation starts with one). */
const FIRST_MESSAGE = "opening";

async function waitForPicker(panel: SidePanelDriver): Promise<void> {
  await expect
    .poll(() => panel.evaluatePanel(`(()=>{const c=document.querySelector(${JSON.stringify(AGENT_CHIP)});return !!c&&!c.disabled})()`), { timeout: 30_000 })
    .toBe(true);
}

/** Chooses the agent in the agent chip's menu, once the worker has reported it. */
async function pickAgent(panel: SidePanelDriver, name: string): Promise<void> {
  await waitForPicker(panel);
  expect(
    await panel.evaluatePanel(
      `(()=>{const c=document.querySelector(${JSON.stringify(AGENT_CHIP)});if(!c)return false;if(c.getAttribute('aria-expanded')!=='true')c.click();return true})()`,
      true,
    ),
  ).toBe(true);
  await expect
    .poll(
      () =>
        panel.evaluatePanel(
          `(()=>{const b=[...document.querySelectorAll('.agent-conversation-menu-item[role=menuitemradio]')].find((x)=>!x.disabled&&x.querySelector('.agent-conversation-agent-name')?.textContent===${JSON.stringify(name)});if(!b)return false;b.click();return true})()`,
          true,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect
    .poll(() =>
      panel.evaluatePanel(
        `(()=>{const c=document.querySelector(${JSON.stringify(AGENT_CHIP)});return !!c&&c.getAttribute('aria-expanded')==='false'&&(c.textContent??'').trim()===${JSON.stringify(name)}})()`,
      ),
    )
    .toBe(true);
}

/** Types the message into the box and presses Send, once Send is offered. */
async function fillAndSend(panel: SidePanelDriver, text: string): Promise<void> {
  const filled = await panel.evaluatePanel(
    `(()=>{const e=document.querySelector('.agent-conversation-composer textarea');if(!e)return false;` +
      `Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});` +
      `e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
  );
  expect(filled).toBe(true);
  await expect
    .poll(
      () =>
        panel.evaluatePanel(
          "(()=>{const b=document.querySelector('.agent-conversation-composer button[type=submit]');if(!b||b.disabled)return false;b.click();return true})()",
          true,
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

async function openConversationId(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel(
    "document.querySelector('section.agent-conversation[data-conversation-id]')?.getAttribute('data-conversation-id') ?? null",
  )) as string | null;
}

async function waitForOpenConversation(panel: SidePanelDriver): Promise<string> {
  await expect.poll(async () => (await openConversationId(panel)) !== null, { timeout: 30_000 }).toBe(true);
  return (await openConversationId(panel))!;
}

/** Consent given on the first-use card, then a scratch conversation with Claude Code, open and idle after its first turn. */
async function startConversation(panel: SidePanelDriver): Promise<string> {
  await expect.poll(() => selectedTab(panel), { timeout: 15_000 }).toBe("conversation");
  await pickAgent(panel, CLAUDE_CODE);
  await fillAndSend(panel, FIRST_MESSAGE);
  await expect.poll(() => setupCard(panel), { timeout: 15_000 }).toBe("first-use");
  await panel.clickButton(ui("conversation.firstUse.allow"));
  await expect.poll(() => readConsentFile(), { timeout: 10_000 }).toBe(true);
  const id = await waitForOpenConversation(panel);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelector('.agent-conversation-composer textarea')?.value ?? null"), { timeout: 20_000 })
    .toBe("");
  await expect.poll(() => logText(panel), { timeout: 20_000 }).toContain(`echo:${FIRST_MESSAGE}`);
  await waitComposerReady(panel);
  return id;
}

async function sendMessage(panel: SidePanelDriver, text: string): Promise<void> {
  await fillAndSend(panel, text);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelector('.agent-conversation-composer textarea')?.value ?? null"), { timeout: 10_000 })
    .toBe("");
}

/** Ready = no turn under way: no Stop offered in the composer. */
async function composerReady(panel: SidePanelDriver): Promise<boolean> {
  return (await panel.evaluatePanel(
    `(()=>{const f=document.querySelector('.agent-conversation-composer');if(!f)return false;` +
      `const busy=[...f.querySelectorAll('button')].some((b)=>(b.textContent??'').trim()===${JSON.stringify(ui("conversation.stop"))});return !busy})()`,
  )) as boolean;
}

async function waitComposerReady(panel: SidePanelDriver): Promise<void> {
  await expect.poll(() => composerReady(panel), { timeout: 30_000 }).toBe(true);
}

async function logText(panel: SidePanelDriver): Promise<string> {
  return String((await panel.evaluatePanel("document.querySelector('.agent-conversation-log')?.innerText ?? ''")) ?? "");
}

/**
 * 020 FR-318: a turn's rows are listed once it ended, folded under "N steps". Waits for the turn to end and
 * unfolds every turn before reading; a row says why it failed with `data-reason` and the words beside it (042 R-562).
 */
async function actionRows(panel: SidePanelDriver): Promise<ActionRow[]> {
  await expect
    .poll(
      async () =>
        (await panel.evaluatePanel(
          "document.querySelector('.agent-conversation-live') === null && document.querySelector('.agent-conversation-turn[data-turn=running]') === null",
        )) === true && (await composerReady(panel)),
      { timeout: 20_000 },
    )
    .toBe(true);
  await panel.evaluatePanel("(()=>{for(const b of document.querySelectorAll('button.agent-conversation-steps[aria-expanded=false]'))b.click();return true})()", true);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelectorAll('button.agent-conversation-steps[aria-expanded=false]').length"), { timeout: 10_000 })
    .toBe(0);
  return (await panel.evaluatePanel(
    `[...document.querySelectorAll('.agent-conversation-actions li')].map((li)=>({` +
      `title:(li.querySelector('.agent-conversation-action-title')?.textContent??'').trim(),` +
      `status:li.getAttribute('data-status'),reason:li.getAttribute('data-reason'),` +
      `reasonWords:li.querySelector('.agent-conversation-action-reason')?.textContent?.trim()??null}))`,
  )) as ActionRow[];
}

/** 020 FR-321: opens the drawer of conversations (its rows exist only while it is open). */
async function showList(panel: SidePanelDriver): Promise<void> {
  const open = () => panel.evaluatePanel("document.querySelector('.agent-conversation-drawer[role=dialog]') !== null");
  if (!(await open())) await panel.clickButton(ui("conversation.header.list"));
  await expect.poll(open, { timeout: 10_000 }).toBe(true);
}

async function listEntries(panel: SidePanelDriver): Promise<Array<{ id: string; title: string; meta: string; datetime: string | null; timeText: string }>> {
  return (await panel.evaluatePanel(
    `[...document.querySelectorAll('.agent-conversation-entries li')].map((li)=>({id:li.getAttribute('data-conversation-id'),` +
      `title:(li.querySelector('.agent-conversation-entry-title')?.textContent??'').trim(),` +
      `meta:(li.querySelector('.agent-conversation-entry-meta')?.textContent??'').replace(/\\s+/g,' ').trim(),` +
      `datetime:li.querySelector('time[datetime]')?.getAttribute('datetime')??null,` +
      `timeText:(li.querySelector('time[datetime]')?.textContent??'').trim()}))`,
  )) as Array<{ id: string; title: string; meta: string; datetime: string | null; timeText: string }>;
}

/**
 * The open retired conversation as the owner sees it: the explanation and the link that replace the composer,
 * how many messages there are, and anything that says something is still loading (a spinner, a live or starting
 * line, a state line, a busy region, or the words "Loading").
 */
async function retiredView(panel: SidePanelDriver): Promise<{ explanation: string | null; link: string | null; messages: number; composer: boolean; loading: string[] }> {
  return (await panel.evaluatePanel(
    `(()=>{const root=document.querySelector('section.agent-conversation[data-conversation-id]');` +
      `const retired=root?.querySelector('section.agent-conversation-ended[data-retired]')??null;` +
      `const link=[...(retired?.querySelectorAll('button')??[])].find((b)=>(b.textContent??'').trim()===${JSON.stringify(ui("conversation.mcpRoute.link"))});` +
      `const loading=[];` +
      `for(const [name,selector] of [['spinner','.agent-conversation-spinner'],['live','.agent-conversation-live'],['starting','.agent-conversation-starting'],` +
      `['state','.agent-conversation-state:not(.agent-sr-only)'],['busy','[aria-busy=true]']])if(root?.querySelector(selector))loading.push(name);` +
      `if(/loading|載入中/i.test(root?.textContent??''))loading.push('words');` +
      `return {explanation:retired?.querySelector('p')?.textContent?.trim()??null,link:link?(link.textContent??'').trim():null,` +
      `messages:root?.querySelectorAll('.agent-conversation-log > *, .agent-conversation-message, .agent-conversation-actions li').length??-1,` +
      `composer:!!root?.querySelector('.agent-conversation-composer, textarea'),loading}})()`,
  )) as { explanation: string | null; link: string | null; messages: number; composer: boolean; loading: string[] };
}
