// Spec 042 (S4) screenshots: node apps/extension/tests/visual/capture-states-042.mjs [outDir]
// Starts a Vite dev server on the extension's config, opens states-042.html in headless Chrome and
// writes one PNG per state x locale (light theme) into outDir (default .scratch/042-shots, git-ignored).
// Needs Google Chrome installed (Playwright channel "chrome") and `npx tsc -b` done (workspaces use dist/).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const outDir = resolve(process.argv[2] ?? resolve(repo, ".scratch/042-shots"));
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
      const response = await fetch(`http://localhost:${port}/tests/visual/states-042.html`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`vite did not start:\n${log}`);
};

// view, the selector that proves the state drew, and the file stem.
const SHOTS = [
  ["setup", "[data-setup=no-agent]", "setup-card"],
  ["retired", "[data-retired]", "retired-conversation"],
  ["sign-in", "[data-setup=not-ready]", "needs-sign-in"],
  ["failed", ".agent-conversation-action-reason", "failed-row-reason"],
  ["settings", "[data-note=retired-agents]", "settings-agents"],
];

try {
  await ready();
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 2 });
    page.on("pageerror", (error) => console.error("pageerror", String(error)));
    await page.emulateMedia({ colorScheme: "light" });
    for (const locale of ["en-US", "zh-TW"]) {
      for (const [view, selector, stem] of SHOTS) {
        await page.goto(`http://localhost:${port}/tests/visual/states-042.html?view=${view}&locale=${locale}`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(selector, { timeout: 15000 });
        await page.waitForTimeout(500);
        const file = resolve(outDir, `${stem}-${locale}-light.png`);
        await page.locator("#root").screenshot({ path: file });
        console.log(file);
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  stop();
}
