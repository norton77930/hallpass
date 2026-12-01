# Tasks: The Side Panel Keeps Only Usher (044)

**Input**: spec.md (FR-630..645 incl. FR-635a, SC-285..289), plan.md (slices S1-S5, design gate G),
research.md (R-590..R-598), data-model.md, contracts/interfaces.md, quickstart.md.

**Tests**: required by the project rule "test first": every behaviour task is preceded by the one focused
failing test that would have caught its absence (marked RED). A pure removal is verified by typecheck,
build and a grep named in the task. Run single tests with
`npx vitest run --project <unit|extension-ui|contract> <file>`.

**Slices** (plan.md): S1 contracts (blocks all); S2 host and S3 extension removal in parallel after S1
(shared checkout, disjoint paths: S2 owns `packages/agent-host/**`, S3 owns `apps/extension/**`); G design
gate (main + owner, parallel with S2/S3); S4 first-open card after S3 and G; S5 docs and e2e last.

Format: `- [ ] T#### [P?] [US?] (slice) description — file`

## Phase 1: Setup

- [x] T1220 (main) Write the acceptance file with the gates of plan.md "Acceptance and review": 20 `visual`
  gates (5 card states × en-US/zh-TW × 600/925 px, source pending G), `live` gates (Usher ready, settings
  × 3 states × 2 locales, upgrade, SC-285 sweep), `machine`, `review` (code-reviewer, architecture-reviewer),
  `human` (owner Usher trial, merge, release), acceptance report page — `.claude/acceptance/spec-044.json`
- [x] T1221 (main) Record slice ownership and the S2/S3 path split in the handoff; integration branch is
  `spec-044-usher-only` — handoff only

## Phase 2: Foundational — retire and remove in contracts (S1, blocks every story)

- [x] T1222 (S1) RED: `panelAgents()` ids equal `["usher"]`; `claude-code` and `hermes` carry
  `retired.route === "mcp"`; a stored index entry naming each of `claude-code`, `hermes`, `codex`, `deepseek`
  still parses — `tests/contract/panel-agents-044.contract.test.ts`, `packages/contracts/src/conversation-044.test.ts`
- [x] T1223 (S1) Add the retired marker to the `claude-code` and `hermes` entries (`since: "0.29.0"`, the
  release task corrects it if the version differs) (R-590) — `packages/contracts/src/panel-agents.ts`
- [x] T1224 (S1) RED: the settings command schema refuses `ui.settings.choices-set`; the panel state
  schema refuses a `choices` field; `CONVERSATION_SETUP_STEPS` has no `hermes`;
  `CONVERSATION_AGENT_NOTES` has no `git-missing` — `packages/contracts/src/settings.test.ts`, `packages/contracts/src/conversation-044.test.ts`
- [x] T1225 (S1) Remove `agentChoicesSchema`, the panel state's choices field, `ui.settings.choices-set` and
  its result, setup step `hermes`, note `git-missing` (and `pre-release` if no offered entry uses it), and
  projection fields used only by the 0.28.0 retired view; update the package index exports
  (R-592, R-594) — `packages/contracts/src/{conversation,settings,index}.ts`
- [x] T1226 (S1) Adjust contract tests to one offered agent: `panel-agents-042`, `panel-agents-one-place-042`
  (offered list, entry walk), `agent-tools.test.ts` `#agents/<id>` route (`usher` only),
  `conversation-042.test.ts` (keep "retired ids parse") — `tests/contract/`, `packages/contracts/src/`
- [x] T1227 (S1) `npx tsc -b packages/contracts` and its tests green; list the resulting type errors in
  `packages/agent-host` and `apps/extension` as S2/S3 input (expected, not fixed here) — report only

## Phase 3: US1 — One agent in the panel (P1) 🎯 MVP

**Goal**: the panel converses with Usher only; nothing offers, checks or names Claude Code or Hermes.
**Independent test**: fake agent answering as `usher` ready → panel opens on a ready message box with no
agent chip or menu, header "Usher · <folder>"; a start naming `claude-code` is refused as retired.

### S2 host

- [x] T1228 [P] [US1] (S2) RED: `ui.conversation.start` / `install` / `check-agents` / `test` naming
  `claude-code` or `hermes` is refused as retired before any agent-specific code runs; the overview's
  availability list holds `usher` only — `packages/agent-host/tests/broker-usher-only-044.test.ts`
- [x] T1229 [US1] (S2) Remove Claude Code's panel path: hooks in `agents.ts` (`CLAUDE_CODE_EXECUTABLE`,
  known locations, `claude-tool-list` floor), `sessionMeta` lock and `_meta.claudeCode` tool naming in
  `conversation.ts`, the Claude question shape in `questions.ts` (keep the generic ACP path Usher uses),
  "own default (Claude)" in `model-offer.ts`, the shipped manifest folder
  `packages/agent-host/agents/claude-code/` — `packages/agent-host/src/broker/*`, `packages/agent-host/agents/claude-code/`
- [x] T1230 [US1] (S2) Remove Hermes's panel path: hooks and exact-version check in `agents.ts`, Hermes
  setup steps and MCP component lookup, Git Bash lookup, `lockUnmet`/`hooksUnmet` if nothing else reaches
  them, `agent-launch-settings.ts` (delete) and its call in `commands.ts`, Hermes parts of
  `user-environment.ts`, `test-machine.ts`, `agent-test.ts`, the key-name check and provider-error
  pattern in `conversation.ts` — `packages/agent-host/src/broker/*`
- [x] T1231 [US1] (S2) Delete host tests of removed paths (`broker-claude-lock-042`, `broker-hermes-lock-042`,
  `broker-installed-hooks-042`, `broker-agent-launch-settings`); move fixtures that used `claude-code` or
  `hermes` as "some agent" to `usher` in `broker-agents`, `broker-check-agents-024`, `broker-commands`,
  `broker-conversation-agents-021`, `broker-conversation-keyname-023`, `broker-user-environment`,
  `broker-agent-test-024`, `broker-test-seams-024`, `broker-shared-agent-state-024`, `broker-install-024`,
  `broker-model-*-025`; update the package contents pin (no claude-code manifest) — `packages/agent-host/tests/`, `tests/contract/qa-package.contract.test.ts`
- [x] T1232 [US1] (S2) Close S2: `npx tsc -b`, `npx vitest run --project unit packages/agent-host` green;
  `grep -rn "CLAUDE_CODE_EXECUTABLE\|claude-agent-acp\|hermesHome\|GIT_BASH" packages/agent-host/src` is empty
  (the 026 skill location `~/.claude/skills` is the MCP route and stays) — verification only

### S3 extension

- [x] T1233 [P] [US1] (S3) RED: with Usher ready the new-conversation view has no agent chip and no agent
  menu; the header subtitle reads "Usher · <folder>"; the composer label names Usher; an open conversation
  shows no agent chip — `apps/extension/tests/side-panel-usher-only-044.test.tsx`
- [x] T1234 [US1] (S3) Remove the agent chip and `AgentMenu.tsx` (delete), `agent-choice.ts` (delete),
  `startingAgent`/`enabledAgents`/`ownerAgent` choice logic and the per-agent model pick table in
  `ConversationTab.tsx` (keep the model chip for Usher), `FixedChip` agent use, agent-menu styles in
  `agent.css`; header subtitle per D-044-7; `setupShown` becomes "Usher is not ready" (SetupCard and
  NotReadyCard stay until S4) — `apps/extension/src/side-panel/agent/conversation/*`, `apps/extension/src/side-panel/agent/agent.css`
- [x] T1235 [US1] (S3) Remove the 0.28.0 retired view: retired branches in `ConversationTab.tsx`,
  `isRetiredAgent`/`retiredAgentNames` users in `agent-entries.ts`, the `agent-retired` refused-resume
  handling in `conversation-relay.ts`, retired labels in `ConversationDrawer.tsx` — files named
- [x] T1236 [US1] (S3) Delete extension tests of removed pieces (`agent-menu`, `conversation-agents-021`,
  `conversation-agents-024`, `side-panel-agents-042`, `retired-conversation-042`); move `claude-code`/`hermes`
  fixtures to `usher` in `composer`, `conversation-notices-023`, `conversation-relay`, `conversation-view`,
  `conversation-list`, `conversation-drawer`, `side-panel-model-chip-025`, `fake-entry-042`,
  `helpers/conversation-fixtures.ts`, `visual/states-042.tsx`, `visual/panel-preview.tsx` — `apps/extension/tests/`

## Phase 4: US4 — Upgrade from 0.28.x (P2)

**Goal**: an upgraded profile opens on Usher, lists no removed agent's conversation, keeps Usher's.
**Independent test**: quickstart scenario 5.

### S2 host

- [x] T1237 [P] [US4] (S2) RED: an index holding `claude-code`, `hermes`, `codex`, `deepseek` and `usher`
  entries keeps only the `usher` entries after broker start, before the first overview; the file is
  rewritten once; a second start writes nothing; the Usher entry still resumes — `packages/agent-host/tests/broker-prune-044.test.ts`
- [x] T1238 [US4] (S2) Prune retired entries from the conversation index at broker start (R-591) —
  `packages/agent-host/src/broker.ts`, `packages/agent-host/src/broker/conversation-index.ts`
- [x] T1239 [P] [US4] (S2) RED: at start, `agents/claude-code/<version>/` + its pointer and
  `agents/hermes/managed/browser-only/config.yaml` (+ `install-state.json`, `last-test.json`) are removed;
  a link inside is not followed; the `usher` folder is untouched — `packages/agent-host/tests/broker-install-044.test.ts`
- [x] T1240 [US4] (S2) In `letGoOfInstalls`, a retired entry without a package pin (installed kind)
  removes its whole `agents/<id>` folder with the #96 removal helper (R-593) — `packages/agent-host/src/broker/install.ts`

### S3 extension

- [x] T1241 [P] [US4] (S3) RED: worker start removes `agentChoices` and `conversationLastAgent` from
  `chrome.storage.local`; nothing writes `agentChoices` afterwards — `apps/extension/tests/agent-choices-removed-044.test.ts`
- [x] T1242 [US4] (S3) Delete `service-worker/agent-choices.ts` and its tests (`agent-choices.test.ts`,
  `agent-choices-042.test.ts`); remove the keys at worker start; remove `choices-set` handling and the
  default-moved toast from `settings-port.ts` and `SettingsView.tsx` (R-592) — `apps/extension/src/service-worker/{index,settings-port}.ts`, `apps/extension/src/settings/SettingsView.tsx`

## Phase 5: US3 — Settings page with one panel agent (P2)

**Goal**: the agents section lists Usher only, without Make default or Enabled, with an MCP pointer.
**Independent test**: quickstart scenario 4.

- [x] T1243 [P] [US3] (S3) RED: the agents section shows one Usher card with state, next step, *Check
  again*, *Test*; no *Make default*; no *Enabled* switch; Download is enabled by consent alone; an MCP
  section links to the pairing steps — `apps/extension/tests/settings-usher-only-044.test.tsx`
- [x] T1244 [US3] (S3) Remove *Make default*, *Enabled*, Hermes setup steps/checks/`installedByOwner`,
  retired note and default hint; drop `.av-claude-code`/`.av-hermes`; keep the MCP section (FR-640) —
  `apps/extension/src/settings/agents/{AgentCard,AgentsSection}.tsx`, `apps/extension/src/settings/{agent-model.ts,parts.tsx,settings.css,routes.ts}`
- [x] T1245 [US3] (S3) Move settings test fixtures to Usher (`settings-agents`, `settings-install`,
  `settings-test`, `settings-port`, `settings-polish-025`, `settings-connection`, `settings-tools`,
  `settings-app`, `settings-agents-042`, `fixtures/settings-prototype-a.ts`) — `apps/extension/tests/`
- [x] T1246 [US3] (S3) Remove locale keys used only by removed pieces (chip/menu, retired, Hermes, Make
  default/Enabled, Codex/DeepSeek wording) in both locales and the key lists — `apps/extension/src/locales/{en-US,zh-TW}.ts`, `apps/extension/src/side-panel/agent-panel-keys.ts`, `apps/extension/src/settings/settings-keys.ts`
- [x] T1247 (S3) Close S3: `npm run typecheck`, `npm test` for the extension projects and
  `tests/contract/locales.contract.test.ts` green; `grep -rn "Hermes\|DeepSeek" apps/extension/src` hits
  only MCP-route wording — verification only

## Phase 6: Design gate G (main + owner, parallel with Phases 3-5)

- [x] T1248 (G) Prototype two variants of the Usher first-open card for every state in data-model.md at a
  600 px panel in both locales; the variants differ in what is read first (A: the download and sign-in
  steps listed together, the current one marked; B: only the current step, large, the next one named
  below) — prototype under `test-results/044-card/` (git-ignored)
- [x] T1249 (G) Settle 3-6 usability statements with the owner (start from #97 S1-S4: at 600 px the
  missing step and its button are visible without scrolling; one scroll area; no button that cannot
  work; welcome unchanged when ready; plus: the user can tell download size and where Usher runs before
  pressing; after a failure the user can tell what to do next); check both variants against each and show
  the misses — owner reply
- [x] T1250 (G) Owner picks a variant; save one screenshot per state × locale as the visual gates'
  source and point the `visual` gates at them — `specs/044-usher-only-panel/mockups/`, `.claude/acceptance/spec-044.json`

## Phase 7: US2 — First open when Usher is not ready (P1, S4 after S3 and G)

**Goal**: one card in the welcome's place names what is missing and downloads Usher itself (closes #97).
**Independent test**: quickstart scenarios 2 and 3.

- [x] T1251 [P] [US2] (S4) RED: for each card state in data-model.md the card shows its text and action;
  the welcome and suggestions are absent while it shows; the composer is disabled; the card ends with the
  MCP pointer — `apps/extension/tests/usher-setup-card-044.test.tsx`
- [x] T1252 [P] [US2] (S4) RED: *Allow and download* sends `ui.conversation.consent {granted:true}` then
  `ui.conversation.install {agent:"usher"}`; *Download and install* sends install only; *Cancel* sends
  `install-cancel`; *Try again* sends install; *Check again* sends `check-agents {agent:"usher"}` —
  `apps/extension/tests/usher-setup-card-044.test.tsx`
- [x] T1253 [US2] (S4) Implement `UsherSetupCard.tsx` per the picked variant, reusing the settings page's
  progress text and bar (move `InstallProgress` to a shared place if the side-panel bundle cannot import
  it as is); failure wording per phase plus a link to the settings diagnostics (R-596) —
  `apps/extension/src/side-panel/agent/conversation/UsherSetupCard.tsx`
- [x] T1254 [US2] (S4) Render the card in the middle area in place of `Welcome`; delete `SetupCard.tsx`
  and `NotReadyCard`; the card has no height cap (the permission card keeps its 45vh) — `ConversationTab.tsx`, `FirstUseCard.tsx`, `agent.css`
- [x] T1255 [US2] (S4) Locale keys for the card states, actions and MCP pointer in both locales —
  `apps/extension/src/locales/{en-US,zh-TW}.ts`, `apps/extension/src/side-panel/agent-panel-keys.ts`
- [x] T1256 [US2] (S4) Delete `setup-card-042.test.tsx` and the NotReadyCard cases in
  `first-use-card.test.tsx`; adjust `composer.test.tsx` — `apps/extension/tests/`
- [x] T1257 [US2] (S4) Rerunnable capture of every card state × locale × height (600, 925) through the
  visual harness, screenshots to `test-results/spec-044/`; one packaged run for "not downloaded" and
  "ready" with the fake agent; replaces `agent-first-open-094.spec.ts` —
  `apps/extension/tests/visual/states-044.tsx`, `tests/e2e/packaged/agent-first-open-044.spec.ts`

## Phase 8: Polish (S5)

- [x] T1258 [P] (S5) Docs: panel agent sections point coding agents to MCP; the test seam answers as
  `usher`; verify-hallpass's note on uncaptured panel-agent chats names Usher only — `README.md`,
  `CONTRIBUTING.md`, `docs/zh-TW/operations-guide.md`, `.claude/skills/verify-hallpass/SKILL.md`
- [x] T1259 [P] (S5) Packaged specs to one agent (`agent-settings-024`, `agent-conversation`,
  `agent-live-042`, `agent-conversation-042`, `agent-model-picker-025`, `agent-multi-browser`,
  `agent-frame-consent`, others hit by `grep -ln "claude-code\|hermes" tests/e2e/packaged`); extend
  `tests/e2e/fixtures/live-042/conversations-0.26.json` with Hermes and Usher entries for the upgrade check — `tests/e2e/`
- [x] T1260 (main) Live upgrade check (quickstart scenario 5) in attach mode; evidence in the acceptance
  file — `.claude/acceptance/spec-044.json`
- [x] T1261 (main) SC-285 sweep: capture every panel and settings screen in both locales and search the
  visible text for "Claude Code" and "Hermes" outside the MCP pointer — verify-hallpass evidence
- [x] T1262 (main) acceptance-verifier on the 20 visual gates and the live gates whose result needs reading;
  acceptance report page (before / source / after per state, statement results) — artifact
- [x] T1263 (main) Fill the coverage file's results — `specs/044-usher-only-panel/coverage.md`
- [x] T1264 (main) Final verification once on the finished branch: `npm run typecheck`, `npm test`,
  `npm run build`, `npm run test:contract`, `npm run snapshot:check` — verification only

## Phase 9: Review and release (R2)

- [x] T1265 (main) code-reviewer on the branch diff from `main`: start prune ordering, folder removal,
  stored-data parse, refusal of retired ids, removed commands — review report
- [x] T1266 (main) architecture-reviewer: retired ids kept in the enum vs offered list, contract narrowing
  between host and extension, mixed-version behaviour (R-597) — review report
- [x] T1267 (owner) Usher trial on the release candidate: download from the panel card, sign in in a
  terminal, one browser task (SC-289, D-044-5); findings to the spec's change log — human gate
- [x] T1268 (owner OK) Version bump (correct `retired.since` if not 0.29.0), CHANGELOG in both locales
  (coding agents use MCP; earlier Claude Code / Hermes panel conversations are removed), merge to `main`,
  public release, main checkout `npm ci` + build — human gates
- [ ] T1269 (owner OK) Comment on and close #97 after the release — GitHub

## Dependencies

- T1222-T1227 (S1) before everything in Phases 3-5 and 7.
- S2 (T1228-T1232, T1237-T1240) and S3 (T1233-T1236, T1241-T1247) run in parallel after S1.
- G (T1248-T1250) can run from the start; it needs only the spec.
- S4 (T1251-T1257) needs S3 closed (T1247) and G closed (T1250).
- S5 (T1258-T1264) needs S2, S3 and S4.
- Reviews (T1265-T1266) need T1264; T1267 needs a built release candidate; T1268 needs both reviews
  passed, T1267 and the owner's OK.

## Parallel examples

- After S1: one writer on S2 (`packages/agent-host/**`), one on S3 (`apps/extension/**`), main on G.
- Within S2: T1228, T1237, T1239 are separate RED files and can be written together.
- Within S5: T1258 (docs) and T1259 (packaged specs) touch different files.

## Implementation strategy

1. MVP = S1 + US1 (one offered agent, removal on both sides): already shippable inside the branch, with
   the old setup card still showing for Usher alone.
2. Add US4 (prune, cleanup) and US3 (settings) in the same S2/S3 dispatches, since they share files.
3. US2 lands after the owner's pick; it is the visible part and carries the 20 visual gates.
4. Docs, e2e, sweep, reviews, owner trial, release.
