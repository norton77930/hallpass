# Implementation Plan: 044 the side panel keeps only Usher

**Branch**: `spec-044-usher-only` | **Date**: 2026-12-01 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/044-usher-only-panel/spec.md` (Clarified, D-044-1..8)

## Summary

The side panel offers Usher alone. Claude Code and Hermes are retired the way Codex and DeepSeek were in
0.28.0: their ids stay parseable, they leave the offered list, and the code that only they reached is
deleted. The host prunes their conversations from its index at every start, and #96's cleanup removes
their folders. The extension drops the stored default/enable choices, the agent chip and menu, the
multi-agent setup card and the 0.28.0 read-only view. A new first-open card takes the welcome's place
while Usher cannot start, downloads Usher itself and names the sign-in step. This also closes #97.
Research: R-590..R-598.

## Technical Context

**Language/Version**: TypeScript on Node >= 24; React side panel and settings page

**Primary Dependencies**: no new ones. The shipped Claude Code adapter manifest
(`packages/agent-host/agents/claude-code/`) is removed.

**Storage**: host data dir `conversations.json` (pruned, R-591), `agents/<id>/` folders (cleaned, R-593);
extension `chrome.storage.local` `agentChoices` + `conversationLastAgent` (removed, R-592)

**Testing**: vitest projects unit / extension-ui / contract; packaged Playwright gate (attach mode) for
captures; the fake agent seam answers as `usher`

**Target Platform**: Chrome MV3 extension + local host. The side-panel conversation stays Windows-only.

**Project Type**: browser extension + native host (npm workspaces)

**Performance Goals**: none new. The start-up prune is one filter over a short list.

**Constraints**: snapshot:check (no local paths or account names); no paid model calls; tests never touch
the owner's `~/.pi` / `~/.usher`; host and extension versions stay paired

**Scale/Scope**: one shipped agent; about 25 test files deleted or rewritten, about 40 adjusted (inventory
in research R-594)

## Constitution Check

| Principle | Status |
|---|---|
| I Requirements source of truth | pass: every change traces to D-044-1..8 |
| II Clean room | pass: no outside code; the card is our own design, picked by the owner |
| III Traceability | pass: FR-630..645 → R-590..598 → tasks (T1220+) → tests; coverage file at tasks |
| IV Explicit uncertainty | pass: failure wording limited to what the install state knows (R-596) |
| V Least privilege | pass: no permission change; less code runs on the computer |
| VI Privacy | pass: stored data shrinks; agent-owned files left alone (R-591) |
| VII Observable requirements | pass: SC-285..289 are screen or file checks |
| VIII MV3 | pass |
| IX Requirements before architecture | pass: spec settled before this plan |
| X Dependency discipline | pass: one dependency removed, none added |
| XI Failure behavior | pass: download failure, mixed versions (R-597) and upgrade covered |
| XII Spec before implementation | pass: tasks next; the design gate comes before S4 |

Re-checked after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/044-usher-only-panel/
├── spec.md
├── plan.md            # this file
├── research.md        # R-590..R-598
├── data-model.md      # entries, stored data, first-open card states
├── quickstart.md      # validation scenarios
├── contracts/
│   └── interfaces.md  # removed schemas/commands, unchanged commands the panel now sends, UI contract
├── checklists/requirements.md
└── tasks.md           # next: /speckit-tasks (T1220+)
```

### Source Code (touched)

```text
packages/contracts/src/        panel-agents.ts, conversation.ts, settings.ts, agent-tools.ts (#agents route), tests
packages/agent-host/src/broker/ agents.ts, commands.ts, conversation.ts, install.ts, index-store.ts,
                               questions.ts, model-offer.ts, user-environment.ts, test-machine.ts,
                               agent-launch-settings.ts (deleted), agent-test.ts
packages/agent-host/agents/claude-code/   (deleted)
packages/agent-host/tests/      broker-*-042/024/021/023/025 tests (delete or move to Usher)
apps/extension/src/agent-entries.ts
apps/extension/src/service-worker/ agent-choices.ts (deleted), conversation-relay.ts, settings-port.ts, index.ts
apps/extension/src/side-panel/agent/conversation/
                               ConversationTab.tsx, AgentMenu.tsx (deleted), SetupCard.tsx (deleted),
                               FirstUseCard.tsx (NotReadyCard out), agent-choice.ts (deleted),
                               UsherSetupCard.tsx (new), Composer.tsx, ConversationHeader.tsx, ConversationDrawer.tsx
apps/extension/src/side-panel/agent/agent.css
apps/extension/src/settings/   agents/AgentCard.tsx, agents/AgentsSection.tsx, agent-model.ts, parts.tsx,
                               settings.css, settings-keys.ts, routes.ts
apps/extension/src/locales/    en-US.ts, zh-TW.ts; side-panel/agent-panel-keys.ts
apps/extension/tests/          per R-594
tests/contract/, tests/e2e/packaged/   per R-594; new capture spec for the first-open card
README.md, CHANGELOG*.md, CONTRIBUTING.md, docs/zh-TW/operations-guide.md, .claude/skills/verify-hallpass/SKILL.md
```

**Structure Decision**: existing workspace layout. One new component (`UsherSetupCard.tsx`); everything
else is a removal or an edit in place.

## Slices and dispatch (R-595)

| Slice | Content | Depends on | Implementer | Paths |
|---|---|---|---|---|
| S1 | retire markers, removed schemas/commands, contract tests | — | implementer-sonnet | `packages/contracts/**`, `tests/contract/panel-agents*` |
| S2 | host removal, start prune (R-591), cleanup of `claude-code` + `hermes` folders (R-593), test seam as `usher` | S1 | implementer (open choice: how far the retired entries' kind-specific fields and the `adapter`/`installed` kinds can be dropped) | `packages/agent-host/**` |
| S3 | extension removal: chip, menu, setup/not-ready cards, choices store + start removal, retired view, settings switches, Hermes UI, locale keys, header subtitle | S1 | implementer-sonnet | `apps/extension/src/**` except the new card, `apps/extension/tests/**` |
| G | design gate: two variants of the Usher card, 3-6 usability statements, owner picks, screenshots saved as the visual source | — (parallel with S2/S3) | main (prototype skill) | `.scratch/` or the issue |
| S4 | first-open card (R-596), CSS, capture spec | S3, G | implementer-sonnet | `side-panel/agent/conversation/UsherSetupCard.tsx`, `ConversationTab.tsx`, `agent.css`, locales, `tests/e2e/packaged/agent-first-open-044.spec.ts` |
| S5 | docs, CHANGELOG, e2e spec updates, verify-hallpass line | S2, S3, S4 | mech-executor (content supplied) | docs + `tests/e2e/packaged/**` |

S2 and S3 run in parallel in the shared checkout (writers 2): disjoint source paths. S1 is landed and built
before either starts. Each runs its focused tests only; the full suite runs once, after S5.

## Acceptance and review (R-598)

- Acceptance file `.claude/acceptance/spec-044.json`, written at tasks time: 20 `visual` gates (5 card
  states × 2 locales × 2 heights) whose source is the owner's pick from G; `live` gates for Usher ready,
  settings × 3 states × 2 locales, upgrade, and the SC-285 name sweep; `machine` gates; `review` gates for
  code-reviewer and architecture-reviewer; `human` gates for the owner's Usher trial, merge and release.
- An acceptance report page (before / source / after per state) is a deliverable with its own gate.
- R2: no merge before both reviews pass on the finished branch.
- Planned final verification: typecheck, `npm test`, build, `npm run test:contract`, `npm run snapshot:check`
  on the merged branch state, run once.

## Complexity Tracking

No constitution violations.
