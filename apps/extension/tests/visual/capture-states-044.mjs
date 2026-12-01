// Spec 044 (S4) screenshots: node apps/extension/tests/visual/capture-states-044.mjs [outDir]
// Starts a Vite dev server on the extension's config, opens states-044.html in headless Chrome and writes
// one PNG per state x locale x panel height (600, 925; light theme) into outDir
// (default test-results/spec-044, git-ignored) as <state>.<locale>.<height>.png.
// Prints one line per shot with what the usability statements need: the scroll areas that overflow (S2)
// and whether every button of the card is inside the panel without scrolling (S1).
// Needs Google Chrome installed (Playwright channel "chrome") and `npx tsc -b` done (workspaces use dist/).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const outDir = resolve(process.argv[2] ?? resolve(repo, "test-results/spec-044"));
const port = Number(process.env.HALLPASS_SHOT_PORT ?? 5174);
mkdirSync(outDir, { recursive: true });

const server = spawn(process.execPath, [resolve(repo, "node_modules/vite/bin/vite.js"), "--config", resolve(repo, "apps/extension/vite.config.ts"), "--port", String(port), "--strictPort", "--mode", "agent"], {
  cwd: repo,
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));
const stop = () => server.kill();
process.on("exit", stop);

const ready = async () => {
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`http://localhost:${port}/tests/visual/states-044.html`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`vite did not start:\n${log}`);
};

// state, and the selector that proves it drew.
const STATES = [
  ["needs-download-consent", "[data-usher-card=needs-download-consent]"],
  ["needs-download", "[data-usher-card=needs-download]"],
  ["downloading", "[data-usher-card=downloading]"],
  ["download-failed", "[data-usher-card=download-failed]"],
  ["needs-sign-in", "[data-usher-card=needs-sign-in]"],
  ["checking", "[data-usher-card=checking]"],
  ["ready", ".agent-conversation-welcome"],
];
const HEIGHTS = [600, 925];

/** In the page: which elements scroll vertically (S2), and which of the card's buttons sit below the panel's bottom (S1). */
const measure = () => {
  const root = document.getElementById("root");
  const rootBox = root.getBoundingClientRect();
  const scrolling = [...root.querySelectorAll("*")]
    .filter((el) => {
      const overflow = getComputedStyle(el).overflowY;
      return (overflow === "auto" || overflow === "scroll") && el.scrollHeight > el.clientHeight + 1;
    })
    .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`);
  const card = root.querySelector("[data-usher-card]");
  const cardBox = card?.getBoundingClientRect();
  // A button is seen without scrolling when it sits inside both the panel and the card's own visible box.
  const unseen = (button) => {
    const box = button.getBoundingClientRect();
    return box.bottom > rootBox.bottom || box.top < rootBox.top || (cardBox !== undefined && (box.bottom > cardBox.bottom || box.top < cardBox.top));
  };
  const current = card ? [...card.querySelectorAll("[aria-current=step] button")] : [];
  const all = card ? [...card.querySelectorAll("button")] : [];
  const composer = root.querySelector(".agent-conversation-composer-area")?.getBoundingClientRect();
  return {
    scrolling,
    currentStepButtonsHidden: current.filter(unseen).map((button) => button.textContent),
    cardButtonsHidden: all.filter(unseen).map((button) => button.textContent),
    cardBottom: cardBox?.bottom,
    composerTop: composer?.top,
    panelBottom: rootBox.bottom,
  };
};

try {
  await ready();
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1100 }, deviceScaleFactor: 2 });
    page.on("pageerror", (error) => console.error("pageerror", String(error)));
    await page.emulateMedia({ colorScheme: "light" });
    for (const height of HEIGHTS) {
      for (const locale of ["en-US", "zh-TW"]) {
        for (const [state, selector] of STATES) {
          await page.goto(`http://localhost:${port}/tests/visual/states-044.html?state=${state}&locale=${locale}&height=${height}`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector(selector, { timeout: 15000 });
          await page.waitForTimeout(500);
          const file = resolve(outDir, `${state}.${locale}.${height}.png`);
          await page.locator("#root").screenshot({ path: file });
          console.log(file, JSON.stringify(await page.evaluate(measure)));
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  stop();
}
