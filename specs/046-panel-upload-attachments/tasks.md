# Tasks: 046 side-panel agents upload only the owner's own attachments

**Input**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md) (R-607..R-614),
[data-model.md](data-model.md), [contracts/panel-file-upload.md](contracts/panel-file-upload.md)

**Tests**: required (CLAUDE.md "Test first"): every behaviour change has its failing test task before it.
Test files live in `packages/agent-host/tests/` (unit project) and `tests/contract/` (contract project).

Numbering T1300..T1335. Slices: S0 → S1 ∥ S2 → S3 → reviews → final verification → human gates.

## Phase 1: Setup

- [x] T1300 Write the acceptance file `.claude/acceptance/spec-046.json` with the gates of R-614 (machine per task group below, the host-level test as the live-surface substitute, review gates, human gates for merge, release and the owner trial)

## Phase 2: Foundational — the upload store layout (S0, blocks S1 and S2)

- [x] T1301 Write failing tests in `packages/agent-host/tests/upload-store.test.ts`: `uploadStorePath(dataDir, id)` is `<dataDir>/uploads/<id>` and refuses an id that would climb out (`..`, separators); `isBareName` accepts `cv.pdf`, `a (2).png` and refuses ``, `.`, `..`, `a/b`, `a\b`, `C:x`, `x:y`, NUL, over 255 characters, a name unequal to its basename; `uniqueStoreName(store, name)` returns the name, then ` (2)`, ` (3)` before the extension when taken; `resolveInStore(store, name)` returns the realpath of a regular file directly inside the store's realpath and refuses a missing file, a folder, a missing store, and a link or junction that resolves outside the store
- [x] T1302 Implement `packages/agent-host/src/upload-store.ts` (`uploadStorePath` via `joinUnder`, `isBareName`, `uniqueStoreName` reusing `numberedName` from `broker/attachments.ts` or moving it here, `resolveInStore`, `listStoreNames(store, max)`) until T1301 passes; no other file changes behaviour

## Phase 3: User Story 1 — put an attached file into a form (P1)

**Goal**: anything the owner attaches is kept per conversation and named for the agent; the panel agent uploads it by that name.
**Independent test**: T1320 host-level test, a binary file and a picture attached, both reach the fake worker with the same bytes and names.

### S1 broker (implementer, effort high)

- [x] T1303 [US1] Failing tests in `packages/agent-host/tests/broker-attachments.test.ts`: a staged file that is not text is taken (no `attachment-not-text`), placed in the conversation folder as today, and written to the store under `uniqueStoreName`; a text file is written to the store too; a picture and a tab screenshot are written to the store from their bytes; the ready attachment's `name` is the store's name; a store write that fails refuses the message as `attachment-write-failed` and leaves neither placed nor stored files of this take (read back from disk)
- [x] T1304 [US1] Implement in `packages/agent-host/src/broker/attachments.ts` (`claim`, `place`, a store writer with hard link then exclusive copy for files, exclusive write for pictures; the store path from the conversation id and data directory passed in by `ConversationPool`) until T1303 passes
- [x] T1305 [P] [US1] Failing tests in `packages/agent-host/tests/broker-conversation-attachments.test.ts` for `promptBlocks`: a non-text file gives exactly `Attached file: <name> (<type>, <size>) - not readable here; it can be put into a page's file input with file_upload by this name.` with no content; a picture's image block is preceded by `Attached picture: <name>`; text files and tabs unchanged
- [x] T1306 [US1] Implement in `packages/agent-host/src/broker/conversation.ts` (`promptBlocks`, size wording KB/MB one decimal, type from `mimeTypeOf`) until T1305 passes
- [x] T1307 [P] [US1] Failing tests in `packages/agent-host/tests/broker-replayed-attachments.test.ts`: the non-text header and the `Attached picture:` line replay as chips (name only), not as the owner's words; existing shapes unchanged
- [x] T1308 [US1] Implement in `packages/agent-host/src/broker/replayed-attachments.ts` until T1307 passes
- [x] T1309 [US1] Failing tests (new `packages/agent-host/tests/broker-upload-store-046.test.ts`): `remove` removes the conversation's store after `dropAttachments` (read back: folder gone) and a failed removal is logged `broker.upload-store.remove-failed` without failing `remove`; the broker-start sweep removes `uploads/<id>` folders whose id is not in the index, keeps those of listed (including foreign) conversations, and removes a link inside as a link without following it
- [x] T1310 [US1] Implement removal and sweep in `packages/agent-host/src/broker/conversation.ts` (and the broker start in `packages/agent-host/src/broker.ts`, after the retired-agent prune) until T1309 passes

## Phase 4: User Story 2 — a page cannot reach the owner's other files (P1)

**Goal**: a panel `file_upload` resolves only bare names in its own store; nothing else is read or asked.
**Independent test**: T1311 refusals, each with no read outside the store, no config read, no consent frame.

### S2 MCP server (implementer, effort high; runs beside S1)

- [x] T1311 [US2] Failing tests in new `packages/agent-host/tests/mcp-server-panel-upload-046.test.ts` (panel identity, injected fs, config reader and consent asker as spies; follow `mcp-server-panel.test.ts` for setting up a panel server): a path entry (`C:\x\a.pdf`, `../a.pdf`, `sub/a.pdf`) refuses the call `not-bare` before any open and the answer does not repeat it; a bare name not in the store refuses `not-found` naming it and listing the store's names (or "Nothing has been attached in this conversation yet."); a name present only in an upload root refuses `not-found`; a name present in another conversation's store refuses `not-found`; in every refusal `readUploadConfig`, `askUploadConsent` and `uploadRoots.add` are never called and no path appears in the answer; the diagnostic `agent.upload.panel-refused` carries only the reason; a found name over the per-call bound gets the existing too-large answer; a found name sends `{ name, type, bytesBase64 }` with the file's bytes
- [x] T1312 [US2] Implement the panel branch in `packages/agent-host/src/mcp-server.ts` `prepareUpload` (store from `uploadStorePath(hostDataDirectory(), identity.conversationId)`, checks in the contract's order, answers exactly as `contracts/panel-file-upload.md`), exporting what it reuses from `packages/agent-host/src/upload-policy.ts` without changing its behaviour, until T1311 passes
- [x] T1313 [US2] Failing test then fix in `packages/agent-host/tests/mcp-server-panel-upload-046.test.ts`: a `browser_batch` with a `file_upload` step naming a path or an unknown name is refused before the batch crosses the link; a step naming an attachment is prepared with its bytes
- [x] T1314 [US2] Failing test then fix: a panel session on a site set to Skip checks still gets `not-found` for an upload-root file (the refusal happens in the host, before any site mode is read)

## Phase 5: User Story 3 — outside agents are unchanged (P1)

- [x] T1315 [US3] Run the existing outside upload tests unchanged (`packages/agent-host/tests/upload-policy.test.ts`, `upload-config-store.test.ts`, `mcp-server.test.ts` upload cases, `tests/contract/agent-upload.contract.test.ts`) after S2 and record the run; any edit to them is a defect to report, not a fix

## Phase 6: User Story 4 — a local tab is refused before the page gets anything (P2)

- [x] T1316 [US4] Confirm with a focused test in `apps/extension/tests/panel-local-pages-042.test.ts` that a panel `file_upload` (bytes already prepared) on a `file:` tab is refused by the panel page guard, no content-runtime call is made, and no card is raised (add the case if missing; FR-668 as amended by R-610)

## Phase 7: Host-level path (SC-299, SC-302; the live-surface substitute, R-614)

- [x] T1320 Write `packages/agent-host/tests/panel-upload-046.integration.test.ts` (`it.runIf(process.platform === "win32")` if the panel path needs it): temporary `LOCALAPPDATA`; a real `AttachmentStore` takes a message with a binary file and a picture; `mcp-server.js` (built) starts as a child process in panel mode for that conversation against the harness fake worker; `file_upload` with the told names delivers the same bytes and names to the fake worker; a path, another conversation's name and an upload-root name are refused with nothing delivered and no consent frame; a second server start for the same conversation (restart) still uploads the earlier attachment

## Phase 8: Descriptor and docs (S3)

- [x] T1321 [P] Failing pin in `tests/contract/agent-tools-008.contract.test.ts` (or `agent-upload.contract.test.ts`): `file_upload`'s description contains the panel paragraph of `contracts/panel-file-upload.md`; then add the paragraph in `packages/contracts/src/agent-tools.ts`
- [x] T1322 [P] README `file_upload` line gains the panel rule (`README.md`)
- [x] T1323 [P] Correct the compared product's upload entry in `docs/design-notes.md` (per-site upload question, no side-panel agent), in our own words (FR-674)
- [x] T1324 [P] CHANGELOG entries in `CHANGELOG.md` and `CHANGELOG.zh-TW.md` under Unreleased: panel agents upload only attachments of their conversation; the composer accepts any file
- [x] T1325 Write `specs/046-panel-upload-attachments/coverage.md` final state (each FR/SC → task → test file)

## Phase 9: Review and verification

- [x] T1330 `code-reviewer` on the branch diff: claim — a panel agent can read only its own conversation's attachments; store lifecycle; no path leaks; outside path unchanged
- [x] T1331 `architecture-reviewer`: the upload store as a layout shared by broker (writer) and MCP server (reader); no new launch variable
- [x] T1332 Fix `Important` findings (re-review on the fix diff only)
- [x] T1333 Final verification once: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:contract`, `npm run snapshot:check`

## Phase 10: Human gates

- [x] T1334 Merge and release (owner approval)
- [ ] T1335 Owner trial after release (quickstart.md "Owner trial")

## Dependencies

- T1300 → T1301 → T1302 (S0) → S1 (T1303..T1310) ∥ S2 (T1311..T1314)
- T1315 after S2; T1316 independent of S1/S2 (extension only)
- T1320 after S1 and S2 (needs both and a build)
- T1321..T1325 after S1/S2 settle names and wording
- T1330/T1331 after T1320..T1325; T1333 after T1332; T1334 after T1333

## Parallel execution

- S1 (`packages/agent-host/src/broker/**`, `broker.ts`, their tests) and S2 (`mcp-server.ts`, `upload-policy.ts`, `mcp-server-panel-upload-046.test.ts`) run together: two writers, disjoint files, meeting only at `upload-store.ts` which neither edits.
- T1316 can run with them (extension file, no shared outputs) but is small; main runs it after.
- T1321..T1324 are independent docs edits.

## Implementation strategy

MVP is US1 + US2 together (an upload path without the refusals would widen access, so neither ships alone).
US3 is a no-change check; US4 is a confirmation test.
