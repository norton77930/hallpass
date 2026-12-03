import { constants } from "node:fs";
import { appendFile, copyFile, link, mkdir, open, readdir, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { basename, dirname, join } from "node:path";
import {
  CONVERSATION_FILE_MAX_BYTES,
  CONVERSATION_FILES_TOTAL_MAX_BYTES,
  CONVERSATION_IMAGE_MAX_CHARS,
  CONVERSATION_IMAGE_MIME_TYPES,
  CONVERSATION_MAX_FILES,
  CONVERSATION_MAX_IMAGES,
  CONVERSATION_MAX_TABS,
  CONVERSATION_TAB_TEXT_MAX_CHARS,
  CONVERSATION_TEXT_FILE_MAX_BYTES,
  type ConversationAttachmentKind,
  type ConversationCommand,
  type ConversationError,
} from "@hallpass/contracts";
import { ATTACHMENT_NAME_MAX_CHARS, MAX_NAME_NUMBER, numberedName, sanitizeAttachmentName } from "../attachment-names.js";
import { isBareName, uniqueStoreName } from "../upload-store.js";
import type { Clock, ClockTimer } from "./conversation.js";

// R-339: the name rules live in `attachment-names.ts` (046 R-607); these stay importable from here.
export { ATTACHMENT_NAME_MAX_CHARS, sanitizeAttachmentName };

/**
 * 022 - one conversation's attachments on their way to the agent (R-337, R-339, R-340; SC-150,
 * SC-151; data-model "StagedAttachment").
 *
 * The panel sends each attachment as `ui.conversation.attach` pieces of at most 512 KiB, in order
 * from 0, the first saying what it is and its total size. Pictures and the tab's text stay here in
 * memory; a file's bytes go to `<folder>\hallpass-attachments\.<id>.part` (a part file - the leading
 * dot hides nothing on Windows, the name only says what it is), and only `take` - the send - gives
 * it its final name, by an exclusive create (a hard link, else a copy
 * that refuses an existing name), so no copy is ever visible half-written and no existing file is
 * ever replaced. 042 R-568 (T1177 F7): `take` also reads a file's bytes and hands the broker its text - the
 * prompt carries the text, never a path; the tab is never written to a file (it supersedes 023 R-366).
 * 046 R-611 (supersedes R-568's refusal): a file that is not text (strict UTF-8, no NUL) or is longer than
 * the tab-text bound is taken all the same, with no text - the prompt names it instead. This
 * store is the authority on the limits; the panel's own checks are only early, friendly refusals.
 *
 * 046 R-607, R-612: `take` also keeps every file and picture (a tab screenshot is a picture; the tab's
 * text is not kept) in the conversation's upload store, `<data>\uploads\<conversationId>`, under the
 * store's own unique name - the name the send hands on and the agent is told. A file is copied exclusively
 * from its placed copy (never linked: the store is a snapshot the owner's later edits do not reach),
 * a picture written exclusively from its bytes; a name another writer took first moves on to the next. A
 * store write that fails refuses the send, and what this send placed and kept is removed again.
 *
 * No name from the panel decides a path: the final name is the sanitised last segment of the name
 * it gave, the folder is the conversation's own after `realpath`, and `hallpass-attachments` must
 * resolve to itself inside it (a junction leading elsewhere is refused).
 *
 * Staged data goes - part file included - on `cancel`, a refused piece (not a repeated first piece:
 * the attachment it repeats is still good), a refused or failed send (`take`, only what it named),
 * `clear` (the conversation stopped, exited or was removed), 120 s without a piece for an unfinished
 * attachment, and 10 minutes for a finished one that was never sent. Every operation runs one after
 * another, so the counts and the part files are never raced by two panel documents.
 *
 * T618: part files a broker left behind (it was killed mid-transfer) are swept on the store's first
 * use of the folder - only `.<id>.part` names, and only once older than the 10-minute expiry, since
 * another conversation in the same folder may be staging right now.
 */

export const ATTACHMENTS_FOLDER = "hallpass-attachments";
/** R-340: an unfinished attachment with no piece for this long is dropped. */
export const ATTACHMENT_IDLE_MS = 120_000;
/** R-340: a finished attachment that was never sent is dropped after this long. */
export const ATTACHMENT_EXPIRY_MS = 10 * 60_000;
/** The raw bytes 700 000 base64 characters hold. */
const IMAGE_MAX_BYTES = (CONVERSATION_IMAGE_MAX_CHARS / 4) * 3;
/** 50 000 UTF-16 code units are at most 150 000 bytes of UTF-8. */
const TAB_MAX_BYTES = CONVERSATION_TEXT_FILE_MAX_BYTES;
/**
 * T1177 G2: how much of a staged file is read to tell text from not-text. More than the bound's bytes, so
 * a file that fills the read is longer than any text the prompt carries (046 R-611: it goes without text).
 */
const TEXT_PROBE_BYTES = TAB_MAX_BYTES + 4;
/** T618: what a part file is called, and the only names the stale sweep ever removes. */
const PART_NAME = /^\.[A-Za-z0-9_-]{1,64}\.part$/u;
/** T618: the wait before the one retry of removing a part file another process briefly held. */
const PART_RETRY_MS = 50;

type AttachCommand = Extract<ConversationCommand, { type: "ui.conversation.attach" }>;
/** One `ui.conversation.attach` payload without its conversation (the pool routes by that). */
export type AttachPiece = Omit<AttachCommand["payload"], "conversationId">;

/**
 * What a send hands the prompt and the owner's bubble, in the order the send named them. A file's
 * `text` (042 R-568) is what the prompt carries, absent for a file that is not text (046 R-611); its
 * `path` is only the owner's bubble's. A file's and a picture's `name` is its upload-store name (046 R-607).
 */
export type ReadyAttachment =
  | { kind: "image"; id: string; name: string; size: number; mimeType: string; data: string; thumbnail?: string }
  | {
      kind: "tab";
      id: string;
      name: string;
      size: number;
      url: string;
      title: string;
      text: string;
      cut: boolean;
    }
  | { kind: "file"; id: string; name: string; size: number; path: string; text?: string };

/** The file a ready attachment put in the folder, if any. */
const placedPath = (attachment: ReadyAttachment): string | undefined => (attachment.kind === "file" ? attachment.path : undefined);

export type AttachmentOutcome<T = undefined> = { ok: true; value?: T } | { ok: false; error: ConversationError };
/** What a send gets: every named attachment ready, or why not. */
export type TakeOutcome = { ok: true; value: ReadyAttachment[] } | { ok: false; error: ConversationError };

/** The file operations, injectable so a test can make a folder refuse hard links. */
export type AttachmentFs = {
  realpath: (path: string) => Promise<string>;
  mkdir: (path: string) => Promise<unknown>;
  writeExclusive: (path: string, data: Uint8Array) => Promise<void>;
  append: (path: string, data: Uint8Array) => Promise<void>;
  link: (existing: string, target: string) => Promise<void>;
  copyExclusive: (source: string, target: string) => Promise<void>;
  unlink: (path: string) => Promise<void>;
  readdir: (path: string) => Promise<string[]>;
  /** The first `maxBytes` bytes of a staged file (042 R-568: the text the prompt carries). */
  readPrefix: (path: string, maxBytes: number) => Promise<Buffer>;
  /** Last modification, in ms since the epoch (wall clock). */
  mtimeMs: (path: string) => Promise<number>;
};

const nodeFs: AttachmentFs = {
  realpath: (path) => realpath(path),
  mkdir: (path) => mkdir(path, { recursive: true }),
  writeExclusive: (path, data) => writeFile(path, data, { flag: "wx" }),
  append: (path, data) => appendFile(path, data),
  link: (existing, target) => link(existing, target),
  copyExclusive: (source, target) => copyFile(source, target, constants.COPYFILE_EXCL),
  unlink: (path) => unlink(path),
  readdir: (path) => readdir(path),
  readPrefix: async (path, maxBytes) => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      let filled = 0;
      while (filled < maxBytes) {
        const { bytesRead } = await handle.read(buffer, filled, maxBytes - filled, filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      return buffer.subarray(0, filled);
    } finally {
      await handle.close();
    }
  },
  mtimeMs: async (path) => (await stat(path)).mtimeMs,
};

export type AttachmentStoreOptions = {
  /** The conversation's folder (a project folder, or its scratch folder). */
  folder: string;
  /** 046 R-607: the conversation's upload store (`uploadStorePath`), made on the first take that keeps something. */
  uploadStore: string;
  clock: Clock;
  idleMs?: number;
  expiryMs?: number;
  fs?: Partial<AttachmentFs>;
  log?: (code: string, detail?: string) => void;
  /** Wall-clock now, compared with part files' modification times by the stale sweep. */
  wallNow?: () => number;
  /** 046 R-607: the first free name in the store for a wanted one (`uniqueStoreName`); injectable for a test. */
  storeName?: (store: string, wanted: string) => Promise<string | undefined>;
};

type Staged = {
  id: string;
  kind: ConversationAttachmentKind;
  name: string;
  declaredSize: number;
  received: number;
  nextIndex: number;
  complete: boolean;
  mimeType?: string;
  thumbnail?: string;
  tab?: { url: string; title: string; cut: boolean };
  /** Pictures and the tab: the bytes so far. */
  chunks: Buffer[];
  /** Files: the part file, until it is placed (or was never created). */
  partPath?: string | undefined;
  timer?: ClockTimer | undefined;
  /** T618: bumped by each `arm`, so a timer's queued drop yields to a piece that re-armed it. */
  armed: number;
};

const refuse = (code: ConversationError["code"], detail: string): { ok: false; error: ConversationError } => ({
  ok: false,
  error: { code, detail },
});

const errorCode = (error: unknown): string | undefined =>
  error && typeof error === "object" ? ((error as { code?: unknown }).code as string | undefined) : undefined;

/* ------------------------------------------------------------------------------------------- */
/* The store                                                                                    */
/* ------------------------------------------------------------------------------------------- */

export class AttachmentStore {
  private readonly staged = new Map<string, Staged>();
  private readonly fs: AttachmentFs;
  private readonly idleMs: number;
  private readonly expiryMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  /** T618: the stale sweep runs once per store, on its first use of the folder. */
  private swept = false;
  /** T618: part files already placed under their final name whose removal failed; retried later. */
  private readonly leftovers = new Set<string>();
  /** 046 R-607: where each attachment a take handed on was kept in the upload store, for `discard`. */
  private readonly keptPaths = new WeakMap<ReadyAttachment, string>();
  private lastPiece: number | undefined;

  constructor(private readonly options: AttachmentStoreOptions) {
    this.fs = { ...nodeFs, ...options.fs };
    this.idleMs = options.idleMs ?? ATTACHMENT_IDLE_MS;
    this.expiryMs = options.expiryMs ?? ATTACHMENT_EXPIRY_MS;
  }

  /** How many attachments are staged (finished or not). */
  get count(): number {
    return this.staged.size;
  }

  /** When the last piece came (the pool's clock), whatever became of it; undefined before any. */
  get lastPieceAt(): number | undefined {
    return this.lastPiece;
  }

  /** Resolves once every operation asked for so far - timers' drops included - has run. */
  settled(): Promise<void> {
    return this.queue.then(
      () => undefined,
      () => undefined,
    );
  }

  /** One piece, in order; a refusal drops the attachment (and its part file). */
  receive(piece: AttachPiece): Promise<AttachmentOutcome> {
    this.lastPiece = this.options.clock.now();
    return this.serial(async () => {
      // T618: a first piece again for an id it holds is refused, and what it holds stays.
      if (piece.index === 0 && this.staged.has(piece.attachmentId)) {
        return refuse("attachment-order", "This attachment has already begun.");
      }
      const outcome = await this.accept(piece);
      if (!outcome.ok) await this.drop(piece.attachmentId);
      return outcome;
    });
  }

  /** Drops one staged attachment; nothing to do for an id it does not hold. */
  cancel(attachmentId: string): Promise<void> {
    return this.serial(() => this.drop(attachmentId));
  }

  /** Drops the named staged attachments (a refused send); ids it does not hold are skipped. */
  cancelMany(attachmentIds: readonly string[]): Promise<void> {
    return this.serial(async () => {
      for (const id of attachmentIds) await this.drop(id);
    });
  }

  /** Drops everything: the conversation stopped, exited or was removed. */
  clear(): Promise<void> {
    return this.serial(async () => {
      await this.dropAll();
      await this.removeLeftovers();
    });
  }

  /**
   * The send: every named attachment finished, the files moved to their final names. A refusal
   * drops what it named (T618: not the rest), and any file this call already placed.
   */
  take(ids: readonly string[]): Promise<TakeOutcome> {
    return this.serial(async () => {
      const outcome = await this.claim(ids);
      if (!outcome.ok) for (const id of ids) await this.drop(id);
      return outcome;
    });
  }

  /**
   * Whether `take` would find every named attachment, finished, and of which kinds - asked before a
   * send starts an agent for them. Changes nothing.
   */
  check(ids: readonly string[]): Promise<AttachmentOutcome<ConversationAttachmentKind[]>> {
    return this.serial(async () => {
      const found = this.find(ids);
      return found.ok ? { ok: true, value: found.value.map((staged) => staged.kind) } : found;
    });
  }

  /** The files a send placed and then could not send are removed again (FR-332). */
  discard(placed: readonly ReadyAttachment[]): Promise<void> {
    return this.serial(() => this.removePlaced(placed));
  }

  /* ----------------------------------------------------------------------------------------- */

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async accept(piece: AttachPiece): Promise<AttachmentOutcome> {
    const known = this.staged.get(piece.attachmentId);
    if (piece.index === 0) {
      if (known !== undefined) return refuse("attachment-order", "This attachment has already begun.");
      const begun = await this.begin(piece);
      if (!begun.ok) return begun;
    } else {
      if (known === undefined) return refuse("attachment-unknown", "Hallpass holds no attachment of that name; add it again.");
      if (known.complete || piece.index !== known.nextIndex) {
        return refuse("attachment-order", "The pieces of this attachment arrived out of order.");
      }
    }
    const staged = this.staged.get(piece.attachmentId)!;
    const bytes = Buffer.from(piece.data, "base64");
    if (staged.received + bytes.length > staged.declaredSize) {
      return refuse("attachment-too-large", "This attachment is larger than it said it was.");
    }
    if (staged.partPath !== undefined) {
      try {
        if (piece.index === 0) await this.fs.writeExclusive(staged.partPath, bytes);
        else await this.fs.append(staged.partPath, bytes);
      } catch (error) {
        // A part file that could not be created exclusively is not this attachment's to remove.
        if (piece.index === 0) staged.partPath = undefined;
        return this.writeFailure(error);
      }
    } else {
      staged.chunks.push(bytes);
    }
    staged.received += bytes.length;
    staged.nextIndex = piece.index + 1;
    this.arm(staged, piece.final ? this.expiryMs : this.idleMs);
    if (!piece.final) return { ok: true };
    if (staged.received !== staged.declaredSize) {
      return refuse("attachment-incomplete", "This attachment ended before all of it arrived.");
    }
    if (staged.kind === "image" && Buffer.concat(staged.chunks).toString("base64").length > CONVERSATION_IMAGE_MAX_CHARS) {
      return refuse("attachment-too-large", "This picture is too large to send.");
    }
    if (staged.kind === "tab" && Buffer.concat(staged.chunks).toString("utf8").length > CONVERSATION_TAB_TEXT_MAX_CHARS) {
      return refuse("attachment-too-large", "The page's text is longer than 50 000 characters.");
    }
    staged.complete = true;
    return { ok: true };
  }

  /** The first piece: what it is, against the limits; a file gets its part file's place. */
  private async begin(piece: AttachPiece): Promise<AttachmentOutcome> {
    const { attachmentId: id, kind, name, size } = piece;
    if (kind === undefined || name === undefined || size === undefined) {
      return refuse("attachment-order", "The first piece of an attachment says what it is.");
    }
    if (piece.thumbnail !== undefined && kind !== "image") return refuse("attachment-type", "Only a picture has a thumbnail.");
    if (piece.tab !== undefined && kind !== "tab") return refuse("attachment-type", "Only the tab has an address.");
    const counts = { image: 0, file: 0, tab: 0 };
    let filesBytes = 0;
    for (const other of this.staged.values()) {
      counts[other.kind] += 1;
      if (other.kind === "file") filesBytes += other.declaredSize;
    }
    const staged: Staged = { id, kind, name, declaredSize: size, received: 0, nextIndex: 0, complete: false, chunks: [], armed: 0 };
    switch (kind) {
      case "image": {
        if (counts.image >= CONVERSATION_MAX_IMAGES) return refuse("attachment-too-many", `At most ${CONVERSATION_MAX_IMAGES} pictures per message.`);
        const mimeType = piece.mimeType;
        if (mimeType === undefined || !(CONVERSATION_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType)) {
          return refuse("attachment-type", "Only PNG, JPEG, GIF and WebP pictures can be attached.");
        }
        if (size > IMAGE_MAX_BYTES) return refuse("attachment-too-large", "This picture is too large to send.");
        staged.mimeType = mimeType;
        if (piece.thumbnail !== undefined) staged.thumbnail = piece.thumbnail;
        break;
      }
      case "tab": {
        if (counts.tab >= CONVERSATION_MAX_TABS) return refuse("attachment-too-many", "Only one tab can go with a message.");
        if (piece.tab === undefined) return refuse("attachment-type", "The tab's address and title are missing.");
        if (size > TAB_MAX_BYTES) return refuse("attachment-too-large", "The page's text is longer than 50 000 characters.");
        staged.tab = piece.tab;
        break;
      }
      case "file": {
        if (counts.file >= CONVERSATION_MAX_FILES) return refuse("attachment-too-many", `At most ${CONVERSATION_MAX_FILES} files per message.`);
        if (size > CONVERSATION_FILE_MAX_BYTES) return refuse("attachment-too-large", "A file can be at most 25 MB.");
        if (filesBytes + size > CONVERSATION_FILES_TOTAL_MAX_BYTES) {
          return refuse("attachment-too-large", "The files of one message can be at most 25 MB together.");
        }
        const place = await this.subfolder();
        if (!place.ok) return place;
        staged.partPath = join(place.value!, `.${id}.part`);
        break;
      }
    }
    this.staged.set(id, staged);
    return { ok: true };
  }

  /**
   * `<realpath(folder)>\hallpass-attachments`, made on demand, which must resolve to itself: a
   * junction or link under that name leading anywhere else is refused.
   */
  private async subfolder(): Promise<AttachmentOutcome<string>> {
    let folder: string;
    try {
      folder = await this.fs.realpath(this.options.folder);
    } catch {
      return refuse("attachment-folder-gone", "The conversation's folder is gone, so a file cannot be copied into it.");
    }
    const wanted = join(folder, ATTACHMENTS_FOLDER);
    try {
      await this.fs.mkdir(wanted);
      const real = await this.fs.realpath(wanted);
      if (!samePath(real, wanted)) throw new Error("the attachments folder leads outside the conversation folder");
    } catch (error) {
      this.options.log?.("conversation.attachment-folder-refused", errorCode(error) ?? "outside");
      return refuse("attachment-write-failed", `Hallpass could not use the ${ATTACHMENTS_FOLDER} folder in the conversation's folder.`);
    }
    if (!this.swept) {
      this.swept = true;
      await this.sweep(wanted);
    }
    await this.removeLeftovers();
    return { ok: true, value: wanted };
  }

  /**
   * T618: part files older than the expiry, left by a broker that ended mid-transfer. Nothing but a
   * `.<id>.part` name is touched, and none this store is staging; a failure only leaves it there.
   */
  private async sweep(folder: string): Promise<void> {
    const mine = new Set([...this.staged.values()].flatMap((staged) => (staged.partPath === undefined ? [] : [staged.partPath])));
    const now = (this.options.wallNow ?? Date.now)();
    const names = await this.fs.readdir(folder).catch(() => [] as string[]);
    for (const name of names) {
      if (!PART_NAME.test(name)) continue;
      const path = join(folder, name);
      if (mine.has(path)) continue;
      const modified = await this.fs.mtimeMs(path).catch(() => undefined);
      if (modified === undefined || now - modified <= this.expiryMs) continue;
      await this.fs.unlink(path).catch(() => undefined);
    }
  }

  /** T618: part files whose removal failed after their link; one more try each. */
  private async removeLeftovers(): Promise<void> {
    for (const path of [...this.leftovers]) {
      try {
        await this.fs.unlink(path);
        this.leftovers.delete(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") this.leftovers.delete(path);
      }
    }
  }

  private find(ids: readonly string[]): { ok: true; value: Staged[] } | { ok: false; error: ConversationError } {
    if (new Set(ids).size !== ids.length) return refuse("attachment-unknown", "The same attachment was named twice.");
    const chosen: Staged[] = [];
    for (const id of ids) {
      const staged = this.staged.get(id);
      if (staged === undefined) return refuse("attachment-unknown", "An attachment of this message is no longer held; add it again.");
      if (!staged.complete) return refuse("attachment-incomplete", "An attachment of this message has not fully arrived.");
      chosen.push(staged);
    }
    return { ok: true, value: chosen };
  }

  private async claim(ids: readonly string[]): Promise<TakeOutcome> {
    const found = this.find(ids);
    if (!found.ok) return found;
    const chosen = found.value;
    const ready: ReadyAttachment[] = [];
    let place: string | undefined;
    /** The checked attachments folder, made once per take; a refusal removes what this take placed. */
    const folder = async (): Promise<AttachmentOutcome<string>> => {
      if (place !== undefined) return { ok: true, value: place };
      const checked = await this.subfolder();
      if (checked.ok) place = checked.value!;
      return checked;
    };
    for (const staged of chosen) {
      if (staged.kind === "image") {
        // 046 R-612: a picture (a tab screenshot too) is kept from its bytes under the store's name.
        const bytes = Buffer.concat(staged.chunks);
        const kept = await this.keep(sanitizeAttachmentName(staged.name), { bytes });
        if (!kept.ok) {
          await this.removePlaced(ready);
          return kept;
        }
        const picture: ReadyAttachment = {
          kind: "image",
          id: staged.id,
          name: basename(kept.value!),
          size: staged.declaredSize,
          mimeType: staged.mimeType!,
          data: bytes.toString("base64"),
          ...(staged.thumbnail === undefined ? {} : { thumbnail: staged.thumbnail }),
        };
        this.keptPaths.set(picture, kept.value!);
        ready.push(picture);
        continue;
      }
      if (staged.kind === "tab") {
        const text = Buffer.concat(staged.chunks).toString("utf8");
        ready.push({ kind: "tab", id: staged.id, name: staged.name, size: staged.declaredSize, ...staged.tab!, text });
        continue;
      }
      // 042 R-568: a text file's text goes in the prompt; 046 R-611: a file that is not text goes without it.
      const read = await this.readText(staged);
      if (!read.ok) {
        await this.removePlaced(ready);
        return read;
      }
      const checked = await folder();
      const placed = checked.ok ? await this.place(staged, checked.value!) : checked;
      if (!placed.ok) {
        await this.removePlaced(ready);
        return placed;
      }
      // 046 R-607: every file, text or not, is kept in the store, named from its placed copy.
      const kept = await this.keep(basename(placed.value!), { source: placed.value! });
      if (!kept.ok) {
        await this.fs.unlink(placed.value!).catch(() => undefined);
        await this.removePlaced(ready);
        return kept;
      }
      const file: ReadyAttachment = {
        kind: "file",
        id: staged.id,
        name: basename(kept.value!),
        size: staged.declaredSize,
        path: placed.value!,
        ...(read.value === undefined ? {} : { text: read.value }),
      };
      this.keptPaths.set(file, kept.value!);
      ready.push(file);
    }
    for (const staged of chosen) {
      staged.timer?.cancel();
      this.staged.delete(staged.id);
    }
    return { ok: true, value: ready };
  }

  /**
   * 042 R-568 (T1177 F7, G2): a staged file's text - strict UTF-8, no NUL byte, at most the tab-text bound
   * (`CONVERSATION_TAB_TEXT_MAX_CHARS` characters). 046 R-611: anything else is no refusal any more but a
   * file without text (`value` undefined), which the prompt names instead of quoting. Only the first bytes
   * past the bound are read. A file that cannot be read back is a write failure.
   */
  private async readText(staged: Staged): Promise<AttachmentOutcome<string>> {
    let bytes: Buffer;
    try {
      bytes = await this.fs.readPrefix(staged.partPath!, TEXT_PROBE_BYTES);
    } catch (error) {
      return this.writeFailure(error);
    }
    // More than was read is longer than the bound, so it is not carried as text whatever it holds.
    if (bytes.length >= TEXT_PROBE_BYTES || bytes.includes(0)) return { ok: true };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { ok: true };
    }
    return text.length > CONVERSATION_TAB_TEXT_MAX_CHARS ? { ok: true } : { ok: true, value: text };
  }

  /**
   * 046 R-607: one attachment into the conversation's upload store under the first free name there - an
   * exclusive copy of `source` or `bytes` written exclusively. Never a hard link (046 review N3): the store
   * is a snapshot of what was attached, so an owner's in-place edit of the copy in their folder, or a
   * handle open on it, neither changes nor pins it. A name another writer took first (EEXIST) moves on
   * to the next. Answers the kept path.
   */
  private async keep(wanted: string, from: { source: string } | { bytes: Buffer }): Promise<AttachmentOutcome<string>> {
    const store = this.options.uploadStore;
    try {
      await this.fs.mkdir(store);
    } catch (error) {
      return this.keepFailure(error);
    }
    for (let attempt = 0; attempt < MAX_NAME_NUMBER; attempt++) {
      let name: string | undefined;
      try {
        name = await (this.options.storeName ?? uniqueStoreName)(store, wanted);
      } catch (error) {
        return this.keepFailure(error);
      }
      if (name === undefined) break;
      // 046 review N4: a name is written only if the MCP server can read it back by that name (R-609).
      if (!isBareName(name)) return this.keepFailure("not-bare-name");
      const target = join(store, name);
      try {
        if ("bytes" in from) await this.fs.writeExclusive(target, from.bytes);
        else await this.fs.copyExclusive(from.source, target);
        return { ok: true, value: target };
      } catch (error) {
        if (errorCode(error) === "EEXIST") continue;
        // The exclusive create did not find the name taken, so whatever is there now is this call's.
        await this.fs.unlink(target).catch(() => undefined);
        return this.keepFailure(error);
      }
    }
    return refuse("attachment-write-failed", `Too many attachments named ${wanted} in this conversation already; rename it and attach it again.`);
  }

  /** `cause` is the failed operation's error, or a code of the store's own (`not-bare-name`). */
  private keepFailure(cause: unknown): { ok: false; error: ConversationError } {
    this.options.log?.("conversation.upload-store-write-failed", (typeof cause === "string" ? cause : errorCode(cause)) ?? "unknown");
    return refuse("attachment-write-failed", "Hallpass could not keep the attachment for this conversation.");
  }

  /** The part file under its final name: exclusive, ` (n)` past a taken one, then the part removed. */
  private async place(staged: Staged, folder: string): Promise<AttachmentOutcome<string>> {
    const part = staged.partPath!;
    const base = sanitizeAttachmentName(staged.name);
    let linkWorks = true;
    for (let n = 1; n <= MAX_NAME_NUMBER; n++) {
      const name = n === 1 ? base : numberedName(base, n);
      const target = join(folder, name);
      if (!samePath(dirname(target), folder) || basename(target) !== name) {
        return refuse("attachment-write-failed", "Hallpass refused a file name that leads outside the attachments folder.");
      }
      if (linkWorks) {
        try {
          await this.fs.link(part, target);
        } catch (error) {
          if (errorCode(error) === "EEXIST") continue;
          linkWorks = false;
        }
      }
      if (!linkWorks) {
        try {
          await this.fs.copyExclusive(part, target);
        } catch (error) {
          if (errorCode(error) === "EEXIST") continue;
          // The exclusive copy did not find the name taken, so whatever is there now is this call's.
          await this.fs.unlink(target).catch(() => undefined);
          return this.writeFailure(error);
        }
      }
      await this.removePart(part);
      staged.partPath = undefined;
      return { ok: true, value: target };
    }
    return refuse("attachment-write-failed", `Too many files named ${base} already; rename the file and attach it again.`);
  }

  /**
   * T618: the part once its bytes have their final name. Another process (a scanner, the indexer)
   * may hold it a moment: one retry after a short wait, then it is remembered and tried again on
   * `clear` and on the next use of the folder rather than forgotten.
   */
  private async removePart(part: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.fs.unlink(part);
        return;
      } catch (error) {
        if (errorCode(error) === "ENOENT") return;
        if (attempt === 0) await delay(PART_RETRY_MS);
      }
    }
    this.options.log?.("conversation.attachment-part-kept", "remove-failed");
    this.leftovers.add(part);
  }

  /** What these attachments placed in the folder and (046 R-607) kept in the upload store goes again. */
  private async removePlaced(ready: readonly ReadyAttachment[]): Promise<void> {
    for (const attachment of ready) {
      const path = placedPath(attachment);
      if (path !== undefined) await this.fs.unlink(path).catch(() => undefined);
      const kept = this.keptPaths.get(attachment);
      if (kept !== undefined) await this.fs.unlink(kept).catch(() => undefined);
    }
  }

  /** A write that failed because the folder went away says so; anything else is a write failure. */
  private async writeFailure(error: unknown): Promise<{ ok: false; error: ConversationError }> {
    const gone = await this.fs.realpath(this.options.folder).then(
      () => false,
      () => true,
    );
    if (gone) return refuse("attachment-folder-gone", "The conversation's folder is gone, so a file cannot be copied into it.");
    this.options.log?.("conversation.attachment-write-failed", errorCode(error) ?? "unknown");
    return refuse("attachment-write-failed", "Hallpass could not write the file into the conversation's folder.");
  }

  private arm(staged: Staged, ms: number): void {
    staged.timer?.cancel();
    const armed = ++staged.armed;
    staged.timer = this.options.clock.setTimer(() => {
      staged.timer = undefined;
      void this.serial(async () => {
        // T618: a piece queued before this drop re-armed the attachment; its own timer decides now.
        if (this.staged.get(staged.id) === staged && staged.armed === armed) await this.drop(staged.id);
      });
    }, ms);
  }

  private async drop(id: string): Promise<void> {
    const staged = this.staged.get(id);
    if (staged === undefined) return;
    this.staged.delete(id);
    staged.timer?.cancel();
    if (staged.partPath !== undefined) await this.fs.unlink(staged.partPath).catch(() => undefined);
  }

  private async dropAll(): Promise<void> {
    for (const id of [...this.staged.keys()]) await this.drop(id);
  }
}

/** Windows paths compare without case. */
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
