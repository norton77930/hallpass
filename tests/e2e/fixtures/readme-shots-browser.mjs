/**
 * Starts and stops the test browser the README media are shot in (`agent-readme-shots.spec.ts`).
 *
 *   node tests/e2e/fixtures/readme-shots-browser.mjs start en-US|zh-TW
 *   node tests/e2e/fixtures/readme-shots-browser.mjs stop
 *
 * It is the launch half of `.claude/skills/verify-hallpass` with the three things the media need: the four
 * `.example` names resolved to the `readme-sites.ts` server (`--host-resolver-rules`), that server's test
 * certificate accepted (`--ignore-certificate-errors`, this browser only), and a private profile, LOCALAPPDATA
 * and USERPROFILE inside the workspace, so no path of the machine's account is ever on screen. The page
 * fixtures of the skill are not started; the spec starts its own sites. Machine-wide ports stay the usual
 * ones (9222), so only one of this and the skill's instance can run.
 *
 * Writes only under `.scratch/readme-shots-instance/`. It never touches the registry, the native host
 * registration or the owner's browser profile.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const INSTANCE = join(REPO, ".scratch", "readme-shots-instance");
const STATE = join(INSTANCE, "state.json");
const DIST = join(REPO, "apps", "extension", "dist", "agent");
const CDP_PORT = 9222;
const SITES_PORT = 19450;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function cdpOpen() {
  const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((done, failed) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", () => failed(new Error("debugging socket refused")), { once: true });
  });
  let next = 0;
  const waiting = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  return {
    version,
    send: (method, params = {}) =>
      new Promise((resolveCall, reject) => {
        const id = ++next;
        waiting.set(id, { resolve: resolveCall, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
    close: () => socket.close(),
  };
}

async function portOpen() {
  try {
    return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

async function start(lang) {
  if (lang !== "en-US" && lang !== "zh-TW") throw new Error("usage: start en-US|zh-TW");
  if (existsSync(STATE)) throw new Error(`an instance is recorded in ${STATE}: run stop first`);
  if (await portOpen()) throw new Error(`port ${CDP_PORT} is taken by another browser; this script does not move to another port`);
  if (!existsSync(join(DIST, "manifest.json"))) throw new Error("the extension is not built: npm run build");
  const { chromium } = await import("@playwright/test");
  const executable = chromium.executablePath();
  if (!existsSync(executable)) throw new Error("Playwright's Chromium is not downloaded (npx playwright install chromium, ask the owner)");

  // A host the last browser started may still hold a file for a moment.
  rmSync(INSTANCE, { recursive: true, force: true, maxRetries: 15, retryDelay: 1000 });
  const localAppData = join(INSTANCE, "localappdata");
  const userProfile = join(INSTANCE, "userprofile");
  const profile = join(INSTANCE, "profile");
  for (const directory of [localAppData, userProfile, profile]) mkdirSync(directory, { recursive: true });
  // The recorder's downloads (not used by the media) would otherwise land in the account's Downloads.
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: join(INSTANCE, "downloads"), prompt_for_download: false } }));
  mkdirSync(join(INSTANCE, "downloads"), { recursive: true });

  const log = openSync(join(INSTANCE, "browser.log"), "a");
  const env = { ...process.env, LOCALAPPDATA: localAppData, USERPROFILE: userProfile, HOME: userProfile };
  delete env.CLAUDE_CONFIG_DIR;
  const child = spawn(
    executable,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      `--lang=${lang}`,
      "--enable-unsafe-extension-debugging",
      "--disable-features=LocalNetworkAccessChecks",
      `--host-resolver-rules=MAP *.example 127.0.0.1:${SITES_PORT}`,
      "--ignore-certificate-errors",
      "--silent-debugger-extension-api",
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      "--window-position=0,0",
      "--window-size=1280,900",
      "about:blank",
    ],
    { cwd: REPO, detached: true, stdio: ["ignore", log, log], env },
  );
  child.unref();
  closeSync(log);
  writeFileSync(STATE, `${JSON.stringify({ pid: child.pid, lang, localAppData, startedAt: new Date().toISOString() }, null, 2)}\n`);

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !(await portOpen())) await sleep(400);
  if (!(await portOpen())) throw new Error("the browser did not open its debugging port within 60 s");
  const cdp = await cdpOpen();
  try {
    const loaded = await cdp.send("Extensions.loadUnpacked", { path: DIST.replaceAll("\\", "/") });
    const workerDeadline = Date.now() + 30_000;
    let up = false;
    while (!up && Date.now() < workerDeadline) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      up = targetInfos.some((info) => info.type === "service_worker" && info.url.startsWith(`chrome-extension://${loaded.id}/`));
      if (!up) await sleep(300);
    }
    if (!up) throw new Error("the extension's service worker did not start within 30 s");
    console.log(`started: pid ${child.pid}, ${cdp.version.Browser}, lang ${lang}, extension ${loaded.id}`);
    console.log(`LOCALAPPDATA for the runner: ${localAppData}`);
  } finally {
    cdp.close();
  }
}

async function stop() {
  if (!existsSync(STATE)) {
    console.log("no instance recorded");
    return;
  }
  const state = JSON.parse(readFileSync(STATE, "utf8"));
  try {
    const cdp = await cdpOpen();
    await cdp.send("Browser.close").catch(() => undefined);
    cdp.close();
  } catch {
    // Not answering: fall through to the recorded pid.
  }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && (await portOpen())) await sleep(300);
  if (await portOpen()) spawnSync("taskkill", ["/PID", String(state.pid), "/T", "/F"], { stdio: "ignore" });
  // The profile is a fresh one per start; the folder is left for `start` to replace and for the logs.
  rmSync(STATE, { force: true });
  console.log("stopped");
}

const command = process.argv[2];
if (command === "start") await start(process.argv[3] ?? "");
else if (command === "stop") await stop();
else console.log("usage: node tests/e2e/fixtures/readme-shots-browser.mjs start en-US|zh-TW | stop");
