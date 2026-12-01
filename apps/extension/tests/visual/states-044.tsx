/**
 * Spec 044 (S4) capture fixture, not shipped: the REAL side panel shell on a fake chrome port, with Usher
 * in one of the first-open card's states (data-model.md "First-open card states").
 * `?state=needs-download-consent|needs-download|downloading|download-failed|needs-sign-in|checking|ready&locale=en-US|zh-TW`
 * (`&height=600|925` sizes the panel; see states-044.html). Driven by `capture-states-044.mjs`.
 */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import "../../src/side-panel/agent/tokens.css";
import "../../src/side-panel/agent/appearance.css";
import "../../src/side-panel/agent/agent.css";
import { AgentShell } from "../../src/side-panel/agent/AgentShell.js";

const params = new URLSearchParams(location.search);
const locale = (params.get("locale") ?? "en-US") as "zh-TW" | "en-US";
const state = params.get("state") ?? "needs-download-consent";

const base = {
  paired: [],
  agentName: "Claude Code",
  tabs: [],
  sites: [],
  bridge: "connected",
  diagnostics: { relayPid: 4242 },
  sessions: [],
};

const install = (extra: Record<string, unknown>) => ({
  phase: "downloading",
  percent: 42,
  etaSeconds: 20,
  startedAt: "2026-12-01T00:00:00.000Z",
  browserId: "browser-1",
  ...extra,
});
const scene = (consent: "unknown" | "granted", usher: Record<string, unknown>) => ({
  available: true,
  consent,
  conversations: [],
  folders: [],
  agents: [{ agent: "usher", availability: "needs-install", ...usher }],
});

const SCENES: Record<string, unknown> = {
  "needs-download-consent": scene("unknown", {}),
  "needs-download": scene("granted", {}),
  downloading: scene("granted", { installing: "downloading", install: install({}) }),
  "download-failed": scene("granted", { install: install({ phase: "interrupted", percent: 42, etaSeconds: null }) }),
  "needs-sign-in": scene("granted", { availability: "needs-sign-in" }),
  checking: scene("granted", { availability: "checking" }),
  ready: scene("granted", { availability: "ready", version: "0.3.0" }),
};

const conversation = SCENES[state];
if (conversation === undefined) throw new Error(`unknown state ${state}`);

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
createRoot(document.getElementById("root")!).render(createElement(AgentShell, { locale }));
setTimeout(() => {
  listeners.forEach((l) => l({ type: "worker.agent.state", payload: { ...base, conversation } }));
}, 300);
