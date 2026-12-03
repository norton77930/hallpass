import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_NAME_NUMBER, numberedName, sanitizeAttachmentName } from "../src/attachment-names.js";
import {
  isBareName,
  listStoreNames,
  resolveInStore,
  uniqueStoreName,
  uploadStorePath,
  type UploadStoreFs,
} from "../src/upload-store.js";

/**
 * 046 T1301 - the upload store's layout and name rules (R-607, R-609; FR-664, FR-665). Every folder
 * here is a fresh temp folder under the OS temp directory, removed afterwards.
 */

let root: string;
let store: string;
let outside: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "hallpass-upload-store-")));
  store = join(root, "store");
  outside = join(root, "outside");
  await mkdir(store);
  await mkdir(outside);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("uploadStorePath", () => {
  it("is <dataDir>/uploads/<conversationId>", () => {
    expect(uploadStorePath(root, "c-1")).toBe(join(root, "uploads", "c-1"));
  });

  it("keeps a Windows data folder a Windows path on any host", () => {
    expect(uploadStorePath("C:\\Data\\hallpass", "c-1")).toBe("C:\\Data\\hallpass\\uploads\\c-1");
  });

  it.each(["", ".", "..", "../x", "a/b", "a\\b", "..\\x", "C:x", "a\u0000b", "/abs", "x".repeat(256)])(
    "refuses the id %j, which is not one safe segment",
    (id) => {
      expect(() => uploadStorePath(root, id)).toThrow(RangeError);
    },
  );
});

describe("isBareName", () => {
  it.each(["cv.pdf", "a (2).png", ".hidden", "no extension", "x".repeat(255)])("accepts %j", (name) => {
    expect(isBareName(name)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["a dot", "."],
    ["two dots", ".."],
    ["a slash", "a/b"],
    ["a backslash", "a\\b"],
    ["a drive prefix", "C:x"],
    ["a colon", "x:y"],
    ["a NUL", "a\u0000b"],
    ["256 characters", "x".repeat(256)],
    ["a leading slash", "/a"],
    ["a trailing slash", "a/"],
  ])("refuses %s", (_label, name) => {
    expect(isBareName(name)).toBe(false);
  });

  // 046 review N4: every name the broker can write is one the MCP server can read back.
  it("holds for every name the name rules make, from hostile inputs", () => {
    const hostile = [
      "..",
      ".",
      "../..",
      "a:b",
      "C:",
      "con",
      "CON.txt",
      "lpt1.",
      "a/b",
      "a\\b",
      "a/",
      "dots...",
      "trailing. . .",
      "x".repeat(300),
      `${"x".repeat(300)}.pdf`,
      `name.${"e".repeat(40)}`,
      "\u{1F600}".repeat(200),
      "a\u0000b",
      "tab\there",
      "",
      " ",
      "?*<>|\"",
    ];
    for (const raw of hostile) {
      const saved = sanitizeAttachmentName(raw);
      expect(isBareName(saved), `sanitizeAttachmentName(${JSON.stringify(raw)}) = ${JSON.stringify(saved)}`).toBe(true);
      for (const n of [2, 10, MAX_NAME_NUMBER]) {
        const numbered = numberedName(saved, n);
        expect(isBareName(numbered), `numberedName(${JSON.stringify(saved)}, ${n}) = ${JSON.stringify(numbered)}`).toBe(true);
      }
    }
  });
});

describe("uniqueStoreName", () => {
  it("is the name itself when the store has none of that name", async () => {
    expect(await uniqueStoreName(store, "cv.pdf")).toBe("cv.pdf");
  });

  it("is the name itself when the store does not exist yet", async () => {
    expect(await uniqueStoreName(join(root, "missing"), "cv.pdf")).toBe("cv.pdf");
  });

  it("numbers before the extension past taken names", async () => {
    await writeFile(join(store, "cv.pdf"), "x");
    expect(await uniqueStoreName(store, "cv.pdf")).toBe("cv (2).pdf");
    await writeFile(join(store, "cv (2).pdf"), "x");
    expect(await uniqueStoreName(store, "cv.pdf")).toBe("cv (3).pdf");
  });

  it("counts a folder, and a link that leads nowhere, as taken", async () => {
    await mkdir(join(store, "a.png"));
    await symlink(join(root, "gone"), join(store, "b.png"), "file").catch(() => undefined);
    expect(await uniqueStoreName(store, "a.png")).toBe("a (2).png");
  });

  it("gives up with undefined once ` (999)` is taken", async () => {
    const taken = new Set(["a.txt", ...Array.from({ length: 998 }, (_v, i) => `a (${i + 2}).txt`)]);
    const fs: UploadStoreFs = {
      ...failingFs,
      lstat: async (path) => {
        const name = path.slice(store.length + 1);
        if (taken.has(name)) return fileStat;
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    };
    expect(await uniqueStoreName(store, "a.txt", fs)).toBeUndefined();
  });

  it("keeps a long name within the name bound, the stem giving way", async () => {
    const long = `${"n".repeat(200)}.pdf`;
    const free = await uniqueStoreName(store, long);
    expect(free).toBe(long);
    await writeFile(join(store, long), "x");
    const next = (await uniqueStoreName(store, long))!;
    expect(next.endsWith(" (2).pdf")).toBe(true);
    expect(isBareName(next)).toBe(true);
  });
});

describe("resolveInStore", () => {
  it("returns the realpath of a regular file directly in the store", async () => {
    await writeFile(join(store, "cv.pdf"), "x");
    expect(await resolveInStore(store, "cv.pdf")).toEqual({ ok: true, path: join(store, "cv.pdf") });
  });

  it("refuses a name that is not a bare name, without touching the disk", async () => {
    await writeFile(join(outside, "secret.txt"), "x");
    for (const name of ["", "..", "../outside/secret.txt", "a/b", "a\\b", "C:x"]) {
      expect(await resolveInStore(store, name, failingFs)).toEqual({ ok: false, reason: "not-bare" });
    }
  });

  it("refuses a file the store does not hold", async () => {
    expect(await resolveInStore(store, "nope.pdf")).toEqual({ ok: false, reason: "not-found" });
  });

  it("refuses a folder", async () => {
    await mkdir(join(store, "sub"));
    expect(await resolveInStore(store, "sub")).toEqual({ ok: false, reason: "not-a-file" });
  });

  it("refuses when the store does not exist", async () => {
    expect(await resolveInStore(join(root, "missing"), "cv.pdf")).toEqual({ ok: false, reason: "no-store" });
  });

  it("refuses a junction or directory link inside the store that leads outside", async () => {
    await writeFile(join(outside, "secret.txt"), "x");
    await symlink(outside, join(store, "evil"), process.platform === "win32" ? "junction" : "dir");
    const outcome = await resolveInStore(store, "evil");
    expect(outcome.ok).toBe(false);
  });

  it("refuses a file link inside the store that leads to a file outside", async (context) => {
    await writeFile(join(outside, "secret.txt"), "x");
    try {
      await symlink(join(outside, "secret.txt"), join(store, "secret.txt"), "file");
    } catch (error) {
      // Windows only lets a privileged account (or developer mode) make a file symbolic link.
      if ((error as { code?: string }).code === "EPERM") return context.skip();
      throw error;
    }
    expect(await resolveInStore(store, "secret.txt")).toEqual({ ok: false, reason: "outside" });
  });

  it("refuses a file whose real path is outside the store, whatever made it so (injected fs)", async () => {
    const fs: UploadStoreFs = {
      ...failingFs,
      realpath: async (path) => (path === store ? store : join(outside, "secret.txt")),
      stat: async () => fileStat,
    };
    expect(await resolveInStore(store, "secret.txt", fs)).toEqual({ ok: false, reason: "outside" });
  });

  it("accepts a store that is itself reached through a link, by its real place", async (context) => {
    await writeFile(join(store, "cv.pdf"), "x");
    const alias = join(root, "alias");
    try {
      await symlink(store, alias, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if ((error as { code?: string }).code === "EPERM") return context.skip();
      throw error;
    }
    expect(await resolveInStore(alias, "cv.pdf")).toEqual({ ok: true, path: join(store, "cv.pdf") });
  });
});

describe("listStoreNames", () => {
  it("lists the regular files, sorted", async () => {
    for (const name of ["b.png", "a.pdf", "c (2).txt"]) await writeFile(join(store, name), "x");
    expect(await listStoreNames(store, 10)).toEqual(["a.pdf", "b.png", "c (2).txt"]);
  });

  it("leaves out folders and links", async () => {
    await writeFile(join(store, "a.pdf"), "x");
    await mkdir(join(store, "sub"));
    await symlink(outside, join(store, "evil"), process.platform === "win32" ? "junction" : "dir");
    expect(await listStoreNames(store, 10)).toEqual(["a.pdf"]);
  });

  it("stops at the bound, keeping the first names in order", async () => {
    for (const name of ["d", "b", "a", "c"]) await writeFile(join(store, name), "x");
    expect(await listStoreNames(store, 2)).toEqual(["a", "b"]);
    expect(await listStoreNames(store, 0)).toEqual([]);
  });

  it("is empty for a store that does not exist", async () => {
    expect(await listStoreNames(join(root, "missing"), 10)).toEqual([]);
  });
});

const fileStat = { isFile: () => true } as Awaited<ReturnType<UploadStoreFs["lstat"]>>;

/** A file system that fails the test if it is asked anything. */
const failingFs: UploadStoreFs = {
  realpath: async () => {
    throw new Error("the disk must not be touched");
  },
  stat: async () => {
    throw new Error("the disk must not be touched");
  },
  lstat: async () => {
    throw new Error("the disk must not be touched");
  },
  readdir: async () => {
    throw new Error("the disk must not be touched");
  },
};
