import { win32 } from "node:path";
import { panelAgentEntry, type ConversationAgent } from "@hallpass/contracts";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  AGENT_DESCRIPTIONS,
  adapterDirectory,
  adapterLaunchSpec,
  agentAvailability,
  compareVersions,
  injectTestAgentEntry,
  type AgentPorts,
  type ExecResult,
} from "../src/broker/agents.js";
import { createAgentLauncher } from "../src/broker/commands.js";
import { CONVERSATION_IDLE_MS, sessionMeta } from "../src/broker/conversation.js";
import { poolHarness, waitFor } from "./conversation-harness.js";

/**
 * 042 T1141 / T1142 (R-557): Claude Code is kept to the browser tools by session options alone -
 * `tools: []` and `strictMcpConfig` on every `session/new` and `session/load`, no ask rules, nothing
 * of the owner's Claude settings written - and only on a version the lock was measured on: below the
 * entry's `minVersion`, or unreadable, it is a version problem and the agent is not launched.
 */

vi.setConfig({ testTimeout: 60_000 });

const LOCK = { claudeCode: { options: { tools: [], strictMcpConfig: true } } };

type Harness = Awaited<ReturnType<typeof poolHarness>>;
let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

describe("the lock on every session (R-557)", () => {
  it("session/new and the session/load of a later run both carry the lock options, and nothing else", async () => {
    h = await poolHarness();
    const id = await h.start("claude-code");
    await h.turn(id, "hello");
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h!.pool.state(id) === "stopped", "the idle stop");
    await waitFor(async () => (await h!.index.get(id))?.lease === undefined, "the lease cleared");
    await h.turn(id, "again");

    const log = await h.log();
    const created = log.filter((line) => line.method === "session/new");
    const loaded = log.filter((line) => line.method === "session/load");
    expect(created).toHaveLength(1);
    expect(loaded).toHaveLength(1);
    expect(created[0]!.params?.meta).toEqual(LOCK);
    expect(loaded[0]!.params?.meta).toEqual(LOCK);
  });

  it("a later run that continues with session/resume (an agent without session/load) carries the lock too", async () => {
    // An entry under Claude Code's lock that continues with `session/resume`: the fake's `deepseek`
    // shape (no modes, resume and no load). No mode hook, so the start asks for none.
    const agent = "claude-resume-test" as ConversationAgent;
    const undo = injectTestAgentEntry({ ...panelAgentEntry("claude-code"), id: agent, mark: "R", continueWith: "resume" });
    onTestFinished(undo);
    h = await poolHarness({ env: { FAKE_ACP_SCENARIO: "deepseek" } });
    const id = await h.start(agent);
    await h.turn(id, "hello");
    h.clock.advance(CONVERSATION_IDLE_MS);
    await waitFor(() => h!.pool.state(id) === "stopped", "the idle stop");
    await waitFor(async () => (await h!.index.get(id))?.lease === undefined, "the lease cleared");
    await h.turn(id, "again");

    const resumed = (await h.log()).filter((line) => line.method === "session/resume");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]!.params?.meta).toEqual(LOCK);
  });

  it("is a session option of Claude Code's lock only", () => {
    expect(sessionMeta("claude-code")).toEqual({ _meta: LOCK });
    expect(sessionMeta("hermes")).toBeUndefined();
  });

  it("the launch writes no file and hands the adapter only the CLI's path", async () => {
    const machine = ports({ version: ok("2.1.330 (Claude Code)"), installed: true });
    const spec = await adapterLaunchSpec("claude-code", CLAUDE_EXE, machine);
    expect(spec.env).toEqual({ CLAUDE_CODE_EXECUTABLE: CLAUDE_EXE });
    expect(machine.writes).toEqual([]);
  });
});

describe("the version floor (R-557)", () => {
  const floor = (() => {
    const lock = panelAgentEntry("claude-code").lock;
    return lock.kind === "claude-tool-list" ? lock.minVersion : "";
  })();

  it("is the entry's minVersion, 2.1.330, which is also the version tested with", () => {
    expect(floor).toBe("2.1.330");
    expect(AGENT_DESCRIPTIONS["claude-code"].tested).toBe("2.1.330");
  });

  it("an older Claude Code is a version problem saying to update it", async () => {
    const status = await agentAvailability("claude-code", ports({ version: ok("2.1.329 (Claude Code)"), installed: true }));
    expect(status.availability).toMatchObject({ availability: "version-problem", version: "2.1.329" });
    expect(status.availability.detail).toContain("Update Claude Code to 2.1.330 or later");
  });

  it("an unreadable version is a version problem saying to update it", async () => {
    for (const version of [ok("Claude Code"), { code: 1, stdout: "", stderr: "" } satisfies ExecResult]) {
      const status = await agentAvailability("claude-code", ports({ version, installed: true }));
      expect(status.availability.availability).toBe("version-problem");
      expect(status.availability.detail).toContain("Update Claude Code to 2.1.330 or later");
    }
  });

  it("the floor itself and later versions are ready", async () => {
    for (const version of ["2.1.330", "2.1.331", "2.2.0", "3.0.0"]) {
      const status = await agentAvailability("claude-code", ports({ version: ok(`${version} (Claude Code)`), installed: true }));
      expect(status.availability, version).toMatchObject({ availability: "ready", version });
    }
  });

  it("below the floor the agent is not launched: the launch is refused agent-version", async () => {
    const machine = ports({ version: ok("2.1.200 (Claude Code)"), installed: true });
    const launched = await createAgentLauncher({ ports: machine }).resolveLaunch("claude-code");
    expect(launched.ok).toBe(false);
    if (launched.ok) return;
    expect(launched.error.code).toBe("agent-version");
    expect(launched.error.detail).toContain("Update Claude Code");
    expect(machine.calls.some((call) => call.startsWith(NODE))).toBe(false);
  });

  it("compares versions numerically, a pre-release below its release", () => {
    expect(compareVersions("2.1.329", "2.1.330")).toBe(-1);
    expect(compareVersions("2.1.330", "2.1.330")).toBe(0);
    expect(compareVersions("2.1.1000", "2.1.330")).toBe(1);
    expect(compareVersions("2.10.0", "2.9.9")).toBe(1);
    expect(compareVersions("2.1.330-beta.1", "2.1.330")).toBe(-1);
  });
});

/* ------------------------------------------------------------------------------------------- */

const DATA = "C:\\data\\hallpass";
const HOME = "C:\\Users\\someone";
const NODE = "C:\\node\\node.exe";
const CLAUDE_EXE = win32.join(HOME, ".local", "bin", "claude.exe");
const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });

function ports(machine: { version: ExecResult; installed: boolean }): AgentPorts & { calls: string[]; writes: string[] } {
  const adapter = AGENT_DESCRIPTIONS["claude-code"];
  const packageDir = win32.join(adapterDirectory(DATA, "claude-code"), "node_modules", ...adapter.package.split("/"));
  const files: Record<string, string> = { [CLAUDE_EXE]: "" };
  if (machine.installed) {
    files[win32.join(packageDir, "package.json")] = JSON.stringify({ name: adapter.package, version: adapter.version, bin: "./dist/index.js" });
  }
  const calls: string[] = [];
  const writes: string[] = [];
  return {
    calls,
    writes,
    dataDir: DATA,
    env: { USERPROFILE: HOME },
    nodePath: NODE,
    fs: {
      exists: async (path) => path in files,
      readText: async (path) => {
        if (!(path in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return files[path]!;
      },
      writeText: async (path, text) => {
        writes.push(path);
        files[path] = text;
      },
    },
    exec: async (file, args) => {
      calls.push([file, ...args].join(" "));
      if (file === CLAUDE_EXE) return machine.version;
      return { code: 1, stdout: "", stderr: "" };
    },
  };
}
