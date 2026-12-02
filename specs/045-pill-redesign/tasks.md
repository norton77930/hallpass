# Tasks: 045 the page indicator, the extension's name and session titles

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md),
[data-model.md](data-model.md), [contracts/pill-messages.md](contracts/pill-messages.md),
[quickstart.md](quickstart.md)

**Tests**: required (project rule: every behaviour change comes with the failing test that would have
caught its absence). A RED task precedes each implementation task.

**Slices** (plan): G0 main · S1 worker (implementer) ∥ S2 page card (implementer-sonnet) · S3 after S1
(implementer-sonnet) · S4 after S1-S3 (implementer-sonnet). `[S1]`..`[S4]` name the slice that owns a task.

## Phase 1: Setup

- [x] T1270 G0: open the V1 prototype page and capture the corner card per state (acting, idle, held, menu
  open, not delivered) × light/dark × en-US/zh-TW as PNGs into `specs/045-pill-redesign/design/`, with a
  `design/README.md` naming each file's state (main)
- [x] T1271 Write `.claude/acceptance/spec-045.json` per plan "Acceptance and review" (main)

## Phase 2: Foundational (S1, blocks every story)

- [x] T1272 [S1] RED: `apps/extension/tests/agent-activity-watch.test.ts` with a fake clock: a call in flight
  makes a session acting; the last call ending keeps it acting for 5000 ms, then idle; a new call inside the
  linger raises nothing; a panel conversation in `starting`, `running` or `waiting-for-owner` is acting, in
  any other state idle; a raise happens only when the derived mode changes; a held session reports `held`
- [x] T1273 [S1] Implement `apps/extension/src/service-worker/agent-activity-watch.ts` (injected `now`,
  `setTimer`, `clearTimer`, linger 5000 ms), subscribe it to `stops.onChange` and to a new
  `onConversationState(conversationId, state)` callback in
  `apps/extension/src/service-worker/conversation-relay.ts`, map conversations to sessions through
  `panelTokens`, and make `pillModeOf` in `apps/extension/src/service-worker/agent-runtime.ts` return
  `acting` / `idle` / `held` with `kind` (R-599, R-600)
- [x] T1274 [S1] RED then implement: the show message in
  `apps/extension/src/service-worker/agent-tools/indicator.ts` carries every field of
  `contracts/pill-messages.md` in the owner's locale; add the new keys to
  `apps/extension/src/locales/en-US.ts` and `zh-TW.ts` (prototype words: "Working in this tab" /
  「正在操作這個分頁」, "Hallpass · idle" / 「Hallpass · 閒置」, "Stop this agent" / 「停止這個代理」,
  "Nothing to stop" / 「目前沒有要停止的動作」, menu and item names); test in
  `apps/extension/tests/agent-indicator-sender.test.ts`

## Phase 3: US1 Stop while the agent acts (P1)

**Independent test**: quickstart scenarios 2, 3, 6.

- [x] T1275 [P] [S1] [US1] RED: `apps/extension/tests/agent-pill-press.test.ts`: `pill-stop` on an acting panel
  session stops the conversation; on an acting outside session holds it (034 unchanged); on an idle session
  of either kind stops and holds nothing and answers `{ accepted: true, outcome: "nothing" }`
- [x] T1276 [S1] [US1] Implement in `pillPressed` / `stopPanelConversation` in `agent-runtime.ts` (R-601)
- [x] T1277 [P] [S2] [US1] RED: `apps/extension/tests/indicator.test.ts`: the acting card renders inside an open
  shadow root under the `data-hallpass-pill` host, shows the acting words, a Stop button and a "⋯" button
  and no other control; the glow is drawn only for `acting`; an `outcome: "nothing"` answer shows
  `nothingToStop` for about 3 s; the 1 s resend and 2 s not-delivered note still work; a press with
  `isTrusted` false on Stop sends nothing
- [x] T1278 [S2] [US1] Implement the acting and held cards in `apps/extension/src/content-runtime/indicator.ts`
  and the answer handling in `apps/extension/src/content-runtime/agent-entry.ts` (R-602, R-603)

## Phase 4: US2 a held tab while nothing runs (P1)

**Independent test**: quickstart scenarios 1, 5.

- [x] T1279 [P] [S1] [US2] RED: `agent-pill-press.test.ts`: `pill-hold` holds an outside session (idle or
  acting) exactly as `pill-stop` does; for a panel session it answers `{ accepted: false }` and holds nothing
- [x] T1280 [S1] [US2] Implement `ui.agent.pill-hold` in `isPillPressType` and `pillPressed` in
  `agent-runtime.ts`, routed to the existing hold path
- [x] T1281 [P] [S2] [US2] RED: `indicator.test.ts`: the idle card shows the mark and the idle words, no Stop,
  no glow; an owner press on it opens the menu (back to tab, open side panel, move to the other edge, and
  "Stop this agent" only for `kind: "outside"`); an agent press opens nothing; Escape and a press outside
  close the menu; choosing an item sends its body and closes the menu; a state change keeps an open menu
  open
- [x] T1282 [S2] [US2] Implement the idle card and the menu in `content-runtime/indicator.ts`

## Phase 5: US3 the look (P1)

**Independent test**: visual gates against `design/`.

- [x] T1283 [P] [S2] [US3] RED: `indicator.test.ts` and `apps/extension/tests/agent-pill-move.test.ts`: the
  shadow style has a `prefers-color-scheme: dark` rule; at the bottom edge the menu opens upward; stepping
  aside moves the host element in every state; the idle card is at most 40 px tall in the test layout
- [x] T1284 [S2] [US3] Implement the styles (side panel warm palette values from
  `apps/extension/src/side-panel/agent/agent.css`, mark as inline SVG, radius 12 px, one line from 360 px)

## Phase 6: US4 the extension's name (P2)

- [x] T1285 [P] [S3] [US4] RED: `tests/contract/hallpass-identity.contract.test.ts` and
  `tests/contract/release-build.contract.test.ts` expect zh-TW `extName.agent` and `agent.appTitle`
  "Hallpass", tooltip and shortcut description unchanged
- [x] T1286 [S3] [US4] Change the two keys in `apps/extension/src/locales/zh-TW.ts`; update
  `apps/extension/tests/agent-shell.test.tsx` if it pins them

## Phase 7: US5 session titles (P2)

- [x] T1287 [P] [S1] [US5] RED: `apps/extension/tests/agent-runtime-sessions.test.ts`: a panel session's view
  has `conversationId` and no `label`; an outside session's view is unchanged; a contracts test accepts the
  optional field and refuses an unknown one
- [x] T1288 [S1] [US5] Implement `conversationId` in `agentSessionViewSchema`
  (`packages/contracts/src/agent-tools.ts`) and in the projection in `agent-runtime.ts` (R-605)
- [x] T1289 [P] [S3] [US5] RED: `apps/extension/tests/session-card-title-045.test.tsx`: the card shows the
  conversation's title; "Usher" without one; follows a title change; one line with the full title on hover;
  outside agents' cards unchanged
- [x] T1290 [S3] [US5] Implement in `apps/extension/src/side-panel/agent/SessionCard.tsx`

## Phase 8: Polish (S4, then main)

- [x] T1291 [S4] Capture spec `tests/e2e/packaged/agent-pill-045.spec.ts` with light and dark fixture pages
  under `tests/e2e/fixtures/pages/`: one PNG per visual gate (plan) into `test-results/<run-id>/045/`, and a
  rerunnable command in its header
- [x] T1292 [S4] Live runs in the same spec: Stop timing (outside and panel, ≤ 2 s), acting → idle after
  about 5 s, idle menu and "Stop this agent", agent presses on the card, menu and items do nothing,
  session titles in the Sessions tab
- [x] T1293 [S4] Update `tests/e2e/packaged/agent-pill-stop.spec.ts` and `agent-pill-move.spec.ts` to the new
  card (controls in the menu, shadow root)
- [x] T1294 [S4] Docs: pill wording in `README.md` and `docs/zh-TW/operations-guide.md`; CHANGELOG entries in
  `CHANGELOG.md` and `CHANGELOG.zh-TW.md` (unreleased)
- [x] T1295 Final verification: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:contract`,
  `npm run snapshot:check` (main)
- [x] T1296 acceptance-verifier on the visual gates; acceptance report page (prototype, before, after per
  state, verdicts, S1-S5 results); fill `specs/045-pill-redesign/coverage.md` results (main)
- [x] T1297 Owner looks at the built indicator in both states and the side panel header in Traditional
  Chinese (SC-295, SC-297, human)
- [x] T1298 Merge into private main (human)
- [x] T1299 Release (human)

## Dependencies

- T1270, T1271 first (T1270 is the visual source for every visual gate).
- S1 (T1272-T1276, T1279, T1280, T1287, T1288) and S2 (T1277, T1278, T1281-T1284) run in parallel; they meet
  only at `contracts/pill-messages.md`.
- S3 (T1285, T1286, T1289, T1290) after S1 (locales and the session view field).
- S4 (T1291-T1294) after S1, S2 and S3; then T1295, T1296, T1297, T1298, T1299 in order.

## Parallel example

```text
writer 1 (implementer):        T1272 → T1273 → T1274 → T1275 → T1276 → T1279 → T1280 → T1287 → T1288
writer 2 (implementer-sonnet): T1277 → T1278 → T1281 → T1282 → T1283 → T1284
```

## Implementation strategy

US1 and US2 together are the MVP: they fix the "Stop does nothing" finding. US3 is the same slice's
styling. US4 and US5 are small and follow. Nothing ships before the owner's look (T1297).
