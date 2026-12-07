# Coverage: spec 047

Results filled at T1378 (2026-12-05). Acceptance record: three acceptance-verifier rounds on the
`verify-hallpass` captures 047-final3, 047-final3-zh-browser, 047-final3-unknown and 047-final4
(product c5658ac); the acceptance report shows before, design source and after per state.

## Requirements

| Requirement | Research | Tasks | Tests / live | Result |
|---|---|---|---|---|
| FR-678 palette values | R-615 | T1348, T1350, T1351 | palette-047, visual gates | pass |
| FR-679 one palette in four places | R-615 | T1348, T1350, T1351 | palette-047 | pass |
| FR-680 glow unchanged | R-615 | T1348 | palette-047 | pass |
| FR-681 contrast incl. badge glyph | R-615, R-616 | T1349 | panel-a11y | pass |
| FR-682 header ground | R-620 | T1352, T1362 | side-panel-tabs, visual gates | pass |
| FR-683 settings tabs | R-617 | T1362, T1363 | settings-overview-047, visual gates | pass |
| FR-684 attention badge | R-616 | T1353-T1355 | attention-mark, visual gates | pass (round 1 added the badge on Outside skill rows) |
| FR-685 Overview | R-617 | T1359-T1362 | overview-model, settings-overview-047 | pass (round 2: tile sub-lines are never cut) |
| FR-686 old addresses | R-617 | T1357, T1358 | settings-routes-047, live gate | pass |
| FR-687 one primary button per section | R-617, R-619 | T1361, T1368 | settings-overview-047, not-connected-047 | pass |
| FR-688 panel empty state | R-619 | T1368, T1369 | not-connected-047, live gates | pass |
| FR-689 empty lists | R-622 | T1366, T1367 | settings-mcp-setup-047, live gates (widths) | pass |
| FR-690 shipped defects | R-621 | T1356 | settings-polish-025, visual gates | pass |
| FR-691 both languages | R-622 | T1365, T1369 | locales contract, en-US live gates | pass |
| FR-692 screenshots | R-623 | T1373 | docs/media diff | pass |
| FR-693 helper reports MCP server | R-618 | T1339-T1346 | contracts, agent-host, worker, mcp-setup tests; clipboard live gate | pass (live gate under owner ruling A: a service-worker restart stands in for a browser restart) |
| FR-694 MCP setup in settings | R-618, R-619 | T1366, T1367 | settings-mcp-setup-047 | pass (owner ruling 1A: the paired Outside agents tab carries no setup actions) |

## Success criteria

| Criterion | Evidence | Result |
|---|---|---|
| SC-303 captures match design | visual gates (T1375) | pass: 28 visual gates, judged difference lists |
| SC-304 contrast | panel-a11y | pass |
| SC-305 one palette test | palette-047 | pass |
| SC-306 first screen tells status | visual gate Overview + S2 statement judgement | pass |
| SC-307 old addresses | settings-routes-047 | pass |
| SC-308 empty fixture | live gates zh-TW/en-US | pass |
| SC-309 S1-S5 judged | acceptance-verifier (T1375) | pass: S1-S5 each met on the gates that name them |
| SC-310 clipboard equals installer line | live gate (read-back before and after restart) | pass: 7 presses equal the installer line, two of them after a service-worker start with no relay process (owner ruling A, 2026-12-05) |

## Not captured, and what covers it

- Sites and permissions, remembered moves: no real path records a move during a capture and the design
  source draws none. Owner ruling 2A: covered by `settings-sites.test.tsx`.
- Outside agents, the "skill has an update" badge: the capture installs the skills through the product's
  own button, so they are current. Covered by the SkillSection and overview-model unit tests.
- The browser's own UI (tab groups, toolbar badge, native dialogs): outside verify-hallpass, unchanged.

## Open after acceptance

- At a 320 px panel the waiting session card's line reads "Waiting for you · Claude Co… · 1…"; it is
  whole from 360 px. Not a regression against 0.31.1 (the line shared its row with the button). One
  real-Chromium measurement of the card header did not reproduce it. Owner ruling A (2026-12-05): accepted
  for this release, tracked as follow-up issue #112.
- The Usher download button stays disabled until the browser-tools switch is on (FR-299); a line saying
  so could help.
- The open corner-card menu covers page text (noted, unchanged).
- The Overview skills tile names only the folders in the stated state when states are mixed
  (trade-off in data-model.md).
- `docs/zh-TW/operations-guide.md` still has passages from the 0.13.0 era.

## S1 review nits (code-reviewer, Important 0)

- The helper does not cap the reported MCP server path at 4096 characters before sending it.
- The worker tests lack a case for a bad stored value and for a read right after the greeting.
- The `RelayStartedFrame` type is written by hand instead of inferred from the contract schema.

## Final verification

Typecheck, `npm test` (5425 passed; T537 text coalescing timed out under load and passed alone, 11/11),
build, `test:contract` and `snapshot:check`. `test:contract` found the settings section and tile id
`usher` (the `#usher` address of contracts/settings-routes.md) in three settings files that T1170 of spec
042 scans for literal agent ids; they were added to that test's list of files whose literal equals an id
without being an entry read, each with its reason. The slices had run focused tests and the build only.
