/**
 * Spec 042 (S4) capture fixture, not shipped: the REAL side panel shell on a fake chrome port, or the
 * REAL settings view, in one of the states the owner has to be able to read.
 * `?view=setup|retired|sign-in|failed|settings&locale=en-US|zh-TW`. Driven by `capture-states-042.mjs`.
 */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import "../../src/side-panel/agent/tokens.css";
import "../../src/side-panel/agent/appearance.css";
import "../../src/side-panel/agent/agent.css";
import { AgentShell } from "../../src/side-panel/agent/AgentShell.js";
import { SettingsView } from "../../src/settings/SettingsView.js";
import { prototypeAState } from "../fixtures/settings-prototype-a.js";

const params = new URLSearchParams(location.search);
const locale = (params.get("locale") ?? "en-US") as "zh-TW" | "en-US";
const view = params.get("view") ?? "setup";
const CONV = "conv-0123456789abcdef";
const NOW = new Date(2026, 9, 24, 12, 0, 0);

const base = {
  paired: [],
  agentName: "Claude Code",
  tabs: [],
  sites: [],
  bridge: "connected",
  diagnostics: { relayPid: 4242 },
  sessions: [],
};
const choices = (def: string | null) => ({ enabled: { "claude-code": true, codex: false, hermes: true, deepseek: false }, default: def });
const conversationView = (agent: string, extra: Record<string, unknown> = {}) => ({
  conversationId: CONV,
  agent,
  title: locale === "zh-TW" ? "整理這張表格" : "Summarise this table",
  folder: { kind: "scratch" },
  mode: "strict",
  createdAt: "2026-10-19T00:00:00.000Z",
  lastUsedAt: "2026-10-19T00:00:01.000Z",
  resumable: true,
  state: "idle",
  ...extra,
});
const conversation = (extra: Record<string, unknown>) => ({ available: true, consent: "granted", conversations: [], folders: [], ...extra });

const owner = { type: "text", role: "owner", text: locale === "zh-TW" ? "幫我整理這張表格的重點" : "Summarise the key points of this table" };
const reply = { type: "text", role: "agent", text: locale === "zh-TW" ? "好的，我先讀取頁面內容。" : "Sure, reading the page first." };

const SCENES: Record<string, { state: unknown; events: unknown[] }> = {
  // No offered agent is ready: one card with both routes.
  setup: {
    state: conversation({
      agents: [
        { agent: "claude-code", availability: "missing" },
        { agent: "hermes", availability: "missing" },
      ],
      choices: choices(null),
    }),
    events: [],
  },
  // A conversation of a retired agent: messages stay, the composer is gone.
  retired: {
    state: conversation({
      agents: [
        { agent: "claude-code", availability: "ready", version: "2.1.0" },
        { agent: "hermes", availability: "ready", version: "0.22.2" },
      ],
      choices: choices("claude-code"),
      conversations: [conversationView("codex", { resumable: false, state: "stopped" })],
      active: CONV,
    }),
    events: [owner, reply],
  },
  // The default agent needs to sign in: the next step is on screen and Send is off.
  "sign-in": {
    state: conversation({
      agents: [
        { agent: "claude-code", availability: "needs-sign-in" },
        { agent: "hermes", availability: "ready", version: "0.22.2" },
      ],
      choices: choices("claude-code"),
    }),
    events: [],
  },
  // Failed steps say why in words.
  failed: {
    state: conversation({
      agents: [
        { agent: "claude-code", availability: "ready", version: "2.1.0" },
        { agent: "hermes", availability: "ready", version: "0.22.2" },
      ],
      choices: choices("claude-code"),
      conversations: [conversationView("claude-code")],
      active: CONV,
    }),
    events: [
      owner,
      { type: "tool", toolCallId: "t-1", kind: "other", title: "click", inputSummary: "Save", status: "failed", reason: "refused-by-site" },
      { type: "tool", toolCallId: "t-2", kind: "execute", title: "Run script", inputSummary: "npm test", status: "failed", reason: "not-a-browser-tool" },
      { type: "tool", toolCallId: "t-3", kind: "other", title: "click", inputSummary: "Next", status: "failed", reason: "tab-busy" },
    ],
  },
};

const root = createRoot(document.getElementById("root")!);

if (view === "settings") {
  document.getElementById("root")!.classList.add("wide");
  const route = params.get("route") ?? "agents";
  root.render(
    createElement(SettingsView, {
      state: prototypeAState(NOW),
      appearance: { theme: "light", language: locale },
      now: () => NOW,
      send: () => Promise.resolve({ commandId: "x", ok: true }),
      route: { section: route as "agents" | "sites" | "tools" | "connection" },
      onNavigate: () => undefined,
    } as never),
  );
} else {
  const scene = SCENES[view];
  if (scene === undefined) throw new Error(`unknown view ${view}`);
  const listeners: ((message: unknown) => void)[] = [];
  const port = {
    name: "hallpass-agent-panel",
    postMessage() {},
    disconnect() {},
    onMessage: { addListener: (l: (m: unknown) => void) => listeners.push(l), removeListener() {} },
    onDisconnect: { addListener() {}, removeListener() {} },
  };
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: { id: "adgpccmmbgnchnphfaoabfflfcepbopd", connect: () => port },
    storage: { local: { get: (k: string) => Promise.resolve({ [k]: "conversation" }), set: () => Promise.resolve() } },
  };
  root.render(createElement(AgentShell, { locale }));
  setTimeout(() => {
    listeners.forEach((l) => l({ type: "worker.agent.state", payload: { ...base, conversation: scene.state } }));
    scene.events.forEach((event, i) => listeners.forEach((l) => l({ type: "conversation-event", payload: { conversationId: CONV, seq: i + 1, event } })));
  }, 300);
}
