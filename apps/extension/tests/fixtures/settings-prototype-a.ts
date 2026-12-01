import { settingsStateSchema, type SettingsState } from "@hallpass/contracts";

/**
 * 024: the data of prototype A (`.scratch/024/prototype/a.html`, its `S = {...}`) as a settings
 * projection, so the visual gates and the UI tests read the same picture. 044: the one panel agent is
 * Usher (ready, 0.1.0); the earlier agents' cards left with the side panel.
 *
 * - Sites: github.com ask, docs.example.test follow-a-plan, localhost:5173 skip-checks.
 * - Paired outside agents: Claude Code from a terminal at 10:38 today, Codex CLI from an editor yesterday.
 * - Two upload folders, the side-panel-agent switch on, the browser named "Work Chrome", the helper
 *   connected with matching versions.
 *
 * The times follow `now`, because "10:38 today" and "yesterday" are relative; pass a fixed date for a
 * stable picture.
 */
export function prototypeAState(now: Date = new Date()): SettingsState {
  const at = (daysAgo: number, hour: number, minute: number): string =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute, 0, 0).toISOString();
  const checkedAt = at(0, 10, 41);
  const state: SettingsState = {
    bridge: "connected",
    versions: { extension: "0.16.0", host: "0.16.0", match: true },
    browsers: [
      { browserId: "browser-work", name: "Work Chrome", kind: "chrome", self: true },
      { browserId: "browser-edge", name: "Edge", kind: "edge", self: false },
    ],
    browser: { name: "Work Chrome", defaultName: "Chrome", kind: "chrome", others: 1 },
    paired: [
      { agentId: "agent-cc", displayName: "Claude Code", origin: "stdio:terminal", acceptedAt: at(0, 10, 38) },
      { agentId: "agent-cx", displayName: "Codex CLI", origin: "stdio:editor", acceptedAt: at(1, 16, 5) },
    ],
    sites: [
      { site: "https://github.com", mode: "ask", diagnosticsGranted: false },
      { site: "https://docs.example.test", mode: "follow-a-plan", diagnosticsGranted: false },
      { site: "http://localhost:5173", mode: "skip-checks", diagnosticsGranted: false },
    ],
    transitions: [],
    uploadRoots: {
      roots: ["D:\\Projects\\shared-assets", "D:\\Projects\\test-fixtures"],
      path: "C:\\Users\\example\\AppData\\Local\\hallpass\\config.json",
    },
    consent: "granted",
    agents: [
      {
        agent: "usher",
        availability: "ready",
        version: "0.1.0",
        accepts: { image: false, context: false },
        browserTools: "available",
        checkedAt,
      },
    ],
  };
  return settingsStateSchema.parse(state);
}

/** What "Show last lines" reads for Usher in the prototype (already scrubbed: no keys, no user paths). */
export const PROTOTYPE_A_OUTPUT: Record<string, string[]> = {
  usher: [
    "10:41:58 adapter starting",
    "10:41:58 found usher 0.1.0 at <user>/AppData/…/usher.exe",
    "10:41:59 session handshake ok (protocol 1)",
    "10:41:59 mcp: hallpass tools attached (31 tools)",
    "10:42:03 model reachable, first token 812 ms",
    "10:42:03 auth: <redacted>",
  ],
};
