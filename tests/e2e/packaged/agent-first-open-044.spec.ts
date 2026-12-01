import { writeFileSync } from "node:fs";
import type { TestInfo } from "@playwright/test";
import { downloadSizeOf } from "../../../apps/extension/src/agent-entries.js";
import { lookup } from "../../../apps/extension/src/locales/catalog.js";
import { copyFor, localeFromEnv, openSidePanel, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, test } from "../fixtures/packaged-extension.js";

/**
 * 044 T1257 (R-596): the packaged first-open gate for the side panel that keeps only Usher; it replaces
 * `agent-first-open-094.spec.ts`. It reads the rendered side panel of the built extension and saves one
 * screenshot per state into the test's own output directory. Two states, chosen by `HALLPASS_044_MODE`:
 *
 * - `not-downloaded`: the browser runs with a private `LOCALAPPDATA` and NO test agent, so Usher is really not
 *   downloaded: the first-open card shows its first step (consent not given: *Allow and download*), the welcome
 *   and the suggestions are gone, the box is disabled and names no agent, and the MCP pointer ends the card.
 *   Nothing is pressed: *Allow and download* would fetch the package from npm.
 * - `ready`: the browser runs with `HALLPASS_TEST_MODE=1` and `HALLPASS_BROKER_TEST_AGENT` naming the fake ACP
 *   agent (`tests/harness/fake-acp-agent.ts`), which the broker treats as Usher, ready: no card, the welcome as
 *   before, the header names Usher, and a first message goes through the one-time consent to the fake's echo.
 *
 * Attach mode only (`HALLPASS_CDP_ENDPOINT`); both modes use the owner-free fixture page at https://localhost:19443.
 */
const MODE = process.env.HALLPASS_044_MODE ?? "";
const SITE = "https://localhost:19443";
const locale = localeFromEnv();
const ui = (key: string): string => lookup(key, locale);
const FIRST_MESSAGE = "opening";
const SKIP_REASON = "attach mode with HALLPASS_CDP_ENDPOINT and HALLPASS_044_MODE=not-downloaded|ready (the ready mode also needs the fake agent: HALLPASS_TEST_MODE=1, HALLPASS_BROKER_TEST_AGENT)";

async function shootPanel(panel: SidePanelDriver, testInfo: TestInfo, name: string): Promise<void> {
  const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
  const data = (shot.result as { data?: string } | undefined)?.data;
  expect(data, JSON.stringify(shot).slice(0, 300)).toBeTruthy();
  const saved = testInfo.outputPath(`${name}.png`);
  writeFileSync(saved, Buffer.from(data ?? "", "base64"));
  await testInfo.attach(name, { path: saved, contentType: "image/png" });
  // eslint-disable-next-line no-console -- where the owner finds the picture.
  console.log(`[T1257] ${name} -> ${saved}`);
}

async function openPanel(fixtures: Parameters<Parameters<typeof test>[2]>[0]): Promise<SidePanelDriver> {
  const { extensionContext, extensionId, extensionWorker } = fixtures;
  const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
  await ownerPage.goto(`${SITE}/ordinary`);
  await ownerPage.bringToFront();
  const tabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({ context: extensionContext, extensionId, fixturePage: ownerPage, tabId, copy: copyFor(locale), tab: "as-remembered" });
  await waitForAgentPanel(panel);
  await expect.poll(() => panel.evaluatePanel("document.querySelector('[role=tablist]') !== null"), { timeout: 20_000 }).toBe(true);
  return panel;
}

const read = async (panel: SidePanelDriver, expression: string): Promise<unknown> => panel.evaluatePanel(expression);

test.describe("044 first open - the side panel keeps only Usher (packaged)", () => {
  test.skip(!process.env.HALLPASS_CDP_ENDPOINT || (MODE !== "not-downloaded" && MODE !== "ready"), SKIP_REASON);

  test("not downloaded: the first-open card offers the download; no welcome, no agent chip, the box is off", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.skip(MODE !== "not-downloaded", "mode not-downloaded only");
    test.setTimeout(180_000);
    const panel = await openPanel({ extensionContext, extensionId, extensionWorker } as never);

    // The worker has reported Usher: not downloaded, and the one-time consent is not given.
    await expect
      .poll(() => read(panel, "document.querySelector('[data-usher-card]')?.getAttribute('data-usher-card') ?? null"), { timeout: 60_000, message: "the first-open card never showed" })
      .toBe("needs-download-consent");
    const seen = (await read(
      panel,
      `(()=>{const card=document.querySelector('[data-usher-card]');const box=document.querySelector('.agent-conversation-composer textarea');` +
        `return {lang:document.documentElement.lang,card:card.innerText,buttons:[...card.querySelectorAll('button')].map(b=>b.textContent),` +
        `welcome:document.querySelector('.agent-conversation-welcome')!==null,chip:document.querySelector('button[data-chip=agent]')!==null,` +
        `menu:document.querySelector('[role=menu]')!==null,boxDisabled:box?.disabled??null,boxLabel:box?.getAttribute('aria-label')??null}})()`,
    )) as { lang: string; card: string; buttons: string[]; welcome: boolean; chip: boolean; menu: boolean; boxDisabled: boolean | null; boxLabel: string | null };

    expect(seen.lang).toBe(locale);
    // S5: before pressing, the size and where Usher runs are on the card.
    expect(seen.card).toContain(downloadSizeOf("usher")!);
    expect(seen.card).toContain(ui("conversation.usher.step1.body"));
    // S3: the one button of the current step, and the MCP pointer's; nothing that cannot work.
    expect(seen.buttons).toEqual([ui("conversation.usher.allowDownload"), ui("conversation.mcpRoute.link")]);
    expect(seen.welcome).toBe(false);
    expect(seen.chip).toBe(false);
    expect(seen.menu).toBe(false);
    expect(seen.boxDisabled).toBe(true);
    expect(seen.boxLabel).not.toMatch(/Claude Code|Hermes/);
    await shootPanel(panel, testInfo, "first-open-044-not-downloaded");
  });

  test("ready (the fake agent answers as Usher): no card, the welcome as before, and a first message gets its answer", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }, testInfo) => {
    test.skip(MODE !== "ready", "mode ready only");
    test.skip(process.env.HALLPASS_TEST_MODE !== "1" || !process.env.HALLPASS_BROKER_TEST_AGENT, "ready mode needs the fake agent (HALLPASS_TEST_MODE=1, HALLPASS_BROKER_TEST_AGENT)");
    test.setTimeout(180_000);
    const panel = await openPanel({ extensionContext, extensionId, extensionWorker } as never);

    // The worker has reported Usher ready: the welcome and its suggestions, an open box, no card.
    await expect
      .poll(() => read(panel, "document.querySelector('.agent-conversation-welcome') !== null"), { timeout: 60_000, message: "the welcome never showed" })
      .toBe(true);
    const seen = (await read(
      panel,
      `(()=>{const box=document.querySelector('.agent-conversation-composer textarea');` +
        `return {card:document.querySelector('[data-usher-card]')!==null,suggestions:document.querySelectorAll('.agent-conversation-suggestions button').length,` +
        `chip:document.querySelector('button[data-chip=agent]')!==null,boxDisabled:box?.disabled??null,header:document.querySelector('.agent-conversation-subtitle')?.textContent??''}})()`,
    )) as { card: boolean; suggestions: number; chip: boolean; boxDisabled: boolean | null; header: string };
    expect(seen.card).toBe(false);
    expect(seen.suggestions).toBe(2);
    expect(seen.chip).toBe(false);
    expect(seen.boxDisabled).toBe(false);
    expect(seen.header).toContain("Usher");
    await shootPanel(panel, testInfo, "first-open-044-ready");

    // A first message: the one-time consent, then the conversation opens and the fake echoes the words.
    await panel.evaluatePanel(
      `(()=>{const e=document.querySelector('.agent-conversation-composer textarea');` +
        `Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(FIRST_MESSAGE)});` +
        `e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
    );
    await expect
      .poll(() => panel.evaluatePanel("(()=>{const b=document.querySelector('.agent-conversation-composer button[type=submit]');if(!b||b.disabled)return false;b.click();return true})()", true), { timeout: 15_000 })
      .toBe(true);
    await expect.poll(() => read(panel, "document.querySelector('[data-setup]')?.getAttribute('data-setup') ?? null"), { timeout: 15_000 }).toBe("first-use");
    await panel.clickButton(ui("conversation.firstUse.allow"));
    await expect
      .poll(() => read(panel, "document.querySelector('.agent-conversation-log')?.innerText ?? ''"), { timeout: 60_000 })
      .toContain(`echo:${FIRST_MESSAGE}`);
    await shootPanel(panel, testInfo, "first-open-044-ready-answered");
  });
});
