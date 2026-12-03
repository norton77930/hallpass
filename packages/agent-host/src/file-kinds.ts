import { extname } from "node:path";
import { AGENT_UPLOAD_MAX_BASE64_CHARS } from "@hallpass/contracts";

/**
 * Plain facts about a file that the outside upload rule (`upload-policy.ts`), the side-panel upload
 * rule (`panel-upload.ts`, 046 R-609) and the broker's prompt (`broker/conversation.ts`, 046 R-611)
 * all state the same way: the type a name is sent as, how many base64 characters some bytes become,
 * how many bytes one `file_upload` call can carry, and how a size is said. Pure; no file system, no
 * policy - so none of those three has to import another to share them.
 */

/**
 * How many base64 characters a file of this many bytes becomes (003/C4).
 *
 * The bound the *worker* enforces is on the encoded text, because that is what a frame carries and
 * what the contract's schema measures. Measuring the bytes instead is off by the padding of every
 * file: three files that fit as bytes can fail as base64, and the host would have read all three
 * before the extension refused the frame it built - having already done the reading the bound
 * exists to prevent. A side-panel session's attachments are held to the same bound, measured the
 * same way (046 R-609).
 */
export function base64Chars(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/**
 * The most bytes one `file_upload` call can carry, all files together: the per-call bound on the
 * encoded text (`maxChars`) in raw bytes. Every byte count up to it encodes within it (046 review N1:
 * said to the agent in bytes, the way a size is said everywhere else).
 */
export function uploadMaxBytes(maxChars: number = AGENT_UPLOAD_MAX_BASE64_CHARS): number {
  return Math.floor((maxChars * 3) / 4);
}

/** A small, closed table. An extension nobody listed is bytes, which every browser accepts. */
const MIME_TYPES: Record<string, string> = {
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".html": "text/html",
  ".zip": "application/zip",
};

/** The type a file is sent as, from its name alone: one table for every upload and prompt (046 R-609, R-611). */
export function mimeTypeOf(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** 046 R-611: whole KB under 1 MB (at least 1 KB), else MB with at most one decimal; 1 MB is 1024 KB. */
export function sizeWords(bytes: number): string {
  const kb = Math.max(1, Math.round(bytes / 1024));
  if (kb < 1024) return `${kb} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}
