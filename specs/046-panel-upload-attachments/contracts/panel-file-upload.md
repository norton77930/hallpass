# Contract: `file_upload` for a side-panel session (R-609)

Applies when the MCP server runs with a panel identity (`HALLPASS_PANEL_TOKEN`, `_BROWSER`,
`_CONVERSATION`). Outside sessions keep spec 005/006/014 behaviour unchanged.

## Input

Unchanged: `{ tabId, ref, paths: string[1..10] }`. Each entry of `paths` is the name of an attachment of
this conversation, exactly as the agent was told.

## Order of checks (all before the call crosses the link)

1. Every entry is a bare name (data-model.md). Otherwise: refuse the whole call, reason `not-bare`.
2. Every entry resolves inside this conversation's upload store. Otherwise: refuse, reason `not-found`.
3. The total encoded size fits the per-call bound. Otherwise: refuse, reason `upload-too-large`.
4. Read each file; the worker receives `{ name, type, bytesBase64 }` per file, as today.

Never on this path: reading the upload configuration, the directory question card, writing the directory
list.

## Answers

| Reason | Outcome | Text (agent-facing) |
|---|---|---|
| `not-bare` | `denied` | `In a Hallpass side panel conversation, file_upload takes only the names of files the owner attached in this conversation, not paths.` + the list line below |
| `not-found` | `denied` | `"<name>" is not a file the owner attached in this conversation, so it cannot be uploaded.` + the list line below |
| `upload-too-large` | `denied` | `The named files are <total> together, over the <limit> file_upload can put into a page in one call; upload fewer or smaller files.` |

List line: `Attached in this conversation: <name>, <name>, ...` in name order, at most 20 names and as many as
fit the hint bound (`HINT_MAX_CHARS`, 400) after the sentence, ending ` and N more.` when some are left out;
`N files are attached in this conversation.` (`1 file is attached ...` for one) when none fits; `Nothing has been attached in this conversation yet.` when the
store is empty. An echoed name over 80 characters is shortened to 77 characters and `...`. Every hint is at
most 400 characters.

No answer contains a path on the owner's computer, and a `not-bare` answer does not repeat the entry.

Diagnostic (stderr, test-visible): `agent.upload.panel-refused` with `reason` only.

## Batch

A `browser_batch` upload step is checked by the same function before the batch crosses the link; a refused
step refuses the batch, as a refused step does today (015 FR-210).

## Descriptor text (FR-670)

`file_upload`'s description gains, after its current text:

> In a Hallpass side panel conversation, `paths` are the names of files the owner attached in that
> conversation, exactly as given in "Attached file: ..." or "Attached picture: ...". The upload
> directories are not used there.
