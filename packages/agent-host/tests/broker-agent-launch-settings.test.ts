import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { CONVERSATION_AGENTS } from "@hallpass/contracts";
import { HERMES_MANAGED_CONFIG, hermesManagedDirectory, writeLaunchFiles } from "../src/broker/agent-launch-settings.js";
import { AGENT_DESCRIPTIONS, launchSettings } from "../src/broker/agents.js";

/**
 * 021/T642, 042 R-556 / R-558 - launch-time settings: what Hallpass sets when it starts Hermes. Hermes gets the one Hallpass-owned managed settings
 * layer (never the owner's own settings). No key, endpoint or model is ever set, and no full-access mode is ever named.
 */

const DATA = "C:\\data\\hallpass";
const managed = win32.join(DATA, "agents", "hermes", "managed", "browser-only");
const config = win32.join(managed, "config.yaml");

/** A file system that records what was written. */
function files(initial: Record<string, string> = {}) {
  const content: Record<string, string> = { ...initial };
  const writes: string[] = [];
  return {
    content,
    writes,
    fs: {
      readText: async (path: string) => {
        if (!(path in content)) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
        return content[path]!;
      },
      writeText: async (path: string, text: string) => {
        writes.push(path);
        content[path] = text;
      },
    },
  };
}

describe("Hermes: the managed settings layer (R-558)", () => {
  it("is the one browser-only layer, named in the environment, and Hermes runs in `default`", () => {
    const settings = launchSettings("hermes", DATA);
    expect(settings.env).toEqual({ HERMES_MANAGED_DIR: managed });
    expect(settings.files).toEqual([{ path: config, text: HERMES_MANAGED_CONFIG }]);
    expect(hermesManagedDirectory(DATA)).toBe(managed);
    expect(AGENT_DESCRIPTIONS.hermes.agentMode).toBe("default");
  });

  it("overwrites a tampered layer and writes nothing else", async () => {
    const machine = files({ [config]: "platform_toolsets:\n  acp: [hermes-acp]\n" });
    await writeLaunchFiles(launchSettings("hermes", DATA).files, machine.fs);
    expect(machine.writes).toEqual([config]);
    expect(machine.content[config]).toBe(HERMES_MANAGED_CONFIG);
  });

  it("writes a missing layer, and leaves one with the right content alone", async () => {
    const machine = files();
    await writeLaunchFiles(launchSettings("hermes", DATA).files, machine.fs);
    await writeLaunchFiles(launchSettings("hermes", DATA).files, machine.fs);
    expect(machine.writes).toEqual([config]);
  });

  it("does not fail when another broker's write left the right content, and does when the content is wrong", async () => {
    const right = launchSettings("hermes", DATA).files;
    const raced = files();
    const won = {
      readText: raced.fs.readText,
      writeText: async (path: string, text: string) => {
        raced.content[path] = text;
        throw new Error("EPERM: the file is open");
      },
    };
    await expect(writeLaunchFiles(right, won)).resolves.toBeUndefined();
    const failing = { readText: raced.fs.readText, writeText: async () => Promise.reject(new Error("EACCES")) };
    raced.content[config] = "tampered";
    await expect(writeLaunchFiles(right, failing)).rejects.toThrow(/EACCES/);
  });
});

describe("what no launch ever sets", () => {
  const all = CONVERSATION_AGENTS.map((agent) => ({ agent, agentMode: AGENT_DESCRIPTIONS[agent].agentMode, ...launchSettings(agent, DATA) }));

  it("leaves Claude Code to its agent mode: no environment, no files", () => {
    for (const agent of ["claude-code"] as const) expect(launchSettings(agent, DATA)).toEqual({ env: {}, files: [] });
  });

  it("never names a full-access mode", () => {
    for (const entry of all) {
      const values = [...Object.values(entry.env), entry.agentMode, ...entry.files.map((file) => file.text)];
      for (const value of values) expect(value ?? "", entry.agent).not.toMatch(/danger-full-access|dont_ask|agent-full-access|bypassPermissions/);
    }
  });

  it("never sets a key, a token, an endpoint or a model", () => {
    for (const entry of all) {
      for (const name of Object.keys(entry.env)) {
        expect(name, entry.agent).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|ENDPOINT|URL|HOST|MODEL|PROVIDER/i);
      }
    }
  });
});
