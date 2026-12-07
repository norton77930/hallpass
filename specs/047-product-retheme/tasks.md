# Tasks: 047 one product look

**Input**: `specs/047-product-retheme/` (spec.md, plan.md, research.md, data-model.md, contracts/, quickstart.md)

**Tests**: required. Every behaviour change has a focused failing test first (project rule in CLAUDE.md;
overrides the template's "optional").

**Slices**: each task names its slice (G0, S1-S5, main) from plan.md "Slices and dispatch". A slice's tasks
are briefed to one implementer.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1-US5 from spec.md

---

## Phase 1: Setup (main)

- [x] T1336 (G0) In a scratch checkout of branch `worktree-prototype-retheme-047`, capture palette A2 × light/dark × zh-TW. Cover:
  - the L2 Overview (full fixture and empty fixture);
  - each L2 tab (usher, outside, sites, connection) on the full fixture, plus outside and sites on the empty fixture;
  - panel conversation (consent card), sessions and not-connected;
  - corner card acting and menu.

  Save the captures as `specs/047-product-retheme/design/<state>.<theme>.zh-TW.png`.
- [x] T1337 (G0) Write `specs/047-product-retheme/design/README.md`:
  - locale, theme, fixture and width per file;
  - "not pixel-exact";
  - the prototype faults the product must not copy (R-623).
- [x] T1338 Write `.claude/acceptance/spec-047.json` with the gates listed in plan.md "Acceptance and review". It is git-ignored.

---

## Phase 2: Foundational - the helper reports its MCP server (S1, blocks US2 MCP actions and US4)

- [x] T1339 [P] (S1) Contract tests in `packages/contracts/src/agent-tools.test.ts` (or the existing link-frame test file):
  - `relay-started` with `mcpServerPath` parses, and without it parses;
  - an empty string or a string over 4096 characters is refused;
  - `agentBridgeDiagnosticsSchema` accepts the optional field.
- [x] T1340 (S1) Add `mcpServerPath` to the `relay-started` member and to `agentBridgeDiagnosticsSchema` in `packages/contracts/src/agent-tools.ts` (contracts/relay-started-mcp-path.md).
- [x] T1341 [P] (S1) Agent-host test: the `relay-started` frame written by `packages/agent-host/src/native-host.ts` carries the path of `mcp-server.js` beside the module when that file exists, and omits the field when it does not (inject the existence check).
- [x] T1342 (S1) Implement the field in `packages/agent-host/src/native-host.ts`. Use `fileURLToPath(new URL("./mcp-server.js", import.meta.url))`, as in `broker.ts:275`.
- [x] T1343 [P] (S1) Worker test (`apps/extension/tests/`, beside the existing bridge-greeting tests):
  - a `relay-started` with the field writes `chrome.storage.local["agentMcpServerPath"]`, and `readBridgeDiagnostics()` returns it;
  - a frame without the field keeps the stored value;
  - the value survives a fresh runtime that reads storage.
- [x] T1344 (S1) Implement storage and projection in `apps/extension/src/service-worker/agent-runtime.ts`.
- [x] T1345 [P] (S1) Test `apps/extension/tests/mcp-setup.test.ts`: `mcpSetupTexts()` equals the strings that `scripts/package/install.ps1` and `scripts/package/install.sh` build. Read the templates from the files, for `D:\hallpass\host\mcp-server.js` and `/home/u/.local/share/hallpass/mcp-server.js`.
- [x] T1346 (S1) Implement `apps/extension/src/ui-shared/mcp-setup.ts`.
- [x] T1347 (main) `code-reviewer` on S1's diff (R1: cross-module compatibility), then the dispositions line.

**Checkpoint**: the path reaches the panel and settings state. The UI does not use it yet.

---

## Phase 3: User Story 1 - one look from the page to the panel (P1, S2) 🎯 MVP

**Goal**: A2 in the panel, the settings page and the corner card; header band; glow unchanged.

**Independent Test**: palette-047 and contrast tests; live captures in light and dark compared with `design/`.

- [x] T1348 [P] [US1] (S2) Rename `apps/extension/tests/palette-037.test.ts` to `palette-047.test.ts`. Change it to:
  - carry the FR-678 values, with dark `--line` #383a62 and `--line-strong` #4a4c78;
  - add `--header-bg`, `--on-warn` and `--on-danger`;
  - parse the two `.wrap{` blocks of `apps/extension/src/content-runtime/indicator.ts` as a fourth place;
  - assert that `GLOW_ACCENT_LIGHT/DARK` equal `--accent`.
- [x] T1349 [P] [US1] (S2) Extend `apps/extension/tests/panel-a11y.test.tsx` with the badge glyph pairs (`--on-warn`/`--warn`, `--on-danger`/`--danger`) in both themes.
- [x] T1350 [US1] (S2) Put the values in `apps/extension/src/side-panel/agent/tokens.css`, `appearance.css` and `apps/extension/src/settings/settings.css`.
- [x] T1351 [US1] (S2) Put the values in the corner card string in `apps/extension/src/content-runtime/indicator.ts`:
  - keep `--warn-line`;
  - move the pulse to `rgba(35,112,63)`;
  - update the pinned colours in `apps/extension/tests/indicator.test.ts:902-908`.
- [x] T1352 [US1] (S2) Header band (R-620):
  - in `apps/extension/src/side-panel/agent/AgentShell.tsx`, move the tablist to the top of the shell, with the prompt and notice cards rendered below it, and with the status row as the band when there are no tabs;
  - style the band in `agent.css` (`--header-bg`, negative margins equal to the shell padding);
  - give the settings `.top` `--header-bg` in `settings.css`;
  - add a test in `apps/extension/tests/side-panel-tabs.test.tsx` that the tablist is the shell's first child and the cards follow it.

**Checkpoint**: US1 complete. No warm colour remains, and the tests pass.

---

## Phase 4: User Story 3 - "needs attention" means one thing (P2, S2, same wave as US1)

- [x] T1353 [P] [US3] (S2) Test `apps/extension/tests/attention-mark.test.tsx`:
  - `AttentionMark` renders a round badge with "!" for warning and for error, with an accessible label;
  - the settings `Mark` warn and error variants render it;
  - the info variant does not.
- [x] T1354 [US3] (S2) Create `apps/extension/src/ui-shared/AttentionMark.tsx` and `attention.css`. Use it from `apps/extension/src/settings/parts.tsx` `Mark`.
- [x] T1355 [US3] (S2) Panel:
  - the session-card state dot becomes `AttentionMark` (`SessionCard.tsx` ~285, `agent.css:598-605`);
  - the `[data-attention]` ring (`agent.css:390-394`) becomes a 1 px `--warn` edge;
  - update `apps/extension/tests/panel-session-ui.test.tsx` or `session-card*.test.tsx`.
- [x] T1356 [US3] (S2) Shipped defects (R-621) in `apps/extension/src/settings/settings.css`:
  - the note gets `box-sizing: border-box; max-width: 100%`;
  - add the heading rule `:focus:not(:focus-visible){outline:none}`;
  - add a test in `apps/extension/tests/settings-polish-025.test.tsx` that the heading keeps `tabIndex=-1`.

**Checkpoint**: wave 1 done (S1 + S2). Main runs the focused tests, then a build, and records the integration commit.

---

## Phase 5: User Story 2 - the settings page says how things are (P1, S3)

**Goal**: L2 tabs, the Overview, old addresses.

**Independent Test**: routes and overview-model unit tests; settings UI tests with nothing pending, one
item, and the fresh fixture.

- [x] T1357 [P] [US2] (S3) Test `apps/extension/tests/settings-routes-047.test.ts`: every row of contracts/settings-routes.md (old and new hashes, empty, unknown), and that `formatRoute` writes only new heads.
- [x] T1358 [US2] (S3) Implement in `apps/extension/src/settings/routes.ts`. Keep `open-settings.ts` and the panel senders unchanged.
- [x] T1359 [P] [US2] (S3) Test `apps/extension/tests/overview-model.test.ts`:
  - verdict fine, verdict attention, item order (bridge, Usher, skills);
  - informational facts do not count;
  - the six tiles with counts and mode breakdown.
- [x] T1360 [US2] (S3) Implement `apps/extension/src/settings/overview-model.ts` (data-model.md "Overview model").
- [x] T1361 [P] [US2] (S3) Test `apps/extension/tests/settings-overview-047.test.tsx`:
  - the page opens on the Overview;
  - verdict text, rows, one primary button, and the button opening its tab;
  - the tab dot on a pending tab;
  - the `data-*` handles of contracts/settings-routes.md.
- [x] T1362 [US2] (S3) Build the tab shell and the Overview view:
  - `apps/extension/src/settings/SettingsView.tsx` and a new `Overview.tsx`;
  - top bar with mark, title and bridge pill on `--header-bg`;
  - tab row, using the existing `.top` and new CSS in `settings.css` outside the token blocks.
- [x] T1363 [US2] (S3) Regroup the sections (R-617), keeping each component's `data-section-body` and handles:
  - usher = `AgentsSection` + `BrowserToolsSection`;
  - outside = `OutsideAgents` + `SkillSection` + description;
  - sites = `SiteRows` + `RememberedMoves` + `UploadFolders`;
  - connection = `ConnectionSection` + `DiagnosticsSection` + an Appearance block (theme and language moved from the top bar).
- [x] T1364 [US2] (S3) Update the existing settings tests that assume the old sections or the side list: `settings-app`, `settings-a11y`, `settings-agents*`, `settings-agent-skill`, `settings-sites`, `settings-tools`, `settings-connection`, `settings-usher-only-044`, `appearance-panel-024`, `fixtures/settings-harness.tsx`.
- [x] T1365 [US2] (S3) Add keys in `apps/extension/src/locales/en-US.ts` and `zh-TW.ts` (`settings.*` only), list them in `apps/extension/src/settings/settings-keys.ts`, and run `tests/contract/locales.contract.test.ts`.

**Checkpoint**: US2 complete.

---

## Phase 6: User Story 4 - empty means "here is what to do" (P2, S3 settings part, S4 panel part)

- [x] T1366 [P] [US4] (S3) Test in `apps/extension/tests/settings-mcp-setup-047.test.tsx`:
  - `McpSetupActions` copies `mcpSetupTexts()` output with a known path, and falls back without one;
  - it appears in connection and in the outside empty state;
  - every FR-689 empty state shows its next-step sentence.
- [x] T1367 [US4] (S3) Implement `apps/extension/src/settings/connection/McpSetupActions.tsx` and the empty-state sentences in the moved section components (keys `settings.*.empty.next`). Keep the diagnostics copy path-free.
- [x] T1368 [P] [US4] (S4) Test `apps/extension/tests/not-connected-047.test.tsx`:
  - with `diagnostics.mcpServerPath`: centred empty state, primary "Copy MCP setup" writing the Claude Code line, quiet "Setup for other clients" writing the definition, secondary "Check again", and in-place confirmation;
  - clipboard refusal shows the message and puts both texts in the details;
  - without the path: the run-the-installer sentence, with "Check again" primary;
  - all three variants.
- [x] T1369 [US4] (S4) Implement in `apps/extension/src/side-panel/agent/NotConnected.tsx` and its `agent.css` block (mark, centring). Add `agent.*` keys to the locales and `apps/extension/src/side-panel/agent-panel-keys.ts`. Update `agent-shell.test.tsx`, `agent-shell-reconnect.test.tsx` and `helpers/agent-shell-harness.tsx`.

**Checkpoint**: wave 2 done. Main merges S3, verifies, then merges S4 and verifies.

---

## Phase 7: User Story 5 - the screenshots match the product (P3, S5)

- [x] T1370 [US5] (S5) Add the 047 states to `.claude/skills/verify-hallpass/scripts/states.mjs` and the feature files. Cover every state of plan.md's gate list in light/dark × zh-TW/en-US, and not-connected with the path unknown. Write S1-S5 into the feature file's statements. `check-map` must pass.
- [x] T1371 [US5] (S5) Update `tests/e2e/packaged/agent-settings-024.spec.ts`, `agent-panel-states.spec.ts` and `agent-panel-shots.spec.ts` for the new tabs and header.
- [x] T1372 [US5] (S5) Run `npm run build`, then verify-hallpass launch, doctor, capture of the 047 states into `test-results/verify-hallpass/047-final`, and cleanup. Report the directory and the tree digest read before the build.
- [x] T1373 [US5] (S5) Retake the `docs/media/` screenshots of the panel, the settings page and the corner card with `agent-panel-shots.spec.ts` (LOCALAPPDATA `C:\hallpass-demo` recipe, memory fix-78-media).

---

## Phase 8: Polish & cross-cutting

- [x] T1374 (S5) README (settings and panel wording), `CHANGELOG.md`, `CHANGELOG.zh-TW.md`, `docs/zh-TW/operations-guide.md`.
- [x] T1375 (main) `acceptance-verifier` on the visual and live gates, in batches of about 20.
- [x] T1376 (main) Acceptance report artifact: before, design source and after per state; verdict per gate; S1-S5 results; uncaptured states.
- [x] T1377 (main) Planned final verification via `test-analyst`: typecheck, `npm test`, build, `test:contract`, `snapshot:check`.
- [x] T1378 (main) Fill `specs/047-product-retheme/coverage.md` results, and set the spec status.

---

## Dependencies & execution order

```
T1336-T1338 (G0, main)
   ├─> S1: T1339-T1346 ──> T1347 review
   └─> S2: T1348-T1356            (wave 1, S1 ∥ S2, one checkout)
             └─(both)─> S3: T1357-T1367 ∥ S4: T1368-T1369   (wave 2, own worktrees)
                                    └─> S5: T1370-T1374 ──> T1375-T1378
```

- US1 and US3 (S2) depend only on G0.
- US2 needs S1 (diagnostics field) and S2 (settings.css, Mark).
- US4 needs S1, plus S2 for the panel shell.
- US5 needs everything.

## Parallel examples

- Wave 1: the S1 test tasks T1339, T1341, T1343, T1345 run beside the S2 test tasks T1348, T1349, T1353.
  The two slices touch disjoint files except `ui-shared/` (different files).
- Wave 2: S3 (`settings/**`, `settings.*` keys) beside S4 (`NotConnected.tsx`, `agent.*` keys) in separate
  worktrees.

## Implementation strategy

MVP = US1 (wave 1 S2). With it, Hallpass already looks like one product. US2 and US4 complete the settings
and empty states for promotion; US5 refreshes the screenshots. Merge and release wait for the owner.
