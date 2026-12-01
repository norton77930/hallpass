import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { lookup, type AppLocale } from "../../../apps/extension/src/locales/catalog.js";
import { openSettingsPage, settingsPageDriver, type SettingsPageDriver } from "../fixtures/settings-page-driver.js";
import { copyFor, openSidePanel, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

/**
 * #94 (first open): the packaged capture for gates v94-setup-zh, v94-setup-en, l94-checking-zh and
 * l94-checking-en of `.claude/acceptance/fix-94.json`. It judges nothing for the owner: it reads the rendered
 * side panel and settings page of the built extension, asserts the observable result the gate names, and writes
 * a screenshot and the visible text per gate id into `HALLPASS_094_OUT` (an ignored directory).
 *
 * The browser is started by `test-results/fix-94/run-capture.mjs` with a private LOCALAPPDATA and a PATH whose
 * programs decide the state; nothing here fakes a DOM:
 * - `setup`: no `claude` and no `hermes` anywhere (PATH, `%USERPROFILE%\.local\bin`), Usher not downloaded -
 *   every offered agent reports "not ready", so the side panel shows the setup card;
 * - `checking`: `claude.cmd` and `hermes.cmd` on the PATH whose `--version` waits far past the 5 s check bound,
 *   so both settings cards read Checking while the broker's background retry runs.
 *
 * Attach mode only. Light theme only (the mockup is drawn for it).
 */
const OUT = process.env.HALLPASS_094_OUT ?? "";
const MODE = process.env.HALLPASS_094_MODE ?? "";
const SITE = "https://localhost:19443";
const LOCALES: readonly AppLocale[] = ["zh-TW", "en-US"];

const short = (locale: AppLocale): string => (locale === "zh-TW" ? "zh" : "en");

async function chooseAppearance(
  extensionContext: Parameters<typeof openSettingsPage>[0]["context"],
  worker: PackagedWorker,
  extensionId: string,
  locale: AppLocale,
): Promise<SettingsPageDriver> {
  const first = await openSettingsPage({ context: extensionContext, worker, extensionId, locale: "en-US" });
  await first.setAppearance({ language: locale, theme: "light" });
  const page = extensionContext.pages().find((candidate) => candidate.url().includes("/settings.html"));
  if (!page) throw new Error("the settings page is not among the browser's pages");
  return settingsPageDriver(page, locale);
}

async function panelPng(panel: SidePanelDriver): Promise<Buffer> {
  const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
  const data = (shot.result as { data?: string } | undefined)?.data;
  if (!data) throw new Error(`the side panel returned no screenshot: ${JSON.stringify(shot).slice(0, 200)}`);
  return Buffer.from(data, "base64");
}

test.describe("#94 first open - packaged capture", () => {
  test.skip(!process.env.HALLPASS_CDP_ENDPOINT || OUT === "", "run through test-results/fix-94/run-capture.mjs (HALLPASS_CDP_ENDPOINT, HALLPASS_094_OUT)");

  for (const locale of LOCALES) {
    const ui = (key: string): string => lookup(key, locale);

    test(`v94-setup-${short(locale)}: the setup card, a chip that names no agent, a box that says none can start`, async ({
      extensionContext,
      extensionId,
      extensionWorker,
    }) => {
      test.skip(MODE !== "setup", "mode setup only");
      test.setTimeout(240_000);
      mkdirSync(OUT, { recursive: true });
      const id = `v94-setup-${short(locale)}`;
      const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
      await ownerPage.goto(`${SITE}/ordinary`);
      await ownerPage.bringToFront();
      const ownerTabId = await extensionWorker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined) throw new Error("active-tab-missing");
        return tab.id;
      });
      await chooseAppearance(extensionContext, extensionWorker as PackagedWorker, extensionId, locale);
      const panel = await openSidePanel({ context: extensionContext, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy: copyFor(locale), tab: "as-remembered" });
      await waitForAgentPanel(panel);

      // The worker has reported (the card waits for the first-open candidates, not for anything else).
      await expect
        .poll(() => panel.evaluatePanel("document.querySelector('[data-setup=no-agent]') !== null"), { timeout: 60_000, message: "the setup card never showed" })
        .toBe(true);
      const read = async () =>
        (await panel.evaluatePanel(
          `(()=>{const chip=document.querySelector('button[data-chip=agent]');const box=document.querySelector('.agent-conversation-composer textarea');` +
            `return {lang:document.documentElement.lang,theme:document.documentElement.getAttribute('data-theme'),chip:chip?.textContent??null,chipLabel:chip?.getAttribute('aria-label')??null,` +
            `placeholder:box?.getAttribute('placeholder')??null,boxLabel:box?.getAttribute('aria-label')??null,boxDisabled:box?.disabled??null}})()`,
        )) as { lang: string; theme: string | null; chip: string | null; chipLabel: string | null; placeholder: string | null; boxLabel: string | null; boxDisabled: boolean | null };
      const seen = await read();
      expect(seen.lang).toBe(locale);
      expect(seen.theme).toBe("light");
      expect(seen.chip).toBe(ui("conversation.setup.chip"));
      expect(seen.placeholder).toBe(ui("conversation.setup.composer"));
      expect(seen.boxDisabled).toBe(true);

      const text = String(await panel.evaluatePanel("document.body.innerText"));
      writeFileSync(join(OUT, `${id}.png`), await panelPng(panel));
      writeFileSync(join(OUT, `${id}.txt`), `${text}\n\n--- read off the DOM ---\n${JSON.stringify(seen, null, 2)}\n`);

      // S3: the chip still opens the agent menu.
      await panel.evaluatePanel("document.querySelector('button[data-chip=agent]').click()", true);
      await expect.poll(() => panel.evaluatePanel("document.querySelector('[role=menu]') !== null")).toBe(true);
      writeFileSync(join(OUT, `${id}.menu.png`), await panelPng(panel));
      writeFileSync(join(OUT, `${id}.menu.txt`), String(await panel.evaluatePanel("document.querySelector('[role=menu]')?.innerText ?? ''")));
    });

    test(`l94-checking-${short(locale)}: a settings card that reads Checking offers Check again`, async ({ extensionContext, extensionId, extensionWorker }) => {
      test.skip(MODE !== "checking", "mode checking only");
      test.setTimeout(240_000);
      mkdirSync(OUT, { recursive: true });
      const id = `l94-checking-${short(locale)}`;
      const settings = await chooseAppearance(extensionContext, extensionWorker as PackagedWorker, extensionId, locale);
      await settings.goto("#agents");
      const page = extensionContext.pages().find((candidate) => candidate.url().includes("/settings.html")) as Page;

      // Claude Code (an adapter agent: the card that had no Check again) and Hermes (the gate's fixture) both read Checking.
      const states = async (): Promise<Record<string, string | null>> =>
        (await settings.agentCards()).reduce<Record<string, string | null>>((all, card) => ({ ...all, [card.agent]: card.state }), {});
      await expect
        .poll(async () => {
          const now = await states();
          return now["claude-code"] === "checking" && now["hermes"] === "checking";
        }, { timeout: 40_000, intervals: [250], message: "the cards never read Checking" })
        .toBe(true);
      await settings.setCardOpen("claude-code", true);
      await settings.setCardOpen("hermes", true);
      const recheck = (agent: string) => page.locator(`[data-fid="recheck-${agent}"]`);
      await expect(recheck("claude-code")).toBeVisible();
      await expect(recheck("hermes")).toBeVisible();
      expect(await recheck("claude-code").innerText()).toBe(ui("settings.action.checkAgain"));
      await page.screenshot({ path: join(OUT, `${id}.before.png`), fullPage: true });
      writeFileSync(join(OUT, `${id}.before.txt`), await settings.text());

      // Press it on the Claude Code card: the same notice as every other card answers.
      await recheck("claude-code").click();
      const wanted = [ui("settings.notice.checked"), ui("settings.notice.checkedChanged")];
      let notice: string | null = null;
      await expect
        .poll(async () => {
          notice = await settings.notice();
          return notice !== null && wanted.includes(notice);
        }, { timeout: 40_000, intervals: [150], message: `no checked notice (${wanted.join(" / ")})` })
        .toBe(true);
      await page.screenshot({ path: join(OUT, `${id}.png`), fullPage: true });
      writeFileSync(join(OUT, `${id}.txt`), `${await settings.text()}\n\n--- notice ---\n${notice}\n--- states ---\n${JSON.stringify(await states())}\n`);
    });
  }
});
