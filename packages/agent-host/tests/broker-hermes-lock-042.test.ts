import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { HERMES_MANAGED_CONFIG, hermesLaunchSettings, hermesManagedDirectory } from "../src/broker/agent-launch-settings.js";
import { panelAgentEntry, type ConversationAgent } from "@hallpass/contracts";
import { injectTestAgentEntry, launchSettings, type AgentPorts } from "../src/broker/agents.js";
import { createAgentLauncher } from "../src/broker/commands.js";
import { poolHarness, type FakeLogLine } from "./conversation-harness.js";

/**
 * 042 T1143 (R-558): Hermes runs under one Hallpass-owned managed layer, the measured M2 one - its ACP
 * platform gets the `no_mcp` toolset alone - whichever mode a conversation was in; the 021 `strict` and
 * `agent-review` layers are not written any more.
 */

vi.setConfig({ testTimeout: 60_000 });

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const starts = (log: FakeLogLine[]) => log.filter((line) => line.event === "start");

describe("Hermes' one managed layer (R-558)", () => {
  it("is `platform_toolsets.acp: [no_mcp]` and nothing else", () => {
    expect(HERMES_MANAGED_CONFIG).toBe('platform_toolsets:\n  acp: ["no_mcp"]\n');
    const settings = hermesLaunchSettings("C:\\data");
    expect(settings.env).toEqual({ HERMES_MANAGED_DIR: hermesManagedDirectory("C:\\data") });
    // The layer is named under the data folder with that folder's own separator, on every platform.
    expect(settings.files).toEqual([{ path: `${hermesManagedDirectory("C:\\data")}\\config.yaml`, text: HERMES_MANAGED_CONFIG }]);
    expect(launchSettings("hermes", "C:\\data")).toEqual(settings);
    expect(hermesManagedDirectory("C:\\data")).toMatch(/[\\/]agents[\\/]hermes[\\/]managed[\\/]browser-only$/u);
  });

  it("no other shipped agent writes launch files", () => {
    for (const agent of ["claude-code", "codex", "deepseek"] as const) expect(launchSettings(agent, "C:\\data").files).toEqual([]);
  });

  it("an offered entry locked `hermes-managed` with no managed layer to write is refused, never started unlocked", async () => {
    const agent = "managed-no-hook" as ConversationAgent;
    onTestFinished(injectTestAgentEntry({ ...panelAgentEntry("hermes"), id: agent, mark: "N" }, {}));
    // The test agent's launch reads only the data folder (for launch settings); nothing is spawned here.
    const testAgent = { command: "node", args: ["fake-agent.js"], env: {} };
    const tested = await createAgentLauncher({ ports: { dataDir: "C:\\data" } as AgentPorts, testAgent }).resolveLaunch(agent);
    expect(tested).toMatchObject({ ok: false, error: { code: "broker-unavailable" } });
    // A real launch is refused before anything of the machine is looked up.
    const looked: string[] = [];
    const ports = new Proxy({} as AgentPorts, {
      get(_target, name) {
        looked.push(String(name));
        throw new Error(`looked up ${String(name)}`);
      },
    });
    expect(await createAgentLauncher({ ports }).resolveLaunch(agent)).toMatchObject({ ok: false, error: { code: "broker-unavailable" } });
    expect(looked).toEqual([]);
  });

  it.runIf(process.platform === "win32")("a conversation in either stored mode starts under that layer, and the old layers are not written", async () => {
    h = await poolHarness();
    for (const mode of ["strict", "agent-review"] as const) {
      const started = await h.pool.start("hermes", { kind: "scratch" }, undefined, mode);
      expect(started.ok, mode).toBe(true);
    }
    const managed = join(h.dataDir, "agents", "hermes", "managed", "browser-only");
    const runs = starts(await h.log());
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.launch).toEqual({ HERMES_MANAGED_DIR: managed });
    expect(await readFile(join(managed, "config.yaml"), "utf8")).toBe(HERMES_MANAGED_CONFIG);
    for (const old of ["strict", "agent-review"]) {
      await expect(readFile(join(h.dataDir, "agents", "hermes", "managed", old, "config.yaml"), "utf8")).rejects.toThrow();
    }
  });
});
