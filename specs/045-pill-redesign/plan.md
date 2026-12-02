# Implementation Plan: 045 the page indicator, the extension's name and session titles

**Branch**: `spec-045-pill-redesign` | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/045-pill-redesign/spec.md` (Clarified, D-045-1..5, Q1-Q3)

## Summary

The worker decides a session's indicator state from what it already sees: browser calls in flight, a 5 s
linger after the last one, and a side-panel conversation's running state. It raises the state to every
tab the session holds whenever it changes (R-599, R-600). The page draws the state as the picked corner
card in its own shadow root, with Stop only while acting, a menu for the other controls, the glow only
while acting, and light or dark by the browser's scheme (R-602). A Stop that finds nothing running says
so; outside agents can be held from the idle menu by reusing 034's hold (R-601). The Traditional Chinese
name becomes "Hallpass" (R-604). Side-panel conversation cards show the conversation's title (R-605).

## Technical Context

**Language/Version**: TypeScript on Node >= 24; content runtime (plain DOM), React side panel

**Primary Dependencies**: none new

**Storage**: none new (035's edge and 034's holds unchanged)

**Testing**: vitest unit (worker watcher with a fake clock, page card in jsdom), extension-ui (session card),
contract (names, built locales); packaged Playwright gate in attach mode for captures and live Stop timing

**Target Platform**: Chrome MV3 extension; Windows, Linux and macOS for outside agents, Windows for
side-panel conversations

**Project Type**: browser extension + native host (npm workspaces); the host is not touched

**Performance Goals**: a state change reaches every held tab within 1 s (FR-660); raised only on change

**Constraints**: clean room (the corner card is our own prototype); snapshot:check; only the owner's own
press acts (034, 035 FR-533); no paid model calls

**Scale/Scope**: about 12 source files and 15 test files touched; one new worker module, one new capture
spec

## Constitution Check

| Principle | Status |
|---|---|
| I Requirements source of truth | pass: every change traces to D-045-1..5 and FR-646..663 |
| II Clean room | pass: behaviour described in our words; the look is the owner-picked prototype V1 |
| III Traceability | pass: FR → R-599..606 → tasks (T1270+) → tests; coverage file at tasks |
| IV Explicit uncertainty | pass: outside agents' acting state is an inference, named as such (FR-648) |
| V Least privilege | pass: no permission change |
| VI Privacy | pass: no new data; conversation titles stay in the side panel |
| VII Observable requirements | pass: SC-290..296 are captures or timed live checks; SC-297 the owner's look |
| VIII MV3 | pass |
| IX Requirements before architecture | pass |
| X Dependency discipline | pass: none added |
| XI Failure behavior | pass: undelivered press, nothing to stop, worker restart (R-600) |
| XII Spec before implementation | pass |

Re-checked after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/045-pill-redesign/
├── spec.md
├── plan.md                 # this file
├── research.md             # R-599..R-606
├── data-model.md           # indicator state, transitions, session view field
├── quickstart.md           # validation scenarios
├── contracts/pill-messages.md
├── design/                 # V1 prototype captures per state (visual gate sources), from G0
├── checklists/requirements.md
└── tasks.md                # next: /speckit-tasks (T1270+)
```

### Source Code (touched)

```text
apps/extension/src/service-worker/agent-activity-watch.ts       (new, R-600)
apps/extension/src/service-worker/agent-runtime.ts              pillModeOf, pillPressed, session projection
apps/extension/src/service-worker/agent-tools/indicator.ts      message fields and strings (R-603)
apps/extension/src/service-worker/conversation-relay.ts         onConversationState callback
apps/extension/src/content-runtime/indicator.ts                 corner card, shadow root, menu (R-602)
apps/extension/src/content-runtime/agent-entry.ts               press bodies, nothing-to-stop
apps/extension/src/side-panel/agent/SessionCard.tsx             title from the conversation (R-605)
apps/extension/src/locales/en-US.ts, zh-TW.ts                   pill words; zh-TW name (R-604)
packages/contracts/src/agent-tools.ts                           agentSessionViewSchema.conversationId
apps/extension/tests/                                            indicator, pill press/move, runtime hold,
                                                                 activity watch (new), session card title (new)
tests/contract/hallpass-identity.contract.test.ts, release-build.contract.test.ts
tests/e2e/packaged/agent-pill-stop.spec.ts, agent-pill-move.spec.ts, agent-pill-045.spec.ts (new)
CHANGELOG.md, CHANGELOG.zh-TW.md, README.md (pill wording), docs/zh-TW/operations-guide.md
```

**Structure Decision**: existing layout; one new worker module and one new capture spec.

## Slices and dispatch (R-606)

| Slice | Content | Depends on | Implementer | Paths |
|---|---|---|---|---|
| G0 | capture the V1 prototype per state (acting, idle, held, menu open, not delivered) × light/dark × en-US/zh-TW into `design/` | — | main | `specs/045-pill-redesign/design/` |
| S1 | activity watcher + mode derivation, `pill-stop` nothing answer, `pill-hold`, message fields and words, `conversationId` in the session view | — | implementer (open choice: how the watcher subscribes to conversation states and maps them to sessions without a cycle between relay and runtime) | service-worker files above, contracts `agent-tools.ts`, locales (new pill keys only), their tests |
| S2 | the corner card in the page: shadow root, states, menu, glow only while acting, owner-press on every control, nothing-to-stop note | contract fixed in `contracts/pill-messages.md` (runs beside S1) | implementer-sonnet | `content-runtime/indicator.ts`, `content-runtime/agent-entry.ts`, `apps/extension/tests/indicator*.test.ts` |
| S3 | session card title; zh-TW name and app title; contract pins | S1 | implementer-sonnet | `SessionCard.tsx`, locales (two name keys), the two contract tests, `agent-shell.test.tsx`, new card test |
| S4 | capture spec (states × page colour × locale × width), live Stop timing, update 034/035 e2e specs, docs and CHANGELOG | S1, S2, S3 | implementer-sonnet | `tests/e2e/packaged/**`, docs |

S1 and S2 run together in the shared checkout (writers 2): S1 owns the worker, contracts and locales; S2
owns the content runtime and its tests. They meet only at the message shape, which the contract file fixes
before either starts. Each runs focused tests; the full suite runs once, at the end.

## Acceptance and review

- Acceptance file `.claude/acceptance/spec-045.json`, written at tasks time:
  - `visual` gates, source = `design/` captures of V1: acting, idle and held × (light page + light scheme,
    dark page + dark scheme) × en-US/zh-TW × 1280/360 px (24); menu open and not delivered × the two page
    colours × two locales at 1280 px (8); one cross check, dark page with light scheme, per state at 1280 px
    en-US (3). Each `check` names S1, S3 or S4 as it applies.
  - `live` gates: Stop timing for an outside agent and a panel conversation (S2, SC-291); acting → idle after
    about 5 s (S1); idle menu items and "Stop this agent" (S5, FR-652); agent presses do nothing (FR-654);
    session titles (SC-296).
  - `machine` gates: focused tests per slice; built zh_TW `extName` (SC-295); the final verification.
  - `human` gates: the owner's look at the built indicator (SC-297), the side panel header with Chrome in
    Traditional Chinese (SC-295, the header is browser UI no capture reaches), merge, release.
- An acceptance report page (prototype, before, after per state; verdicts; statement results) with its own
  gate.
- Review: none by default (no R1 trigger, R-606). If S1 changes how a hold is set or checked, rather than
  routing to it, re-declare R1 and dispatch `code-reviewer`.
- Planned final verification: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:contract`,
  `npm run snapshot:check` on the finished branch, run once.

## Complexity Tracking

No constitution violations.
