# Data model: 046 side-panel agents upload only the owner's own attachments

## Upload store (new, R-607, R-608)

| Field | Value |
|---|---|
| Location | `<hostDataDirectory>/uploads/<conversationId>/` (`uploadStorePath`, built with `joinUnder`) |
| Content | flat; one regular file per uploadable attachment, named as the agent was told |
| Names | the attachment's name (`sanitizeAttachmentName`), then ` (2)`, ` (3)` ... until free in the store |
| Writer | the broker, in `AttachmentStore.claim`, when a message is taken; exclusive create only, always a copy (a snapshot of what was attached, never a link to the owner's folder) |
| Reader | the panel MCP server of that conversation, in `prepareUpload` (R-609) |
| Created | on the first uploadable attachment of the conversation |
| Removed | with the conversation (`remove`), or by the start sweep when its id is not in the index |

Rules:
- A name is a *bare name*: not empty, not `.` / `..`, no `/`, `\`, `:` or NUL, equal to its own `basename`,
  at most 255 characters.
- A name resolves only when the realpath of `join(store, name)` is a regular file directly inside the
  realpath of the store.
- Nothing else in Hallpass writes under `uploads/`.

## Ready attachment (broker-internal, changed)

`{ kind: "file", id, name, size, path, text? }`: `text` is absent for a file that is not text (R-611);
`name` is the store's name. `{ kind: "image", ... }` gains nothing on the wire; its `name` becomes the store's
name. No contract schema changes.

## Prompt blocks (changed, R-611, R-612)

| Attachment | Block(s) |
|---|---|
| text file | `Attached file: <name>`, blank line, its text (unchanged) |
| file that is not text | `Attached file: <name> (<type>, <size>) - not readable here; it can be put into a page's file input with file_upload by this name.` |
| file that is not text, over the per-call upload limit | `Attached file: <name> (<type>, <size>) - not readable here, and over the <limit> file_upload can put into a page in one call, so it cannot be uploaded either.` |
| picture / tab screenshot | text `Attached picture: <name>`, then the image block |
| tab text | unchanged |

## Unchanged

- `uploadRoots` in `%LOCALAPPDATA%\hallpass\config.json`: read and written only for outside sessions.
- The agent-facing `file_upload` shape (`tabId`, `ref`, `paths` 1-10) and the worker-facing args (bytes only).
- Per-call limits (`AGENT_UPLOAD_MAX_FILES`, `AGENT_UPLOAD_MAX_BASE64_CHARS`) and composer limits.
- The owner-folder copy of a sent file under `hallpass-attachments` (022 FR-340).
