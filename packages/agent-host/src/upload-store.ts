import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { MAX_NAME_NUMBER, numberedName } from "./attachment-names.js";
import { joinUnder } from "./data-path.js";

/**
 * 046 R-607, R-609 - the per-conversation upload store: where a side-panel conversation's attachments
 * are kept for `file_upload`, and the only places that decide what a name in it may be.
 *
 * Layout: `<hostDataDirectory>/uploads/<conversationId>/`, one flat folder of regular files named
 * exactly as the agent was told (`uploadStorePath`, built with `joinUnder` so an id cannot climb
 * out). The broker writes it (exclusive creates) and the conversation's own MCP server reads it, so
 * both import this module; nothing else in Hallpass writes under `uploads/`.
 *
 * Reading is by *bare name* only (`isBareName`): a name never carries a path, so the agent can name
 * nothing outside the store. `resolveInStore` then checks the disk: the real path of `store/name`
 * must be a regular file whose parent is exactly the store's real path, so a link or junction
 * placed inside the store that leads elsewhere is refused. A refusal is a typed failure value, not a
 * throw, and carries no path (FR-673: no path reaches an agent's answer).
 */

/** The file operations, injectable so a test can count what is touched. */
export type UploadStoreFs = {
  realpath: (path: string) => Promise<string>;
  /** Follows links; what a path ultimately is. */
  stat: (path: string) => Promise<{ isFile: () => boolean }>;
  /** Does not follow a link; what is in the folder itself. */
  lstat: (path: string) => Promise<{ isFile: () => boolean }>;
  readdir: (path: string) => Promise<string[]>;
};

const nodeFs: UploadStoreFs = {
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path),
};

/** The longest a bare name may be (the NTFS component bound). */
const BARE_NAME_MAX_CHARS = 255;

/** Why `resolveInStore` said no. Never carries a path. */
export type ResolveFailure = {
  ok: false;
  reason: "not-bare" | "no-store" | "not-found" | "not-a-file" | "outside";
};

export type ResolveOutcome = { ok: true; path: string } | ResolveFailure;

/**
 * A name that is one path segment and nothing more: not empty, not `.` or `..`, no `/`, `\`, `:` or
 * NUL, equal to its own `basename` (either flavour), at most 255 characters.
 */
export function isBareName(name: string): boolean {
  if (name === "" || name === "." || name === "..") return false;
  if (name.length > BARE_NAME_MAX_CHARS) return false;
  if (/[/\\:\u0000]/u.test(name)) return false;
  return name === win32.basename(name) && name === posix.basename(name);
}

/** `<dataDir>/uploads`: the folder every conversation's store is in (the start sweep lists it, R-608). */
export function uploadsRoot(dataDir: string): string {
  return joinUnder(dataDir, "uploads");
}

/**
 * `<dataDir>/uploads/<conversationId>`. An id that is not a single safe segment (`isBareName`) is a
 * bug in the caller - ids are minted by the broker - so it throws a `RangeError` rather than
 * building a path outside the store.
 */
export function uploadStorePath(dataDir: string, conversationId: string): string {
  if (!isBareName(conversationId)) throw new RangeError("a conversation id must be one safe path segment");
  return joinUnder(uploadsRoot(dataDir), conversationId);
}

const isMissing = (error: unknown): boolean => {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
};

/**
 * The first name free in the store: `name`, then ` (2)`, ` (3)` ... before the extension (the number
 * bound `place` uses), or `undefined` when all of them are taken. A name is taken by any entry,
 * a folder or a dangling link included; a store that does not exist yet holds nothing. This is a
 * guess: the caller still creates the file exclusively and asks again on a clash.
 */
export async function uniqueStoreName(store: string, name: string, fs: UploadStoreFs = nodeFs): Promise<string | undefined> {
  for (let n = 1; n <= MAX_NAME_NUMBER; n++) {
    const candidate = n === 1 ? name : numberedName(name, n);
    try {
      await fs.lstat(join(store, candidate));
    } catch (error) {
      if (isMissing(error)) return candidate;
      throw error;
    }
  }
  return undefined;
}

/** Windows paths compare without case. */
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * R-609: the real path of `name` in `store`, when it is a regular file directly inside the store's
 * real path. Anything else - a name that is not bare, no store, no such file, a folder, a link or
 * junction leading outside - is a typed failure.
 */
export async function resolveInStore(store: string, name: string, fs: UploadStoreFs = nodeFs): Promise<ResolveOutcome> {
  if (!isBareName(name)) return { ok: false, reason: "not-bare" };
  let realStore: string;
  try {
    realStore = await fs.realpath(store);
  } catch {
    return { ok: false, reason: "no-store" };
  }
  let real: string;
  try {
    real = await fs.realpath(join(store, name));
  } catch {
    return { ok: false, reason: "not-found" };
  }
  let isFile: boolean;
  try {
    isFile = (await fs.stat(real)).isFile();
  } catch {
    return { ok: false, reason: "not-found" };
  }
  if (!samePath(dirname(real), realStore)) return { ok: false, reason: "outside" };
  if (!isFile) return { ok: false, reason: "not-a-file" };
  return { ok: true, path: real };
}

/**
 * The regular files of the store (a link, folder or anything else is left out), sorted, at most
 * `max` of them; a store that does not exist holds none.
 */
export async function listStoreNames(store: string, max: number, fs: UploadStoreFs = nodeFs): Promise<string[]> {
  let names: string[];
  try {
    names = await fs.readdir(store);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const files: string[] = [];
  for (const name of names.sort()) {
    if (files.length >= max) break;
    try {
      if ((await fs.lstat(join(store, name))).isFile()) files.push(name);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return files;
}
