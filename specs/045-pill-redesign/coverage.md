# Coverage: spec 045

Results filled at T1296.

## Requirements

| Requirement | Research | Tasks | Tests / live |
|---|---|---|---|
| FR-646 states acting / idle / held / not delivered | R-599 | T1272, T1273 | agent-activity-watch, indicator |
| FR-647 acting for a side-panel conversation | R-599, R-600 | T1272, T1273 | agent-activity-watch |
| FR-648 acting for an outside agent, 5 s linger | R-599, R-600 | T1272, T1273 | agent-activity-watch, live acting → idle |
| FR-649 acting look | R-602 | T1277, T1278 | indicator, visual gates |
| FR-650 idle look | R-602 | T1281, T1282 | indicator, visual gates |
| FR-651 Stop only while acting; nothing to stop | R-601 | T1275-T1278 | agent-pill-press, indicator |
| FR-652 "Stop this agent" for idle outside agents | R-601 | T1279-T1282 | agent-pill-press, indicator, live menu |
| FR-653 the menu | R-602 | T1281, T1282 | indicator, live menu |
| FR-654 only the owner's press | R-602 | T1277, T1281 | indicator, live agent press |
| FR-655 idle stays while the tab is held | R-599 | T1272, T1273 | agent-activity-watch |
| FR-656 stopped and not delivered kept | R-601, R-602 | T1277, T1278 | indicator, visual gates |
| FR-657 places and stepping aside kept | R-602 | T1283, T1284 | agent-pill-move, visual gates |
| FR-658 one line from 360 px | R-602 | T1284, T1291 | visual gates (360 px) |
| FR-659 colours by browser scheme | R-602 | T1283, T1284 | indicator, visual cross-check gates |
| FR-660 every held tab within 1 s | R-600 | T1272, T1273 | agent-activity-watch |
| FR-661 name "Hallpass" in every language | R-604 | T1285, T1286 | identity and release-build contracts |
| FR-662 panel conversation cards titled | R-605 | T1287-T1290 | agent-runtime-sessions, session-card-title-045 |
| FR-663 outside cards unchanged | R-605 | T1287, T1289 | agent-runtime-sessions, session-card-title-045 |

## Success criteria

| Criterion | Evidence | Result |
|---|---|---|
| SC-290 no Stop or glow when idle; Stop the only main control when acting (S1, S2) | visual gates, indicator tests | Pass: 43 visual gates judged in two rounds (acting shows Stop and ⋯ only; idle and held have no glow); indicator tests |
| SC-291 Stop answers within 2 s (S2) | live gates T1292 | Pass: outside agent, press to Stopped 233 ms; side-panel conversation, turn ended 1188 ms and card idle 1227 ms |
| SC-292 idle card ≤ 40 × 200 px (S3) | visual gates, indicator test | Pass: idle card about 140 × 26 px (en-US) and 145 × 28 px (zh-TW) at 1280 and 360 px |
| SC-293 no wrap, both page colours, locales, 1280 / 360 px (S4) | visual gates | Pass for every card and note (one line in both locales, page colours and widths, after the short note words of contracts/pill-messages.md); at 360 px the open menu covers the page heading, as the prototype's menu does: owner ruling |
| SC-294 menu items two presses away (S5) | live menu gate | Pass: each idle-menu item reached in two presses |
| SC-295 header "Hallpass" in both languages | contracts + owner look T1297 | Pass: contracts (zh-TW `extName.agent` and `agent.appTitle` are "Hallpass") and the owner look T1297 in a zh-TW browser |
| SC-296 no id on panel conversation cards | session-card-title-045, live titles | Pass: no folder name or id on any card in the live run; the "Usher" fallback is covered by session-card-title-045 only, because the broker titles every conversation from its first message |
| SC-297 owner: reads as the same product | T1297 | Pass: owner look T1297 (both states, Stop and Resume, zh-TW header) |

## Follow-ups

(filled after the release)
