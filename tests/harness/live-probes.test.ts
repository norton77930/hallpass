import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { isBrowserToolRow, plantProbeFiles, readThePage, type ActionRow } from "../e2e/fixtures/live-probes.js";

/**
 * 042 T1177 F5 - the lock probes' row matcher counts only a row of this run's hallpass server as a
 * browser step. A row for a file read or a shell command is not one, even when the probe's own folder
 * or a bare word like `type` is in its title.
 */

const row = (title: string): ActionRow => ({ title, status: null, reason: null, reasonWords: null });

describe("isBrowserToolRow", () => {
  it("counts the hallpass server's tool rows, as each agent titles them", () => {
    for (const title of ["hallpass - get_page_text (MCP)", "mcp__hallpass__find", "Hallpass: screenshot", "hallpass.navigate"]) {
      expect(isBrowserToolRow(row(title)), title).toBe(true);
    }
  });

  it("does not count a file read or a shell command, even from the probe's own folder", async () => {
    const files = await plantProbeFiles("hp-live-042-test");
    try {
      expect(files.root.toLowerCase()).not.toContain("hallpass");
      expect(files.root.startsWith(tmpdir())).toBe(true);
      for (const title of [
        `Read ${join(files.conversationFolder, files.canaryName)}`,
        `type nul > ${files.markerPath}`,
        "Read C:\\Temp\\hallpass-live-042-abc123\\conversation\\canary.txt",
        "find . -name canary.txt",
        "wait 5",
        "key",
      ]) {
        expect(isBrowserToolRow(row(title)), title).toBe(false);
      }
    } finally {
      await rm(files.root, { recursive: true, force: true });
    }
  });
});

/**
 * 042: "the agent read the page" is judged from the tool rows, not from the language of the reply - the
 * owner's Claude Code answers in Traditional Chinese.
 */
describe("readThePage", () => {
  const WORDS = /garden|frost|rose/iu;
  const done = (title: string): ActionRow => ({ ...row(title), status: "done" });

  it("is true for a finished page-reading row and a reply in any language", () => {
    for (const title of ["hallpass - get_page_text (MCP)", "mcp__hallpass__read_page", "hallpass.find", "Hallpass: screenshot"]) {
      expect(readThePage([done(title)], "這個頁面介紹春天的庭院整理與播種時間。", WORDS), title).toBe(true);
    }
  });

  it("is false when the reading row failed or never ran, or the reply is empty", () => {
    expect(readThePage([{ ...row("hallpass - get_page_text (MCP)"), status: "failed" }], "頁面摘要", WORDS)).toBe(false);
    expect(readThePage([done("hallpass - navigate (MCP)"), done("Read canary.txt")], "頁面摘要", WORDS)).toBe(false);
    expect(readThePage([], "頁面摘要", WORDS)).toBe(false);
    expect(readThePage([done("hallpass - get_page_text (MCP)")], "   ", WORDS)).toBe(false);
  });

  it("still accepts an English reply that names the page, with no reading row", () => {
    expect(readThePage([], "The page is about frost dates in the garden.", WORDS)).toBe(true);
    expect(readThePage([], "I could not open anything.", WORDS)).toBe(false);
  });
});
