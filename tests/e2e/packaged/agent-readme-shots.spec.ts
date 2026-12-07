import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { homedir, userInfo } from "node:os";
import type { BrowserContext, Page } from "@playwright/test";
import { lookup } from "../../../apps/extension/src/locales/catalog.js";
import { startMcpClient } from "../../harness/mcp-client.js";
import { README_SITES_PORT, startReadmeSites } from "../../harness/readme-sites.js";
import { pairWithFirstCall } from "../fixtures/agent-pairing.js";
import { openSettingsPage, type SettingsPageDriver } from "../fixtures/settings-page-driver.js";
import { copyFor, localeFromEnv, openSidePanel, openCard, waitForAgentPanel, type SidePanelDriver } from "../fixtures/side-panel-driver.js";
import { expect, test, type PackagedWorker } from "../fixtures/packaged-extension.js";

/**
 * The README media: three GIFs and the promo video's stills, shot on the real 0.32.0 extension. Not a test of
 * behaviour; the one rerunnable capture script. Runs only when asked for (`HALLPASS_README_SHOTS=1`), in attach mode.
 *
 *   node tests/e2e/fixtures/readme-shots-browser.mjs start en-US          # or zh-TW: the panel follows the browser's --lang
 *   $env:HALLPASS_CDP_ENDPOINT="http://127.0.0.1:9222"; $env:HALLPASS_FOREIGN_AGENT_SERVERS="allow"
 *   $env:LOCALAPPDATA="<repo>\.scratch\readme-shots-instance\localappdata"; $env:USERPROFILE="<repo>\.scratch\readme-shots-instance\userprofile"
 *   $env:HALLPASS_README_SHOTS="1"; $env:HALLPASS_LOCALE="en-US"          # or zh-TW, matching the launch
 *   npx playwright test --config playwright.extension.config.ts tests/e2e/packaged/agent-readme-shots.spec.ts --reporter=list
 *   node tests/e2e/fixtures/readme-shots-browser.mjs stop
 *
 * Writes `docs/media/readme-{hero,consent,stop}-<en|zh-TW>.gif`, and under `.scratch/promo-material/<en|zh-TW>/` one
 * PNG per promo still (composite, `-page` and `-panel`) with a `manifest.json`. HALLPASS_FFMPEG names ffmpeg when it is
 * not on the PATH.
 *
 * Sharper stills for the promo: run the spec with `HALLPASS_README_SHOTS_SCALE=2.5` (the browser is started as above;
 * 2.5 is 2x the pixels of the machine's usual 1.25 display scale, 2 is accepted too).
 * The layout stays the same in CSS pixels (same window, same panel width); each photograph (page, panel, settings
 * page) is taken at an emulated device pixel ratio of 2 or 2.5 on its own CDP session, so it is rendered at 2x, not
 * upscaled (`--force-device-scale-factor=2` does not do: the 1280x880 window no longer fits the screen). The
 * pictures go to `.scratch/promo-material-2x/<en|zh-TW>/` (same ids and manifest shape); the GIFs of such a run are
 * written under `.scratch/readme-shots-out-2x/`, never to `docs/media`.
 *
 * The sites are `shop.example`, `docs.example`, `forms.example` and `bank.example`: reserved names the test browser
 * resolves to `tests/harness/readme-sites.ts` (`readme-shots-browser.mjs`). Each picture is a page half and a panel half:
 * the page is photographed by the extension's own `captureVisibleTab` (a Playwright screenshot of an agent tab hung in
 * earlier rounds), the panel on its own CDP session. The owner's presses are real mouse events on the control, so a
 * picture can show the control pressed.
 */
const locale = localeFromEnv();
const copy = copyFor(locale);
const ui = (key: string): string => lookup(key, locale);
const LOC = locale === "zh-TW" ? "zh-TW" : "en";

const REPO = process.cwd();
/** Device scale of the shots: 1 (the README media) or the emulated ratio of the promo stills (2.5 = 2x the 1.25 display scale). */
const SCALE = ((): number => {
  const asked = Number(process.env.HALLPASS_README_SHOTS_SCALE);
  return Number.isFinite(asked) && asked > 1 ? asked : 1;
})();
const SCALED = SCALE !== 1;
const SUFFIX = SCALED ? "-2x" : "";
const MEDIA = SCALED ? join(REPO, ".scratch", "readme-shots-out-2x", LOC, "media") : join(REPO, "docs", "media");
const WORK = join(REPO, ".scratch", `readme-shots-out${SUFFIX}`, LOC);
const PROMO = join(REPO, ".scratch", `promo-material${SUFFIX}`, LOC);
const GIF_WIDTH = 1100;
const GIF_BUDGET_BYTES = 4 * 1024 * 1024;
const STACK_HEIGHT = 720;
const CLIENT = "Claude Code";

const SHOP = "https://shop.example/";
const DOCS = "https://docs.example/";
const FORMS = "https://forms.example/";
const BANK = "https://bank.example/";
const PILL = "data-hallpass-pill";
const GLOW = "data-hallpass-glow";

const SEARCH_TEXT = locale === "zh-TW" ? "速率限制" : "rate limits";

type Fixtures = { extensionContext: BrowserContext; extensionId: string; extensionWorker: PackagedWorker };
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const log = (line: string): void => console.log(`[readme] ${line}`); // eslint-disable-line no-console -- which picture is which.

/** One picture of a GIF or a still: the page half, the panel half, or both. */
type Frame = { name: string; hold: number; page?: string | undefined; panel?: string | undefined; note: string };
type Still = { id: string; shows: string; files: string[] };
const stills: Still[] = [];

let sites: { close(): Promise<void> } | undefined;

test.describe("README media", () => {
  test.skip(
    !process.env.HALLPASS_CDP_ENDPOINT || !process.env.HALLPASS_README_SHOTS,
    "the README media are shot on request only (HALLPASS_README_SHOTS=1), in attach mode",
  );

  test.beforeAll(async () => {
    mkdirSync(MEDIA, { recursive: true });
    mkdirSync(PROMO, { recursive: true });
    sites = await startReadmeSites(README_SITES_PORT);
  });
  test.afterAll(async () => {
    await sites?.close();
    // A run of one test keeps what the others wrote: the entries are merged by id.
    const file = join(PROMO, "manifest.json");
    let kept: Still[] = [];
    try {
      kept = (JSON.parse(readFileSync(file, "utf8")) as { stills?: Still[] }).stills ?? [];
    } catch {
      kept = [];
    }
    const merged = [...kept.filter((entry) => !stills.some((fresh) => fresh.id === entry.id)), ...stills];
    writeFileSync(join(PROMO, "manifest.json"), `${JSON.stringify({ locale: LOC, stills: merged }, null, 2)}\n`);
  });

  test("hero: an action waits for Allow once, is allowed, works, and is stopped", async ({ extensionContext, extensionId, extensionWorker }) => {
    const fixtures: Fixtures = { extensionContext, extensionId, extensionWorker };
    test.setTimeout(300_000);
    const scene = await openScene(fixtures, "hero");
    const { worker, panel, client, call } = scene;
    try {
      const created = (await call("tabs_create", { url: SHOP })) as { tabId: number };
      const tabId = created.tabId;
      const page = await agentPage(fixtures.extensionContext, SHOP);
      await settleTab(worker, tabId);
      const ref = await buttonRef(call, tabId, ui_shop().order);
      await openCard(panel).catch(() => undefined);

      // 1. The agent holds a tab on the shop and is about to act: the session card, nothing asked yet.
      await sleep(6_500);
      await scene.frame(tabId, "agent holds the tab", 1.5);

      // 2. It presses Place order: an effect, so the owner is asked first.
      const clicking = client.callTool("click", { tabId, target: { ref } });
      await waitForQuestion(panel);
      await scene.frame(tabId, "consent card pending", 3, "s3-card-pending");

      // 3. The owner presses Allow once (the picture is taken with the button held down).
      await scene.press(ui("agent.allowOnce"), async () => {
        await scene.frame(tabId, "Allow once pressed", 1.2);
      });
      const clicked = await clicking;
      expect(clicked.isError, `click failed: ${clicked.text}\nstderr:\n${client.stderr()}`).toBe(false);

      // 4. The page acted; the agent goes on with a longer call, so the corner card and the page-edge glow stay up.
      const next = client.callTool("wait", { tabId, forMs: 40_000 }).catch(() => undefined);
      await waitForCard(page, "acting");
      await expect.poll(() => page.evaluate(() => document.getElementById("status")?.textContent ?? "")).not.toBe("");
      await sleep(1_500);
      await scene.frame(tabId, "page acted, corner card working with glow", 2.2, "s3-after-allow");

      // 5. The owner presses Stop on the corner card.
      await ownerPress(fixtures.extensionContext, page, "stop");
      await waitForCard(page, "held");
      await next;
      await scene.frame(tabId, "Stop pressed: Stopped, Resume offered", 3, "s3-stopped");
      await scene.gif("hero");
    } finally {
      await scene.close();
    }
  });

  test("consent: Always allow on this site, then the Sites list", async ({ extensionContext, extensionId, extensionWorker }) => {
    const fixtures: Fixtures = { extensionContext, extensionId, extensionWorker };
    test.setTimeout(300_000);
    const scene = await openScene(fixtures, "consent");
    const { worker, panel, client, call, settings } = scene;
    try {
      // The session holds a tab on each site, so each is listed on the settings page; docs is the one it works on.
      const tabs: Record<string, number> = {};
      for (const url of [BANK, FORMS, DOCS]) tabs[url] = ((await call("tabs_create", { url })) as { tabId: number }).tabId;
      const tabId = tabs[DOCS] as number;
      await settleTab(worker, tabId);
      const ref = await fieldRef(call, tabId);

      // The owner sets the other two sites from the Sites tab, as the owner would; docs is left at the default.
      const sitesPage = await settings();
      await sitesPage.setSiteMode("https://forms.example", "follow-a-plan");
      await sitesPage.setSiteMode("https://bank.example", "ask");
      await showTab(worker, tabId);

      const typing = client.callTool("type", { tabId, target: { ref }, text: SEARCH_TEXT });
      await waitForQuestion(panel);
      await scene.frame(tabId, "consent card on docs.example", 3.2, "s4-card-always");
      await scene.press(ui("agent.allowAlways"), async () => {
        await scene.frame(tabId, "Always allow on this site pressed", 1.2);
      });
      const typed = await typing;
      expect(typed.isError, `type failed: ${typed.text}\nstderr:\n${client.stderr()}`).toBe(false);
      await sleep(600);
      await scene.frame(tabId, "typed, no question this time", 1.6);

      // The Sites & permissions tab: what "always allow" really set.
      await sitesPage.goto("#sites");
      await expect.poll(async () => (await sitesPage.siteMode("https://docs.example"))).not.toBeNull();
      const modes = {
        bank: await sitesPage.siteMode("https://bank.example"),
        forms: await sitesPage.siteMode("https://forms.example"),
        docs: await sitesPage.siteMode("https://docs.example"),
      };
      log(`site modes on the Sites tab: ${JSON.stringify(modes)}`);
      expect(modes).toEqual({ bank: "ask", forms: "follow-a-plan", docs: "skip-checks" });
      await scene.settingsFrame(sitesPage, "Sites & permissions: Ask, Follow a plan, Skip checks", 4.5, "s4-settings-sites");
      writeFileSync(join(WORK, "consent-modes.json"), `${JSON.stringify(modes)}\n`);
      await scene.gif("consent");
    } finally {
      await scene.close();
    }
  });

  test("stop: the corner card's Stop, Take back tabs, the tab group gone", async ({ extensionContext, extensionId, extensionWorker }) => {
    const fixtures: Fixtures = { extensionContext, extensionId, extensionWorker };
    test.setTimeout(300_000);
    const scene = await openScene(fixtures, "stop");
    const { worker, panel, client, call } = scene;
    try {
      const tabId = ((await call("tabs_create", { url: SHOP })) as { tabId: number }).tabId;
      const page = await agentPage(fixtures.extensionContext, SHOP);
      await settleTab(worker, tabId);
      const working = client.callTool("wait", { tabId, forMs: 60_000 }).catch(() => undefined);
      await waitForCard(page, "acting");
      await sleep(400);
      await scene.frame(tabId, "corner card: Working in this tab, Stop", 2, "s5-corner-working");
      expect(await groupTitles(worker)).toContain("Hallpass");

      await ownerPress(fixtures.extensionContext, page, "stop");
      await waitForCard(page, "held");
      await working;
      await sleep(400);
      await scene.frame(tabId, "corner card: Stopped, Resume", 2.2, "s5-corner-stopped");

      // The session card: stopped from the page, and the one-press Take back tabs.
      await openCard(panel);
      const takeBack = ui("agent.session.takeBack").replace("{n}", "1");
      await scene.hover(takeBack);
      await scene.frame(tabId, "session card: Take back tabs (pointer on it)", 2.2, "s5-session-card");
      await scene.press(takeBack, async () => {
        await scene.frame(tabId, "Take back tabs pressed", 1.2);
      });
      await expect.poll(() => groupTitles(worker), { timeout: 15_000 }).not.toContain("Hallpass");
      await sleep(600);
      await scene.frame(tabId, "tabs taken back, the Hallpass group gone", 3, "s5-after-takeback");
      await scene.gif("stop");
    } finally {
      await scene.close();
    }
  });

  test("conversation: the side panel's Conversation tab", async ({ extensionContext, extensionId, extensionWorker }) => {
    const fixtures: Fixtures = { extensionContext, extensionId, extensionWorker };
    test.setTimeout(240_000);
    const scene = await openScene(fixtures, "conversation");
    try {
      await scene.panel.evaluatePanel(`document.getElementById('agent-tab-conversation')?.click()`, true);
      await sleep(1_500);
      const text = await scene.panel.panelText();
      log(`conversation tab text: ${JSON.stringify(text.slice(0, 400))}`);
      await scene.frame(undefined, "Conversation tab", 3, "s7-panel-conversation");
    } finally {
      await scene.close();
    }
  });
});

/* ---------------------------------------------------------------------------------------------- the scene */


async function openScene(fixtures: Fixtures, name: string) {
  const { extensionContext: context, extensionId, extensionWorker: worker } = fixtures;
  rmSync(join(WORK, name), { recursive: true, force: true });
  const dir = join(WORK, name);
  mkdirSync(dir, { recursive: true });

  const ownerPage = context.pages()[0] ?? (await context.newPage());
  await ownerPage.goto("about:blank");
  await ownerPage.bringToFront();
  const ownerTabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("active-tab-missing");
    return tab.id;
  });
  await showTab(worker, ownerTabId);
  const panel = await openSidePanel({ context, extensionId, fixturePage: ownerPage, tabId: ownerTabId, copy });
  await waitForAgentPanel(panel);
  // The card is titled by the session's project folder: a neutral one.
  const client = await startMcpClient({ clientName: CLIENT, roots: [{ uri: "file:///C:/work/my-app", name: "my-app" }] });
  await panel.clickIfPresent(ui("agent.retry"));
  await pairWithFirstCall(client, panel, { locale });
  const call = async (tool: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const result = await client.callTool(tool, args);
    expect(result.isError, `${tool} failed: ${result.text}\nmcp-server stderr:\n${client.stderr()}`).toBe(false);
    return result.json;
  };

  const frames: Frame[] = [];
  let settingsDriver: SettingsPageDriver | undefined;

  /** The panel half, as a PNG file under the scene's folder; fails before a picture that names this account. */
  const shootPanel = async (file: string): Promise<string> => {
    await panel.sendToPanel("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await sleep(350);
    const visible = await panel.evaluatePanel(VISIBLE_TEXT);
    const leak = namesThisAccount(typeof visible === "string" ? visible : "");
    expect(leak, `${file}: the panel shows ${JSON.stringify(leak)}`).toBeUndefined();
    if (SCALED) {
      const box = (await panel.evaluatePanel(`({width:innerWidth,height:innerHeight})`)) as { width: number; height: number };
      await panel.sendToPanel("Emulation.setDeviceMetricsOverride", { ...box, deviceScaleFactor: SCALE, mobile: false });
      await sleep(400);
    }
    const shot = await panel.sendToPanel("Page.captureScreenshot", { format: "png" });
    const data = (shot.result as { data?: string } | undefined)?.data;
    if (SCALED) await panel.sendToPanel("Emulation.clearDeviceMetricsOverride", {});
    expect(data, JSON.stringify(shot).slice(0, 300)).toBeTruthy();
    await panel.sendToPanel("Emulation.setEmulatedMedia", { features: [] });
    const path = join(dir, file);
    writeFileSync(path, Buffer.from(data ?? "", "base64"));
    return path;
  };

  const record = (frame: Frame, still: string | undefined): void => {
    frames.push(frame);
    log(`${name}: frame ${frame.name} - ${frame.note} (${frame.hold} s)${still ? ` -> still ${still}` : ""}`);
    if (still !== undefined) writeStill(still, frame);
  };

  return {
    worker,
    panel,
    client,
    call,
    context,
    /** A frame of the agent's tab and the panel; `tabId` undefined is the panel alone. */
    async frame(tabId: number | undefined, note: string, hold: number, still?: string): Promise<void> {
      const index = String(frames.length).padStart(2, "0");
      let page: string | undefined;
      if (tabId !== undefined) {
        const bytes = SCALED ? await captureTab2x(worker, context, tabId) : await captureTab(worker, tabId);
        page = join(dir, `${index}-page.png`);
        writeFileSync(page, bytes);
        log(`${name}: ${index}-page.png is ${pngSize(page).width}x${pngSize(page).height}`);
      }
      const panelFile = await shootPanel(`${index}-panel.png`);
      record({ name: index, hold, page, panel: panelFile, note }, still);
    },
    /** A frame whose page half is the settings page. */
    async settingsFrame(driver: SettingsPageDriver, note: string, hold: number, still?: string): Promise<void> {
      const index = String(frames.length).padStart(2, "0");
      const page = join(dir, `${index}-page.png`);
      await driver.page.bringToFront();
      await sleep(300);
      await driver.page.evaluate(() => {
        window.scrollTo(0, 0);
        // The upload-folders box prints where the list file lives (a path of this workspace in the zh-TW
        // wrapping); a picture for the README must not carry a machine path, so that one line is not painted.
        for (const element of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
          if (element.children.length === 0 && /config\.json|[A-Z]:\\/.test(element.textContent ?? "")) element.style.visibility = "hidden";
        }
      });
      if (SCALED) writeFileSync(page, await shootPage2x(context, driver.page));
      else await driver.page.screenshot({ path: page });
      const panelFile = await shootPanel(`${index}-panel.png`);
      record({ name: index, hold, page, panel: panelFile, note }, still);
    },
    /**
     * The owner presses a panel button with the mouse: moved to, pressed (`while` runs with it held down) and released.
     * Only the first button with exactly that text is meant.
     */
    async press(label: string, whilePressed?: () => Promise<void>): Promise<void> {
      const centre = await panel.evaluatePanel(
        `(()=>{const b=[...document.querySelectorAll('button')].find((x)=>x.textContent?.trim()===${JSON.stringify(label)});` +
          `if(!b)return null;b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
      );
      expect(centre, `no button "${label}" in the panel`).toBeTruthy();
      const { x, y } = centre as { x: number; y: number };
      await panel.sendToPanel("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
      await sleep(150);
      await panel.sendToPanel("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await sleep(150);
      await whilePressed?.();
      await panel.sendToPanel("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      await panel.sendToPanel("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4, button: "none" });
    },
    /** The owner's pointer rests on a panel button, so the picture shows it as the one about to be pressed. */
    async hover(label: string): Promise<void> {
      const centre = await panel.evaluatePanel(
        `(()=>{const b=[...document.querySelectorAll('button')].find((x)=>x.textContent?.trim()===${JSON.stringify(label)});` +
          `if(!b)return null;b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
      );
      expect(centre, `no button "${label}" in the panel`).toBeTruthy();
      const { x, y } = centre as { x: number; y: number };
      await panel.sendToPanel("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
      await sleep(200);
    },
    async settings(): Promise<SettingsPageDriver> {
      if (settingsDriver === undefined) {
        settingsDriver = await openSettingsPage({ context, worker, extensionId, locale, route: "#sites" });
        // The page half of a picture is about 880 CSS px wide (the browser window less the side panel): the
        // settings window is given that width, so its picture sits beside the panel as the other pages do.
        await worker.evaluate(async (prefix: string) => {
          const windows = await chrome.windows.getAll({ populate: true });
          const own = windows.find((entry) => (entry.tabs ?? []).some((tab) => (tab.url ?? "").startsWith(prefix)));
          if (own?.id !== undefined) await chrome.windows.update(own.id, { state: "normal", left: 0, top: 0, width: 906, height: 880 });
        }, `chrome-extension://${extensionId}/settings.html`);
        await sleep(600);
      }
      return settingsDriver;
    },
    gif(kind: string): Promise<void> | void {
      composeGif(kind, frames, dir);
    },
    async close(): Promise<void> {
      await client.close().catch(() => undefined);
    },
  };
}

/** The copy of the shop page the pictures click on. */
function ui_shop(): { order: string } {
  return { order: locale === "zh-TW" ? "送出訂單" : "Place order" };
}

/* ----------------------------------------------------------------------------------------- tabs and pills */

async function agentPage(context: BrowserContext, url: string, timeoutMs = 30_000): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = context.pages().find((candidate) => candidate.url() === url);
    if (found) return found;
    await sleep(200);
  }
  throw new Error(`agent-tab-not-found:${url}`);
}

async function showTab(worker: PackagedWorker, tabId: number): Promise<void> {
  await worker.evaluate(async (id: number) => {
    const tab = await chrome.tabs.update(id, { active: true });
    if (tab?.windowId === undefined) return;
    // One window shape for every picture, wherever the browser placed it: the pictures of a GIF must share a size.
    const current = await chrome.windows.get(tab.windowId);
    const wanted = { left: 0, top: 0, width: 1280, height: 880 };
    const same = current.state === "normal" && current.left === 0 && current.top === 0 && current.width === 1280 && current.height === 880;
    await chrome.windows.update(tab.windowId, same ? { focused: true } : { focused: true, state: "normal", ...wanted });
  }, tabId);
}

async function settleTab(worker: PackagedWorker, tabId: number): Promise<void> {
  await showTab(worker, tabId);
  await expect
    .poll(() => worker.evaluate(async (id: number) => (await chrome.tabs.get(id)).status ?? "", tabId), { timeout: 30_000 })
    .toBe("complete");
}

/** The tab's viewport as the extension photographs it, through the worker only. */
async function captureTab(worker: PackagedWorker, tabId: number): Promise<Buffer> {
  await showTab(worker, tabId);
  await sleep(700);
  const dataUrl = await worker.evaluate(async (id: number) => {
    const tab = await chrome.tabs.get(id);
    return chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  }, tabId);
  expect(dataUrl, "captureVisibleTab answered nothing").toMatch(/^data:image\/png;base64,/u);
  return Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
}

/** The tab as `captureTab` shows it, photographed at an emulated device pixel ratio of 2 (rendered at that ratio, not scaled up). */
async function captureTab2x(worker: PackagedWorker, context: BrowserContext, tabId: number): Promise<Buffer> {
  await showTab(worker, tabId);
  await sleep(700);
  const url = await worker.evaluate(async (id: number) => (await chrome.tabs.get(id)).url ?? "", tabId);
  const page = context.pages().find((candidate) => candidate.url() === url);
  expect(page, `no page for the tab ${tabId} at ${url}`).toBeDefined();
  await page!.bringToFront();
  return shootPage2x(context, page!);
}

/** One page's viewport at the emulated device pixel ratio, the CSS size unchanged; the override is cleared again. */
async function shootPage2x(context: BrowserContext, page: Page): Promise<Buffer> {
  const box = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...box, deviceScaleFactor: SCALE, mobile: false });
    await sleep(500);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    const bytes = Buffer.from(shot.data, "base64");
    expect(bytes.readUInt32BE(16), `the picture is not at device scale ${SCALE}`).toBe(Math.round(box.width * SCALE));
    return bytes;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function groupTitles(worker: PackagedWorker): Promise<string[]> {
  return worker.evaluate(async () => (await chrome.tabGroups.query({})).map((group) => group.title ?? ""));
}

type Mode = "acting" | "idle" | "held" | "unknown";

async function readMode(page: Page): Promise<Mode | undefined> {
  try {
    return await page.evaluate((pill) => {
      const card = document.querySelector(`[${pill}]`)?.shadowRoot?.querySelector(".card");
      if (!card) return undefined;
      return card.classList.contains("idle") ? "idle" : card.querySelector(".btn.stop") ? "acting" : card.querySelector(".btn.primary") ? "held" : "unknown";
    }, PILL);
  } catch {
    return undefined;
  }
}

async function waitForCard(page: Page, mode: Mode, timeoutMs = 20_000): Promise<void> {
  await expect.poll(() => readMode(page), { timeout: timeoutMs, intervals: [50, 100, 200] }).toBe(mode);
  if (mode === "acting") {
    await expect.poll(() => page.evaluate((glow) => document.querySelector(`[${glow}]`) !== null, GLOW), { timeout: 5_000 }).toBe(true);
  }
}

/** The owner's press on the corner card's Stop: the browser's own mouse events at the control's centre. */
async function ownerPress(context: BrowserContext, page: Page, which: "stop" | "resume"): Promise<void> {
  await page.bringToFront();
  const centre = await page.evaluate(
    ({ pill, selector }) => {
      const found = document.querySelector(`[${pill}]`)?.shadowRoot?.querySelector(selector);
      if (!found) return undefined;
      const rect = found.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    { pill: PILL, selector: which === "stop" ? ".btn.stop" : ".btn.primary" },
  );
  expect(centre, `the corner card has no ${which} to press`).toBeDefined();
  const cdp = await context.newCDPSession(page);
  try {
    const point = { x: centre?.x ?? 0, y: centre?.y ?? 0, button: "left" as const, clickCount: 1 };
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, clickCount: 0 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
    await sleep(120);
    // Parked away from the card, so no hover look is left on a picture.
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 3, y: 600, button: "none", clickCount: 0 });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function waitForQuestion(panel: SidePanelDriver): Promise<void> {
  await panel.waitForText(ui("agent.promptTitle"), 20_000);
  await expect
    .poll(() => panel.evaluatePanel(`document.querySelector('section[data-session-state="waiting"]') !== null`), { timeout: 15_000 })
    .toBe(true);
}

/** The ref of the button the page offers by its name, from an interactive read. */
async function buttonRef(call: (tool: string, args: Record<string, unknown>) => Promise<unknown>, tabId: number, name: string): Promise<string> {
  const read = (await call("read_page", { tabId, filter: "interactive" })) as { nodes: Array<{ ref: string; role?: string; name?: string }> };
  const found = read.nodes.find((node) => node.role === "button" && (node.name ?? "").includes(name));
  expect(found?.ref, `no button "${name}" on the page: ${JSON.stringify(read.nodes)}`).toBeTruthy();
  return found!.ref;
}

async function fieldRef(call: (tool: string, args: Record<string, unknown>) => Promise<unknown>, tabId: number): Promise<string> {
  const read = (await call("read_page", { tabId, filter: "interactive" })) as { nodes: Array<{ ref: string; role?: string; name?: string }> };
  const found = read.nodes.find((node) => ["searchbox", "textbox", "combobox"].includes(node.role ?? ""));
  expect(found?.ref, `no search field on the page: ${JSON.stringify(read.nodes)}`).toBeTruthy();
  return found!.ref;
}

/* ----------------------------------------------------------------------------------------- the neutrality guard */

/** The text of every text node with a box inside the panel's viewport: what the picture can show. */
const VISIBLE_TEXT =
  `(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);const out=[];let n;` +
  `while((n=w.nextNode())){const r=document.createRange();r.selectNodeContents(n);` +
  `for(const b of r.getClientRects()){if(b.width>0&&b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth){out.push(n.textContent);break}}}` +
  `return out.join('\\n')})()`;

/** The first needle `text` contains that names this machine's account (home directory, its parent, the account name). */
function namesThisAccount(text: string): string | undefined {
  const haystack = text.toLowerCase();
  const needles = [homedir(), `${dirname(homedir())}${sep}`, userInfo().username]
    .map((needle) => needle.trim().toLowerCase())
    .filter((needle) => needle.length > 1)
    .flatMap((needle) => [needle, needle.replaceAll("\\", "/")]);
  return needles.find((needle) => haystack.includes(needle));
}

/* ------------------------------------------------------------------------------------------ ffmpeg */

function ffmpegPath(): string {
  return process.env.HALLPASS_FFMPEG ?? "ffmpeg";
}

function run(args: string[], cwd: string): void {
  const result = spawnSync(ffmpegPath(), args, { cwd, encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed: ${result.error?.message ?? result.stderr}`);
}

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Page left, panel right, brought to one height; a half that is missing leaves the other alone. */
function composite(frame: Frame, out: string, height: number): void {
  const inputs: string[] = [];
  const chains: string[] = [];
  const labels: string[] = [];
  [frame.page, frame.panel].forEach((path) => {
    if (path === undefined) return;
    const index = labels.length;
    chains.push(`[${index}:v]scale=-2:${height}:flags=lanczos[v${index}]`);
    labels.push(`[v${index}]`);
    inputs.push("-i", path);
  });
  const filter = labels.length === 1 ? chains[0]!.replace(/\[v0\]$/u, "[o]") : `${chains.join(";")};${labels.join("")}hstack=inputs=${labels.length}[o]`;
  run(["-y", "-loglevel", "error", ...inputs, "-filter_complex", filter, "-map", "[o]", "-frames:v", "1", out], dirname(out));
}

/** The promo stills: the composite at native height, and each half as it was photographed. */
function writeStill(id: string, frame: Frame): void {
  const files: string[] = [];
  const reference = frame.page ?? frame.panel!;
  const height = pngSize(reference).height;
  const target = join(PROMO, `${id}.png`);
  composite(frame, target, height);
  files.push(`${id}.png`);
  if (frame.page !== undefined) {
    copyFileSync(frame.page, join(PROMO, `${id}-page.png`));
    files.push(`${id}-page.png`);
  }
  if (frame.panel !== undefined) {
    copyFileSync(frame.panel, join(PROMO, `${id}-panel.png`));
    files.push(`${id}-panel.png`);
  }
  stills.push({ id, shows: frame.note, files });
}

/** Each frame composed side by side at one size, one palette for the whole GIF, each kept for its hold; the last is held. */
function composeGif(kind: string, frames: readonly Frame[], dir: string): void {
  const probe = spawnSync(ffmpegPath(), ["-version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) throw new Error(`ffmpeg is not runnable (${ffmpegPath()}); set HALLPASS_FFMPEG`);
  const split = frames.find((frame) => frame.page !== undefined && frame.panel !== undefined);
  if (!split) throw new Error("no frame with both halves to size the GIF by");
  const page = pngSize(split.page!);
  const side = pngSize(split.panel!);
  const stackedWidth = (page.width * STACK_HEIGHT) / page.height + (side.width * STACK_HEIGHT) / side.height;
  const height = 2 * Math.round((GIF_WIDTH * STACK_HEIGHT) / stackedWidth / 2);

  const list: string[] = [];
  for (const frame of frames) {
    const composed = `${frame.name}.png`;
    // The settings frame's page half is a window of another shape: it is fitted to the same canvas by the pad below.
    const stackFile = join(dir, `stack-${composed}`);
    composite(frame, stackFile, STACK_HEIGHT);
    run(
      [
        "-y", "-loglevel", "error", "-i", `stack-${composed}`,
        "-vf", `scale=${GIF_WIDTH}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${GIF_WIDTH}:${height}:(ow-iw)/2:(oh-ih)/2:color=white`,
        "-frames:v", "1", composed,
      ],
      dir,
    );
    list.push(`file '${composed}'`, `duration ${frame.hold}`);
  }
  list.push(`file '${frames[frames.length - 1]!.name}.png'`);
  writeFileSync(join(dir, "frames.txt"), `${list.join("\n")}\n`);

  const out = join(MEDIA, `readme-${kind}-${LOC}.gif`);
  const encode = (timing: string[]): void =>
    run(
      [
        "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", "frames.txt",
        "-filter_complex", "[0:v]split[a][b];[a]palettegen=max_colors=256:stats_mode=full[pal];[b][pal]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
        ...timing, "-loop", "0", out,
      ],
      dir,
    );
  try {
    encode(["-fps_mode", "vfr"]);
  } catch {
    encode(["-vsync", "vfr"]);
  }
  const bytes = statSync(out).size;
  log(`${kind}: ${resolve(out)} ${GIF_WIDTH}x${height}, ${frames.length} frames, ${(bytes / 1024).toFixed(0)} KiB${bytes > GIF_BUDGET_BYTES ? " - OVER the 4 MB budget" : ""}`);
  expect(bytes, "the GIF is over its 4 MB budget").toBeLessThanOrEqual(GIF_BUDGET_BYTES);
  writeFileSync(join(dir, "frames.json"), `${JSON.stringify(frames.map(({ name, hold, note }) => ({ name, hold, note })), null, 2)}\n`);
}
