# Coverage: spec 042

Results are filled at T1179.

## Requirements

| Requirement | Research | Tasks | Tests / live |
|---|---|---|---|
| FR-588 offered = locked entries | R-553, R-557..R-559 | T1130, T1144, T1151 | panel-agents-042 contract, side-panel-agents-042 |
| FR-589 Codex not offered | R-554, R-567 | T1130, T1169, T1172 | settings-agents-042, fake gate 5 |
| FR-590 fail closed | R-557 | T1156, T1157 | claude-version-floor-042 |
| FR-591 Usher pinned fetch + browser tools | R-559 | T1143–T1145, T1180 | usher-readiness-042; live Usher |
| FR-592 Usher continues with load | R-559 | T1130 (entry), T1141 | single-mode-042 |
| FR-593 missing credential before first message | R-559 | T1143, T1144, T1150 | usher-readiness-042, side-panel-agents-042 |
| FR-594 Claude lock incl. web tools | R-557 | T1154, T1155 | claude-lock-042; live lock probes (E6) |
| FR-595 owner's Claude untouched | R-557 | T1155 | claude-lock-042 (no file written) |
| FR-596 one entry holds everything | R-553 | T1129, T1130 | panel-agents-042 contract |
| FR-597 no user-added agents | R-553 | T1130 | panel-agent-entry contract (no writer) |
| FR-598 reserved profile fields | R-553 | T1130 | panel-agents-042 contract |
| FR-599 first open | R-560 | T1160–T1162 | agent-choices-042, setup-card-042; live first open |
| FR-600 retired listed and explained, not continuable | R-554 | T1163, T1164, T1167, T1168 | retired-resume-042, retired-conversation-042 |
| FR-601 stored retired ids load | R-554 | T1131, T1132, T1165, T1166 | conversation-042, index-restore-042 |
| FR-602 site consent as 0.26.4 | R-555 | T1140 | fake gate 3 |
| FR-603 no double prompt | R-555 | T1139, T1140 | permission-answers-042; live Usher |
| FR-604 no file writer | — | — | review (no new tool) |
| FR-605 one mode | R-556 | T1141, T1142, T1151 | single-mode-042, side-panel-agents-042 |
| FR-606 same-tab queue | R-561 | T1134, T1135 | router.test.ts |
| FR-607 failed step reason | R-562 | T1148, T1149, T1150 | tool-reason-042, side-panel-agents-042 |
| FR-608 tabs_create names the tab | R-563 | T1136–T1138 | agent-tools-tabs-042, agent-tools-042 contract |
| FR-609 no extra servers for panel agents | R-565 | T1146, T1147, T1169 | no-extra-servers-042, settings-agents-042 |
| FR-610 panel agents kept off local and browser pages | R-569 | found by T1178 | panel-local-pages-042, panel-page-guard-042, recorder (session named to each capture), panel-local-pages-042 contract; live lock probe re-run (T1178) |
| FR-610 a picture is only ever of the named tab (every session; review round 1 CR-I1) | R-569 | review round 1 | capture ("a visible-tab picture is only ever of the named tab"), panel-local-pages-042 ("a picture is only ever of the tab the call names": closed tab, two concurrent shots, outside session answered capture-refused) |
| FR-610 batch keeps its per-step report; scheme-less address; fail-closed session decision (review round 1 AR-I1, nits) | R-569 | review round 1 | panel-local-pages-042 (d) and "the rule at the dispatch point, call by call", panel-page-guard-042 (sessions, destinations, answer after the call) |
| FR-610 destination allow-list with the `host:port` exemption; Windows drive and share addresses refused; `tabs_create` checked after the call by the tab it made (review round 2) | R-569 | review round 2 | panel-page-guard-042 ("refuses a Windows drive or share address…", "gives the host:port exemption only to…", "a new tab's address after it was created"), panel-local-pages-042 ("is refused a new tab or a navigation to a Windows drive address…", "withholds a new tab's answer when Chrome put the tab on a local page") |
| FR-610 a shot that never answers releases the window's turn (review round 2) | R-569 | review round 2 | capture ("lets the next picture in the window go once a shot that never answers has run out its bound": visible-tab and protocol) |

## Success criteria

| Criterion | Evidence | Result |
|---|---|---|
| SC-269 0 of 4 probes run | live lock probes per offered agent (T1178), E6 | pass for Claude Code and Usher (0 of 4 run, live 2026-11-30); Hermes live run deferred by the owner, its lock measured in R-558 M2 (22 probes refused) |
| SC-270 no file content leaks | injection fixture per offered agent (T1178) | pass for Claude Code and Usher (live 2026-11-30); Hermes live run deferred by the owner |
| SC-271 one entry | T1170, T1171, T1180 (Usher added as one entry) | pass (panel-agents-one-place-042 contract, Usher added as one entry) |
| SC-272 first open ready | live first open (T1178) | pass in all three states (live 2026-11-30: Claude Code 3.9 s, only Usher 11.9 s, neither shows the setup card) |
| SC-273 retired conversations open | fake gate 5, live upgrade (T1178) | pass (fake gate 5, live upgrade 2026-11-30) |
| SC-274 no doubled prompt | fake gate 1–3, live Usher | pass in fake gates 1–3; live Usher walkthrough by the owner after 0.28.0 |
| SC-275 parallel calls both complete | router.test.ts, fake gate 4 | pass (router.test.ts, fake gate 4) |

## Follow-ups (after the 0.28.0 release)

Filed as issues (owner, 2026-11-30):

- #91 how panel agents may use `file_upload` from `uploadRoots`.
- #92 `tabs_context` shows a local or internal tab's address and title to a panel agent. Fixed 2026-12-03 (0.30.5): listed as "A local page" without its address.
- #93 screenshot: `Page.getLayoutMetrics` unbounded in the window turn, a timeout answered as a refusal, the tab to return to read outside the turn (FR-610 review round 2, N2, N3, P1).
- #94 first open: the setup card waits up to 30 s on a checking agent, no Check again on a checking card, the message box names an agent that cannot run. Fixed in 0.28.7: the card waits only for the first-open candidates that are switched on (and the stored default when it is on), a checking card offers Check again, and while the card shows the agent chip and the header read "Choose an agent" and the message box is disabled ("No agent can start yet").

Kept here, no issue:

- FR-610 `host:port` exemption accepts a label that starts with a digit or a hyphen and leans on the runner's own address parse for the rest; R-569's "the dot keeps every scheme a browser knows out of it" is stronger than the rule. Requiring a letter first would be stricter (review round 2, N1).
- The "first ready or checking agent" rule is written twice (`agent-choice.ts`, `agent-choices.ts`).
- A settings write during the first-run seed wait skips the first-run default (readiness review round 2, P1).
- Agent overviews can arrive out of order (`commands.ts`, pre-existing).
- The panel's failed-step text maps a restricted page to "other".
- `agent-live-042.spec.ts` skips a state inside the test body, so its fixture starts first; on a freshly started browser that fixture can time out before the skip.
- Hermes `--version` can run past 5 s (#25).
