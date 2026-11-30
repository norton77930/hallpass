import { onTestFinished, describe, expect, it } from "vitest";
import { PANEL_AGENT_ENTRIES, panelAgentEntry, type ConversationAgent } from "@hallpass/contracts";
import { hermesLaunchSettings } from "../src/broker/agent-launch-settings.js";
import {
  agentAvailability,
  checkAgentReadiness,
  describeAgent,
  hooksUnmet,
  injectTestAgentEntry,
  type AgentHooks,
  type AgentPorts,
} from "../src/broker/agents.js";
import { createAgentLauncher } from "../src/broker/commands.js";

/**
 * 042 T1177 F4 (architecture review I2): an `installed` entry takes its tested version and its setup
 * steps from host hooks, and only Hermes has them. A second installed agent without them must not be
 * given Hermes's steps or tested version: it reports not ready and is never launched.
 */

const CLI = "C:\\bin\\second.exe";
const SECOND = "second-installed" as ConversationAgent;

function machine(): AgentPorts {
  return {
    dataDir: "C:\\data",
    env: { USERPROFILE: "C:\\Users\\x", ProgramFiles: "C:\\Program Files" },
    nodePath: "C:\\node.exe",
    fs: {
      exists: async (path) => path === CLI,
      readText: async () => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
      writeText: async () => undefined,
    },
    exec: async (file) => (file === CLI ? { code: 0, stdout: "0.22.2", stderr: "" } : { code: 1, stdout: "", stderr: "" }),
  };
}

/** A second installed entry: Hermes's data, a lock the host can apply, and only the hooks the test gives it. */
function injectSecond(hooks: AgentHooks): void {
  const hermes = panelAgentEntry("hermes");
  onTestFinished(
    injectTestAgentEntry({ ...hermes, id: SECOND, mark: "S" }, { knownLocations: () => [CLI], launchSettings: hermesLaunchSettings, ...hooks }),
  );
}

describe("an installed entry needs host hooks (T1177 F4)", () => {
  it("is reported as unmet when it has no tested version and no setup steps; Hermes is not", () => {
    injectSecond({});
    expect(hooksUnmet(SECOND)).toMatch(/cannot check/u);
    expect(hooksUnmet("hermes")).toBeUndefined();
    expect(hooksUnmet("claude-code")).toBeUndefined();
  });

  it("holds for every shipped entry: each installed one has the hooks (a contract-level guard for a future entry)", () => {
    for (const entry of PANEL_AGENT_ENTRIES) expect(hooksUnmet(entry.id as ConversationAgent), entry.id).toBeUndefined();
    expect(PANEL_AGENT_ENTRIES.filter((entry) => entry.obtain.kind === "installed").map((entry) => entry.id)).toEqual(["hermes"]);
  });

  it("is not ready even when its program is there, and gets none of Hermes's setup steps", async () => {
    injectSecond({});

    const status = await agentAvailability(SECOND, machine());
    expect(status.availability.availability).not.toBe("ready");
    expect(status.availability.detail).toBe(hooksUnmet(SECOND));

    const checked = await checkAgentReadiness(SECOND, machine());
    expect(checked.availability.availability).not.toBe("ready");
    expect(checked.availability.setupSteps).toBeUndefined();
    expect(checked.availability.notes).toBeUndefined();
  });

  it("is never launched", async () => {
    injectSecond({});

    const result = await createAgentLauncher({ ports: machine() }).resolveLaunch(SECOND);

    expect(result).toMatchObject({ ok: false, error: { code: "broker-unavailable" } });
  });

  it("with its own hooks, it is judged against its own tested version, not Hermes's", async () => {
    injectSecond({ tested: "9.9.9", setupSteps: "hermes" });

    expect(hooksUnmet(SECOND)).toBeUndefined();
    expect(describeAgent(SECOND).tested).toBe("9.9.9");
    const status = await agentAvailability(SECOND, machine());
    expect(status.availability).toMatchObject({ availability: "version-problem", version: "0.22.2" });
    expect(status.availability.detail).toContain("9.9.9");
  });
});
