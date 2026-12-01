Open: the owner tries Usher before release. |Partly shown 2026-12-01: a 0.26.x index with Codex, DeepSeek, Claude Code and Hermes conversations opened clean; only the Usher conversation stayed, in the list and in the file; nothing set aside; stored agent choices removed and another key kept. Continuing the kept conversation was not shown live: the test teardown leaves the panel without its helper. broker-prune-044 covers it in unit tests. |Pass: all 20 visual gates and 2 checking gates; re-captured after the last card change, byte-identical. No scrolling area besides the conversation, every card button visible at 600 px. |Pass 2026-12-01 en-US and zh-TW (test agent as Usher): welcome with suggestions, no card, no agent chip; the first message was answered. |Pass 2026-12-01: 24 verify-hallpass states plus the first-open and settings captures, en-US and zh-TW. Hermes appears nowhere; Claude Code appears only as an outside agent paired over MCP (pairing, consent and session cards, sites list) and in the settings skill section. |# Coverage: spec 044

Results filled 2026-12-01 (T1263).

## Requirements

| Requirement | Research | Tasks | Tests / live |
|---|---|---|---|
| FR-630 Usher the only panel agent | R-590, R-594 | T1222, T1223, T1233, T1234 | panel-agents-044 contract, side-panel-usher-only-044 |
| FR-631 no agent choice, header names Usher | R-594 | T1233, T1234 | side-panel-usher-only-044 |
| FR-632 Claude Code / Hermes not started, checked or offered | R-590, R-594 | T1228-T1232 | broker-usher-only-044 |
| FR-633 offered list = Usher; other ids refused | R-590 | T1222, T1223, T1228 | panel-agents-044 contract, broker-usher-only-044 |
| FR-634 multi-agent-only code removed | R-594 | T1225, T1229, T1230, T1234, T1235, T1242, T1244, T1246 | typecheck, build, greps in T1232 / T1247 |
| FR-635 one card names what is missing | R-596 | T1251, T1253, T1254 | usher-setup-card-044, visual gates |
| FR-635a download from the card, progress, retry | R-596 | T1252, T1253 | usher-setup-card-044, quickstart 3 |
| FR-636 card replaces the welcome, one scroll area, 600 px up | R-596 | T1251, T1254, T1257 | visual gates (600 / 925 px) |
| FR-637 composer disabled while the card shows | R-596 | T1251 | usher-setup-card-044 |
| FR-638 MCP pointer on the card | R-596 | T1251, T1255 | usher-setup-card-044, visual gates |
| FR-639 settings: Usher only, no Make default / Enabled | R-592, R-594 | T1243, T1244 | settings-usher-only-044, live settings gates |
| FR-640 settings MCP section | R-594 | T1243, T1244 | settings-usher-only-044 |
| FR-641 non-Usher conversations deleted | R-591 | T1237, T1238 | broker-prune-044, live upgrade |
| FR-642 stored choices cleared, no error | R-592 | T1241, T1242 | agent-choices-removed-044, live upgrade |
| FR-643 removed agents' files cleaned | R-593 | T1239, T1240 | broker-install-044, live upgrade |
| FR-644 MCP route unchanged | R-594 | — (no task touches it) | full suite, packaged MCP specs |
| FR-645 Usher download / sign-in / load / consent unchanged | R-594 | T1231 (fixtures to Usher) | full suite, owner trial |

## Success criteria

| Criterion | Evidence | Result |
|---|---|---|
| SC-285 no removed agent named as a panel agent | T1261 sweep, both locales | Pass 2026-12-01: 24 verify-hallpass states plus the first-open and settings captures, en-US and zh-TW. Hermes appears nowhere; Claude Code appears only as an outside agent paired over MCP (pairing, consent and session cards, sites list) and in the settings skill section. |
| SC-286 first message in one step when ready | live gate "Usher ready" | Pass 2026-12-01 en-US and zh-TW (test agent as Usher): welcome with suggestions, no card, no agent chip; the first message was answered. |
| SC-287 card reachable, one scroll area at 600 / 925 px | 20 visual gates (T1257, T1262) | Pass: all 20 visual gates and 2 checking gates; recaptured after the last card change, byte-identical. No scrolling area besides the conversation, every card button visible at 600 px. |
| SC-288 upgrade opens clean, Usher conversations kept | broker-prune-044, live upgrade (T1260) | Partly shown 2026-12-01: a 0.26.x index with Codex, DeepSeek, Claude Code and Hermes conversations opened clean; only the Usher conversation stayed, in the list and in the file; nothing set aside; stored agent choices removed and another key kept. Continuing the kept conversation was not shown live: after the test the panel had lost its helper. broker-prune-044 covers the kept entry in unit tests. Owner trial 2026-12-02 on real 0.28.x data: an earlier Usher conversation continued after a new one; Hallpass's Hermes folder removed and the Claude Code downloads removed (an empty folder stays, accepted by the owner). |
| SC-289 owner's Usher trial | T1267 | Passed 2026-12-02: the owner downloaded Usher from the panel card, ran a read task and a click (consent card shown, allowed), and continued an earlier conversation. The model sign-in step did not show because the owner was already signed in; the owner accepted that. |

## Follow-ups

(filled after the release)
