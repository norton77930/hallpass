# Research: 046 side-panel agents upload only the owner's own attachments

Decisions R-607..R-614. Code references are to the tree at 0aa49d5 (0.30.5).

## R-607 Where a conversation's uploadable attachments are kept

**Decision**: a per-conversation *upload store* in Hallpass's own data directory,
`<hostDataDirectory>/uploads/<conversationId>/`, one flat folder of files named exactly as the agent was
told. One module, `packages/agent-host/src/upload-store.ts`, owns the layout (`uploadStorePath(dataDir,
conversationId)`, built with the existing `joinUnder` so an id cannot climb out), the unique-name rule
(the name as given, then ` (2)`, ` (3)` ... as `place` does today) and the bare-name test (R-609). Both the
broker (writer) and the MCP server (reader) import it.

Which name the agent is told: the store's unique name. For a file, the copy placed in the conversation
folder's `hallpass-attachments` (022 FR-340: sent files stay where the owner can find them) keeps its own
rule; the two names differ only when the owner folder already held a file of that name from somewhere
else, and since 042 R-568 no path or folder name reaches the agent, so the store's name is the only one it
needs.

How bytes get there, inside `claim` when a message is taken (attachments.ts ~513-570):
- a file (text or not): after `place`, an exclusive copy of the placed file into the store (a snapshot: a hard
  link would let an in-place edit of the owner's copy change what is uploaded, and an open handle there pin
  the store; amended after review);
- a picture or tab screenshot: its bytes, already in memory, written exclusively under its name.
A store write that fails refuses the message as `attachment-write-failed` and removes what this take placed
(the existing `removePlaced` path), so the agent is never told a name that cannot be uploaded.

**Rationale**: the conversation folder is not the conversation's alone. An owner-chosen folder can hold
several conversations (and their `hallpass-attachments` is shared), so resolving names there would let one
conversation's agent upload another conversation's files (US2 scenario 3). A store keyed by conversation id
in Hallpass's own directory has exactly one conversation, outlives a broker restart (Q2), and is removed with
the conversation (R-608). The MCP server can compute its path without being told (R-609).

**Alternatives**: a per-conversation subfolder under the owner's `hallpass-attachments` (moves where the
owner finds sent files, and the owner's folder may be one the owner later deletes or edits by hand); an
index file of name → path read by the MCP server (a second source of truth that can name a path the owner
has since changed); keeping pictures in broker memory and adding a broker → MCP-server channel (no such
channel exists; a restart would lose them, against Q2).

## R-608 How long the store lives

**Decision**: the store lives as long as the conversation's index entry.
- `remove` (conversation.ts ~2427) removes the store after `dropAttachments` and before the index write. A
  failed removal is logged (`broker.upload-store.remove-failed`) and does not fail the removal: the entry is
  gone, and the sweep below retries.
- At broker start, after the index is read (and after the retired-agent prune of spec 044), a sweep removes
  every folder under `uploads/` whose name is not a conversation id in the index. Foreign entries (another
  broker's conversations, spec 018) are in the shared index and are kept.
- The sweep and the removal touch only `uploads/<id>` folders: realpath must stay under `uploads/`, and a
  junction or link inside is removed as a link, never followed.

**Rationale**: Q2 (uploadable for the whole conversation, across restarts); nothing outlives the conversation
it belongs to.

**Alternatives**: a time-based expiry (cuts Q2 short); removing the owner-folder copies too (022 FR-340 keeps
them on purpose).

## R-609 The panel MCP server resolves names in its own store

**Decision**: in `prepareUpload` (mcp-server.ts ~2349), when the server runs with a panel identity
(`readPanelIdentity`, ~547), `file_upload` takes a separate path, also used for a batch's upload steps
(`prepareBatchUploads` calls the same function):
1. Every entry of `paths` must be a *bare name*: not empty, not `.` or `..`, no `/`, `\`, `:` or NUL, equal to
   its own `basename`, at most 255 characters. Any other entry refuses the whole call as
   `upload-not-attachment` before anything is opened, and the answer does not repeat the entry.
2. The store is `uploadStorePath(hostDataDirectory(), identity.conversationId)`. The server realpaths the store
   and each `join(store, name)`; a candidate whose realpath is not directly inside the store's realpath, is
   not a regular file, or does not exist refuses the call as `upload-not-attachment`, naming the bare name
   and listing up to 20 names the store holds, as many as fit the 400-character hint (the owner's own
   attachments of this conversation, which the agent has already been told).
3. Sizes are checked against the existing per-call bound before any read (FR-677: refused as
   `upload-too-large` with a hint naming the limit; amended after review - outside sessions keep their own
   answer); then each file is opened and read as `resolveUploadFiles` does (~240-261), with the type
   from the existing `mimeTypeOf`.
4. Nothing on this path calls `readUploadConfig`, `askUploadConsent` or `uploadRoots.add`, whatever the call
   names (FR-666). A missing store (no attachment yet) is the same refusal as a missing name.

The outside path is untouched (FR-669). `upload_image` is unchanged for both: it uploads a picture of a page
the agent itself took, held in the server's memory, and reaches no local file.

The refusal is new wording under an existing outcome kind (`denied`); every refusal leaves the diagnostic
`agent.upload.panel-refused` with a reason (`not-bare`, `not-found`, `too-large`) and never a path (FR-673).

**Rationale**: the server already holds the conversation id (put there by the broker in the launch
environment, R-322) and already finds the bridge through `hostDataDirectory()`; a panel server that computed
another data directory would not reach the relay at all. So no launch variable is added, and the
broker → MCP-server boundary does not change.

**Alternatives**: a new launch variable naming the store (one more thing an agent's own MCP configuration
would have to carry; no gain over deriving it); resolving in the extension (it has no file access).

## R-610 FR-668: which refusal comes first for a local tab

**Decision**: keep the worker's panel page guard (FR-610) as the refusal for a local or browser-internal tab,
and amend FR-668 and US4: the attachment may be read by the host, but no byte reaches the page and no
question is raised. Spec change log records the amendment.

**Rationale**: the MCP server does not know a tab's address before the call crosses the link; checking first
would need a new pre-check message across the link (a contract change) to protect bytes that are the owner's
own attachment and that the worker refuses before any page sees them. What made the order matter in #91 —
reading the upload directories and raising the directory question for a call that will be refused — no
longer happens for a panel session (R-609).

**Alternatives**: a pre-check link message (contract change for no gain); asking the worker for the tab's
address through an existing tool first (races with navigation).

## R-611 Files that are not text (FR-675)

**Decision**: `claim` no longer refuses a staged file that `readText` finds is not text, or is text over the
50,000-character bound (`attachment-text-too-large` today): it places it and writes it to the store as any
file, and the ready attachment carries no `text` (Q1 C: any file the owner attaches). `promptBlocks`
(conversation.ts ~297) gives such a file one text block:

`Attached file: <name> (<type>, <size>) - not readable here; it can be put into a page's file input with file_upload by this name.`

with no blank line and no content after it. A text file's block is unchanged. The type is `mimeTypeOf` of
the name (the composer sends none for files); the size is in KB or MB, one decimal at most.

The replay parser (replayed-attachments.ts) recognises this header as a file chip (the name only), so a
continued conversation shows a chip, not the sentence. The `attachment-not-text` error code stays in the
contract (closed schemas; removing it would be a schema change) but the broker no longer sends it; the panel
keeps its words for it.

**Rationale**: Q1 C. The composer's own limits (5 files, 25 MB each and in all) already apply when the bytes
arrive; reading a non-text file into the prompt is what 042 R-568 refused, and that stays refused.

**Alternatives**: refusing non-text files at the composer and accepting them through a separate "for upload"
button (a second attach path for the same thing).

## R-612 Pictures and tab screenshots are named (FR-676)

**Decision**: each picture's image block is preceded by a text block `Attached picture: <name>` (the store's
unique name; a tab screenshot keeps the composer's screenshot name). The picture is written to the store in
`claim` (R-607). The replay parser recognises the line as a picture chip, as it recognises a replayed image
today (022 R-343), so it is not shown as the owner's words.

**Rationale**: the agent sees a picture but no name today, so it could not name it in `file_upload`.

## R-613 What the agent and the owner read

**Decision**:
- `file_upload`'s descriptor text (contracts agent-tools.ts ~2579) gains one paragraph: in a Hallpass side
  panel conversation, `paths` are names of files the owner attached in that conversation, exactly as told
  ("Attached file: ..." / "Attached picture: ..."), and the upload directories are not used. The input shape
  is unchanged (FR-670). A contract test pins the paragraph.
- docs/design-notes.md: the compared product recorded as asking nobody is corrected to its per-site upload
  question (FR-674).
- CHANGELOG (both languages): panel agents upload only attachments; the composer takes any file.
- README's `file_upload` line gains the panel rule.

## R-614 Slices, acceptance and review

**Decision**: three slices (plan.md), R2 reviews at the end, and these gates:
- `machine`: per refusal of US2 (bare-name rule, outside the store, another conversation's store, a name in
  the upload directories, Skip checks), each asserting no read outside the store, no `readUploadConfig` call
  and no consent card; outside agents' existing upload tests unchanged; store write, removal and start sweep
  read back from disk; non-text prompt block and replay chip; picture name line and replay; batch upload step
  in panel mode; descriptor text pinned.
- `live`: a real side-panel conversation needs a signed-in Usher and a paid model call, which this project
  does not spend per change. The nearest real path is a host-level test that starts `mcp-server.js` in panel
  mode as a child process (real stdio, real files in a temporary data directory) against the test harness's
  fake worker, attaches through a real `AttachmentStore` claim, and checks that the fake worker receives
  exactly the attached bytes and name (the worker's own path from bytes to a page's input is unchanged and
  already covered by spec 005's tests). A real owner trial is a `human` gate after release, not a release blocker.
- `review`: `code-reviewer` (authorization: what a panel agent can read; file handling) and
  `architecture-reviewer` (the store as a new shared layout between broker and MCP server) on the finished
  branch.
- `human`: merge and release.
