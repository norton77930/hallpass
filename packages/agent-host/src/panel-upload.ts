import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { AGENT_UPLOAD_MAX_BASE64_CHARS, HINT_MAX_CHARS } from "@hallpass/contracts";
import { base64Chars, mimeTypeOf, sizeWords, uploadMaxBytes } from "./file-kinds.js";
import type { UploadFile } from "./upload-policy.js";
import { isBareName, listStoreNames, resolveInStore, type UploadStoreFs } from "./upload-store.js";

/**
 * 046 R-609 (contracts/panel-file-upload.md): what a side-panel session's `file_upload` may put into
 * a page - the owner's own attachments of that conversation, by name, and nothing else.
 *
 * The outside session's rule (`resolveUploadFiles`) asks which of the owner's directories a path is
 * in, and can ask the owner to widen them. A panel session's agent reads pages the owner did not
 * write, so a page that talks it into naming a file must find nothing to name: the only files are
 * the ones the owner attached in this conversation, kept in its own upload store, and the only
 * thing an entry can be is one of their names. No upload directory, no question, no list written:
 * this module's code comes from `upload-store.ts` (the store's name rules), `file-kinds.ts` (type,
 * encoded size, size words) and the contracts' bounds; from `upload-policy.ts` it takes only the
 * `UploadFile` type, erased at build. Nothing it runs can read the upload configuration, ask the owner
 * or write the directory list.
 *
 * The checks run in the contract's order, each over every entry before the next starts: every entry
 * a bare name (nothing on disk is touched for a call that names a path), every name a regular file
 * directly in the store, the sizes within the per-call bound, and only then anything opened. A
 * refusal carries the agent-facing sentence, which never holds a path and fits the contract's hint
 * bound; a `not-bare` one does not repeat the entry either.
 */

/** The file operations, injectable so a test can see what was touched and whether anything was opened. */
export type PanelUploadFs = Omit<UploadStoreFs, "stat"> & {
  /** Follows links, as the store's own `stat` does, and says the size the bound is checked on. */
  stat:(path: string) => Promise<{ isFile: () => boolean; size: number }>;
  open: (path: string) => Promise<{
    stat: () => Promise<{ isFile: () => boolean; size: number }>;
    readFile: () => Promise<Buffer>;
    close: () => Promise<void>;
  }>;
};

const nodeFs: PanelUploadFs = {
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path),
  open: (path) => open(path, "r"),
};

/** How many of the store's names a refusal lists (the contract's bound). */
export const PANEL_UPLOAD_LIST_MAX = 20;

export type PanelUploadRefusal = "not-bare" | "not-found" | "too-large";

/**
 * `text` is the agent-facing sentence, within the contract's hint bound: for `not-bare` and
 * `not-found` the contract's sentence and the store's list; for `too-large` (046 review N1) the
 * named files' total and the per-call bound, in the words the prompt gives a file's size.
 */
export type PanelUploadOutcome = { ok: true; files: UploadFile[] } | { ok: false; reason: PanelUploadRefusal; text: string };

const NOT_BARE_SENTENCE =
  "In a Hallpass side panel conversation, file_upload takes only the names of files the owner attached in this conversation, not paths.";
const NOTHING_ATTACHED = "Nothing has been attached in this conversation yet.";
const LIST_OPENING = "Attached in this conversation: ";
/** An echoed name longer than this many characters is shortened to its first 77 and `...`. */
const ECHOED_NAME_MAX_CHARS = 80;

/** A name echoed back, shortened past 80 characters (by code point, so no character is split). */
function echoed(name: string): string {
  const characters = Array.from(name);
  return characters.length <= ECHOED_NAME_MAX_CHARS ? name : `${characters.slice(0, ECHOED_NAME_MAX_CHARS - 3).join("")}...`;
}

const notFoundSentence = (name: string): string =>
  `"${echoed(name)}" is not a file the owner attached in this conversation, so it cannot be uploaded.`;

/** 046 review N1: too large, said in the sizes the agent was told (the prompt's KB / MB). */
const tooLargeSentence = (totalBytes: number, maxChars: number): string =>
  `The named files are ${sizeWords(totalBytes)} together, over the ${sizeWords(uploadMaxBytes(maxChars))} file_upload can put into a page in one call; upload fewer or smaller files.`;

/**
 * The list line a refusal ends with, within `room` characters: as many of the store's names, sorted,
 * as fit (at most 20), and ` and N more.` for the rest; when not even one fits, only how many there
 * are. A long name is not shortened here - the agent must give it exactly - so it is left out and
 * counted.
 */
function listLineWithin(names: readonly string[], room: number): string {
  if (names.length === 0) return NOTHING_ATTACHED;
  for (let shown = Math.min(names.length, PANEL_UPLOAD_LIST_MAX); shown >= 1; shown--) {
    const rest = names.length - shown;
    const line = `${LIST_OPENING}${names.slice(0, shown).join(", ")}${rest > 0 ? ` and ${rest} more.` : ""}`;
    if (line.length <= room) return line;
  }
  return names.length === 1 ? "1 file is attached in this conversation." : `${names.length} files are attached in this conversation.`;
}

/**
 * A refusal's text: the contract's sentence, then the list line - the names the agent has already
 * been told, so it can pick the right one - the whole within the contract's hint bound
 * (`HINT_MAX_CHARS`, measured as the schema measures it). A store that cannot be listed lists
 * nothing rather than failing the refusal.
 */
async function refusalText(sentence: string, store: string | undefined, fs: PanelUploadFs): Promise<string> {
  const names = store === undefined ? [] : await listStoreNames(store, Number.POSITIVE_INFINITY, fs).catch(() => []);
  return `${sentence} ${listLineWithin(names, HINT_MAX_CHARS - sentence.length - 1)}`;
}

/**
 * The panel session's `file_upload` check. `store` is the conversation's upload store, or
 * `undefined` when none can be named for it - then every name is one that is not there.
 */
export async function preparePanelUpload(input: {
  paths: readonly string[];
  store: string | undefined;
  fs?: PanelUploadFs;
  maxChars?: number;
}): Promise<PanelUploadOutcome> {
  const { paths, store, fs = nodeFs, maxChars = AGENT_UPLOAD_MAX_BASE64_CHARS } = input;

  // 1. Names only, all of them, before anything named is touched.
  if (!paths.every(isBareName)) {
    return { ok: false, reason: "not-bare", text: await refusalText(NOT_BARE_SENTENCE, store, fs) };
  }

  // 2. Every name a regular file directly inside this conversation's store, and its size.
  const notFound = async (name: string): Promise<PanelUploadOutcome> => ({
    ok: false,
    reason: "not-found",
    text: await refusalText(notFoundSentence(name), store, fs),
  });
  const found: Array<{ name: string; path: string; size: number }> = [];
  for (const name of paths) {
    if (store === undefined) return notFound(name);
    const resolved = await resolveInStore(store, name, fs);
    if (!resolved.ok) return notFound(name);
    const info = await fs.stat(resolved.path).catch(() => undefined);
    if (info === undefined || !info.isFile()) return notFound(name);
    found.push({ name, path: resolved.path, size: info.size });
  }

  // 3. The per-call bound, from the sizes, before anything is read.
  const tooLarge = (totalBytes: number): PanelUploadOutcome => ({ ok: false, reason: "too-large", text: tooLargeSentence(totalBytes, maxChars) });
  if (found.reduce((sum, file) => sum + base64Chars(file.size), 0) > maxChars) {
    return tooLarge(found.reduce((sum, file) => sum + file.size, 0));
  }

  // 4. Read through the handle that was opened, held to the same two facts again: a file that is no
  // longer a regular file, or has grown past the bound, since it was checked is refused.
  const files: UploadFile[] = [];
  let carried = 0;
  let carriedBytes = 0;
  for (const [index, file] of found.entries()) {
    let handle: Awaited<ReturnType<PanelUploadFs["open"]>> | undefined;
    try {
      handle = await fs.open(file.path);
      const now = await handle.stat();
      if (!now.isFile()) return notFound(file.name);
      carried += base64Chars(now.size);
      carriedBytes += now.size;
      if (carried > maxChars) return tooLarge(found.slice(index + 1).reduce((sum, rest) => sum + rest.size, carriedBytes));
      const bytes = await handle.readFile();
      files.push({ name: file.name, type: mimeTypeOf(file.name), bytesBase64: bytes.toString("base64") });
    } catch {
      return notFound(file.name);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
  return { ok: true, files };
}
