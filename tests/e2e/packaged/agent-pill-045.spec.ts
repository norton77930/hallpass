import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import { hostDataDirectory } from "@hallpass/agent-host";
import { HELD_HINT } from "@hallpass/contracts";
import { lookup } from "../../../apps/extension/src/locales/catalog.js";
import { startMcpClient, type McpHarnessClient, type ToolCallResult } from "../../harness/mcp-client.js";
import { pairWithFirstCall } from "../fixtures/agent-pairing.js";
import { openSettingsPage, type SettingsPageDriver } from "../fixtures/settings-page-driver.js";
import { copyFor, localeFromEnv, openSidePanel, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, readLiveBrowserRecords, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

/**
 * 045 / T1291, T1292 - the page indicator's captures (one PNG per visual gate) and its live checks.
 *
 * Rerunnable command (PowerShell; the private-browser recipe of CLAUDE.md "Browser suites" - the skill
 * `.claude/skills/verify-hallpass` starts the browser with the private LOCALAPPDATA and the page fixtures).
 * The pill's words come from the browser's own UI language, so each locale is its own launch:
 *
 *   # en-US: 23 visual gates (acting 4, idle 4, held 4, menu 4, undelivered 4, cross 3) + the live checks
 *   $env:HALLPASS_TEST_MODE=1; $env:HALLPASS_BROKER_TEST_AGENT='["cmd.exe","/c","node","--experimental-strip-types","<repo>/tests/harness/fake-acp-agent.ts"]'
 *   $env:FAKE_ACP_LOG="<scratch>/acp.log"; $env:FAKE_ACP_STORE="<scratch>/store.json"
 *   node .claude/skills/verify-hallpass/scripts/verify.mjs launch ; node .claude/skills/verify-hallpass/scripts/verify.mjs doctor
 *   $env:HALLPASS_CDP_ENDPOINT="http://127.0.0.1:9222"; $env:HALLPASS_FOREIGN_AGENT_SERVERS="allow"
 *   $env:LOCALAPPDATA="<repo>/test-results/verify-hallpass/instance/localappdata"; $env:HALLPASS_045_OUT="test-results/<run-id>/045"
 *   npx playwright test --config playwright.extension.config.ts tests/e2e/packaged/agent-pill-045.spec.ts --reporter=list
 *   node .claude/skills/verify-hallpass/scripts/verify.mjs cleanup
 *
 *   # zh-TW: 20 visual gates; launch with $env:HALLPASS_VERIFY_LANG="zh-TW" and run with $env:HALLPASS_LOCALE="zh-TW",
 *   # `--grep "vis:"` (the live checks are the en-US run's), the same HALLPASS_045_OUT so both runs land in one directory.
 *
 * Without HALLPASS_045_OUT the PNGs go to `<outputDir of the run>/045/`. Each is named by its gate id in
 * `.claude/acceptance/spec-045.json` and is a viewport shot of the page with the card in its corner.
 * The live checks log one `[045] <gate id>: ...` measurement line each.
 *
 * Doctor note: with the registered native host belonging to another checkout, doctor's host-difference line
 * (packages/agent-host/dist/broker/codex-strict.js stale from 042, packages/contracts/dist/agent-tools.js
 * differing only by the optional `conversationId` the host never uses) was ruled inert by main for these two
 * modules; every other doctor line must be ok.
 *
 * How the facts are observed: the card is read from the open shadow root under `[data-hallpass-pill]`; the
 * owner's press is `Input.dispatchMouseEvent` through CDP at the control's coordinates (trusted, as in
 * agent-pill-stop.spec.ts); the agent's press is its own `computer left_click` tool at the same coordinates.
 * The side-panel conversation checks need the fake ACP agent in the browser's environment (see
 * agent-conversation.spec.ts) and skip without it. Attach mode only.
 */

const locale = localeFromEnv();
const copy = copyFor(locale);
const ui = (key: string): string => lookup(key, locale);
const loc = locale === "zh-TW" ? "zh" : "en";

const SITE = "https://127.0.0.1:19443";
const PILL = "data-hallpass-pill";
const GLOW = "data-hallpass-glow";

const words = {
  acting: ui("agent.indicator.acting"),
  idle: ui("agent.indicator.idle"),
  held: ui("agent.indicator.held"),
  stop: ui("agent.indicator.stop"),
  resume: ui("agent.indicator.resume"),
  menu: ui("agent.indicator.menu"),
  backToTab: ui("agent.indicator.focusMain"),
  openPanel: ui("agent.indicator.openPanel"),
  moveToTop: ui("agent.indicator.moveToTop"),
  moveToBottom: ui("agent.indicator.moveToBottom"),
  stopAgent: ui("agent.indicator.stopAgent"),
  stopUndelivered: ui("agent.indicator.stopUndelivered"),
};

type Scheme = "light" | "dark";
type Width = 1280 | 360;
const WIDTHS: readonly Width[] = [1280, 360];
const SCHEMES: readonly Scheme[] = ["light", "dark"];

test.describe("045 page indicator", () => {
  test.skip(
    !process.env.HALLPASS_CDP_ENDPOINT,
    "attach mode only: the native-messaging host is a machine install, so the browser under test " +
      "must be one the runner started and pointed at the installed host (HALLPASS_CDP_ENDPOINT).",
  );

  /* ---------------------------------------------------------------- T1291: the visual gates */

  for (const scheme of SCHEMES) {
    test(`vis: acting, idle, held and menu on the ${scheme} page (${locale})`, async ({ extensionContext, extensionId, extensionWorker }, testInfo) => {
      test.setTimeout(480_000);
      const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
      try {
        const client = await pairedClient(journey);
        const { tabId, page } = await openAgentTab(journey, client, `/pill-045-${scheme}`);
        await page.emulateMedia({ colorScheme: scheme });

        // idle first: the outside agent's last call (the tab it made) ended normally, nobody pressed Stop or
        // Resume, and the shot is taken at least six seconds after that call.
        const lastCallEnded = Date.now();
        await sleepUntil(lastCallEnded + 6_200);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 800 });
          await sleep(300);
          await shootIdle(page, testInfo, `vis-idle-${scheme}-${loc}-${width}`);
        }

        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 800 });
          // acting: one slow call in flight.
          const slow = client.callTool("wait", { tabId, forMs: 15_000 }).catch(() => undefined);
          await waitForCard(page, "acting");
          await expectActing(page);
          await shoot(page, testInfo, `vis-acting-${scheme}-${loc}-${width}`);

          // menu: opened by the owner's press on the acting card's ⋯.
          await ownerPress(journey.context, page, { kind: "more" });
          await expect.poll(async () => (await readCard(page))?.menu ?? null, { timeout: 5_000 }).not.toBeNull();
          expect((await readCard(page))?.menu).toEqual([words.backToTab, words.openPanel, words.moveToBottom]);
          await shoot(page, testInfo, `vis-menu-${scheme}-${loc}-${width}`);
          await page.keyboard.press("Escape");
          await expect.poll(async () => (await readCard(page))?.menu ?? null, { timeout: 5_000 }).toBeNull();

          // held: the owner's Stop on the acting card.
          await ownerPress(journey.context, page, { kind: "stop" });
          await waitForCard(page, "held");
          await slow;
          expect((await readCard(page))?.text).toBe(words.held);
          await shoot(page, testInfo, `vis-held-${scheme}-${loc}-${width}`);

          // Resume, so the next width starts from a running session.
          await ownerPress(journey.context, page, { kind: "resume" });
          await expect.poll(async () => (await readCard(page))?.mode, { timeout: 15_000 }).not.toBe("held");
        }
      } finally {
        await journey.close();
      }
    });
  }

  test(`vis: the dark page under the light browser scheme (${locale})`, async ({ extensionContext, extensionId, extensionWorker }, testInfo) => {
    test.skip(locale !== "en-US", "the cross gates are en-US only");
    test.setTimeout(300_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      const { tabId, page } = await openAgentTab(journey, client, "/pill-045-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 1280, height: 800 });
      // idle first, as above: six seconds after a call that ended normally, no owner Stop or Resume before it.
      const lastCallEnded = Date.now();
      await sleepUntil(lastCallEnded + 6_200);
      await shootIdle(page, testInfo, "vis-cross-idle");

      const slow = client.callTool("wait", { tabId, forMs: 15_000 }).catch(() => undefined);
      await waitForCard(page, "acting");
      await shoot(page, testInfo, "vis-cross-acting");
      await ownerPress(journey.context, page, { kind: "stop" });
      await waitForCard(page, "held");
      await slow;
      await shoot(page, testInfo, "vis-cross-held");
    } finally {
      await journey.close();
    }
  });

  test(`vis: a Stop press the worker never answers, on both pages (${locale})`, async ({ extensionContext, extensionId, extensionWorker }, testInfo) => {
    test.setTimeout(300_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      // The "not delivered" note is untimed: it stays until a redraw, which an orphaned script never gets. So each
      // gate has its own tab (the query keeps the tabs' URLs apart; the fixture server ignores it).
      const gates: Array<{ scheme: Scheme; width: Width; page: Page; tabId: number }> = [];
      for (const width of WIDTHS) {
        for (const scheme of SCHEMES) {
          const opened = await openAgentTab(journey, client, `/pill-045-${scheme}?w=${width}`);
          await opened.page.emulateMedia({ colorScheme: scheme });
          await opened.page.setViewportSize({ width, height: 800 });
          gates.push({ scheme, width, page: opened.page, tabId: opened.tabId });
        }
      }
      // All the tabs are the session's, so a call in flight makes every card acting.
      const slow = client.callTool("wait", { tabId: gates[0]?.tabId ?? 0, forMs: 15_000 }).catch(() => undefined);
      for (const gate of gates) await waitForCard(gate.page, "acting");

      // An extension reload leaves each page's old script alive without an extension context: its
      // `sendMessage` rejects, which is what a press the worker never answers is (034 scenario 10).
      await reloadOrSkip();
      await sleep(1_500);
      for (const gate of gates) expect(await readCard(gate.page), "the old card must still be on the page after the reload").toBeDefined();

      for (const gate of gates) {
        await waitForCard(gate.page, "acting", 15_000);
        await ownerPress(journey.context, gate.page, { kind: "stop" });
        await expect
          .poll(async () => (await readCard(gate.page))?.text ?? "", { timeout: 4_000, intervals: [100, 200, 250], message: "the not-delivered words" })
          .toBe(words.stopUndelivered);
        await sleep(300);
        // The card shows the warning mark, the note and the menu button only: no Stop, no Resume.
        const noted = await readCard(gate.page);
        expect(noted?.buttons.filter((text) => text === words.stop || text === words.resume), JSON.stringify(noted)).toEqual([]);
        await shoot(gate.page, testInfo, `vis-undelivered-${gate.scheme}-${loc}-${gate.width}`);
      }
      void slow;
    } finally {
      await journey.close();
    }
  });

  /* ------------------------------------------------------------------ T1292: the live checks */

  test("live: live-stop-outside - Stop on an outside agent's slow call", async ({ extensionContext, extensionId, extensionWorker }, testInfo) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.setTimeout(240_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      const { tabId, page } = await openAgentTab(journey, client, "/pill-045-light");
      const startedAt = Date.now();
      const slow = client.callTool("wait", { tabId, forMs: 15_000 });
      await waitForCard(page, "acting");
      const pressedAt = Date.now();
      await ownerPress(journey.context, page, { kind: "stop" });
      await waitForCard(page, "held", 2_000);
      const heldMs = Date.now() - pressedAt;
      const card = await readCard(page);
      expect(card?.text).toBe(words.held);
      expect(card?.buttons).toContain(words.resume);
      // #98, #99 (gate live-held-once): held, the word is said once - on the card - and the pointer has no caption.
      await sleep(500);
      const held = await readSaid(page);
      expect(held.captions, "held: no pointer caption on the page (#99)").toBe(0);
      expect(held.heldWordCount, `held: "${words.held}" exactly once, page + card (#99): ${JSON.stringify(held)}`).toBe(1);
      await shoot(page, testInfo, "fix9899-held");
      const answered = await slow;
      const answeredMs = Date.now() - pressedAt;
      const next = await client.callTool("tabs_context");
      expectHeldRefusal(next, "the next call", client);
      // #98 (gate live-resume-clean): after Resume, before the agent's next successful call, nothing says Stopped.
      await ownerPress(journey.context, page, { kind: "resume" });
      await expect
        .poll(async () => (await readCard(page))?.mode, { timeout: 4_000, message: "the card never left the held state" })
        .not.toBe("held");
      await sleep(500);
      const resumed = await readSaid(page);
      expect(resumed.captions, "resumed: no pointer caption on the page (#98)").toBe(0);
      expect(resumed.heldWordCount, `resumed: "${words.held}" nowhere, page + card (#98): ${JSON.stringify(resumed)}`).toBe(0);
      await shoot(page, testInfo, "fix9899-resumed");
      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(
        `[045] live-stop-outside: call in flight ${pressedAt - startedAt} ms; press -> Stopped card with Resume ${heldMs} ms (limit 2000); ` +
          `slow call answered ${answeredMs} ms after the press (isError=${answered.isError} ${answered.text.slice(0, 80)}); next call: ${JSON.stringify(answerOf(next))}`,
      );
      expect(heldMs).toBeLessThanOrEqual(2_000);
    } finally {
      await journey.close();
    }
  });

  test("live: live-acting-idle - two calls a second apart, then none", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.setTimeout(240_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      const { page } = await openAgentTab(journey, client, "/pill-045-light");
      await waitForCard(page, "idle", 15_000);
      await sleep(500);

      const firstStart = Date.now();
      await callOk(client, "tabs_context");
      await sleep(Math.max(0, 1_000 - (Date.now() - firstStart)));
      await callOk(client, "tabs_context");
      const lastEnded = Date.now();

      const samples: Array<{ at: number; mode: string; glow: boolean }> = [];
      let idleAt: number | undefined;
      while (Date.now() - lastEnded < 12_000) {
        const card = await readCard(page);
        const at = Date.now() - lastEnded;
        samples.push({ at, mode: card?.mode ?? "none", glow: card?.glow ?? false });
        if (card?.mode === "idle") {
          idleAt = at;
          break;
        }
        await sleep(100);
      }
      expect(idleAt, "the card never turned idle").toBeDefined();
      const early = samples.filter((sample) => sample.at < 4_000);
      expect(early.every((sample) => sample.mode === "acting"), `acting until 4 s: ${JSON.stringify(early.filter((sample) => sample.mode !== "acting"))}`).toBe(true);
      expect(samples.filter((sample) => sample.mode === "acting").every((sample) => sample.glow), "the glow is drawn while acting").toBe(true);
      const idleCard = await readCard(page);
      expect(idleCard?.glow, "the glow is gone when idle").toBe(false);
      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(
        `[045] live-acting-idle: two calls ${Math.round(lastEnded - firstStart)} ms apart in total; acting in ${samples.filter((sample) => sample.mode === "acting").length} samples ` +
          `through ${samples.filter((sample) => sample.mode === "acting").at(-1)?.at} ms after the last call; idle at ${idleAt} ms (window 4000-7000); glow off when idle: ${!idleCard?.glow}`,
      );
      expect(idleAt!).toBeGreaterThanOrEqual(4_000);
      expect(idleAt!).toBeLessThanOrEqual(7_000);
    } finally {
      await journey.close();
    }
  });

  test("live: live-idle-menu - the idle card opens the menu, every item in two presses", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.setTimeout(300_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      // The session's main tab is the one its last effect landed on (the second tab it makes); the card
      // under test is on the first, so "back to the agent's tab" has somewhere else to go.
      const { page } = await openAgentTab(journey, client, "/pill-045-light");
      const main = await openAgentTab(journey, client, "/pill-045-dark");
      await waitForCard(page, "idle", 15_000);
      const lines: string[] = [];

      const openIdleMenu = async (): Promise<string[]> => {
        await ownerPress(journey.context, page, { kind: "card" });
        await expect.poll(async () => (await readCard(page))?.menu ?? null, { timeout: 5_000, message: "the menu never opened" }).not.toBeNull();
        return (await readCard(page))?.menu ?? [];
      };

      // (1) back to the agent's tab: the main tab is in the background, one press on the card + one on the item.
      await page.bringToFront();
      expect(await tabActive(extensionWorker, main.tabId), "the main tab starts in the background").toBe(false);
      const items = await openIdleMenu();
      expect(items, "the idle menu of an outside agent").toEqual([words.backToTab, words.openPanel, words.moveToBottom, words.stopAgent]);
      await ownerPress(journey.context, page, { kind: "item", text: words.backToTab });
      await expect.poll(() => tabActive(extensionWorker, main.tabId), { timeout: 2_000 }).toBe(true);
      expect((await readCard(page))?.menu, "the menu closes after an item").toBeNull();
      lines.push("back to tab: 2 presses, main tab active");

      // (2) open side panel.
      await page.bringToFront();
      await closePanels(journey);
      await expect.poll(() => panelContexts(extensionWorker), { timeout: 10_000, message: "the panel must be closed" }).toEqual([]);
      await openIdleMenu();
      await ownerPress(journey.context, page, { kind: "item", text: words.openPanel });
      await expect.poll(async () => (await panelContexts(extensionWorker)).includes("SIDE_PANEL"), { timeout: 3_000 }).toBe(true);
      lines.push("open side panel: 2 presses, SIDE_PANEL context exists");

      // (3) move to the other edge, and back.
      await page.bringToFront();
      expect((await readCard(page))?.edge).toBe("top");
      await openIdleMenu();
      await ownerPress(journey.context, page, { kind: "item", text: words.moveToBottom });
      await expect.poll(async () => (await readCard(page))?.edge, { timeout: 3_000 }).toBe("bottom");
      expect(await storedEdge(extensionWorker)).toBe("bottom");
      const bottomItems = await openIdleMenu();
      expect(bottomItems).toContain(words.moveToTop);
      await ownerPress(journey.context, page, { kind: "item", text: words.moveToTop });
      await expect.poll(async () => (await readCard(page))?.edge, { timeout: 3_000 }).toBe("top");
      lines.push("move: 2 presses each way, edge top -> bottom -> top");

      // (4) Stop this agent holds an idle outside agent.
      await waitForCard(page, "idle", 5_000);
      await openIdleMenu();
      await ownerPress(journey.context, page, { kind: "item", text: words.stopAgent });
      await waitForCard(page, "held", 3_000);
      expectHeldRefusal(await client.callTool("tabs_context"), "the call after Stop this agent", client);
      lines.push("Stop this agent: 2 presses, card Stopped, next call owner-held");

      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(`[045] live-idle-menu: ${lines.join("; ")}; menu of the idle outside card: ${JSON.stringify(items)}`);
    } finally {
      await journey.close();
    }
  });

  test("live: live-agent-press - the agent's own clicks on the card, the menu button, Stop and a menu item", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.setTimeout(300_000);
    const journey = await openJourney({ extensionContext, extensionId, extensionWorker });
    try {
      const client = await pairedClient(journey);
      const settings = await journey.settings();
      const { tabId, page } = await openAgentTab(journey, client, "/pill-045-light");
      await settings.setSiteMode(SITE, "skip-checks");
      // Everything that reaches the pill is recorded by the page itself; the agent's clicks must reach none.
      await page.evaluate((attribute) => {
        const reached: Array<{ type: string; trusted: boolean }> = [];
        (window as unknown as { __p045: typeof reached }).__p045 = reached;
        for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
          window.addEventListener(
            type,
            (event) => {
              if (event.target instanceof Element && event.target.closest(`[${attribute}]`)) reached.push({ type, trusted: event.isTrusted });
            },
            true,
          );
        }
      }, PILL);
      const reachedPill = (): Promise<unknown[]> => page.evaluate(() => (window as unknown as { __p045: unknown[] }).__p045.slice());
      const clearReached = (): Promise<void> => page.evaluate(() => void ((window as unknown as { __p045: unknown[] }).__p045.length = 0));

      await closePanels(journey);
      await expect.poll(() => panelContexts(extensionWorker), { timeout: 10_000 }).toEqual([]);
      const edgeBefore = await storedEdge(extensionWorker);
      const log: string[] = [];

      const agentClickAt = async (what: string, spec: Target): Promise<void> => {
        const point = await centreOf(page, spec);
        expect(point, `no ${what} to click`).toBeDefined();
        await callOk(client, "computer", { tabId, action: "left_click", x: Math.round(point!.x), y: Math.round(point!.y) });
        log.push(`${what} @${Math.round(point!.x)},${Math.round(point!.y)}`);
      };
      const expectNothingDone = async (after: string): Promise<void> => {
        expect(await reachedPill(), `a press reached the pill after the agent clicked ${after}`).toEqual([]);
        expect((await readCard(page))?.mode, `the card was not held after ${after}`).not.toBe("held");
        expect(await panelContexts(extensionWorker), `no panel opened after ${after}`).toEqual([]);
        expect(await storedEdge(extensionWorker), `the owner's edge unchanged after ${after}`).toBe(edgeBefore);
      };

      // The idle card: the agent clicks it; no menu.
      await waitForCard(page, "idle", 15_000);
      await sleep(1_000);
      await agentClickAt("the idle card", { kind: "card" });
      await expectNothingDone("the idle card");
      expect((await readCard(page))?.menu, "the agent's click opened no menu").toBeNull();

      // The acting card (the click above made the session act): its ⋯ and its Stop.
      await waitForCard(page, "acting", 5_000);
      await agentClickAt("the menu button", { kind: "more" });
      await expectNothingDone("the menu button");
      expect((await readCard(page))?.menu, "the agent's click opened no menu").toBeNull();
      await waitForCard(page, "acting", 5_000);
      await agentClickAt("Stop", { kind: "stop" });
      await expectNothingDone("Stop");

      // A menu item: the owner opens the menu, the agent clicks the item's place.
      await waitForCard(page, "acting", 5_000);
      await ownerPress(journey.context, page, { kind: "more" });
      await expect.poll(async () => (await readCard(page))?.menu ?? null, { timeout: 5_000 }).not.toBeNull();
      // The owner's own press reached the pill, as it should; only the agent's are counted from here.
      await clearReached();
      await agentClickAt("the Open side panel item", { kind: "item", text: words.openPanel });
      await expectNothingDone("the Open side panel item");
      await waitForCard(page, "acting", 5_000);
      if ((await readCard(page))?.menu === null) {
        await ownerPress(journey.context, page, { kind: "more" });
        await clearReached();
      }
      await expect.poll(async () => (await readCard(page))?.menu ?? null, { timeout: 5_000 }).not.toBeNull();
      await agentClickAt("the Move item", { kind: "item", text: words.moveToBottom });
      await expectNothingDone("the Move item");

      // Nothing was stopped or held: the session still answers.
      await callOk(client, "tabs_context");
      expect(await reachedPill()).toEqual([]);
      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(`[045] live-agent-press: agent clicks ${log.join(" | ")}; presses that reached the pill: 0; held: no; panel contexts: 0; edge ${edgeBefore} unchanged`);
    } finally {
      await journey.close();
    }
  });

  /* ------------------------------------------- the side-panel conversation (the fake ACP agent) */

  test("live: live-stop-panel - Stop on the page ends a side-panel turn and the card turns idle", async ({ extensionContext, extensionId, extensionWorker }) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.skip(process.platform !== "win32", "side-panel conversations are Windows-only");
    test.skip(!conversationConfigured, CONVERSATION_SKIP_REASON);
    test.setTimeout(300_000);
    await resetHostConversationState(extensionWorker);
    try {
      // "/ordinary" has the Safe action button the click names (the page scenario 12 of agent-pill-stop uses).
      const { panel, ownerPage } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/ordinary" });
      await startConversation(panel);
      // The read puts the viewed tab into the conversation's session; the click on an Ask site then waits on
      // a consent card, so the turn is still running, in that tab, when the press lands.
      await sendMessage(panel, 'mcp:get_page_text:{"tabId":"$this"} mcp:click:{"tabId":"$this","target":"$ref:Safe%20action"}');
      await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:get_page_text:ok:");
      await expect.poll(async () => (await pinnedPrompt(panel))?.prompt ?? null, { timeout: 30_000 }).toBe("consent");
      expect(await composerReady(panel), "the turn is still running").toBe(false);
      await waitForCard(ownerPage, "acting", 20_000);

      const pressedAt = Date.now();
      await ownerPress(extensionContext, ownerPage, { kind: "stop" });
      await waitComposerReady(panel);
      const turnEndedMs = Date.now() - pressedAt;
      await waitForCard(ownerPage, "idle", 2_000);
      const idleMs = Date.now() - pressedAt;
      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(`[045] live-stop-panel: press -> turn ended (composer ready) ${turnEndedMs} ms; press -> card idle ${idleMs} ms (limit 2000)`);
      expect(await stoppedSaid(panel), "the panel says the turn was stopped").toBe(true);
      expect(idleMs).toBeLessThanOrEqual(2_000);
    } finally {
      await stopBrokers();
      await clearHostFiles();
    }
  });

  test("live: live-session-titles - the Sessions tab shows each conversation's title, else Usher", async ({ extensionContext, extensionId, extensionWorker }, testInfo) => {
    test.skip(locale !== "en-US", "the live checks run with the en-US browser");
    test.skip(process.platform !== "win32", "side-panel conversations are Windows-only");
    test.skip(!conversationConfigured, CONVERSATION_SKIP_REASON);
    test.setTimeout(420_000);
    await resetHostConversationState(extensionWorker);
    try {
      const { panel } = await ownerPanel({ extensionContext, extensionId, extensionWorker, path: "/pill-045-light" });
      // The broker titles a conversation with the first line of its first message (conversation.ts titleOf), and
      // the fake agent has no way to set another title; so each conversation's first message starts with its title.
      const titles = ["Alpha trip notes", "Beta budget"];
      await startConversation(panel);
      await sendMessage(panel, `${titles[0]} mcp:tabs_context:{}`);
      await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:tabs_context:ok:");
      await waitComposerReady(panel);

      await newConversation(panel);
      await sendMessage(panel, `${titles[1]} mcp:tabs_context:{}`);
      await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:tabs_context:ok:");
      await waitComposerReady(panel);

      // The third conversation's first message is only the tool call: its title is that line.
      await newConversation(panel);
      await sendMessage(panel, "mcp:tabs_context:{}");
      await expect.poll(() => logText(panel), { timeout: 30_000 }).toContain("mcp:tabs_context:ok:");
      await waitComposerReady(panel);

      await chooseTab(panel, "sessions");
      await expect.poll(async () => (await sessionCardNames(panel)).length, { timeout: 30_000, message: "three panel session cards" }).toBe(3);
      // The broker names a conversation when its first message is recorded; the list takes that name on its next refresh.
      await expect
        .poll(async () => (await sessionCardNames(panel)).every((name) => name.title !== "New conversation"), { timeout: 20_000, message: "every card has taken its title" })
        .toBe(true);
      const names = await sessionCardNames(panel);
      const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
      const data = (shot.result as { data?: string } | undefined)?.data;
      if (data) {
        const dir = outputDirFor(testInfo);
        await writeFile(join(dir, "live-session-titles.png"), Buffer.from(data, "base64"));
      }
      // eslint-disable-next-line no-console -- the measurement line of the gate.
      console.log(`[045] live-session-titles: session cards ${JSON.stringify(names)}`);
      for (const title of titles) expect(names.some((name) => name.title.startsWith(title)), `a card titled ${title}`).toBe(true);
      // "Usher" is the fallback when the panel does not know the conversation's title; the broker gives every
      // conversation that has a message a title, so no live conversation reaches it (the unit test
      // session-card-title-045.test.tsx covers it). The card of the third conversation shows its first line.
      expect(names.some((name) => name.title === "mcp:tabs_context:{}"), "the third card shows its first line").toBe(true);
      for (const name of names) {
        expect(name.text, `no folder name or id on a panel conversation card: ${name.text}`).not.toMatch(/hallpass-|[0-9a-f]{8}-[0-9a-f]{4}|conv-|[A-Za-z]:[\\/]/u);
      }
    } finally {
      await stopBrokers();
      await clearHostFiles();
    }
  });
});

/* ------------------------------------------------------------------------------------------------
 * The journey: the side panel, the clients of this test and the owner's own tab.
 * ---------------------------------------------------------------------------------------------- */

type Fixtures = { extensionContext: BrowserContext; extensionId: string; extensionWorker: PackagedWorker };

type Journey = {
  context: BrowserContext;
  extensionId: string;
  worker: PackagedWorker;
  ownerPage: Page;
  panel: SidePanelDriver;
  connect(): Promise<McpHarnessClient>;
  settings(): Promise<SettingsPageDriver>;
  close(): Promise<void>;
};

async function openJourney(fixtures: Fixtures): Promise<Journey> {
  const { extensionContext: context, extensionId, extensionWorker: worker } = fixtures;
  const permissions = await worker.evaluate(() => chrome.runtime.getManifest().permissions ?? []);
  expect(permissions, "the attached browser must have apps/extension/dist/agent loaded").toContain("nativeMessaging");

  const ownerPage = context.pages()[0] ?? (await context.newPage());
  await ownerPage.goto(`${SITE}/waiting`);
  await ownerPage.bringToFront();
  const ownerTabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({ context, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy });
  await waitForAgentPanel(panel);

  const clients: McpHarnessClient[] = [];
  let settingsDriver: SettingsPageDriver | undefined;
  const journey: Journey = {
    context,
    extensionId,
    worker,
    ownerPage,
    panel,
    async connect() {
      const started = await startMcpClient({ clientName: "Claude Code" });
      clients.push(started);
      return started;
    },
    async settings() {
      settingsDriver ??= await openSettingsPage({ context, worker, extensionId, locale, route: "#sites" });
      return settingsDriver;
    },
    async close() {
      await restoreEdgeToTop(journey).catch(() => undefined);
      for (const started of clients) await started.close().catch(() => undefined);
    },
  };
  return journey;
}

/** A client the owner has paired: the first call raises the card, Accept is pressed, the call is answered. */
async function pairedClient(journey: Journey): Promise<McpHarnessClient> {
  const client = await journey.connect();
  await journey.panel.clickIfPresent(ui("agent.retry"));
  await pairWithFirstCall(client, journey.panel, { locale });
  return client;
}

/** The session opens a tab on `path`; resolves once the page has a card. */
async function openAgentTab(journey: Journey, client: McpHarnessClient, path: string): Promise<{ tabId: number; page: Page }> {
  const url = `${SITE}${path}`;
  const created = (await callOk(client, "tabs_create", { url })) as { tabId: number };
  const page = await agentPage(journey.context, url);
  await expect.poll(async () => (await readCard(page)) !== undefined, { timeout: 20_000, message: "the page never drew its card" }).toBe(true);
  return { tabId: created.tabId, page };
}

async function restoreEdgeToTop(journey: Journey): Promise<void> {
  if ((await storedEdge(journey.worker)) !== "bottom") return;
  for (const page of journey.context.pages()) {
    const card = await readCard(page);
    if (card?.edge === "bottom") {
      await ownerPress(journey.context, page, card.mode === "idle" ? { kind: "card" } : { kind: "more" });
      await ownerPress(journey.context, page, { kind: "item", text: words.moveToTop });
      break;
    }
  }
  await sleep(500);
  if ((await storedEdge(journey.worker)) === "bottom") await journey.worker.evaluate(() => chrome.storage.local.set({ agentPillEdge: "top" }));
}

/* ------------------------------------------------------------------------------------------------
 * The card, read from its open shadow root and pressed the way the owner presses it.
 * ---------------------------------------------------------------------------------------------- */

type Card = {
  mode: "acting" | "idle" | "held" | "unknown";
  text: string;
  glow: boolean;
  edge: "top" | "bottom";
  box: { x: number; y: number; width: number; height: number };
  /** The open menu's item names, else null. */
  menu: string[] | null;
  buttons: string[];
};

async function readCard(page: Page): Promise<Card | undefined> {
  try {
    return await page.evaluate(
      ({ pill, glow }) => {
        const root = document.querySelector(`[${pill}]`)?.shadowRoot;
        const card = root?.querySelector(".card");
        if (!root || !card) return undefined;
        const mode = card.classList.contains("idle") ? "idle" : card.querySelector(".btn.stop") ? "acting" : card.querySelector(".btn.primary") ? "held" : "unknown";
        const rect = card.getBoundingClientRect();
        const wrapAt = root.querySelector(".wrap")?.getAttribute("data-edge");
        return {
          mode,
          text: card.querySelector(".text")?.textContent ?? "",
          glow: document.querySelector(`[${glow}]`) !== null,
          edge: wrapAt === "bottom" ? "bottom" : "top",
          box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          menu: root.querySelector(".menu") ? [...root.querySelectorAll(".menu .mi")].map((item) => item.textContent ?? "") : null,
          buttons: [...root.querySelectorAll("button")].map((button) => button.textContent ?? ""),
        } as Card;
      },
      { pill: PILL, glow: GLOW },
    );
  } catch {
    return undefined;
  }
}

/**
 * What the page says right now: the pointer's captions (`[data-hallpass-words]` in the top document) and how
 * often the held word appears in the page's visible text plus the card's shadow-root text (the card is not
 * part of `body.innerText`, so both are read).
 */
async function readSaid(page: Page): Promise<{ captions: number; heldWordCount: number }> {
  return page.evaluate(
    ({ pill, held }) => {
      const cardText = document.querySelector(`[${pill}]`)?.shadowRoot?.querySelector(".card")?.textContent ?? "";
      const text = `${document.body.innerText}\n${cardText}`;
      return { captions: document.querySelectorAll("[data-hallpass-words]").length, heldWordCount: text.split(held).length - 1 };
    },
    { pill: PILL, held: words.held },
  );
}

async function waitForCard(page: Page, mode: Card["mode"], timeoutMs = 20_000): Promise<void> {
  await expect
    .poll(async () => (await readCard(page))?.mode, { timeout: timeoutMs, intervals: [50, 100, 100, 200], message: `the card never showed ${mode}` })
    .toBe(mode);
}

async function expectActing(page: Page): Promise<void> {
  const card = await readCard(page);
  expect(card?.text).toBe(words.acting);
  expect(card?.buttons.filter((text) => text !== ""), "Stop is the one labelled control").toEqual([words.stop]);
  expect(card?.glow, "the glow is drawn while acting").toBe(true);
}

type Target =
  | { kind: "stop" | "resume" | "more" | "card" | "label" }
  | { kind: "item"; text: string };

/** The centre of a control of the card, in viewport coordinates; `undefined` when it is not drawn. */
async function centreOf(page: Page, target: Target): Promise<{ x: number; y: number } | undefined> {
  return page.evaluate(
    ({ pill, spec }) => {
      const root = document.querySelector(`[${pill}]`)?.shadowRoot;
      if (!root) return undefined;
      const selector = { stop: ".btn.stop", resume: ".btn.primary", more: ".ib", card: ".card", label: ".lbl", item: ".mi" }[spec.kind];
      const found = [...root.querySelectorAll(selector)].find((element) => spec.kind !== "item" || element.textContent === spec.text);
      if (!found) return undefined;
      const rect = found.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    { pill: PILL, spec: target },
  );
}

/**
 * The owner's press: the browser's own mouse events at the control's coordinates (`Input.dispatchMouseEvent`),
 * so the click the content script sees is trusted. The mouse is parked in a corner afterwards, so no hover
 * look is left on a capture.
 */
async function ownerPress(context: BrowserContext, page: Page, target: Target): Promise<void> {
  await page.bringToFront();
  const centre = await centreOf(page, target);
  expect(centre, `the card has no ${JSON.stringify(target)} to press`).toBeDefined();
  const cdp = await context.newCDPSession(page);
  try {
    const point = { x: centre?.x ?? 0, y: centre?.y ?? 0, button: "left" as const, clickCount: 1 };
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, clickCount: 0 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
    await sleep(120);
    // A press outside the card closes a menu, so the parking move is a move only, not a press.
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 3, y: 790, button: "none", clickCount: 0 });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/* ------------------------------------------------------------------------------------------------
 * Screenshots: one PNG per visual gate.
 * ---------------------------------------------------------------------------------------------- */

function outputDirFor(testInfo: TestInfo): string {
  const dir = resolve(process.env.HALLPASS_045_OUT ?? join(testInfo.project.outputDir, "045"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The viewport of the page, with the card in its corner, as `<gate id>.png`. */
/**
 * The idle shot: the card is idle with no glow and no Stop, at most 40 x 200 (SC-292, SC-290). What the agent's
 * cursor still says on the page is logged with the shot, not hidden.
 */
async function shootIdle(page: Page, testInfo: TestInfo, gateId: string): Promise<void> {
  await waitForCard(page, "idle");
  const idle = await readCard(page);
  expect(idle?.glow, "no glow on the idle card").toBe(false);
  expect(idle?.buttons.filter((text) => text === words.stop), "no Stop on the idle card").toEqual([]);
  expect(idle && idle.box.height <= 40 && idle.box.width <= 200, `idle card at most 40 x 200: ${JSON.stringify(idle?.box)}`).toBe(true);
  await shoot(page, testInfo, gateId);
  const captions = await page.evaluate(() => [...document.querySelectorAll("[data-hallpass-words]")].map((element) => element.textContent ?? ""));
  // eslint-disable-next-line no-console -- what the cursor says on the gate's shot.
  console.log(`[045] ${gateId}: cursor caption on the shot: ${JSON.stringify(captions)}`);
}

async function shoot(page: Page, testInfo: TestInfo, gateId: string): Promise<void> {
  await page.bringToFront();
  await sleep(250);
  const path = join(outputDirFor(testInfo), `${gateId}.png`);
  await page.screenshot({ path });
  await testInfo.attach(gateId, { path, contentType: "image/png" });
  // eslint-disable-next-line no-console -- where the picture is.
  console.log(`[045] ${gateId} -> ${path}`);
}

/* ------------------------------------------------------------------------------------------------
 * Worker state, calls and the rest.
 * ---------------------------------------------------------------------------------------------- */

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function sleepUntil(at: number): Promise<void> {
  const wait = at - Date.now();
  if (wait > 0) await sleep(wait);
}

async function tabActive(worker: PackagedWorker, tabId: number): Promise<boolean> {
  return worker.evaluate(async (id: number) => (await chrome.tabs.get(id)).active, tabId);
}

/** The owner's stored edge (`agentPillEdge`); nothing stored reads as top. */
async function storedEdge(worker: PackagedWorker): Promise<"top" | "bottom"> {
  const value = await worker.evaluate(async () => ((await chrome.storage.local.get("agentPillEdge")).agentPillEdge as string | undefined) ?? null);
  return value === "bottom" ? "bottom" : "top";
}

/** The context types of every side-panel document Chrome has (`SIDE_PANEL` for one `sidePanel.open` made). */
async function panelContexts(worker: PackagedWorker): Promise<string[]> {
  return worker.evaluate(async () =>
    (await chrome.runtime.getContexts({})).filter((context) => (context.documentUrl ?? "").includes("side-panel.html")).map((context) => String(context.contextType)),
  );
}

/** Closes every side-panel document (the browser's own way of closing it: its document goes). */
async function closePanels(journey: Journey): Promise<void> {
  const session = await journey.context.newCDPSession(journey.ownerPage);
  try {
    const { targetInfos } = (await session.send("Target.getTargets")) as { targetInfos: Array<{ targetId: string; url: string }> };
    for (const target of targetInfos) {
      if (target.url.startsWith(`chrome-extension://${journey.extensionId}/side-panel.html`)) {
        await session.send("Target.closeTarget", { targetId: target.targetId }).catch(() => undefined);
      }
    }
  } finally {
    await session.detach().catch(() => undefined);
  }
  await journey.ownerPage.bringToFront();
}

function answerOf(result: { text: string; json?: unknown }): unknown {
  try {
    return JSON.parse(result.text) as unknown;
  } catch {
    return result.json ?? { unparsed: result.text };
  }
}

function expectHeldRefusal(result: ToolCallResult, what: string, client: McpHarnessClient): void {
  expect(result.isError, `${what} was not refused: ${result.text}\nstderr:\n${client.stderr()}`).toBe(true);
  expect(answerOf(result), `${what}: ${result.text}`).toMatchObject({ outcome: "stopped", reason: "owner-held", hint: HELD_HINT });
}

async function callOk(client: McpHarnessClient, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const result = await client.callTool(tool, args);
  expect(result.isError, `${tool} failed: ${result.text}\nstderr:\n${client.stderr()}`).toBe(false);
  return result.json;
}

/** The Playwright page for a tab the *agent* opened. */
async function agentPage(context: BrowserContext, url: string, timeoutMs = 30_000): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = context.pages().find((page) => page.url() === url);
    if (found) return found;
    await sleep(200);
  }
  throw new Error(`agent-tab-not-found:${url}`);
}

async function reloadOrSkip(): Promise<void> {
  try {
    await reloadExtension(process.env.HALLPASS_CDP_ENDPOINT ?? "");
  } catch (error) {
    test.skip(true, `this browser refused Extensions.loadUnpacked, so the extension cannot be reloaded under it: ${String(error)}`);
  }
}

/** Reloads the extension in place; the page's old content script loses its extension context (034 scenario 10). */
async function reloadExtension(endpoint: string): Promise<void> {
  const version = (await (await fetch(`${endpoint}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((ready, failed) => {
    socket.addEventListener("open", () => ready(), { once: true });
    socket.addEventListener("error", () => failed(new Error("cdp-browser-socket-failed")), { once: true });
  });
  try {
    await new Promise<void>((done, failed) => {
      const timer = setTimeout(() => failed(new Error("cdp-browser-command-timeout:Extensions.loadUnpacked")), 30_000);
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; error?: unknown };
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error) failed(new Error(JSON.stringify(message.error)));
        else done();
      });
      socket.send(JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path: resolve("apps/extension/dist/agent") } }));
    });
  } finally {
    socket.close();
  }
}

/* ------------------------------------------------------------------------------------------------
 * The side-panel conversation with the fake ACP agent. Copied from agent-pill-stop.spec.ts scenario 12
 * (set-up, panel driver and clean-up), plus what the title check needs.
 * ---------------------------------------------------------------------------------------------- */

const execFileAsync = promisify(execFile);
const FAKE_LOG = process.env.FAKE_ACP_LOG;
const FAKE_STORE = process.env.FAKE_ACP_STORE;
const conversationConfigured =
  process.env.HALLPASS_TEST_MODE === "1" && Boolean(process.env.HALLPASS_BROKER_TEST_AGENT) && Boolean(FAKE_LOG) && Boolean(FAKE_STORE);
const CONVERSATION_SKIP_REASON =
  "attach mode with the fake agent: HALLPASS_TEST_MODE=1, HALLPASS_BROKER_TEST_AGENT, FAKE_ACP_LOG and " +
  "FAKE_ACP_STORE, set alike for the browser under test and this runner (see agent-conversation.spec.ts)";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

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

async function ownerPanel(fixtures: Fixtures & { path: string }): Promise<{ panel: SidePanelDriver; ownerPage: Page }> {
  const { extensionContext, extensionId, extensionWorker } = fixtures;
  const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
  await ownerPage.goto(`${SITE}${fixtures.path}`);
  await ownerPage.bringToFront();
  const ownerTabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({ context: extensionContext, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy, tab: "as-remembered" });
  await waitForAgentPanel(panel);
  await expect.poll(() => panel.evaluatePanel("document.querySelector('[role=tablist]') !== null"), { timeout: 20_000 }).toBe(true);
  return { panel, ownerPage };
}

async function selectedTab(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[role=tab][aria-selected=true]')?.id?.replace('agent-tab-','') ?? null")) as string | null;
}

async function chooseTab(panel: SidePanelDriver, name: "conversation" | "sessions"): Promise<void> {
  expect(await panel.evaluatePanel(`(()=>{const b=document.getElementById('agent-tab-${name}');if(!b)return false;b.click();return true})()`, true)).toBe(true);
  await expect.poll(() => selectedTab(panel), { timeout: 10_000 }).toBe(name);
}

async function pinnedPrompt(panel: SidePanelDriver): Promise<{ prompt: string | null } | null> {
  return (await panel.evaluatePanel(
    "(()=>{const card=document.querySelector('.agent-prompt');return card?{prompt:card.getAttribute('data-prompt')}:null})()",
  )) as { prompt: string | null } | null;
}

async function setupCard(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('[data-setup]')?.getAttribute('data-setup') ?? null")) as string | null;
}

const FIRST_MESSAGE = "opening";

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

/** Consent given on the first-use card, then a scratch conversation with the agent, open and idle. */
async function startConversation(panel: SidePanelDriver): Promise<void> {
  await expect.poll(() => selectedTab(panel), { timeout: 15_000 }).toBe("conversation");
  await waitForNewConversation(panel);
  await fillAndSend(panel, FIRST_MESSAGE);
  await expect.poll(() => setupCard(panel), { timeout: 15_000 }).toBe("first-use");
  await panel.clickButton(ui("conversation.firstUse.allow"));
  await expect.poll(() => readConsentFile(), { timeout: 10_000 }).toBe(true);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelector('section.agent-conversation[data-conversation-id]') !== null"), { timeout: 30_000 })
    .toBe(true);
  await expect
    .poll(() => panel.evaluatePanel("document.querySelector('.agent-conversation-composer textarea')?.value ?? null"), { timeout: 20_000 })
    .toBe("");
  await expect.poll(() => logText(panel), { timeout: 20_000 }).toContain(`echo:${FIRST_MESSAGE}`);
  await waitComposerReady(panel);
}

/** 020 FR-315: "New conversation" over the open one, its first message sent. */
async function newConversation(panel: SidePanelDriver): Promise<void> {
  const previous = await openConversationId(panel);
  await panel.clickButton(ui("conversation.new"));
  await waitForNewConversation(panel);
  await fillAndSend(panel, FIRST_MESSAGE);
  await expect
    .poll(async () => {
      const id = await openConversationId(panel);
      return id !== null && id !== previous;
    }, { timeout: 30_000, message: "the new conversation never opened" })
    .toBe(true);
  await expect.poll(() => logText(panel), { timeout: 20_000 }).toContain(`echo:${FIRST_MESSAGE}`);
  await waitComposerReady(panel);
}

async function openConversationId(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('section.agent-conversation[data-conversation-id]')?.getAttribute('data-conversation-id') ?? null")) as string | null;
}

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

async function stateLine(panel: SidePanelDriver): Promise<string | null> {
  return (await panel.evaluatePanel("document.querySelector('.agent-conversation-state')?.textContent ?? null")) as string | null;
}

async function stoppedSaid(panel: SidePanelDriver): Promise<boolean> {
  if ((await stateLine(panel)) === ui("conversation.state.stopped")) return true;
  const said = ["conversation.state.stopped", "conversation.questionEnded.cancelled", "conversation.answered.cancelled"].map((key) => ui(key).split("{")[0] ?? "");
  return (await panel.evaluatePanel(
    "(()=>{const items=[...document.querySelectorAll('.agent-conversation-log > *')];const last=items[items.length-1];" +
      `const said=${JSON.stringify(said)};` +
      "return !!last&&last.classList.contains('agent-conversation-notice')&&said.some((w)=>w.length>0&&(last.textContent??'').includes(w))})()",
  )) as boolean;
}

/** Each session card on the Sessions tab: the title it shows and the card's whole visible text. */
async function sessionCardNames(panel: SidePanelDriver): Promise<Array<{ sessionId: string; title: string; text: string }>> {
  const rows = await panel.evaluatePanel(
    "[...document.querySelectorAll('[data-session-id]')].map((card)=>({sessionId:card.getAttribute('data-session-id')??''," +
      "title:(card.querySelector('.agent-session-name')?.textContent??'').trim()," +
      "text:(card.textContent??'').replace(/\\s+/g,' ').trim()}))",
  );
  return Array.isArray(rows) ? (rows as Array<{ sessionId: string; title: string; text: string }>) : [];
}
