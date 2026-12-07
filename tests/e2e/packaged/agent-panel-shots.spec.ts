import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, sep } from "node:path";
import type { BrowserContext } from "@playwright/test";
import { lookup, type AppLocale } from "../../../apps/extension/src/locales/catalog.js";
import { startMcpClient, type McpHarnessClient } from "../../harness/mcp-client.js";
import { pairWithFirstCall } from "../fixtures/agent-pairing.js";
import { openSettingsPage, settingsPageDriver } from "../fixtures/settings-page-driver.js";
import {
  copyFor,
  localeFromEnv,
  openSidePanel,
  waitForAgentPanel,
  type SidePanelDriver,
} from "../fixtures/side-panel-driver.js";
import { expect, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

const SITE = "https://127.0.0.1:19443";
/** A second site, so the list shows two rows: one acting without asking, one asking with diagnostics. */
const SITE_ASK = "https://127.0.0.1:19445";
const AGENT = "Claude Code";
const LABEL_A = "shop-frontend";
const LABEL_B = "report-tool";
const LOCALES: readonly AppLocale[] = ["zh-TW", "en-US"];
const SCHEMES = ["light", "dark"] as const;

/**
 * 006/T199, redone for 016/T452 - the screenshots the owner approves before 0.9.0 (US6 scenario 3).
 * Not a test of behaviour. The real side panel is the only page the worker projects to
 * (`isTrustedControlSender`), so the pictures are taken on its own CDP session - the colour scheme
 * emulated both ways, the language replaced in the panel document before its shell mounts (the
 * shell reads `chrome.i18n.getUILanguage()` once, as `agent-guide-shots.spec.ts` does).
 *
 * The composition: two sessions spawned in two scratch folders, `shop-frontend` (idle, holding a
 * tab on a skip-checks site) and `report-tool` (waiting on the owner, its consent card on top,
 * holding a tab on an `ask` site with diagnostics granted). Since 036 the picture is also a gate on the
 * card's grouping: the waiting card is open in the attention group with Answer in its header, the idle
 * card is folded in the Idle group, and Answer moves focus to the consent card. Each picture is written to the run's
 * output directory and copied to `docs/media/016-panel-{locale}-{scheme}.png` for the owner. The settings
 * page is taken twice per locale, light: Sites & permissions (`016-panel-{locale}-sites.png`, the whole page)
 * and, since 047 (FR-692), the Overview's first screen (`047-settings-overview-{locale}.png`).
 *
 * The tab strip cannot be captured from the panel's CDP session, so the group titles and colours
 * are recorded in the test output instead.
 *
 * Runs only when asked for (`HALLPASS_PANEL_SHOTS=1`), in attach mode.
 */
const MEDIA = join(process.cwd(), "docs", "media");
// A retake of some pictures only: HALLPASS_PANEL_SHOTS_ONLY lists name prefixes (comma-separated, e.g.
// "047-settings-overview-"); the other pictures are still taken into the output directory, docs/media keeps its own.
const ONLY = (process.env.HALLPASS_PANEL_SHOTS_ONLY ?? "").split(",").map((part) => part.trim()).filter(Boolean);
const published = (name: string): boolean => ONLY.length === 0 || ONLY.some((prefix) => name.startsWith(prefix));

test.describe("agent panel screenshots", () => {
  test.skip(
    !process.env.HALLPASS_CDP_ENDPOINT || !process.env.HALLPASS_PANEL_SHOTS,
    "screenshots are taken on request only (HALLPASS_PANEL_SHOTS=1), in attach mode",
  );

  test("captures two sessions and two sites in zh-TW and en-US, light and dark", async ({
    extensionContext,
    extensionId,
    extensionWorker,
  }) => {
    test.setTimeout(420_000);
    mkdirSync(MEDIA, { recursive: true });

    const scratch = mkdtempSync(join(tmpdir(), "hallpass-016-shots-"));
    const folderA = join(scratch, LABEL_A);
    const folderB = join(scratch, LABEL_B);
    mkdirSync(folderA);
    mkdirSync(folderB);

    const panel = await ownerPanel({ extensionContext, extensionId, extensionWorker });
    const settings = await openSettingsPage({ context: extensionContext, worker: extensionWorker, extensionId, locale: LOCALES[0]! });
    let override: string | undefined = await speak(panel, LOCALES[0]!, undefined);

    let a: McpHarnessClient | undefined;
    let b: McpHarnessClient | undefined;
    const openTabs: number[] = [];
    try {
      a = await startMcpClient({ clientName: AGENT, cwd: folderA });
      await panel.clickIfPresent(lookup("agent.retry", LOCALES[0]!));
      await pairWithFirstCall(a, panel, { locale: LOCALES[0]! });
      b = await startMcpClient({ clientName: AGENT, cwd: folderB });
      const alpha = a;
      const beta = b;

      const tabA = ((await ok(alpha, "tabs_create", { url: `${SITE}/ordinary` })) as { tabId: number }).tabId;
      openTabs.push(tabA);
      const tabB = ((await ok(beta, "tabs_create", { url: `${SITE_ASK}/ordinary` })) as { tabId: number }).tabId;
      openTabs.push(tabB);
      // 024 FR-385: the modes are set on the settings page. The 016 composition also granted diagnostics
      // on the `ask` site; since 024 no surface offers that grant (the panel's site row is gone and the
      // settings page leaves it out), so the picture shows the site without it.
      await settings.setSiteMode(SITE, "skip-checks");
      await settings.setSiteMode(SITE_ASK, "ask");
      await expect
        .poll(() => panel.evaluatePanel("document.querySelectorAll('section[data-session-id]').length"), { timeout: 20_000 })
        .toBe(2);

      for (const locale of LOCALES) {
        if (locale !== LOCALES[0]) override = await speak(panel, locale, override);
        else {
          // The panel's open/fold memory is per document: a session seen working and then idle keeps its card
          // open (036 FR-539), so the first locale starts from a fresh document too, as the second one does
          // after `speak`. Both cards are then first seen idle, and the waiting one opens when it starts to ask.
          await panel.sendToPanel("Page.reload");
          await new Promise((resolve) => setTimeout(resolve, 500));
          await waitForAgentPanel(panel);
        }
        const ui = (key: string): string => lookup(key, locale);
        await expect
          .poll(() => panel.evaluatePanel("document.querySelectorAll('section[data-session-id]').length"), { timeout: 20_000 })
          .toBe(2);

        // report-tool asks for an effect on the `ask` site: its consent card comes up and it waits.
        const ref = await refFor(beta, tabB, "Safe action");
        const pending = beta.callTool("click", { tabId: tabB, target: { ref } });
        await panel.waitForText(ui("agent.promptTitle"), 20_000);
        await expect
          .poll(() => panel.evaluatePanel(`document.querySelector('section[data-session-state="waiting"]') !== null`), { timeout: 15_000 })
          .toBe(true);
        // shop-frontend has been quiet for more than a second: idle, with its last action.
        await expect
          .poll(() => panel.evaluatePanel(`document.querySelector('section[data-session-state="idle"]') !== null`), { timeout: 15_000 })
          .toBe(true);
        // 036 FR-541: the card is titled by its folder, and the line under the title names the agent.
        const titles = (await panel.evaluatePanel(
          "[...document.querySelectorAll('section[data-session-id]')].map((c)=>[c.querySelector('.agent-session-agent')?.textContent??'',c.querySelector('.agent-session-label')?.getAttribute('title')??''].join(' · '))",
        )) as string[];
        for (const label of [LABEL_A, LABEL_B]) {
          expect(titles, `the card for ${label}`).toContain(`${AGENT} · ${label}`);
        }

        // 036 FR-538 - FR-542: the waiting card is in the attention group, open, with Answer in its header;
        // the idle card is in the Idle group, folded.
        const grouped = (await panel.evaluatePanel(
          `(()=>{const read=(group,state)=>{const c=document.querySelector('[data-group="'+group+'"] section[data-session-state="'+state+'"]');` +
            `return c?{open:c.getAttribute('data-open'),expanded:c.querySelector('button.agent-session-toggle')?.getAttribute('aria-expanded')??null,` +
            `primary:[...c.querySelectorAll('button.agent-session-primary')].map((b)=>(b.textContent??'').trim())}:null};` +
            `return {waiting:read('attention','waiting'),idle:read('idle','idle')}})()`,
        )) as {
          waiting: { open: string; expanded: string | null; primary: string[] } | null;
          idle: { open: string; expanded: string | null; primary: string[] } | null;
        };
        expect(grouped.waiting, "the waiting card is in [data-group=attention]").not.toBeNull();
        expect(grouped.waiting?.open, "the waiting card is open").toBe("true");
        expect(grouped.waiting?.expanded).toBe("true");
        expect(grouped.waiting?.primary, "the waiting card's header offers Answer").toEqual([ui("agent.session.answer")]);
        expect(grouped.idle, "the idle card is in [data-group=idle]").not.toBeNull();
        expect(grouped.idle?.open, "the idle card is folded").toBe("false");
        expect(grouped.idle?.expanded).toBe("false");

        const groups = {
          [LABEL_A]: await groupOf(extensionWorker, tabA),
          [LABEL_B]: await groupOf(extensionWorker, tabB),
        };
        // eslint-disable-next-line no-console -- the tab strip is not in the panel's own screenshot.
        console.log(`[T452] ${locale} tab groups: ${JSON.stringify(groups)}`);

        for (const scheme of SCHEMES) {
          await panel.sendToPanel("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
          await new Promise((resolve) => setTimeout(resolve, 400));
          const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
          const data = (shot.result as { data?: string } | undefined)?.data;
          expect(data, JSON.stringify(shot).slice(0, 300)).toBeTruthy();
          const name = `016-panel-${locale}-${scheme}.png`;
          const saved = test.info().outputPath(name);
          writeFileSync(saved, Buffer.from(data ?? "", "base64"));
          if (published(name)) copyFileSync(saved, join(MEDIA, name));
          // eslint-disable-next-line no-console -- where the owner finds the picture.
          console.log(`[T452] ${name} -> ${saved}`);
        }
        await panel.sendToPanel("Emulation.setEmulatedMedia", { features: [] });

        // 0.9.0 owner check: the site rows and the upload directories - on the settings page since 024
        // (FR-385), in this locale.
        const sites = settingsPageDriver(settings.page, locale);
        await sites.setAppearance({ language: locale, theme: "light" });
        await sites.goto("#sites");
        // #78: the notice of the mode change above was written in the language the page had then and stays until
        // dismissed; the picture is of the sites, so it is closed first.
        await sites.evaluateSettings("document.querySelectorAll('.settings-page .toast-close').forEach((b) => b.click())");
        const lowerName = `016-panel-${locale}-sites.png`;
        const lowerSaved = test.info().outputPath(lowerName);
        await sites.screenshot(lowerSaved);
        // The last line of the upload list is the host's config path, which follows the LOCALAPPDATA the
        // *browser* was launched with. docs/media ships in the public repo and the snapshot check reads
        // text, not pixels, so a path naming the maintainer's account never reaches docs/media.
        const listPath = await sites.evaluateSettings("document.querySelector('[data-section-body=sites]')?.innerText ?? ''");
        const leak = namesThisAccount(typeof listPath === "string" ? listPath : "");
        expect
          .soft(leak, `${lowerName} shows ${JSON.stringify(listPath)}; launch the browser with a neutral LOCALAPPDATA (e.g. C:\\hallpass-demo) and retake. Kept only at ${lowerSaved}`)
          .toBe(false);
        if (!leak && published(lowerName)) copyFileSync(lowerSaved, join(MEDIA, lowerName));

        // 047 FR-692: the settings page's first screen, the Overview (verdict, the rows that need the owner, six
        // tiles), as the README shows it - a viewport shot, light, in this locale. The same neutral-path check.
        await sites.goto("#overview");
        await expect.poll(() => sites.evaluateSettings("document.querySelectorAll('[data-overview-tile]').length"), { timeout: 15_000 }).toBe(6);
        const overviewName = `047-settings-overview-${locale}.png`;
        const overviewSaved = test.info().outputPath(overviewName);
        await sites.screenshot(overviewSaved, false);
        const overviewText = await sites.evaluateSettings("document.body.innerText");
        const overviewLeak = namesThisAccount(typeof overviewText === "string" ? overviewText : "");
        expect
          .soft(overviewLeak, `${overviewName} names this account; launch the browser with a neutral LOCALAPPDATA and retake. Kept only at ${overviewSaved}`)
          .toBe(false);
        if (!overviewLeak && published(overviewName)) copyFileSync(overviewSaved, join(MEDIA, overviewName));
        // #78: the owner's language and theme outrank the browser's (024 D-024-20), so the choice made for this
        // shot is handed back before the next locale; left pinned, the panel stays in this language and theme.
        await sites.setAppearance({ language: "system", theme: "system" });

        // 036 R-538: Answer answers nothing and sends nothing; it moves focus to the question's card. Focus is
        // taken off the card first, so the check is of the press and not of where focus already was.
        await panel.evaluatePanel("document.activeElement instanceof HTMLElement && document.activeElement.blur()");
        expect(await panel.evaluatePanel("document.activeElement?.id ?? ''"), "focus starts off the consent card").not.toBe("agent-consent-card");
        const pressedAnswer = await panel.evaluatePanel(
          `(()=>{const b=[...document.querySelectorAll('[data-group="attention"] section[data-session-state="waiting"] button.agent-session-primary')].find((x)=>(x.textContent??'').trim()===${JSON.stringify(ui("agent.session.answer"))});` +
            `if(!b)return false;b.click();return true})()`,
          true,
        );
        expect(pressedAnswer, "no Answer on the waiting card").toBe(true);
        await expect
          .poll(() => panel.evaluatePanel("document.activeElement?.id ?? ''"), { timeout: 5_000, message: "Answer did not focus the consent card" })
          .toBe("agent-consent-card");
        expect(await panel.panelText(), "Answer answered nothing: the question is still up").toContain(ui("agent.promptTitle"));

        await panel.clickButton(ui("agent.refuse"));
        const refused = await pending;
        expect(refused.json).toMatchObject({ outcome: "denied", reason: "owner-denied" });
      }

      await ok(alpha, "tabs_close", { tabId: tabA });
      await ok(beta, "tabs_close", { tabId: tabB });
      openTabs.length = 0;
      // #78: no `ask` row to forget. `ask` is the default mode and, since 024 dropped the diagnostics grant from
      // this composition, nothing is stored for that site: its row is listed only while its tab is open, and the
      // tabs were closed just above.
      await settings.setAppearance({ language: "system", theme: "system" });
    } finally {
      for (const tabId of openTabs) {
        await extensionWorker.evaluate((id: number) => chrome.tabs.remove(id), tabId).catch(() => undefined);
      }
      await a?.close().catch(() => undefined);
      await b?.close().catch(() => undefined);
      // The panel goes back to the browser's own language, so a later gate reusing it reads that.
      if (override !== undefined) {
        await panel.sendToPanel("Page.removeScriptToEvaluateOnNewDocument", { identifier: override }).catch(() => undefined);
        await panel.sendToPanel("Page.reload").catch(() => undefined);
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

/**
 * True when `text` names this account: its name, or any path under the folder that holds the home
 * directories (`C:\Users\` - which also catches an 8.3 short form such as `JANEDO~1`).
 * Case-insensitive. A neutral LOCALAPPDATA lives outside that folder.
 */
function namesThisAccount(text: string): boolean {
  const haystack = text.toLowerCase();
  return [`${dirname(homedir())}${sep}`, userInfo().username]
    .map((needle) => needle.trim().toLowerCase())
    .some((needle) => needle.length > 1 && haystack.includes(needle));
}

async function ownerPanel(fixtures: {
  extensionContext: BrowserContext;
  extensionId: string;
  extensionWorker: PackagedWorker;
}): Promise<SidePanelDriver> {
  const { extensionContext, extensionId, extensionWorker } = fixtures;
  const ownerPage = extensionContext.pages()[0] ?? (await extensionContext.newPage());
  await ownerPage.goto(`${SITE}/waiting`);
  await ownerPage.bringToFront();
  const ownerTabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  const panel = await openSidePanel({
    context: extensionContext,
    extensionId,
    fixturePage: ownerPage,
    tabId: ownerTabId,
    copy: copyFor(localeFromEnv()),
  });
  await waitForAgentPanel(panel);
  return panel;
}

/**
 * Makes the panel render `locale` whatever the browser's own language is: the previous override is
 * removed, the new one installed before the document's first script, and the document reloaded.
 * Returns the new override's identifier.
 */
async function speak(panel: SidePanelDriver, locale: AppLocale, previous: string | undefined): Promise<string> {
  await panel.sendToPanel("Page.enable");
  if (previous !== undefined) {
    await panel.sendToPanel("Page.removeScriptToEvaluateOnNewDocument", { identifier: previous });
  }
  const added = await panel.sendToPanel("Page.addScriptToEvaluateOnNewDocument", {
    source:
      `(() => { try { Object.defineProperty(chrome.i18n, "getUILanguage", ` +
      `{ value: () => ${JSON.stringify(locale)}, configurable: true, writable: true }); } catch { /* keep the browser's */ } })();`,
  });
  const identifier = (added.result as { identifier?: string } | undefined)?.identifier;
  expect(identifier, JSON.stringify(added).slice(0, 300)).toBeTruthy();
  await panel.sendToPanel("Page.reload");
  await new Promise((resolve) => setTimeout(resolve, 500));
  await waitForAgentPanel(panel);
  await expect.poll(() => panel.evaluatePanel("document.documentElement.lang"), { timeout: 10_000 }).toBe(locale);
  return identifier!;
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
  expect(match?.ref, `find '${label}' returned no ref: ${found.text}`).toBeTruthy();
  return match!.ref;
}

/** A tab's group as the browser has it: id, title and colour. */
async function groupOf(
  worker: PackagedWorker,
  tabId: number,
): Promise<{ groupId: number; title?: string | undefined; color?: string | undefined }> {
  return worker.evaluate(async (id: number) => {
    const tab = await chrome.tabs.get(id);
    const group = tab.groupId === undefined || tab.groupId < 0 ? undefined : await chrome.tabGroups.get(tab.groupId);
    return { groupId: tab.groupId, title: group?.title, color: group?.color };
  }, tabId);
}
