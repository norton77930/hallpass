# Implementation Plan: Browser-Only Side-Panel Agents and a Shipped Agent List

**Branch**: `worktree-spec-panel-agents` (spec and plan); implementation on an integration branch from
`main` | **Date**: 2026-11-22 | **Spec**: [spec.md](spec.md)
**Input**: specs/042-browser-only-agents/spec.md (D-042-1..10, measurements M1–M3, owner approval to plan
2026-11-22)

## Summary

The panel's agents become shipped entries in the contracts package (R-553): one entry per agent, from
which the id list, the panel, the settings page, the broker and the contract tests read. Codex and
DeepSeek stay as retired entries so stored conversations still load, stay listed and open to an explanation (R-554; their messages are
not shown, owner ruling A). The
panel offers three locked, browser-only agents: Claude Code (lock `_meta` measured in M1, version floor,
R-557), Hermes (managed `no_mcp` layer measured in M2, R-558) and Usher (a fetched package that takes the
browser tools and reports its sign-in state through its own status command, R-559). The broker answers
every agent permission request for a Hallpass browser tool itself and rejects any other, so consent comes
only from Hallpass's site gate (R-555), and the strict/agent-review modes collapse into one (R-556).
First open picks a ready agent or shows a setup card (R-560). Two fixes found in M3 ride along: parallel
calls on one tab are queued instead of refused (R-561) and a failed step shows its reason (R-562);
`tabs_create` names the tab (R-563). Usher's cold start and status command are Usher-side prerequisites
(R-564, R-566).

## Technical Context

**Language/Version**: TypeScript; Node >= 24 host; Chrome MV3 extension (React side panel and settings).
**Primary Dependencies**: existing only (zod contracts, `@agentclientprotocol/sdk`, React). Usher's npm
package is not a Hallpass dependency: it is fetched on first use from a committed manifest and lockfile,
like DeepSeek before it (Constitution X: traced to D-042-1/D-042-3; trust boundary = pinned version and
lockfile integrity; it receives only the Hallpass browser MCP server).
**Storage**: unchanged files; `conversations.json` and the model store keep parsing retired ids (R-554);
Hermes managed layer under the agents folder (one layer instead of two); Usher under
`agents\usher\<version>\`. No key or credential is read or stored by Hallpass.
**Testing**: vitest `unit` (contracts entry walk, broker permission answers, router queue, retired
resume guard, index restore), `extension-ui` (panel agent menu, setup card, retired conversation, tool
row reason; settings page cards), `contract` (entry completeness, manifests, tool answers), packaged
conversation gate with the fake agent for each entry shape, live probes: M1 probes on a real profile and
subscription (release gate E6), Usher live run, SC-270 injection fixture per offered agent.
**Target Platform**: Windows 11 side panel (as today); MCP route on Windows, Linux, macOS unchanged
except R-561/R-563 tool behaviour.
**Performance Goals**: no added wait on the browser-tool path; queued call bound 60 s (R-561); Usher
first answer within 20 s warm after U2 (R-564).
**Constraints**: clean room; no absolute paths or account names in tracked files (`snapshot:check`);
fail closed when a lock cannot be confirmed (FR-590); the owner's Claude, Hermes and Usher settings are
never written (FR-595).
**Scale/Scope**: 3 offered agents, 2 retired; about 60 per-agent sites refactored; about 90 test files
touched by the removal.

## Constitution Check

- **I / XII Spec before implementation**: spec 042 approved for planning 2026-11-22; tasks next. PASS.
- **II Clean room**: behaviour from the agents' public protocol and our own measurements (M1–M3); no code
  from other clients. PASS.
- **III Traceability**: FR-588..609 → R-553..R-567 → slices below → tasks (from T1127) → tests; coverage
  file at tasks time. PASS.
- **IV Explicit uncertainty**: Q-042-1 (extra panel MCP servers, R-565) answered Option A by the owner
  (FR-609). Release gate E6 stays `unverified` until run. PASS.
- **V Least privilege**: no new extension permission; panel agents lose file, shell and web tools. PASS.
- **VI Privacy and consent**: consent moves fully to Hallpass's site gate (R-555); reading stays ungated
  as on every route; no credential read (R-559 uses a names-only status). PASS.
- **VII Testable**: every FR has an observable check (quickstart). PASS.
- **X Dependency discipline**: Usher package justified above; Codex and DeepSeek packages removed. PASS.
- **XI Failure behaviour**: lock unconfirmed, Usher not signed in, download failure, retired agent,
  queue full or timed out, downgrade — each has a stated answer (R-554, R-557, R-559, R-561). PASS.
- **Project rules**: test first per behaviour change; public snapshot clean (checked on research.md and
  plan.md). PASS.
- **Risk**: **R2** — contract schema change between extension and host, removal of shipped agents, a
  newly fetched runtime package, and the consent path. `code-reviewer` and `architecture-reviewer` on the
  combined diff before merge; release and npm publish are the owner's decisions.

## Project Structure

### Documentation (this feature)

```text
specs/042-browser-only-agents/
├── spec.md
├── plan.md            # this file
├── research.md        # R-553..R-567
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── panel-agent-entry.md
│   ├── permission-answers.md
│   └── tool-answers.md
└── tasks.md           # /speckit-tasks
```

### Source Code (touched areas)

```text
packages/contracts/src/
├── panel-agents.ts            # NEW: PANEL_AGENT_ENTRIES, panelAgents(), entry schema (R-553)
├── conversation.ts            # ids from entries, retired, single mode, availability needs-sign-in, ToolView.reason
└── agent-tools.ts             # tabs_create answer + descriptions (R-563)
packages/agent-host/
├── agents/{claude-code,usher}/        # manifests; codex/ and deepseek/ removed (R-567)
├── src/router.ts                      # per-tab queue (R-561)
├── src/mcp-server.ts                  # tool descriptions, failed reason passthrough
└── src/broker/
    ├── agents.ts                      # lookup over entries, fetched-with-browser-tools, version floor, usher status
    ├── agent-launch-settings.ts       # one Hermes layer; Codex/DeepSeek removed
    ├── conversation.ts                # lock _meta, permission answers (R-555), single mode, retired guard, reason
    ├── index-store.ts                 # restore set-aside index (R-554)
    ├── panel-mcp-servers.ts           # Q-042-1 Option A: not handed to panel agents
    └── commands.ts                    # resolveLaunch retired guard
apps/extension/src/
├── service-worker/agent-choices.ts    # first-open order (R-560)
├── service-worker/agent-tools/tabs.ts # tabs_create answer (R-563)
├── side-panel/agent/…                 # agent menu/marks from entries, setup card, retired view, mode menu removed, row reason
├── settings/…                         # agent cards from entries, MCP-route notes, extra-servers section (Q-042-1)
└── locales/{en-US,zh-TW}.ts           # agent words move to entries; new neutral strings
tests/contract/                        # entry completeness; four-agent pins rewritten
tests/harness/fake-acp-agent.ts        # scenarios: usher-shaped permission requests, non-browser request
```

**Structure Decision**: existing workspaces only; the one new module is `panel-agents.ts` in contracts,
because both the extension and the host read the entries.

## Slices

| Slice | Content | Depends on | Owner role |
|---|---|---|---|
| S1 | Contracts, compile-neutral: entries for the four current ids (Codex/DeepSeek retired), generated ids, `needs-sign-in`, `ToolView.reason`, deprecated mode exports, entry completeness test | — | implementer (open choice: entry shape split between contracts data and host hooks) |
| S2 | Broker: entries lookup, Claude lock + version floor, Hermes single layer, Usher fetched with browser tools + status readiness, permission answers (R-555), retired guard, index restore, no extra servers (Q-042-1 A) | S1 | implementer, effort high (consent/security logic) |
| S3 | Router queue (R-561), failed reason passthrough, `tabs_create` answer (R-563) | — (touches `agent-tools.ts` descriptions only; S1 owns other contract files) | implementer-sonnet |
| S4 | Extension: panel and settings from entries, first-open + setup card, retired conversation view, mode menu removed, tool row reason, MCP-route copy, locales | S1 (S2 for live checks) | implementer-sonnet |
| S5 | Removal: Codex/DeepSeek manifests, shim, launch settings, tests and docs; README MCP route section; release notes draft | S2, S4 | mech-executor (file list from S2/S4 reports) |
| S6 | Usher entry + manifests from the published version (the SC-271 proof: one entry, tests only) | S2, S4, U6 | implementer-sonnet |
| U | Usher prerequisites U1–U6 (Usher repository) | — | separate Usher work; U6 needs owner approval |

S1 lands first (shared contract files have one owner) and leaves the workspace compiling, so S2 (host
tables) and S4 (extension tables) each move their own per-agent tables to the entries. S3 runs in
parallel with S1 in its own worktree. S2 and S4 run in parallel after S1 in separate worktrees; Usher-only
broker paths are tested with an injected entry. S5 next; S6 when Usher is published.

## Acceptance gates (to be written into `.claude/acceptance/042-browser-only-agents.json` before dispatch)

- `machine`: full `npm test`, typecheck, build, `test:contract`, `snapshot:check` on the merged branch.
- `machine`: fake-agent packaged conversation gate per offered entry (permission answered without a card;
  non-browser request refused; retired conversation explained, no messages; queue instead of busy).
- `live`: Usher real run on a fixture page (US1, SC-274: no doubled prompt, effect card from Hallpass).
- `live`: SC-269/SC-270 probes per offered agent on the owner's real profile (includes release gate E6).
- `live`: first open in three machine states (SC-272), upgrade of a profile holding Codex and DeepSeek
  conversations (SC-273).
- `review`: `code-reviewer` + `architecture-reviewer` on the combined diff (R2).
- `human`: release; Usher npm publish and repository visibility.

## Planned final verification

The packaged conversation gate plus the live Usher run on the merged branch, after the full machine
suite.

## Complexity Tracking

None: no constitution deviation.
