import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Page } from "@playwright/test";
import { hostDataDirectory } from "@hallpass/agent-host";
import { agentNameOf } from "../../../apps/extension/src/agent-entries.js";
import { lookup, type AppLocale } from "../../../apps/extension/src/locales/catalog.js";
import { startMcpClient, type McpHarnessClient } from "../../harness/mcp-client.js";
import { isAgentPaired, pairWithFirstCall, unpairAgent } from "../fixtures/agent-pairing.js";
import {
  openSettingsPage,
  SETTINGS_AGENTS,
  settingsPageDriver,
  settingsPages,
  type SettingsAgent,
  type SettingsPageDriver,
} from "../fixtures/settings-page-driver.js";
import { copyFor, localeFromEnv, openSidePanel, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

/**
 * 024 T791 - the settings page's live gates, quickstart L1-L14, on the packaged extension.
 *
 * Every claim is read off what the owner is shown - the settings page (`settings.html`, driven by
 * `settings-page-driver.ts`), the side panel (through its own CDP session), an MCP client's answers -
 * or off the host's files under the `LOCALAPPDATA` the browser and this runner share. Nothing private
 * is imported.
 *
 * The broker side runs the fake ACP agent: under `HALLPASS_TEST_MODE=1` the browser's relay starts the
 * broker with `HALLPASS_BROKER_TEST_AGENT` (a JSON argv), which the broker answers as Usher alone, ready
 * (044 R-590). Pointing that argv at `tests/harness/fake-acp-agent-switch.ts` with `FAKE_ACP_SWITCH_FILE`
 * lets this runner change the fake's knobs between steps (the file is read at each launch);
 * `FAKE_ACP_COUNT_PROMPTS` names the file the fake appends one line to per model prompt. All of these reach
 * the broker only through the browser's environment, so the browser is started with them
 * (`.scratch/024/s5a/run-gate.sh`).
 *
 * 044 removed the made-up machine (`HALLPASS_BROKER_TEST_MACHINE`): under the seam Usher is always ready,
 * so the cases that needed a state of the machine - needs a download, downloading, interrupted, a hung
 * `--version`, Hermes' partial result - and the ones that chose between agents (default, enable) went with
 * the features they tested. The retired agents have no card.
 *
 * Screenshots of the live states it passes go to `.scratch/024/shots/gate/` (not tracked).
 *
 * Attach mode only.
 */
const locale = localeFromEnv();
const copy = copyFor(locale);
const ui = (key: string, vars: Record<string, string | number> = {}, at: AppLocale = locale): string =>
  lookup(key, at).replace(/\{([a-zA-Z]+)\}/gu, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
const SITE = "https://127.0.0.1:19443";
const SHOTS = join(process.cwd(), ".scratch", "024", "shots", "gate");
// 044 D-044-3: the settings page offers Usher alone; the retired agents reach Hallpass over MCP and have no card.
const AGENTS: readonly SettingsAgent[] = SETTINGS_AGENTS;
const USHER: SettingsAgent = "usher";
const execFileAsync = promisify(execFile);

const attach = Boolean(process.env.HALLPASS_CDP_ENDPOINT);
const broker = attach && process.env.HALLPASS_TEST_MODE === "1" && Boolean(process.env.HALLPASS_BROKER_TEST_AGENT);
const SWITCH_FILE = process.env.FAKE_ACP_SWITCH_FILE;
const COUNT_FILE = process.env.FAKE_ACP_COUNT_PROMPTS;
const BROKER_SKIP =
  "the fake agent behind the broker: HALLPASS_TEST_MODE=1 and HALLPASS_BROKER_TEST_AGENT, set alike for the browser under test and this runner";
mkdirSync(SHOTS, { recursive: true });

test.afterEach(async () => {
  if (!broker) return;
  // Ending the broker ends what it runs; the next test starts from the files.
  await stopBrokers();
  if (SWITCH_FILE) await rm(SWITCH_FILE, { force: true });
});

test.describe("024 settings page (quickstart L1-L14)", () => {
  test.skip(!attach, "attach mode only (HALLPASS_CDP_ENDPOINT)");

  /* ------------------------------------------------------------------------------------------- */
  /* L1 - one page, from three entries                                                           */
  /* ------------------------------------------------------------------------------------------- */

  test("L1: the panel menu and Extension options open one settings tab at the routed section", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(240_000);
    const { panel, client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    try {
      expect(await settingsTabCount(extensionWorker, extensionId)).toBe(0);

      // (a) The status row's menu holds one item, Settings (FR-392).
      expect(await panel.clickIfPresent(ui("agent.status.menu"))).toBe(true);
      await expect
        .poll(() => panel.evaluatePanel("[...document.querySelectorAll('[data-status-row] [role=menuitem]')].map((b)=>b.textContent?.trim())"))
        .toEqual([ui("agent.status.settings")]);
      expect(await panel.clickIfPresent(ui("agent.status.settings"))).toBe(true);
      await expect.poll(() => settingsTabCount(extensionWorker, extensionId), { timeout: 15_000 }).toBe(1);
      const page = await settingsPage(extensionContext, extensionId);
      const settings = settingsPageDriver(page, locale);
      await settings.waitReady();
      // The panel still sends `#agents` (024 R-372); since 047 (FR-686) that opens the Usher tab.
      expect(await settings.section()).toBe("usher");
      await settings.screenshot(join(SHOTS, `L1-from-menu-${locale}.png`));

      // (b) chrome://extensions -> Details -> Extension options (options_ui, open_in_tab).
      const extensions = await extensionContext.newPage();
      await extensions.goto(`chrome://extensions/?id=${extensionId}`);
      // Playwright's CSS engine pierces the open shadow roots of the extensions page.
      await extensions.locator("#extensionsOptions").click({ timeout: 15_000 });
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(await settingsTabCount(extensionWorker, extensionId), "Extension options reuses the open settings tab").toBe(1);
      await extensions.close();
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L2 - the overview                                                                            */
  /* ------------------------------------------------------------------------------------------- */

  test("L2: Usher's row is readable collapsed, a card that needs the owner opens, the Overview counts what needs the owner", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
    // The states arrive with the first check-agents answer (FR-376, SC-177: within 5 s).
    await expect
      .poll(async () => (await settings.agentCards()).filter((card) => card.state !== null).length, { timeout: 5_000 })
      .toBe(AGENTS.length);
    const cards = await settings.agentCards();
    expect(cards.map((card) => card.agent)).toEqual([...AGENTS]);
    for (const card of cards) {
      expect(card.name, `${card.agent} names itself collapsed`).toBe(agentName(card.agent));
      // A card that needs the owner opens by itself; a ready one stays shut (FR-377).
      expect(card.open, `${card.agent} (${card.state}) open`).toBe(card.state !== "ready");
    }
    await settings.screenshot(join(SHOTS, `L2-cards-${locale}.png`));
    // 047 FR-685 replaced the side list's "N of M ready" with the Overview: one row per agent that needs a
    // download, an install or a sign-in (plus the bridge and skill updates), and a verdict that counts the rows.
    const items = await settings.overviewItems();
    for (const card of cards) {
      const needs = card.state === "needsDownload" || card.state === "notInstalled" || card.state === "needsSignIn";
      expect(items.includes(card.agent), `${card.agent} (${card.state}) has an Overview row`).toBe(needs);
    }
    expect(await settings.summary()).toBe(
      items.length === 0
        ? ui("settings.overview.verdict.fine")
        : items.length === 1
          ? ui("settings.overview.verdict.one")
          : ui("settings.overview.verdict.many", { count: items.length }),
    );
    await settings.screenshot(join(SHOTS, `L2-overview-${locale}.png`));
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L5, L6 - Test                                                                                */
  /* ------------------------------------------------------------------------------------------- */

  test("L5: Test of Usher passes with its time; with its model server unreachable it fails naming it", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.skip(!broker, BROKER_SKIP);
    test.setTimeout(240_000);
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
    // A Test starts an agent process, so the broker asks for the side-panel-agent consent first (FR-299,
    // R-379); a profile that has not given it gets the Test refused.
    await grantConsent(settings);
    await settings.setCardOpen(USHER, true);
    await settings.pressTest(USHER);
    await expect.poll(() => settings.testLine(USHER), { timeout: 100_000 }).toMatchObject({ outcome: "passed" });
    const passed = (await settings.testLine(USHER))!;
    expect(passed.text, "a passed test says how long the answer took").toMatch(/\d/u);
    await settings.screenshot(join(SHOTS, `L5-passed-${locale}.png`));

    test.skip(!SWITCH_FILE, "the failing half needs FAKE_ACP_SWITCH_FILE (tests/harness/fake-acp-agent-switch.ts as the test agent)");
    const MODEL_ERROR = "connect ECONNREFUSED 127.0.0.1:11434 (model server)";
    // The fake failing at the prompt, as an unreachable model server does.
    await writeFile(SWITCH_FILE!, JSON.stringify({ FAKE_ACP_FAIL_AT: "prompt", FAKE_ACP_FAIL_MESSAGE: MODEL_ERROR }), "utf8");
    await settings.setCardOpen(USHER, true);
    await settings.pressTest(USHER);
    await expect.poll(() => settings.testLine(USHER), { timeout: 100_000 }).toMatchObject({ outcome: "failed" });
    // FR-381: the page names what failed in the owner's words (the model server) with what to do; the
    // agent's own words are the result's reason, in the host's last-test.json.
    expect((await settings.testLine(USHER))!.text, "the failure names the model server").toContain(ui("settings.test.failed.model"));
    const lastTest = JSON.parse(await readFile(join(hostDataDirectory(), "agents", USHER, "last-test.json"), "utf8")) as {
      start: string;
      model: { answered: boolean; reason?: string };
    };
    expect(lastTest, "the agent started and its model refused, in the agent's words").toMatchObject({ start: "ok", model: { answered: false } });
    expect(lastTest.model.reason).toContain("11434");
    await settings.screenshot(join(SHOTS, `L5-failed-${locale}.png`));
  });

  test("L6: a Test while a conversation with the same agent runs leaves that conversation's turn and history alone", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.skip(!broker || !COUNT_FILE, `${BROKER_SKIP}, and FAKE_ACP_COUNT_PROMPTS`);
    test.setTimeout(240_000);
    const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker });
    await chooseTab(panel, "conversation");
    await startConversation(panel);
    const before = await logText(panel);
    const conversationPrompts = (await promptLines()).length;

    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
    await settings.setCardOpen(USHER, true);
    await settings.pressTest(USHER);
    await expect.poll(() => settings.testLine(USHER), { timeout: 100_000 }).toMatchObject({ outcome: "passed" });

    // The test's one prompt went to a session of its own, not the conversation's.
    const lines = await promptLines();
    expect(lines.length).toBe(conversationPrompts + 1);
    expect(new Set(lines.slice(0, conversationPrompts)).has(lines.at(-1)!), "the test prompted the conversation's session").toBe(false);
    expect(await logText(panel), "the conversation's history changed").toBe(before);
    expect(await composerReady(panel), "the conversation's turn changed").toBe(true);
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L8 - Sites & permissions                                                                    */
  /* ------------------------------------------------------------------------------------------- */

  test.describe("L8: an upload folder", () => {
    /**
     * The worker asks the relay for the list on every link (014 FR-194), and the fixture's reset
     * restarts the worker before each test - so the file is written before the test, not in it.
     */
    const configPath = join(hostDataDirectory(), "config.json");
    let ownConfig: string | undefined;
    let folder = "";
    test.beforeAll(async () => {
      ownConfig = await readFile(configPath, "utf8").catch(() => undefined);
      folder = await realpath(await mkdtemp(join(tmpdir(), "hallpass-024-upload-")));
      await writeFile(configPath, JSON.stringify({ uploadRoots: [folder] }, null, 2), "utf8");
    });
    test.afterAll(async () => {
      if (ownConfig === undefined) await rm(configPath, { force: true });
      else await writeFile(configPath, ownConfig, "utf8");
      if (folder) await rm(folder, { recursive: true, force: true });
    });

    test("is listed, and Remove takes it off the host's list at once", async ({ extensionContext, extensionId, extensionWorker }) => {
      const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#sites" });
      await expect.poll(() => settings.uploadRoots(), { timeout: 20_000 }).toContain(folder);
      await settings.screenshot(join(SHOTS, `L8-upload-folder-${locale}.png`));
      await settings.removeUploadRoot(folder);
      // The file on disk is the evidence.
      await expect
        .poll(async () => ((JSON.parse(await readFile(configPath, "utf8")) as { uploadRoots?: string[] }).uploadRoots ?? []).includes(folder), {
          timeout: 15_000,
        })
        .toBe(false);
      await expect.poll(() => settings.uploadRoots(), { timeout: 15_000 }).not.toContain(folder);
    });
  });

  test("L8: mode change, revoke and undo, and unpair - each takes effect at once", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(300_000);
    const { panel, client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    try {
      const tabId = ((await ok(client, "tabs_create", { url: `${SITE}/ordinary` })) as { tabId: number }).tabId;
      const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#sites" });

      // A mode change applies to the next effect: skip-checks acts without a card.
      await settings.setSiteMode(SITE, "skip-checks");
      await expect.poll(() => settings.notice(), { timeout: 10_000 }).toBe(
        ui("settings.sites.modeChanged", { site: "127.0.0.1:19443", mode: ui("settings.mode.skip-checks") }),
      );
      await ok(client, "click", { tabId, target: { ref: await refFor(client, tabId, "Safe action") } });
      expect(await promptUp(panel), "skip-checks still asked").toBe(false);
      await settings.screenshot(join(SHOTS, `L8-sites-${locale}.png`));

      // Revoke (confirmed) - the default asks again; Undo puts the mode back.
      await settings.revokeSite(SITE);
      const asked = client.callTool("click", { tabId, target: { ref: await refFor(client, tabId, "Safe action") } });
      await panel.waitForText(ui("agent.promptTitle"), 20_000);
      await panel.clickButton(ui("agent.refuse"));
      expect((await asked).isError).toBe(true);
      await settings.undoRevoke();
      await expect.poll(() => settings.siteMode(SITE), { timeout: 15_000 }).toBe("skip-checks");
      await ok(client, "click", { tabId, target: { ref: await refFor(client, tabId, "Safe action") } });
      expect(await promptUp(panel), "the undone revoke still asked").toBe(false);

      // Unpair: the panel goes back to not-connected and the session's next call is refused.
      await settings.revokeSite(SITE);
      await unpairAgent(panel, settings, { locale });
      const refused = await client.callTool("tabs_context");
      expect(refused.json).toMatchObject({ outcome: "denied", reason: "not-paired" });
      expect(await isAgentPaired(panel, locale)).toBe(false);
      await expect.poll(() => settings.pairedAgents()).toEqual([]);
      await settings.screenshot(join(SHOTS, `L8-unpaired-${locale}.png`));
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L9 - from a session card to its site                                                        */
  /* ------------------------------------------------------------------------------------------- */

  test("L9: a session card's Manage link opens Sites with its site marked", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.setTimeout(240_000);
    const { panel, client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    try {
      await ok(client, "tabs_create", { url: `${SITE}/ordinary` });
      const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
      await expect.poll(() => panel.evaluatePanel("document.querySelectorAll('section[data-session-id]').length"), { timeout: 20_000 }).toBe(1);

      // 036 FR-547: each site row of "Sites and permissions" has an icon button named for its site, and the card
      // writes a site without its scheme (the card is open: it is the only session).
      const label = ui("agent.session.manageSiteLabel", { site: new URL(SITE).host });
      const manage = `(()=>{const b=[...document.querySelectorAll('button.agent-session-manage')].find((x)=>x.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)return false;b.click();return true})()`;
      await expect
        .poll(() => panel.evaluatePanel(manage, true), {
          timeout: 20_000,
          message: "the session card shows no Manage button for its site (024 FR-393, 036 FR-547: its site rows carry one per site with a known origin)",
        })
        .toBe(true);
      // The open page is reused and routed (R-372): one tab, Sites, the row marked.
      await expect.poll(() => settings.section(), { timeout: 10_000 }).toBe("sites");
      expect(await settingsTabCount(extensionWorker, extensionId)).toBe(1);
      await expect.poll(async () => (await settings.markedSite()).site, { timeout: 10_000 }).toBe(SITE);
      expect((await settings.markedSite()).note).toBe(ui("settings.sites.marked", { site: "127.0.0.1:19443" }));
      await settings.screenshot(join(SHOTS, `L9-marked-${locale}.png`));
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  test("L9: #sites?site= marks a listed site, and says a revoked one is no longer in the list", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(240_000);
    const { client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#sites" });
    try {
      await ok(client, "tabs_create", { url: `${SITE}/ordinary` });
      await settings.setSiteMode(SITE, "follow-a-plan");
    } finally {
      await client.close().catch(() => undefined);
    }
    // No session holds the site now; its row is there because the owner decided about it.
    await settings.goto(`#sites?site=${encodeURIComponent(SITE)}`);
    await expect.poll(async () => (await settings.markedSite()).site, { timeout: 10_000 }).toBe(SITE);
    expect((await settings.markedSite()).note).toBe(ui("settings.sites.marked", { site: "127.0.0.1:19443" }));
    await settings.screenshot(join(SHOTS, `L9-routed-marked-${locale}.png`));

    await settings.revokeSite(SITE);
    await expect(settings.page.locator(`li.site[data-site=${JSON.stringify(SITE)}]`)).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(async () => (await settings.markedSite()).note, { timeout: 10_000 })
      .toBe(ui("settings.sites.gone", { site: "127.0.0.1:19443" }));
    await settings.screenshot(join(SHOTS, `L9-gone-${locale}.png`));
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L10 - Browser tools                                                                         */
  /* ------------------------------------------------------------------------------------------- */

  test("L10: Browser tools off - the panel's conversations chat only, an outside agent is unaffected", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.skip(!broker, BROKER_SKIP);
    test.setTimeout(300_000);
    const { panel, client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    try {
      await chooseTab(panel, "conversation");
      await startConversation(panel);
      const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#tools" });
      expect(await settings.consent()).toBe("granted");
      await settings.setBrowserTools(false);
      await settings.screenshot(join(SHOTS, `L10-tools-off-${locale}.png`));

      await sendMessage(panel, "mcp:tabs_context");
      await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:tabs_context:error:");
      const outside = await client.callTool("tabs_context");
      expect(outside.isError, `an outside agent was refused: ${outside.text}`).toBe(false);

      await settings.setBrowserTools(true);
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L11 - Connection & diagnostics                                                              */
  /* ------------------------------------------------------------------------------------------- */

  test("L11: rename is what list_browsers says; copied details and last lines name no user path or key", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(240_000);
    const { client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#connection" });
    const original = await settings.browserName();
    try {
      const name = `Gate ${Date.now() % 100_000}`;
      await settings.renameBrowser(name);
      await expect
        .poll(async () => JSON.stringify((await client.callTool("list_browsers")).json ?? null), { timeout: 15_000 })
        .toContain(name);
      await settings.screenshot(join(SHOTS, `L11-connection-${locale}.png`));

      const details = await settings.copyDetails();
      expect(details.length).toBeGreaterThan(0);
      expect(namesThisAccount(details), `copied details: ${details}`).toBeUndefined();
    } finally {
      if (original) await settings.renameBrowser(original).catch(() => undefined);
      await client.close().catch(() => undefined);
    }
  });

  test("L11: an agent's last lines, shown and copied, name no user path or key", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(!broker || !SWITCH_FILE, `${BROKER_SKIP}, and FAKE_ACP_SWITCH_FILE`);
    test.setTimeout(240_000);
    // The fake writes one stderr line holding the profile path and a made-up key, as a chatty CLI might.
    await writeFile(
      SWITCH_FILE!,
      JSON.stringify({ FAKE_ACP_STDERR_LINES: "1", FAKE_ACP_STDERR_LINE: "loaded {env:USERPROFILE}\\.agent\\config key=sk-gatefake0000000000" }),
      "utf8",
    );
    const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker });
    await chooseTab(panel, "conversation");
    await startConversation(panel);
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#connection" });
    const lines = await settings.showOutput(USHER);
    await settings.screenshot(join(SHOTS, `L11-last-lines-${locale}.png`));
    expect(lines, "the agent's line is shown").toContain("loaded");
    expect(namesThisAccount(lines), `shown last lines: ${lines}`).toBeUndefined();
    expect(lines).not.toContain("sk-gatefake");
    const copied = await settings.copyOutput(USHER);
    expect(namesThisAccount(copied), `copied last lines: ${copied}`).toBeUndefined();
    expect(copied).not.toContain("sk-gatefake");
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L12 - the Sessions tab                                                                      */
  /* ------------------------------------------------------------------------------------------- */

  test("L12: the Sessions tab has no standing-permission control, with a session or without one", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(240_000);
    const { panel, client } = await pairedPanel({ extensionContext, extensionId, extensionWorker });
    let live: McpHarnessClient | undefined = client;
    try {
      await ok(client, "tabs_create", { url: `${SITE}/ordinary` });
      await expect.poll(() => panel.evaluatePanel("document.querySelectorAll('section[data-session-id]').length"), { timeout: 20_000 }).toBe(1);
      expect(await standingControls(panel)).toEqual([]);
      await panelShot(panel, `L12-with-session-${locale}.png`);

      await client.close();
      live = undefined;
      await expect.poll(() => panel.evaluatePanel("document.querySelector('[data-sessions-empty]') !== null"), { timeout: 30_000 }).toBe(true);
      expect(await panel.panelText()).toContain(ui("agent.sessions.empty"));
      expect(await standingControls(panel)).toEqual([]);
      await panelShot(panel, `L12-empty-${locale}.png`);
      expect(await panel.clickIfPresent(ui("agent.sessions.openSettings"))).toBe(true);
      await expect.poll(() => settingsTabCount(extensionWorker, extensionId), { timeout: 15_000 }).toBe(1);
    } finally {
      await live?.close().catch(() => undefined);
    }
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L13 - narrow, keyboard only, both languages and themes                                      */
  /* ------------------------------------------------------------------------------------------- */

  test("L13: at 375 px, by keyboard alone, in en-US and zh-TW, light and dark - every control reachable, nothing scrolls sideways", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(300_000);
    const first = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
    await first.page.setViewportSize({ width: 375, height: 800 });
    try {
      for (const language of ["en-US", "zh-TW"] as const) {
        const settings = settingsPageDriver(first.page, language);
        for (const theme of ["light", "dark"] as const) {
          await settings.setAppearance({ language, theme });
          for (const section of ["overview", "usher", "outside", "sites", "connection"] as const) {
            await settings.goto(`#${section}`);
            const overflow = await settings.evaluateSettings(
              "(()=>{const d=document.scrollingElement;return d.scrollWidth-d.clientWidth})()",
            );
            expect(overflow, `${language} ${theme} #${section} scrolls sideways`).toBeLessThanOrEqual(0);
            const unreached = await keyboardUnreached(first.page);
            expect(unreached, `${language} ${theme} #${section}: not reachable by Tab`).toEqual([]);
            await settings.screenshot(join(SHOTS, `L13-375-${section}-${language}-${theme}.png`));
          }
        }
      }
    } finally {
      await settingsPageDriver(first.page, locale).setAppearance({ language: "system", theme: "system" }).catch(() => undefined);
    }
  });

  /* ------------------------------------------------------------------------------------------- */
  /* L14 - looking costs nothing                                                                 */
  /* ------------------------------------------------------------------------------------------- */

  test("L14: opening the page and every card makes no model call", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(!broker || !COUNT_FILE, `${BROKER_SKIP}, and FAKE_ACP_COUNT_PROMPTS`);
    const before = (await promptLines()).length;
    const started = Date.now();
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale, route: "#agents" });
    await expect
      .poll(async () => (await settings.agentCards()).filter((card) => card.state !== null).length, { timeout: 5_000 })
      .toBe(AGENTS.length);
    // eslint-disable-next-line no-console -- SC-177's number.
    console.log(`[L14] states shown ${Date.now() - started} ms after opening`);
    for (const agent of AGENTS) await settings.setCardOpen(agent, true);
    for (const section of ["overview", "outside", "sites", "connection", "usher"]) await settings.goto(`#${section}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect((await promptLines()).length, "the page asked a model").toBe(before);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* Helpers                                                                                      */
/* ------------------------------------------------------------------------------------------- */

type Fixtures = { extensionContext: BrowserContext; extensionId: string; extensionWorker: PackagedWorker };

function agentName(agent: SettingsAgent): string {
  return agentNameOf(agent, locale);
}

/** The owner's tab on the fixture site and its side panel, on the Sessions tab. */
async function ownerPanel(fixtures: Fixtures): Promise<{ panel: SidePanelDriver; ownerPage: Page; ownerTabId: number }> {
  const { extensionContext, extensionId, extensionWorker } = fixtures;
  const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
  await ownerPage.goto(`${SITE}/waiting`);
  await ownerPage.bringToFront();
  const ownerTabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({ context: extensionContext, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy });
  await waitForAgentPanel(panel);
  return { panel, ownerPage, ownerTabId };
}

/** The panel with an outside MCP agent paired, as the sibling journeys start. */
async function pairedPanel(fixtures: Fixtures): Promise<{ panel: SidePanelDriver; client: McpHarnessClient }> {
  const { panel } = await ownerPanel(fixtures);
  const client = await startMcpClient({ clientName: "Claude Code" });
  await panel.clickIfPresent(ui("agent.retry"));
  await pairWithFirstCall(client, panel, { locale, timeoutMs: 60_000 });
  return { panel, client };
}

/** Settings tabs of this extension, as the browser counts them (whatever opened them). */
async function settingsTabCount(worker: PackagedWorker, extensionId: string): Promise<number> {
  return worker.evaluate(async (prefix: string) => (await chrome.tabs.query({})).filter((tab) => (tab.url ?? tab.pendingUrl ?? "").startsWith(prefix)).length, `chrome-extension://${extensionId}/settings.html`);
}

async function settingsPage(context: BrowserContext, extensionId: string): Promise<Page> {
  await expect.poll(() => settingsPages(context, extensionId).length, { timeout: 15_000 }).toBeGreaterThan(0);
  return settingsPages(context, extensionId)[0]!;
}

async function selectedTab(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[role=tab][aria-selected=true]')?.id?.replace('agent-tab-','') ?? null")) as
    | string
    | null;
}

async function chooseTab(panel: SidePanelDriver, name: "conversation" | "sessions"): Promise<void> {
  expect(await panel.evaluatePanel(`(()=>{const b=document.getElementById('agent-tab-${name}');if(!b)return false;b.click();return true})()`, true)).toBe(
    true,
  );
  await expect.poll(() => selectedTab(panel), { timeout: 10_000 }).toBe(name);
}

async function setupCard(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[data-setup]')?.getAttribute('data-setup') ?? null")) as string | null;
}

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

async function sendMessage(panel: SidePanelDriver, text: string): Promise<void> {
  await fillAndSend(panel, text);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelector('.agent-conversation-composer textarea')?.value ?? null"), { timeout: 10_000 })
    .toBe("");
}

async function logText(panel: SidePanelDriver): Promise<string> {
  return String((await panel.evaluatePanel("document.querySelector('.agent-conversation-log')?.innerText ?? ''")) ?? "");
}

async function composerReady(panel: SidePanelDriver): Promise<boolean> {
  return (await panel.evaluatePanel(
    `(()=>{const f=document.querySelector('.agent-conversation-composer');if(!f)return false;` +
      `return ![...f.querySelectorAll('button')].some((b)=>(b.textContent??'').trim()===${JSON.stringify(ui("conversation.stop"))})})()`,
  )) as boolean;
}

/** 044 D-044-7: there is no agent chip - the box takes words once Usher is ready and no first-open card is up. */
async function waitForNewConversation(panel: SidePanelDriver): Promise<void> {
  await expect
    .poll(
      () =>
        panel.evaluatePanel(
          "(()=>{const e=document.querySelector('.agent-conversation-composer textarea');return !!e&&!e.disabled&&document.querySelector('[data-usher-card]')===null})()",
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Sends a first message to Usher, answers the first-use card if it comes, and waits for the echo. */
async function startConversation(panel: SidePanelDriver): Promise<void> {
  await waitForNewConversation(panel);
  await fillAndSend(panel, "opening");
  await expect
    .poll(
      async () => {
        if ((await setupCard(panel)) === "first-use") await panel.clickIfPresent(ui("conversation.firstUse.allow"));
        return logText(panel);
      },
      { timeout: 60_000 },
    )
    .toContain("echo:opening");
  await expect.poll(() => composerReady(panel), { timeout: 30_000 }).toBe(true);
}

/** Whether a consent card is up on the panel. */
async function promptUp(panel: SidePanelDriver): Promise<boolean> {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  return (await panel.evaluatePanel("document.querySelector('.agent-prompt') !== null")) === true;
}

/** Anything on the Sessions tab that would set a standing permission (FR-392): none is expected. */
async function standingControls(panel: SidePanelDriver): Promise<string[]> {
  return (await panel.evaluatePanel(
    `(()=>{const p=document.querySelector('[role=tabpanel]')??document.body;const out=[];` +
      `for(const e of p.querySelectorAll('[data-site],[data-upload-root],[data-transition],input[type=checkbox],input[type=radio],select,[role=switch]'))out.push(e.outerHTML.slice(0,80));` +
      `for(const b of p.querySelectorAll('button')){const t=(b.textContent??'').trim();if(${JSON.stringify([ui("agent.unpair"), ui("settings.sites.revoke")])}.includes(t))out.push(t)}` +
      `return out})()`,
  )) as string[];
}

/** Every enabled control of the shown section, by Tab from the top; the ones never focused. */
async function keyboardUnreached(page: Page): Promise<string[]> {
  const wanted = (await page.evaluate(() => {
    const root = document.querySelector(".settings-page") ?? document.body;
    return [...root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")]
      .filter((element) => {
        if ((element as HTMLButtonElement).disabled) return false;
        if (element.getAttribute("tabindex") === "-1") return false;
        if (element instanceof HTMLInputElement && element.type === "radio" && !element.checked) return false;
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return style.visibility !== "hidden" && style.display !== "none" && (box.width > 0 || box.height > 0 || element instanceof HTMLInputElement);
      })
      .map((element, index) => {
        element.setAttribute("data-kbd", String(index));
        return String(index);
      });
  })) as string[];
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const seen = new Set<string>();
  for (let step = 0; step < wanted.length + 10; step += 1) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(() => document.activeElement?.getAttribute("data-kbd") ?? null);
    if (id !== null) seen.add(id);
  }
  const missing = wanted.filter((id) => !seen.has(id));
  return page.evaluate(
    (ids: string[]) =>
      ids.map((id) => {
        const element = document.querySelector(`[data-kbd="${id}"]`);
        return `${element?.tagName.toLowerCase()} ${element?.getAttribute("aria-label") ?? element?.textContent?.trim().slice(0, 40) ?? ""}`;
      }),
    missing,
  );
}

async function panelShot(panel: SidePanelDriver, name: string): Promise<void> {
  const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
  const data = (shot.result as { data?: string } | undefined)?.data;
  if (data !== undefined) await writeFile(join(SHOTS, name), Buffer.from(data, "base64"));
}

/** A user path or account name in text the owner copies out (SC-174). */
function namesThisAccount(text: string): string | undefined {
  const haystack = text.toLowerCase();
  return [homedir(), userInfo().username].map((needle) => needle.toLowerCase()).find((needle) => needle.length > 2 && haystack.includes(needle));
}

/** The fake's prompt counter: one session id per model prompt. */
async function promptLines(): Promise<string[]> {
  const raw = await readFile(COUNT_FILE!, "utf8").catch(() => "");
  return raw.split(/\r?\n/u).filter((line) => line.trim() !== "");
}

async function ok(client: McpHarnessClient, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const result = await client.callTool(tool, args);
  expect(result.isError, `${tool} failed: ${result.text}\nstderr:\n${client.stderr()}`).toBe(false);
  return result.json;
}

async function refFor(client: McpHarnessClient, tabId: number, label: string): Promise<string> {
  const found = await client.callTool("find", { tabId, query: label });
  expect(found.isError, `find '${label}' failed: ${found.text}`).toBe(false);
  const answer = found.json as { outcome: string; matches: Array<{ ref: string; label?: string }> };
  expect(answer.outcome, `find '${label}' answered ${answer.outcome}`).toBe("resolved");
  const match = answer.matches.find((candidate) => candidate.label === label) ?? answer.matches[0];
  expect(match?.ref, `find '${label}' returned no ref`).toBeTruthy();
  return match!.ref;
}

/** Ends this browser's brokers between tests, so the next one starts from the files (as agent-conversation does). */
async function stopBrokers(): Promise<void> {
  const data = hostDataDirectory();
  const pids: number[] = [];
  for (const name of await readdir(join(data, "brokers")).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    try {
      const pid = (JSON.parse(await readFile(join(data, "brokers", name), "utf8")) as { pid?: unknown }).pid;
      if (typeof pid === "number") pids.push(pid);
    } catch {
      // gone or being rewritten
    }
  }
  if (pids.length === 0) return;
  const filter = pids.map((pid) => `ProcessId=${pid}`).join(" OR ");
  const script = `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { [Console]::Out.WriteLine(('{0}' -f $_.ProcessId) + [char]9 + $_.CommandLine) }`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 30_000 });
  for (const row of stdout.split(/\r?\n/u)) {
    const tab = row.indexOf("\t");
    if (tab <= 0 || !/broker\.js/u.test(row.slice(tab + 1))) continue;
    try {
      process.kill(Number(row.slice(0, tab)));
    } catch {
      // already gone
    }
  }
}

/** A Test needs the side-panel-agent consent (FR-299): given here when the profile has not given it. */
async function grantConsent(settings: SettingsPageDriver): Promise<void> {
  if ((await settings.consent()) !== "granted") await settings.setBrowserTools(true);
  await settings.goto("#agents");
}
