# Implementation Plan: 047 one product look

**Branch**: `spec-047-retheme` | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/047-product-retheme/spec.md` (D-047-1..8, Q1 = B)

## Summary

The palette of spec 037 is replaced in its four places by prototype palette A2: the three token
stylesheets and the corner card's style string. A fourth source is added to the palette test, and dark
edges get slightly stronger (R-615). One `AttentionMark` badge replaces the panel's amber dot and ring and
the settings page's bare "!" (R-616). The panel's tab bar becomes an edge-to-edge header band (R-620).

The settings page becomes L2: five tabs with an Overview built by a pure model from state the page already
has. Today's section components are reused inside the new tabs, and old addresses map to the new tabs
(R-617). The helper adds its MCP server's location to the `relay-started` frame. The worker keeps it in
local storage. The panel's not-connected page and the settings page copy the same command the installer
prints (R-618, R-619). Shipped defects are fixed (R-621), copy goes through the catalogs (R-622), and the
design sources are recaptured from the prototype in A2 before implementation (R-623).

## Technical Context

**Language/Version**: TypeScript on Node >= 24; React side panel and settings page; plain-DOM content
runtime

**Primary Dependencies**: none new

**Storage**: one new `chrome.storage.local` key, `agentMcpServerPath` (R-618)

**Testing**:
- vitest unit: palette-047, mcp-setup, routes, overview-model, host frame, worker storage;
- extension-ui: settings tabs, Overview, NotConnected, attention mark, a11y contrast;
- contract: locales, version pin;
- verify-hallpass captures for `live` and `visual` gates.

**Target Platform**: Chrome MV3 extension. The helper path is reported on Windows, Linux and macOS.
Side-panel conversations are Windows only.

**Project Type**: browser extension + native host (npm workspaces); the host changes by one frame field

**Performance Goals**: none beyond today's (no new polling; the path rides an existing frame)

**Constraints**:
- clean room (the look is our own prototype);
- `snapshot:check` (no local paths in tracked files: tests use sample paths such as `D:\hallpass\host\…`, as
  the README does);
- 4.5:1 contrast;
- no behaviour change outside FR-683..FR-694.

**Scale/Scope**: about 35 source files and 30 test files touched; new `ui-shared/` folder (3 files), new
`settings/overview-model.ts` and tab shell

## Constitution Check

| Principle | Status |
|---|---|
| I Requirements source of truth | pass: every change traces to D-047-1..8 and FR-678..694 |
| II Clean room | pass: palette, layout and copy come from our own prototype; nothing from another product |
| III Traceability | pass: FR → R-615..624 → tasks (T1336+) → tests; coverage file at tasks |
| IV Explicit uncertainty | pass: the attention-style choice is named as main's in Assumptions; the prototype faults are listed in design/README |
| V Least privilege | pass: no permission change (clipboard writes from a click on extension pages need none) |
| VI Privacy | pass: the MCP path stays in local extension storage, is shown and copied only on the owner's press, and stays out of the diagnostics copy (R-618) |
| VII Observable requirements | pass: SC-303..310 are captures, tests or a clipboard read-back |
| VIII MV3 | pass |
| IX Requirements before architecture | pass |
| X Dependency discipline | pass: none added |
| XI Failure behavior | pass: unknown path, clipboard refused, older helper, relay absent (FR-688, FR-693) |
| XII Spec before implementation | pass: implementation starts after the owner approves spec and plan |

Re-checked after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/047-product-retheme/
├── spec.md
├── plan.md                         # this file
├── research.md                     # R-615..R-624
├── data-model.md
├── quickstart.md
├── contracts/relay-started-mcp-path.md
├── contracts/settings-routes.md
├── design/                         # A2 prototype captures per state (visual gate sources), from G0
├── checklists/requirements.md
└── tasks.md                        # next: /speckit-tasks (T1336+)
```

### Source Code (touched)

```text
packages/agent-host/src/native-host.ts                        mcpServerPath in relay-started (S1)
packages/contracts/src/agent-tools.ts                         relay-started + diagnostics field (S1)
apps/extension/src/service-worker/agent-runtime.ts            storage.local keep + projection (S1)
apps/extension/src/ui-shared/mcp-setup.ts                     installer-equal texts (S1, new)
apps/extension/src/ui-shared/AttentionMark.tsx, attention.css (S2, new)
apps/extension/src/side-panel/agent/tokens.css, appearance.css, agent.css, SessionCard.tsx, AgentShell.tsx (S2)
apps/extension/src/content-runtime/indicator.ts               corner card values (S2)
apps/extension/src/settings/settings.css, parts.tsx           tokens, Mark → AttentionMark, focus rule (S2)
apps/extension/src/settings/routes.ts, SettingsView.tsx, overview-model.ts (new), Overview.tsx (new),
  sections regrouped, connection/McpSetupActions.tsx (new), settings-keys.ts (S3)
apps/extension/src/side-panel/agent/NotConnected.tsx, agent-panel-keys.ts (S4)
apps/extension/src/locales/en-US.ts, zh-TW.ts                 S3 settings.* keys, S4 agent.* keys
apps/extension/tests/**, tests/contract/locales.contract.test.ts
.claude/skills/verify-hallpass/scripts/states.mjs + features/  047 states (S5)
tests/e2e/packaged/agent-settings-024.spec.ts, agent-panel-shots.spec.ts (S5)
docs/media/*, README.md, CHANGELOG.md, CHANGELOG.zh-TW.md, docs/zh-TW/operations-guide.md (S5)
```

**Structure Decision**: existing layout. The new `ui-shared/` folder holds what both the panel and the
settings bundles import.

## Slices and dispatch (R-624)

| Slice | Content | Depends on | Implementer | Paths |
|---|---|---|---|---|
| G0 | recapture prototype in A2 (R-623) into `design/` + README | — | main | `specs/047-product-retheme/design/` |
| S1 | helper reports `mcpServerPath`; contract fields; worker keeps it in `storage.local` and projects it; `mcp-setup.ts` with installer-equal test | contract file | implementer-sonnet (method settled by R-618) | agent-host `native-host.ts`, contracts `agent-tools.ts`, `agent-runtime.ts`, `ui-shared/mcp-setup.ts`, their tests |
| S2 | palette in four places + `--header-bg`/`--on-*`; palette-047 test; `AttentionMark` and its use in panel and settings `Mark`; header band; corner card; focus rule and note width | G0 | implementer-sonnet (values and rules fixed by R-615/616/620/621) | token CSS files, `agent.css`, `SessionCard.tsx`, `AgentShell.tsx` (order only), `indicator.ts`, `settings.css`, `parts.tsx`, `ui-shared/AttentionMark*`, their tests |
| S3 | settings L2: routes, Overview model and view, tab shell, regrouped sections, `McpSetupActions`, empty-state sentences, appearance block | S1, S2 | implementer (open choice: how `SettingsView` splits into the tab shell and the Overview while the section components and their `data-*` handles stay intact) | `settings/**` except `settings.css` tokens, `settings-keys.ts`, locales (`settings.*` only), settings tests |
| S4 | panel not-connected empty state with copy actions and fallback | S1, S2 | implementer-sonnet | `NotConnected.tsx`, `agent.css` (its block), `agent-panel-keys.ts`, locales (`agent.*` only), NotConnected/shell tests |
| S5 | verify-hallpass 047 states + statements in the feature file; packaged specs for new routes; capture run; `docs/media` retake; README, CHANGELOGs, operations guide | S3, S4 | implementer-sonnet | skill `states.mjs` + features, `tests/e2e/packaged/**`, docs |

Waves:
- **Wave 1**: S1 ∥ S2 in this worktree (two writers in one checkout). They meet only in `ui-shared/`, in
  different files.
- **Wave 2**: S3 ∥ S4, each in its own worktree from the wave-1 integration commit. Both add keys to the two
  locale catalogs (`settings.*` against `agent.*`). Main merges S3, verifies, then merges S4.
- **Wave 3**: S5.
- **Testing**: each slice runs its focused tests. The full suite runs once at the end.

## Acceptance and review

- Acceptance file `.claude/acceptance/spec-047.json`, written at tasks time:
  - `visual` gates (source `design/`, zh-TW):
    - panel conversation with a consent card, sessions, not-connected (path known) × light/dark;
    - corner card acting and menu × light/dark;
    - settings Overview with one item, each of the four tabs, × light/dark;
    - empty fixture Overview, Outside agents, Sites × light/dark.

    Each `check` names S1, S3, S4 or S5 as it applies.
  - `live` gates:
    - the same states in en-US (source spec);
    - not-connected with the path unknown (S5);
    - old addresses (FR-686);
    - "Copy MCP setup" clipboard read-back equal to the installer line, before and after a browser restart
      (SC-310, storage gate);
    - narrow window, tabs reachable and tiles wrap (edge case).
  - `machine` gates: focused tests per slice; palette-047 and contrast (SC-304, SC-305); routes (SC-307);
    the final verification.
  - `review` gate: `code-reviewer` on S1's diff (R1: cross-module compatibility helper ↔ contracts ↔
    worker).
  - `human` gates: the owner's look at the built product, merge, release.
  - An acceptance report page (before, design source, after per state; verdicts; S1-S5 results; uncaptured
    states), with its own gate.
- Planned final verification: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:contract`,
  `npm run snapshot:check` on the finished branch, run once (by `test-analyst`, as the suite takes minutes).

## Complexity Tracking

No constitution violations.
