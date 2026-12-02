# Quickstart: validating 045

## Build and focused tests

```powershell
npx tsc -b
npx vitest run --project unit apps/extension/tests/indicator.test.ts apps/extension/tests/agent-pill-press.test.ts apps/extension/tests/agent-activity-watch.test.ts
npx vitest run --project extension-ui apps/extension/tests/session-card-title-045.test.tsx
npm run build
npm run test:contract
```

## Live scenarios (packaged gate, attach mode; see CLAUDE.md "Browser suites")

Use the private `LOCALAPPDATA` recipe and `HALLPASS_FOREIGN_AGENT_SERVERS=allow`; the page fixtures need the
test certificate (`npm run test:certs:verify`).

1. **Outside agent acting → idle.** The fake agent worker clicks on a fixture page twice, 1 s apart, then
   stops calling. Expect: the acting card during and up to about 5 s after the last call, then the idle card;
   no edge glow on the idle card.
2. **Stop while acting (outside).** Press Stop during a slow call. Expect "Stopped" with Resume within 2 s;
   the next call answers `owner-held`.
3. **Stop while acting (side panel).** Start a fake side-panel conversation turn that waits; press Stop on
   the page. Expect the turn to end and the card to turn idle within 2 s.
4. **Nothing to stop.** Make a session go idle between the card being drawn and the press (fake clock in the
   unit test; live: press within the last instant is not reliable, so this one is a unit test only).
5. **Idle menu.** Press the idle card: the menu lists back to tab, open side panel, move; for an outside
   agent also "Stop this agent", which holds it.
6. **Agent press.** The agent clicks the card, the "⋯" button and a menu item at their coordinates. Expect
   nothing to open or happen.
7. **Captures.** The 045 capture spec writes one PNG per state × page colour × locale × width into
   `test-results/<run-id>/045/` for the visual gates.
8. **Name.** `apps/extension/dist/agent/_locales/zh_TW/messages.json` has `extName` "Hallpass"; the owner
   sees "Hallpass" in the side panel header with Chrome in Traditional Chinese.
9. **Session title.** With two fake side-panel conversations titled differently, the Sessions tab shows
   both titles; a conversation without a title shows "Usher".
