import { describe, expect, it } from "vitest";
import { CONVERSATION_AGENTS } from "../../packages/contracts/src/conversation.js";
import {
  PANEL_AGENT_ENTRIES,
  panelAgentEntry,
  panelAgents,
  validateEntries,
  type PanelAgentEntry,
} from "../../packages/contracts/src/panel-agents.js";

/**
 * 042 T1129 - the shipped agent entries (R-553, R-554, contracts/panel-agent-entry.md): every entry
 * carries the fields data-model.md "Panel agent entry" lists, a missing or wrong field is named with
 * its entry, and the id list is the entries' ids. Reads the source module, so it runs without a build.
 */

const LOCALES = ["en-US", "zh-TW"] as const;

describe("042 panel agent entries", () => {
  it("every entry passes the validator", () => {
    expect(validateEntries(PANEL_AGENT_ENTRIES)).toEqual([]);
  });

  it("every entry has its id, names, notes, mark, obtain, lock, continueWith and signIn", () => {
    const marks = new Set<string>();
    for (const entry of PANEL_AGENT_ENTRIES) {
      expect(entry.id, "id").toMatch(/^[a-z][a-z0-9-]*$/u);
      for (const locale of LOCALES) {
        expect(entry.names[locale].length, `${entry.id} names.${locale}`).toBeGreaterThan(0);
        expect(entry.signIn.nextStep[locale].length, `${entry.id} signIn.nextStep.${locale}`).toBeGreaterThan(0);
      }
      expect(entry.notes["zh-TW"].length, `${entry.id} notes`).toBe(entry.notes["en-US"].length);
      expect([...entry.mark].length, `${entry.id} mark`).toBe(1);
      expect(marks.has(entry.mark), `${entry.id} mark is unique`).toBe(false);
      marks.add(entry.mark);
      if (entry.obtain.kind !== "installed") {
        expect(entry.obtain.package.length, `${entry.id} obtain.package`).toBeGreaterThan(0);
        expect(entry.obtain.version, `${entry.id} obtain.version is exact`).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/u);
        expect(entry.obtain.downloadSize.length, `${entry.id} obtain.downloadSize`).toBeGreaterThan(0);
        expect(entry.obtain.installTimeoutMs, `${entry.id} obtain.installTimeoutMs`).toBeGreaterThan(0);
      }
      expect(["claude-tool-list", "hermes-managed", "browser-only-by-build", "none"]).toContain(entry.lock.kind);
      expect(["load", "resume"]).toContain(entry.continueWith);
      expect(["usher-status", "none"]).toContain(entry.signIn.check);
    }
  });

  it("offers Usher alone, and keeps the others retired to the MCP route (R-554, 044 R-590)", () => {
    expect(panelAgents().map((entry) => entry.id)).toEqual(["usher"]);
    expect(panelAgentEntry("claude-code").retired).toEqual({ since: "0.29.0", route: "mcp" });
    expect(panelAgentEntry("hermes").retired).toEqual({ since: "0.29.0", route: "mcp" });
    expect(panelAgentEntry("codex").retired).toEqual({ since: "0.28.0", route: "mcp" });
    expect(panelAgentEntry("deepseek").retired).toEqual({ since: "0.28.0", route: "mcp" });
    expect(panelAgentEntry("claude-code").lock).toEqual({ kind: "claude-tool-list", minVersion: "2.1.330" });
    expect(panelAgentEntry("hermes").lock).toEqual({ kind: "hermes-managed" });
    for (const entry of panelAgents()) {
      expect(entry.takesBrowserTools, `${entry.id} takesBrowserTools`).toBe(true);
    }
  });

  it("Usher is a fetched, pinned, browser-only-by-build first-open candidate that signs in by usher-status (T1180)", () => {
    const usher = panelAgentEntry("usher");
    expect(usher.obtain).toMatchObject({ kind: "fetched", package: "@norton77930/usher", version: "0.3.0", downloadSize: "19 MB" });
    expect(usher.lock).toEqual({ kind: "browser-only-by-build" });
    expect(usher.continueWith).toBe("load");
    expect(usher.signIn.check).toBe("usher-status");
    // Measured on the installed 0.3.0: initialize answers promptCapabilities image and embeddedContext true.
    expect(usher.start).toEqual({ expectedAccepts: { image: true, context: true } });
    expect(usher.firstOpen).toBe(true);
    expect(usher.retired).toBeUndefined();
    expect((PANEL_AGENT_ENTRIES as readonly PanelAgentEntry[]).filter((entry) => entry.firstOpen === true).map((entry) => entry.id)).toEqual(["claude-code", "usher"]);
  });

  it("Usher's sign-in step runs the pinned 0.3.0 through npx in both locales (one bundle, no install script to refuse)", () => {
    for (const locale of LOCALES) {
      expect(panelAgentEntry("usher").signIn.nextStep[locale], locale).toContain("npx @norton77930/usher@0.3.0 login anthropic");
    }
  });

  it("CONVERSATION_AGENTS is the entries' ids in order", () => {
    expect([...CONVERSATION_AGENTS]).toEqual(PANEL_AGENT_ENTRIES.map((entry) => entry.id));
  });

  it("a broken entry fails naming the entry and the field", () => {
    const [first, second] = PANEL_AGENT_ENTRIES;
    const { signIn: _signIn, ...withoutSignIn } = first;
    expect(validateEntries([withoutSignIn])).toEqual([
      expect.objectContaining({ entry: first.id, field: "signIn" }),
    ]);

    const unevenNotes = { ...first, notes: { "en-US": ["one"], "zh-TW": [] } };
    expect(validateEntries([unevenNotes])).toEqual([expect.objectContaining({ entry: first.id, field: "notes" })]);

    const noPackage = { ...first, obtain: { kind: "adapter", version: "1.0.0", downloadSize: "1 MB", installTimeoutMs: 1 } };
    expect(validateEntries([noPackage])).toEqual([
      expect.objectContaining({ entry: first.id, field: "obtain.package" }),
    ]);

    const noMinVersion = { ...first, lock: { kind: "claude-tool-list" } };
    expect(validateEntries([noMinVersion])).toEqual([
      expect.objectContaining({ entry: first.id, field: "lock.minVersion" }),
    ]);

    const sameMark = { ...second, mark: first.mark };
    expect(validateEntries([first, sameMark])).toEqual([expect.objectContaining({ entry: second.id, field: "mark" })]);

    const offeredWithoutTools = { ...second, takesBrowserTools: false };
    expect(validateEntries([offeredWithoutTools])).toEqual([
      expect.objectContaining({ entry: second.id, field: "takesBrowserTools" }),
    ]);
  });
});
