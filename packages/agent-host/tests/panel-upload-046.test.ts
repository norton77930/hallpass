import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_UPLOAD_MAX_BASE64_CHARS, HINT_MAX_CHARS } from "@hallpass/contracts";
import { preparePanelUpload, type PanelUploadFs } from "../src/panel-upload.js";
import { uploadStorePath } from "../src/upload-store.js";

/**
 * 046 T1311 (R-609, contracts/panel-file-upload.md): the check a side-panel session's `file_upload`
 * goes through instead of the upload directories. Real temp folders; the file operations are the
 * node ones, wrapped so a test can see which paths were touched and whether anything was opened.
 */

const NOT_BARE =
  "In a Hallpass side panel conversation, file_upload takes only the names of files the owner attached in this conversation, not paths.";
const NOTHING = "Nothing has been attached in this conversation yet.";
const notFound = (name: string): string =>
  `"${name}" is not a file the owner attached in this conversation, so it cannot be uploaded.`;

type Touched = { realpath: string[]; stat: string[]; open: string[] };

function countingFs(): { fs: PanelUploadFs; touched: Touched } {
  const touched: Touched = { realpath: [], stat: [], open: [] };
  const fs: PanelUploadFs = {
    realpath: (path) => {
      touched.realpath.push(path);
      return realpath(path);
    },
    stat: (path) => {
      touched.stat.push(path);
      return stat(path);
    },
    lstat: (path) => lstat(path),
    readdir: (path) => readdir(path),
    open: (path) => {
      touched.open.push(path);
      return open(path, "r");
    },
  };
  return { fs, touched };
}

describe("046 T1311 preparePanelUpload", () => {
  let dataDir = "";
  let store = "";

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "hallpass-046-"));
    store = uploadStorePath(dataDir, "conv-aaaaaaaaaaaaaaaa");
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  async function attach(name: string, content: string | Buffer = "x", into = store): Promise<void> {
    await mkdir(into, { recursive: true });
    await writeFile(join(into, name), content);
  }

  it.each([["C:\\x\\a.pdf"], ["../a.pdf"], ["sub/a.pdf"], ["a:b"], [".."], [""]])(
    "refuses %j as not-bare before anything named is resolved or opened, without repeating it",
    async (entry) => {
      await attach("a.pdf");
      const { fs, touched } = countingFs();

      // The attachment beside it does not save the call: one path refuses the whole of it.
      const outcome = await preparePanelUpload({ paths: ["a.pdf", entry], store, fs });

      expect(outcome).toEqual({ ok: false, reason: "not-bare", text: `${NOT_BARE} Attached in this conversation: a.pdf` });
      expect(touched).toEqual({ realpath: [], stat: [], open: [] });
      if (entry.length > 2) expect(JSON.stringify(outcome)).not.toContain(entry);
    },
  );

  it("refuses a name not in the store as not-found, naming it and listing the store's files by name", async () => {
    await attach("b.txt");
    await attach("a.png");
    await mkdir(join(store, "folder"));

    const outcome = await preparePanelUpload({ paths: ["a.png", "missing.pdf"], store });

    expect(outcome).toEqual({
      ok: false,
      reason: "not-found",
      text: `${notFound("missing.pdf")} Attached in this conversation: a.png, b.txt`,
    });
    expect(JSON.stringify(outcome)).not.toContain(dataDir);
  });

  it("lists at most 20 names, sorted, and counts the rest", async () => {
    const names = Array.from({ length: 25 }, (_, index) => `f${String(index).padStart(2, "0")}.txt`);
    for (const name of [...names].reverse()) await attach(name);

    const outcome = await preparePanelUpload({ paths: ["nope.txt"], store });

    expect(outcome).toEqual({
      ok: false,
      reason: "not-found",
      text: `${notFound("nope.txt")} Attached in this conversation: ${names.slice(0, 20).join(", ")} and 5 more.`,
    });
  });

  describe("every refusal's text fits the contract's hint bound (HINT_MAX_CHARS)", () => {
    /** 25 names of 120 characters (the attachment name bound), sorted as the store lists them. */
    const longNames = Array.from({ length: 25 }, (_, index) => `${String(index).padStart(2, "0")}${"n".repeat(114)}.txt`);
    const unknown = "u".repeat(255);

    beforeEach(async () => {
      for (const name of longNames) await attach(name);
    });

    it("not-found: a long echoed name is shortened, the list shows what fits and counts the rest", async () => {
      const outcome = await preparePanelUpload({ paths: [unknown], store });

      const sentence = notFound(`${"u".repeat(77)}...`);
      expect(outcome).toEqual({
        ok: false,
        reason: "not-found",
        text: `${sentence} Attached in this conversation: ${longNames[0]} and 24 more.`,
      });
      expect(outcome.ok === false && "text" in outcome && outcome.text.length).toBeLessThanOrEqual(HINT_MAX_CHARS);
    });

    it("not-bare: the list shows what fits and counts the rest", async () => {
      const outcome = await preparePanelUpload({ paths: [`C:\\${"p".repeat(250)}`], store });

      expect(outcome).toEqual({
        ok: false,
        reason: "not-bare",
        text: `${NOT_BARE} Attached in this conversation: ${longNames[0]} and 24 more.`,
      });
      expect(outcome.ok === false && "text" in outcome && outcome.text.length).toBeLessThanOrEqual(HINT_MAX_CHARS);
    });

    it("an echoed name of exactly 80 characters is kept whole", async () => {
      const name = "e".repeat(80);
      const outcome = await preparePanelUpload({ paths: [name], store });
      expect(outcome.ok === false && "text" in outcome && outcome.text).toMatch(new RegExp(`^"${name}" is not a file`, "u"));
    });

    it("counts the files when not even one name fits", async () => {
      // ASCII, not wide characters: a name must also fit Linux's 255-byte file name limit (CI runs there).
      const wide = "w".repeat(236);
      await rm(store, { recursive: true, force: true });
      await attach(`${wide}.t`);
      await attach(`${wide}.u`);
      // 238 UTF-16 code units each: the sentence, the list's opening and one name are over 400.
      const outcome = await preparePanelUpload({ paths: [`${"u".repeat(80)}`], store });

      expect(outcome).toEqual({
        ok: false,
        reason: "not-found",
        text: `${notFound("u".repeat(80))} 2 files are attached in this conversation.`,
      });
    });
  });

  it("says nothing has been attached when the store is missing, empty or unknown", async () => {
    expect(await preparePanelUpload({ paths: ["a.pdf"], store })).toEqual({
      ok: false,
      reason: "not-found",
      text: `${notFound("a.pdf")} ${NOTHING}`,
    });
    await mkdir(store, { recursive: true });
    expect(await preparePanelUpload({ paths: ["a.pdf"], store })).toEqual({
      ok: false,
      reason: "not-found",
      text: `${notFound("a.pdf")} ${NOTHING}`,
    });
    expect(await preparePanelUpload({ paths: ["a.pdf"], store: undefined })).toEqual({
      ok: false,
      reason: "not-found",
      text: `${notFound("a.pdf")} ${NOTHING}`,
    });
    expect(await preparePanelUpload({ paths: ["C:\\a.pdf"], store: undefined })).toEqual({
      ok: false,
      reason: "not-bare",
      text: `${NOT_BARE} ${NOTHING}`,
    });
  });

  it("does not find a file that is only in another conversation's store, or beside the store", async () => {
    await attach("mine.txt");
    await attach("theirs.pdf", "secret", uploadStorePath(dataDir, "conv-bbbbbbbbbbbbbbbb"));
    await writeFile(join(dataDir, "uploads", "loose.pdf"), "loose");
    const { fs, touched } = countingFs();

    for (const name of ["theirs.pdf", "loose.pdf"]) {
      expect(await preparePanelUpload({ paths: [name], store, fs })).toEqual({
        ok: false,
        reason: "not-found",
        text: `${notFound(name)} Attached in this conversation: mine.txt`,
      });
    }
    expect(touched.open).toEqual([]);
  });

  it("does not find a folder of that name in the store", async () => {
    await mkdir(join(store, "a.pdf"), { recursive: true });
    expect(await preparePanelUpload({ paths: ["a.pdf"], store })).toMatchObject({ ok: false, reason: "not-found" });
  });

  const tooLarge = (total: string) =>
    `The named files are ${total} together, over the 513 KB file_upload can put into a page in one call; upload fewer or smaller files.`;

  it("answers too-large from the sizes, before anything is read, and only once every name is found", async () => {
    await attach("big.bin", Buffer.alloc(1024 * 1024));
    const { fs, touched } = countingFs();

    expect(await preparePanelUpload({ paths: ["big.bin"], store, fs })).toEqual({ ok: false, reason: "too-large", text: tooLarge("1 MB") });
    expect(touched.open).toEqual([]);
    // The contract's order: a name that is not there is answered before the size of the others.
    expect(await preparePanelUpload({ paths: ["big.bin", "missing.txt"], store, fs })).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("answers too-large when the files together exceed the per-call bound", async () => {
    const part = 300 * 1024;
    expect(part * 2).toBeGreaterThan((AGENT_UPLOAD_MAX_BASE64_CHARS / 4) * 3);
    await attach("one.bin", Buffer.alloc(part));
    await attach("two.bin", Buffer.alloc(part));

    expect(await preparePanelUpload({ paths: ["one.bin"], store })).toMatchObject({ ok: true });
    const outcome = await preparePanelUpload({ paths: ["one.bin", "two.bin"], store });
    expect(outcome).toEqual({ ok: false, reason: "too-large", text: tooLarge("600 KB") });
    expect(outcome.ok === false && outcome.text.length).toBeLessThanOrEqual(HINT_MAX_CHARS);
  });

  it("reads found names into { name, type, bytesBase64 } with the exact bytes, in the order asked", async () => {
    const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    await attach("Screenshot 1.png", picture);
    await attach("report.pdf", "%PDF-1.7");
    await attach("notes", "plain");

    const outcome = await preparePanelUpload({ paths: ["report.pdf", "Screenshot 1.png", "notes"], store });

    expect(outcome).toEqual({
      ok: true,
      files: [
        { name: "report.pdf", type: "application/pdf", bytesBase64: Buffer.from("%PDF-1.7").toString("base64") },
        { name: "Screenshot 1.png", type: "image/png", bytesBase64: picture.toString("base64") },
        { name: "notes", type: "application/octet-stream", bytesBase64: Buffer.from("plain").toString("base64") },
      ],
    });
  });
});
