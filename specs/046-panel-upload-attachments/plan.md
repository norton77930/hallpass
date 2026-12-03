# Implementation Plan: 046 side-panel agents upload only the owner's own attachments

**Branch**: `spec-046-panel-upload` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/046-panel-upload-attachments/spec.md` (Clarified, D-046-1..3,
Q1 C / Q2 / Q3)

## Summary

The broker keeps every attachment a side-panel conversation can upload (files of any kind, pictures, tab
screenshots) in a store of that conversation's own, in Hallpass's data directory, under the names the agent
is told (R-607); the store lives and goes with the conversation (R-608). The composer stops refusing files
that are not text: the agent is told their name, type and size, and that it can upload them but not read
them; pictures are named for the agent (R-611, R-612). A panel conversation's MCP server takes only bare
names in `file_upload`, resolves them only inside its own store, and never touches the upload directories
or their question (R-609). Outside agents are unchanged.

## Technical Context

**Language/Version**: TypeScript on Node >= 24

**Primary Dependencies**: none new

**Storage**: new `<hostDataDirectory>/uploads/<conversationId>/` (R-607); `uploadRoots` config unchanged

**Testing**: vitest unit (store, claim, prompt blocks, replay, MCP-server panel upload with injected fs and
config reader), one host-level test with `mcp-server.js` as a child process against the harness fake worker,
contract tests (descriptor text)

**Target Platform**: native host on Windows (side-panel conversations are Windows-only); tests that start
the panel path use `it.runIf(process.platform === "win32")` where they need it

**Project Type**: browser extension + native host (npm workspaces); this change is host-side, plus the
contract descriptor text and docs

**Performance Goals**: none new; an upload reads at most the existing per-call bound

**Constraints**: clean room; snapshot:check (no local paths in tracked files); fail closed on any doubt about
a name; no path in agent-facing answers; no paid model calls

**Scale/Scope**: about 6 source files, one new module (`upload-store.ts`), 4-6 test files

## Constitution Check

| Principle | Status |
|---|---|
| I Requirements source of truth | pass: D-046-1..3, FR-664..677 |
| II Clean room | pass: compared products described in our own words; no code or text taken |
| III Traceability | pass: FR → R-607..614 → tasks (T1300+) → tests; coverage file at tasks |
| IV Explicit uncertainty | pass: FR-668 amended where the original order cannot be kept (R-610) |
| V Least privilege | pass: a panel agent's reach to local files narrows to its own attachments |
| VI Privacy, consent, data minimization | pass: the store holds only what the owner attached, goes with the conversation (R-608) |
| VII Observable requirements | pass: every refusal is a unit test reading back the disk and the link; SC-302 host-level |
| VIII MV3 | pass: the only extension change is the composer's admission bound (FR-675, found in review: it refused files over the text bound) |
| IX Requirements before architecture | pass |
| X Dependency discipline | pass: none added |
| XI Failure behavior | pass: store write failure refuses the message; removal failure logged and swept (R-607, R-608) |
| XII Spec before implementation | pass: spec 0b8e302 clarified before this plan |

Re-checked after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/046-panel-upload-attachments/
├── spec.md
├── plan.md                         # this file
├── research.md                     # R-607..R-614
├── data-model.md
├── quickstart.md
├── contracts/panel-file-upload.md
├── checklists/requirements.md
├── tasks.md                        # next: /speckit-tasks
└── coverage.md                     # at tasks
```

### Source Code (touched)

```text
packages/agent-host/src/
├── upload-store.ts                 # new: store path, unique names, bare-name test (R-607, R-609)
├── mcp-server.ts                   # prepareUpload panel branch (R-609)
├── upload-policy.ts                # export mimeTypeOf / the read loop for reuse (no behaviour change)
└── broker/
    ├── attachments.ts              # claim: keep non-text files, write the store (R-607, R-611, R-612)
    ├── conversation.ts             # promptBlocks lines; remove → store removal; start sweep (R-608, R-611, R-612)
    └── replayed-attachments.ts     # non-text file header, picture line (R-611, R-612)
packages/contracts/src/agent-tools.ts   # file_upload descriptor paragraph (R-613)
tests/contract/…                        # descriptor pin
docs/design-notes.md, README.md, CHANGELOG.md, CHANGELOG.zh-TW.md
```

## Slices and dispatch

| Slice | Content | Depends on | Implementer | Paths |
|---|---|---|---|---|
| S0 | `upload-store.ts`: `uploadStorePath`, `uniqueStoreName`, `isBareName`, `resolveInStore` with tests | — | implementer-sonnet | `packages/agent-host/src/upload-store.ts` + test |
| S1 | broker: claim keeps non-text files, writes the store for files and pictures, prompt lines, replay parser, removal and start sweep | S0 | implementer (`effort: high`: lifecycle of stored files across take, refusal, removal, restart sweep) | `packages/agent-host/src/broker/**` + tests |
| S2 | MCP server panel branch of `prepareUpload` (and batch steps), refusal answers, diagnostics; host-level test | S0 | implementer (`effort: high`: changes how a panel agent's file access is decided) | `mcp-server.ts`, `upload-policy.ts` (exports only), new tests |
| S3 | descriptor paragraph + contract pin, README line, design-notes correction, CHANGELOG both languages | S1, S2 | main (docs) + implementer-sonnet for the contract pin if not trivial | `packages/contracts/src/agent-tools.ts`, `tests/contract/**`, docs |

S1 and S2 run together after S0 (writers 2): S1 owns `broker/**`, S2 owns `mcp-server.ts` and
`upload-policy.ts`; they meet only at `upload-store.ts`, which S0 lands first and neither edits. Each runs
focused tests; the full suite runs once at the end.

## Acceptance and review

- Acceptance file `.claude/acceptance/spec-046.json`, written at tasks time, with the gates of R-614:
  `machine` per refusal and per store lifecycle step, the host-level panel upload as the `live`-surface
  substitute (named as such: no signed-in agent is used), `review` gates for `code-reviewer` and
  `architecture-reviewer`, `human` gates for merge, release and the owner's trial after release.
- R2: implementation starts only after the owner approves this plan. The reviews run on the finished branch;
  `Important` findings are fixed and re-reviewed on the fix diff before merge.
- Planned final verification: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:contract`,
  `npm run snapshot:check` on the finished branch, run once.

## Complexity Tracking

No constitution violations.
