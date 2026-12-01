# Quickstart: validating 044

Prerequisites: Node 24, `npm install`, `npx tsc -b`. Browser checks use the packaged gate in attach mode
with a private `LOCALAPPDATA` (see CONTRIBUTING.md). No test reads or writes the owner's `~/.pi` or
`~/.usher`, and no test calls a paid model; the panel agent is the fake agent seam
(`HALLPASS_BROKER_TEST_AGENT`) answering as `usher`.

## Machine checks

```powershell
npm run typecheck
npm test
npm run build
npm run test:contract
npm run snapshot:check
```

Expected: all pass; contract tests pin the offered list to Usher and the retired ids still parsing.

## Scenarios

1. **One agent (US1, SC-285, SC-286)**: fake Usher ready → open the panel. Expect the welcome, an enabled
   message box, no agent chip or menu, header "Usher · <folder>". Send one message; the fake answers.
   Walk every panel and settings screen in both locales: Claude Code and Hermes appear only in the MCP
   pointer text.
2. **First open, Usher not ready (US2, SC-287)**: for each card state in `data-model.md`, open the panel at
   600 px and 925 px tall in en-US and zh-TW and capture it. Expect one card in place of the welcome, one
   scroll area, nothing overlapping, the composer disabled, the MCP pointer at the end.
3. **In-card download (FR-635a)**: from `needs-download/consent`, press the button. Expect consent granted,
   progress shown in the card, then `needs-sign-in` (or no card if the fake reports ready). Force a failed
   install through the test seam: expect the failure wording and *Try again*.
4. **Settings (US3)**: open the settings page with Usher not downloaded, downloaded, ready, in both locales.
   Expect one Usher card with state, next step, *Check again*, *Test*; no *Make default*, no *Enabled*;
   a short MCP section.
5. **Upgrade (US4, SC-288)**: seed the host data with the extended `conversations-0.26.json` fixture
   (Claude Code, Hermes, Codex, DeepSeek and Usher entries), an `agentChoices` record with default
   `claude-code`, and `agents/claude-code/` and `agents/hermes/managed/` folders. Start. Expect: the panel
   opens on Usher without error; the list shows only the Usher conversations, which continue; the index
   file no longer holds the other entries; `agentChoices` is gone; both agent folders are gone.
6. **Owner trial (SC-289, D-044-5)**: on the release candidate, the owner downloads Usher from the panel
   card, signs in to a model in a terminal, and finishes one browser task.
