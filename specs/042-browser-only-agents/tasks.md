# Tasks: Browser-Only Side-Panel Agents and a Shipped Agent List (042)

**Input**: spec.md (FR-588..609, SC-269..275), plan.md (slices S1–S5, U), research.md (R-553..R-567),
data-model.md, contracts/, quickstart.md.

**Tests**: required by the project rule "test first": every behaviour task is preceded by the one focused
failing test that would have caught its absence (marked RED). Run single tests with
`npx vitest run --project <unit|extension-ui|contract> <file>`.

**Slices** (plan.md): S1 contracts (one owner of `packages/contracts/src/{panel-agents,conversation}.ts`);
S3 router queue + tool answers (own worktree, parallel with S1); S2 broker and S4 extension (parallel,
after S1, separate worktrees); S5 removal last; U = Usher repository, outside this repo.

Format: `- [ ] T#### [P?] [US?] (slice) description — file`

## Phase 1: Setup

- [ ] T1127 (main) Write the acceptance file `.claude/acceptance/042-browser-only-agents.json` with the
  gates of plan.md "Acceptance gates" (machine, packaged fake-agent gate, live Usher, live lock probes
  incl. E6, first open, upgrade, review, human) — `.claude/acceptance/042-browser-only-agents.json`
- [ ] T1128 (main) Create integration branch `feature-042-browser-only-agents` from `main` and worktrees
  for S1 and S3; record slice ownership in the handoff — git only

## Phase 2: Foundational — shipped entries (S1, blocks US1–US5)

- [ ] T1129 (S1) RED: entry walk contract test — every entry has id, both-locale names, equal-length
  notes, unique mark, obtain fields per kind, lock kind, continueWith, signIn; a missing field fails
  naming entry and field; `CONVERSATION_AGENTS` equals the entry ids — `tests/contract/panel-agents-042.contract.test.ts`
- [ ] T1130 (S1) Add `packages/contracts/src/panel-agents.ts`: entry schema (data-model.md), `PANEL_AGENT_ENTRIES`
  for the four existing ids: claude-code, hermes (offered) and codex, deepseek (`retired`, route `mcp`),
  `panelAgents()`; the id union stays exactly the current four literals (compile-neutral; Usher's entry
  is T1180); export from the package index — `packages/contracts/src/panel-agents.ts`, `packages/contracts/src/index.ts`
- [ ] T1131 (S1) RED: a stored index entry naming `codex` or `deepseek` parses; a mode
  `agent-review` parses; availability `needs-sign-in` parses; `ToolView.reason` accepts the closed set and
  refuses others — `packages/contracts/src/conversation-042.test.ts`
- [ ] T1132 (S1) In `conversation.ts`: derive `CONVERSATION_AGENTS` from entries; mark
  `CONVERSATION_MODE_FIXED_AGENTS` and `CLAUDE_STRICT_ASK_RULES` deprecated (S2/S4 stop using them, T1172
  deletes them); keep `CONVERSATION_MODES` as parse-only values; add `needs-sign-in` to `CONVERSATION_AVAILABILITIES`; add optional `reason` to the tool view;
  settings `enabled` becomes a partial record ignoring retired ids — `packages/contracts/src/conversation.ts`, `packages/contracts/src/settings.ts`
- [ ] T1133 (S1) Typecheck the whole workspace: S1 must leave it green with no change outside contracts;
  list the per-agent tables still keyed by agent id outside contracts (research R-553) in the S1 report
  so S2 (host) and S4 (extension) each move theirs to the entries

## Phase 2b: Cross-route fixes from M3 (S3, parallel with Phase 2)

- [ ] T1134 [P] (S3) RED: two calls on one tab at once both complete in order; a fifth waiting call is
  `busy/tab-in-flight`; a call waiting > 60 s is `busy/queue-timeout`; stopping the session drops waiting
  calls with the stopped answer; a queued call's bound starts at send — `packages/agent-host/tests/router.test.ts`
- [ ] T1135 (S3) Per-tab FIFO queue in `CallRouter.call` (max 4 waiting, 60 s wait bound, bound timer
  started at send, drop on stop/close); rewrite the tests that pinned the refusal
  (`router.test.ts:50`, `mcp-server.test.ts:457`) — `packages/agent-host/src/router.ts`, `packages/agent-host/tests/mcp-server.test.ts`
- [ ] T1136 [P] (S3) RED: `tabs_create` answers `{tabId, url, title}` — `apps/extension/tests/agent-tools-tabs-042.test.ts`
- [ ] T1137 (S3) Return url and title from the created snapshot; update the `tabs_create` and
  `tabs_context` descriptions (contracts/tool-answers.md) — `apps/extension/src/service-worker/agent-tools/tabs.ts`, `packages/agent-host/src/mcp-server.ts`
- [ ] T1138 (S3) Contract test pinning the new descriptions and answer shape — `tests/contract/agent-tools-042.contract.test.ts`

## Phase 3: US1 — Run a browser task with Usher (P1) 🎯 MVP

**Goal**: Usher offered, installed, signed-in state known, consent only from Hallpass, one mode.
**Independent test**: quickstart "Fake-agent packaged gate" 1–4 and "Live Usher".

- [ ] T1139 [US1] (S2) RED: broker answers a permission request naming `mcp__hallpass__get_page_text`
  (meta) or `hallpass - get_page_text (MCP)` (title) with allow-once and no card event; a request for
  any other tool is answered reject, logged `permission.non-browser`, row reason `not-a-browser-tool` —
  `packages/agent-host/tests/broker-permission-answers-042.test.ts`
- [ ] T1140 [US1] (S2) Implement contracts/permission-answers.md in `onPermission`; remove the
  019 conversation rules (`rules`, `permissionRuleKey`, allow-for-conversation path) — `packages/agent-host/src/broker/conversation.ts`
- [ ] T1141 [US1] (S2) RED: one mode — session/new for each offered entry carries its single launch
  shape; no `session/set_mode` after start; a stored `agent-review` conversation resumes in the single
  shape — `packages/agent-host/tests/broker-single-mode-042.test.ts`
- [ ] T1142 [US1] (S2) Remove `MODE_ALLOW_LIST`, `restartsForMode`, `modeFixedOnceStarted`, live mode
  change and set_mode-after-start; per-entry launch shape — `packages/agent-host/src/broker/conversation.ts`, `packages/agent-host/src/broker/agents.ts`
- [ ] T1143 [US1] (S2) RED: fetched entry with `takesBrowserTools: true` gets the hallpass server and
  readiness `browserTools: available`; Usher readiness runs the status command (fake) and maps "no
  provider" to `needs-sign-in` with the entry's next step, a timeout (10 s) to `needs-sign-in` with
  "could not check" — `packages/agent-host/tests/broker-usher-readiness-042.test.ts`
- [ ] T1144 [US1] (S2) Broker: `AGENT_DESCRIPTIONS` becomes a lookup over entries + host hooks; fetched
  branch honours `takesBrowserTools`; Usher status readiness (names only, never logs output beyond
  provider names) — `packages/agent-host/src/broker/agents.ts`, `packages/agent-host/src/broker/commands.ts`
- [ ] T1145 [P] [US1] (S2) Usher-specific broker paths (fetched with browser tools, status readiness,
  continue with load) exercised through a test-only injected entry, since the real Usher entry waits for
  U6 (T1180) — `packages/agent-host/tests/broker-fetched-entry-042.test.ts`
- [ ] T1146 [US1] (S2) RED: panel agents are handed only the hallpass server even when the owner's
  extra-server list ticks them (FR-609); the list file is not written — `packages/agent-host/tests/broker-no-extra-servers-042.test.ts`
- [ ] T1147 [US1] (S2) Stop passing `sessionServersFor` extras to panel sessions; keep the list file
  read path for nothing else — `packages/agent-host/src/broker/conversation.ts`, `packages/agent-host/src/broker/panel-mcp-servers.ts`
- [ ] T1148 [US1] (S2) RED: failed hallpass tool result `{"outcome":"busy","reason":"queue-timeout"}`
  becomes a tool row with reason `queue-timeout`; unknown reasons map to `other` — `packages/agent-host/tests/broker-tool-reason-042.test.ts`
- [ ] T1149 [US1] (S2) Pass the mapped reason into the tool view in `showTool` — `packages/agent-host/src/broker/conversation.ts`
- [ ] T1150 [P] [US1] (S4) RED: panel agent menu lists the offered entries with entry names and marks;
  no mode menu; a `needs-sign-in` agent shows the entry's next step before the first message
  (FR-593); a failed row shows its reason words — `apps/extension/tests/side-panel-agents-042.test.tsx`
- [ ] T1151 [US1] (S4) Side panel reads entries: `agent-choice.ts`, `agent-mark.ts`, `AgentMenu.tsx`,
  `ConversationTab.tsx`, `FirstUseCard.tsx`, `MessageList.tsx`, `ConversationDrawer.tsx`,
  `broker-words.ts`; remove `ModeMenu.tsx` and the allow-for-conversation button; tool row reason —
  `apps/extension/src/side-panel/agent/**`
- [ ] T1152 [US1] (S4) Locales: agent names/notes removed from locale files (now in entries); new
  neutral strings (needs-sign-in, reasons, not-a-browser-tool, retired explanation, MCP-route link);
  key lists updated — `apps/extension/src/locales/{en-US,zh-TW}.ts`, `apps/extension/src/side-panel/agent-panel-keys.ts`, `apps/extension/src/settings/settings-keys.ts`
- [ ] T1153 [US1] (S2) Fake agent scenarios: usher-shaped permission requests, non-browser request,
  parallel same-tab calls — `tests/harness/fake-acp-agent.ts`

## Phase 4: US2 — Claude Code locked (P1)

**Goal**: the panel's Claude Code has only the browser tools, whatever the owner's settings say.
**Independent test**: quickstart "Lock probes" (live) and the unit tests below.

- [ ] T1154 [US2] (S2) RED: session/new and session/load for claude-code carry
  `_meta.claudeCode.options {tools: [], strictMcpConfig: true}` and no ask rules — `packages/agent-host/tests/broker-claude-lock-042.test.ts`
- [ ] T1155 [US2] (S2) Implement the lock `_meta` in `sessionMeta` — `packages/agent-host/src/broker/conversation.ts`
- [ ] T1156 [US2] (S2) RED: Claude Code below the entry's `minVersion` (2.1.330) or with an unreadable
  version is `version-problem` "update Claude Code" and is not launched (FR-590) — `packages/agent-host/tests/broker-claude-version-floor-042.test.ts`
- [ ] T1157 [US2] (S2) Read the Claude Code version in readiness and enforce the floor — `packages/agent-host/src/broker/agents.ts`
- [ ] T1158 [US2] (S2) RED: Hermes runs with one managed layer containing
  `platform_toolsets.acp: ["no_mcp"]`; no strict/agent-review layers — `packages/agent-host/tests/broker-hermes-lock-042.test.ts`
- [ ] T1159 [US2] (S2) One Hermes managed layer — `packages/agent-host/src/broker/agent-launch-settings.ts`

## Phase 5: US3 — First open picks an agent that works (P2)

**Independent test**: quickstart "First open" three states.

- [ ] T1160 [P] [US3] (S4) RED: first-run seeding picks claude-code if ready, else usher if ready, else
  none (setup card); a later choice is kept — `apps/extension/tests/agent-choices-042.test.ts`
- [ ] T1161 [US3] (S4) Seeding order in `agent-choices.ts`; `startingAgent` uses entries — `apps/extension/src/service-worker/agent-choices.ts`, `apps/extension/src/side-panel/agent/conversation/agent-choice.ts`
- [ ] T1162 [US3] (S4) RED + implement the setup card with both routes and their next steps when no
  agent is ready — `apps/extension/tests/setup-card-042.test.tsx`, `apps/extension/src/side-panel/agent/conversation/SetupCard.tsx`

## Phase 6: US4 — A user of a removed agent is not stranded (P2)

**Independent test**: quickstart "Upgrade" and fake-gate 5.

- [ ] T1163 [US4] (S2) RED: resuming a conversation whose entry is retired answers `agent-retired`
  without reading a description — `packages/agent-host/tests/broker-retired-resume-042.test.ts`
- [ ] T1164 [US4] (S2) Retired guard in `resolveLaunch` and the resume path — `packages/agent-host/src/broker/commands.ts`, `packages/agent-host/src/broker/conversation.ts`
- [ ] T1165 [US4] (S2) RED: with `conversations.json` missing and a newest `conversations.json.bad-*`
  that parses, the broker restores it and logs `index.restored`; an unparseable one is left — `packages/agent-host/tests/broker-index-restore-042.test.ts`
- [ ] T1166 [US4] (S2) Restore in `index-store.ts` — `packages/agent-host/src/broker/index-store.ts`
- [ ] T1167 [P] [US4] (S4) RED: a retired conversation shows no messages and no loading state, no composer, the explanation
  and the MCP-route link — `apps/extension/tests/retired-conversation-042.test.tsx`
- [ ] T1168 [US4] (S4) Retired conversation view — `apps/extension/src/side-panel/agent/conversation/ConversationTab.tsx`
- [ ] T1169 [P] [US4] (S4) RED + implement settings page: agent cards from offered entries; no Codex
  and DeepSeek cards, an MCP-route note naming them; extra-servers section removed with a pointer to
  the MCP route (FR-609) — `apps/extension/tests/settings-agents-042.test.tsx`, `apps/extension/src/settings/**`

## Phase 7: US5 — Adding a shipped agent is one entry (P3)

**Independent test**: SC-271 contract test.

- [ ] T1170 [US5] (S4) RED + implement: a contract test that fails when any shipped source outside
  `panel-agents.ts` and `packages/agent-host/agents/<id>/` names an offered entry id (allowlist: tests,
  specs, docs) — `tests/contract/panel-agents-one-place-042.contract.test.ts`
- [ ] T1171 [US5] (S4) Test-only entry injection: the panel and settings page render a fake entry's
  names in both locales and launch it through the test seam — `apps/extension/tests/fake-entry-042.test.tsx`

## Phase 8: Removal (S5, after S2 and S4 merge)

- [ ] T1172 (S5) Remove `packages/agent-host/agents/codex/` and `…/deepseek/`, the Codex app-server shim
  and env, DeepSeek launch settings, `DOWNLOAD_SIZE` codex/deepseek, `.av-codex`; keep retired entries —
  file list from the S2/S4 reports
- [ ] T1173 (S5) Rewrite or delete tests that pin four agents (contract: release, qa-package,
  public-files, agent-conversation-019/021, agent-tools-013, agent-link-frames; ~90 unit files) so each
  still tests a live behaviour; deleted tests named in the commit message — `tests/**`, `packages/**/tests`, `apps/extension/tests/**`
- [ ] T1174 (S5) README: panel agents section (Claude Code locked, Hermes locked, Usher) and an MCP-route
  section for Codex, DeepSeek and others; release-notes draft — `README.md`, `docs/release-notes-draft-042.md`

## Phase 8b: Usher entry (S6, after S2 + S4 merge and U6)

- [ ] T1180 (S6) Add the `usher` entry (fetched, pinned published version, `browser-only-by-build`,
  continue with load, `usher-status` sign-in) and `packages/agent-host/agents/usher/` with `package.json` +
  `package-lock.json` from the published version; the only other changes allowed are tests; this slice is
  the SC-271 proof (T1170 must stay green) — `packages/contracts/src/panel-agents.ts`, `packages/agent-host/agents/usher/`
- [ ] T1181 (S6) First-open order with Usher present (claude-code, then usher) — `apps/extension/tests/agent-choices-042.test.ts`

## Phase 9: Polish and verification

- [ ] T1175 (main) Merged-branch machine suite: typecheck, `npm test`, build, `test:contract`,
  `snapshot:check`
- [ ] T1176 (main) Packaged fake-agent conversation gate per offered entry (quickstart 1–5)
- [ ] T1177 (main) `code-reviewer` and `architecture-reviewer` on the combined diff (R2); dispositions
- [ ] T1178 (owner + main) Live: Usher run (needs U1, U6), lock probes per agent on the owner's real
  profile and subscription (E6, SC-269), injection fixture (SC-270), first open (SC-272), upgrade (SC-273)
- [ ] T1179 (main) Coverage file results filled; spec change log; release is the owner's decision

## U: Usher repository prerequisites (outside this repo)

- [ ] U1 `usher status --json`: providers with a usable credential, names only (R-559)
- [ ] U2 Serve ACP before the model runtime is created; await it in session/new (R-564)
- [ ] U3 Sign-ins limited to API keys and Sign in with ChatGPT as "Usher" (D-042-6)
- [ ] U4 Retry and context compaction (Usher issue #10)
- [ ] U5 A default model
- [ ] U6 Publish the pinned version to npm and make the repository public — owner approval at the time

## Dependencies

- Phase 1 → Phase 2 (S1) → Phases 3–7 (S2 and S4 in parallel worktrees) → Phase 8 (S5) → Phase 9.
- Phase 2b (S3) runs beside Phase 2; it merges before Phase 9. S3 touches `mcp-server.ts` descriptions
  and `router.ts`; S2 must not edit those files.
- US1 needs Phase 2; US2 needs Phase 2 and T1142 (single launch shape); US3 needs T1144 readiness; US4 needs
  Phase 2; US5 needs S4's entry reading.
- T1180, T1181 and the Usher part of T1178 wait on U6; everything else runs with the fake agent through the
  test seam. S1 is compile-neutral (current four ids), so S2 and S4 can each move their own per-agent
  tables to the entries without touching the other's files; S5 deletes the deprecated exports.

## Parallel examples

- S1 (T1129–T1133) and S3 (T1134–T1138) at once, separate worktrees.
- After S1: S2 (T1139–T1149, T1153–T1159, T1163–T1166) and S4 (T1150–T1152, T1160–T1162, T1167–T1171) at once.

## Implementation strategy

MVP = Phase 2 + US1 + US2 (locked Claude Code and Hermes, Hallpass-owned consent, one mode, Usher behind
the fake until U6). US3–US5 and the removal complete the release. Nothing ships until T1175–T1178 pass and
the owner decides the release.
