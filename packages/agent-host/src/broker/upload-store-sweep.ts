import { lstat, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isBareName, uploadStorePath, uploadsRoot } from "../upload-store.js";
import type { FileConversationIndex } from "./index-store.js";

/**
 * 046 R-608 - how long a conversation's upload store (`<data>\uploads\<conversationId>`, R-607) lives:
 * as long as the conversation's index entry. `ConversationPool.remove` removes it with the entry
 * (`removeUploadStore`), and at broker start `sweepUploadStores` removes every store whose id is no
 * longer in the index - one whose removal failed, or whose entry the index's own pruning dropped.
 * Another broker's conversations (018) are in the same shared index, so their stores stay.
 *
 * Only `uploads\<id>` entries are touched. A removal never follows a link: `rm` with `recursive`
 * looks at each entry without following it, so a junction or link - inside a store, or a store that
 * is one - is removed as the link and what it leads to is left as it was (tested).
 */

/** Removes one path and everything under it, links as links; a path that is not there is fine. */
export type RemoveTree = (path: string) => Promise<void>;

const removeTree: RemoveTree = (path) => rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

const errorCode = (error: unknown): string =>
  (error && typeof error === "object" ? ((error as { code?: unknown }).code as string | undefined) : undefined) ?? "unknown";

/** R-608: the conversation's store, gone; throws when it could not be removed (the caller logs it). */
export async function removeUploadStore(dataDir: string, conversationId: string, remove: RemoveTree = removeTree): Promise<void> {
  await remove(uploadStorePath(dataDir, conversationId));
}

export type SweepOptions = {
  /** The index's own file (`conversationIndexPath`): the sweep runs only while it is there. */
  indexPath: string;
  log?: (code: string, detail?: string) => void;
  remove?: RemoveTree;
};

/** Why a sweep removed nothing at all: the index it would judge by cannot be trusted. */
export type SweepSkipped = "index-absent" | "index-unreadable";

export type SweepResult = { removed: number; failed: number; skipped?: SweepSkipped };

/** The index's file is there as a regular file; anything else (absent, unreadable, a folder) is not. */
const isPresentFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

/**
 * R-608: at broker start, every folder (or link) under `<data>\uploads` whose name is not a
 * conversation id in the index is removed. Each is looked up once more right before it goes, so a
 * conversation another broker listed meanwhile keeps its store. A plain file there is left alone. A
 * failure is logged (`broker.upload-store.sweep-failed`, its code) and the sweep goes on; answers how
 * many went and how many could not.
 *
 * 046 review N2 (fail closed): an index that lists nothing because it could not be read would make
 * every store look orphaned, so the sweep removes only while the index is one it can trust - its
 * file exists (an absent one reads as empty, a set-aside `.bad-*` beside it or not), and `notice()`
 * reports no set-aside. Both are checked before the listing, after it and before each removal; the
 * first that fails stops the sweep with `skipped` (the caller logs it), whatever it removed by then.
 */
export async function sweepUploadStores(
  dataDir: string,
  index: Pick<FileConversationIndex, "list" | "get" | "notice">,
  options: SweepOptions,
): Promise<SweepResult> {
  const remove = options.remove ?? removeTree;
  const untrusted = async (): Promise<SweepSkipped | undefined> => {
    if (index.notice() !== undefined) return "index-unreadable";
    return (await isPresentFile(options.indexPath)) ? undefined : "index-absent";
  };
  const uploads = uploadsRoot(dataDir);
  let names: string[];
  try {
    names = await readdir(uploads);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { removed: 0, failed: 0 };
    throw error;
  }
  let removed = 0;
  let failed = 0;
  const skipped = async (): Promise<SweepResult | undefined> => {
    const why = await untrusted();
    return why === undefined ? undefined : { removed, failed, skipped: why };
  };
  const before = await skipped();
  if (before !== undefined) return before;
  const listed = new Set((await index.list()).map((entry) => entry.conversationId));
  const after = await skipped();
  if (after !== undefined) return after;
  for (const name of names) {
    if (listed.has(name) || !isBareName(name)) continue;
    const path = join(uploads, name);
    try {
      const kind = await lstat(path);
      if (!kind.isDirectory() && !kind.isSymbolicLink()) continue;
      if ((await index.get(name)) !== undefined) continue;
      const stop = await skipped();
      if (stop !== undefined) return stop;
      await remove(path);
      removed += 1;
    } catch (error) {
      failed += 1;
      options.log?.("broker.upload-store.sweep-failed", errorCode(error));
    }
  }
  return { removed, failed };
}
