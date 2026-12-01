import {
  CONVERSATION_MAX_FOLDERS,
  type ConversationEntry,
  type ConversationFolderEntry,
} from "@hallpass/contracts";
import { isProcessAlive } from "../bridge-link.js";
import { isRetired } from "./agents.js";
// A value import only this way: `folders.ts` imports nothing of this module but a type.
import { normalizeFolderPath } from "./folders.js";

/**
 * The broker's conversation index and the owner's folder list (019 R-319, data-model), as seams.
 *
 * The broker uses the file-backed versions since S7 (T560 `index-store.ts`, T562 `folders.ts`):
 * `conversations.json` / `folders.json` under the host data folder, re-read before every write,
 * temp + rename, 50 entries / 30 days pruning - behind these interfaces, which are async for that
 * reason. The in-memory factories below stay for tests.
 */

export interface ConversationIndex {
  list(): Promise<ConversationEntry[]>;
  get(conversationId: string): Promise<ConversationEntry | undefined>;
  /** Insert or replace by `conversationId`. */
  put(entry: ConversationEntry): Promise<void>;
  remove(conversationId: string): Promise<void>;
  /** 044 R-591: drops every entry `drop` names in one change, written only when one went; answers how many went. */
  removeWhere(drop: (entry: ConversationEntry) => boolean): Promise<number>;
}

/**
 * 044 R-591 (FR-641/642): at every broker start, before the first overview, the entries of retired
 * agents leave the index - Hallpass's own records (title, folder, agent, times), not the agent's own
 * session files, which are left alone. No marker: a start that finds none writes nothing.
 *
 * Review I3: an entry whose lease names a live pid other than this broker's (R-319) stays - another
 * browser's earlier broker may be running that conversation now, and that lease is one of the marks
 * `anotherBrokerMayRun` (install.ts) waits on. A later start, after the holder is gone, prunes it.
 * The listing never shows it meanwhile (`ConversationPool.views`).
 */
export function pruneRetiredConversations(
  index: ConversationIndex,
  options: { selfPid?: number; isAlive?: (pid: number) => boolean } = {},
): Promise<number> {
  const selfPid = options.selfPid ?? process.pid;
  const isAlive = options.isAlive ?? isProcessAlive;
  const heldElsewhere = (entry: ConversationEntry) =>
    entry.lease !== undefined && entry.lease.pid !== selfPid && isAlive(entry.lease.pid);
  return index.removeWhere((entry) => isRetired(entry.agent) && !heldElsewhere(entry));
}

export function memoryConversationIndex(initial: ConversationEntry[] = []): ConversationIndex {
  const entries = new Map(initial.map((entry) => [entry.conversationId, structuredClone(entry)]));
  return {
    list: async () => [...entries.values()].map((entry) => structuredClone(entry)),
    get: async (conversationId) => {
      const entry = entries.get(conversationId);
      return entry === undefined ? undefined : structuredClone(entry);
    },
    put: async (entry) => {
      entries.set(entry.conversationId, structuredClone(entry));
    },
    remove: async (conversationId) => {
      entries.delete(conversationId);
    },
    removeWhere: async (drop) => {
      const gone = [...entries.values()].filter((entry) => drop(entry));
      for (const entry of gone) entries.delete(entry.conversationId);
      return gone.length;
    },
  };
}

export interface FolderList {
  list(): Promise<ConversationFolderEntry[]>;
  /** Whether `path` is one of the owner's folders (case-insensitive, as Windows paths are). */
  has(path: string): Promise<boolean>;
  add(path: string, addedAt: string): Promise<void>;
  /** `false` when the path was not in the list. */
  remove(path: string): Promise<boolean>;
}

/** T579: as `folders.ts` - a trailing separator makes no second folder, a drive root stays `X:\`. */
const sameFolder = (a: string, b: string) => normalizeFolderPath(a).toLowerCase() === normalizeFolderPath(b).toLowerCase();

export function memoryFolderList(initial: ConversationFolderEntry[] = []): FolderList {
  let folders = initial.map((folder) => ({ ...folder }));
  return {
    list: async () => folders.map((folder) => ({ ...folder })),
    has: async (path) => folders.some((folder) => sameFolder(folder.path, path)),
    add: async (path, addedAt) => {
      if (folders.some((folder) => sameFolder(folder.path, path))) return;
      folders = [...folders, { path: normalizeFolderPath(path), addedAt }].slice(-CONVERSATION_MAX_FOLDERS);
    },
    remove: async (path) => {
      const before = folders.length;
      folders = folders.filter((folder) => !sameFolder(folder.path, path));
      return folders.length !== before;
    },
  };
}
