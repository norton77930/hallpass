# Research: 045 the page indicator, the extension's name and session titles

Decisions R-599..R-606. Code references are to the tree at 20c07d5 (0.29.0).

## R-599 Where the indicator state is decided

**Decision**: the worker keeps deciding the state, as `pillModeOf` does today (agent-runtime.ts ~1101), and
the page only draws it. The mode values become `acting`, `idle` and `held`:

- `held`: the 034 hold mirror has the session (unchanged).
- `acting`: any of
  - the session has a browser call in flight (`stops.inFlight(sessionId) > 0`, agent-tools/stop.ts);
  - the session's last call ended less than `ACTING_LINGER_MS = 5000` ago (Q1, FR-648);
  - the session is a side-panel conversation whose conversation `state` is `starting`, `running` or
    `waiting-for-owner` (FR-647; states from contracts conversation.ts `CONVERSATION_STATES`).
- `idle`: otherwise.

The session kind (`panel` or outside) travels with the mode as `kind`, because the menu differs (R-602).

**Rationale**: the worker already owns holds, leases and strings, and is the only place that sees both call
counts and conversation states. The page has no way to know either.

**Alternatives**: deciding in the page from pointer activity (no signal for "waiting for a consent card",
and every frame would need it); a turn-state-only rule for panel conversations (misses a call that runs
while the broker's overview frame is late, so the call counts too).

## R-600 How a state change reaches every held tab within 1 s

**Decision**: a small *activity watcher* in the worker, created beside `createAgentIndicator`, with an
injected clock (`now`, `setTimer`, `clearTimer`), following `group-presenter.ts`'s linger (its
`lingerMs` option and `setTimeout`):

- it listens to `stops.onChange` (fires when a session's in-flight count moves); on a move to 0 it records
  the end time and arms one timer per session for `ACTING_LINGER_MS`; on a move above 0 it clears that
  timer;
- it listens to conversation overview changes in `conversation-relay.ts` (the `conversation-overview`
  entries' `state`, relay ~501-523) through a new `onConversationState(conversationId, state)` callback,
  and maps the conversation to its session through `panelTokens` (panel-sessions.ts ~85);
- whenever the derived mode of a session changes, it calls `indicator.raiseSession(sessionId)`, which
  already sends to every tab the session holds (agent-tools/indicator.ts ~199). It raises only on a change,
  so a busy agent does not flood pages.

A worker restart starts every session as `idle` unless a call or a running conversation says otherwise;
the linger is not persisted (a lost linger shows `idle` at most 5 s early).

**Alternatives**: polling every second (wasteful, and still up to 1 s late); persisting the linger
(nothing the owner would notice).

## R-601 The Stop press, "nothing to stop" and the new press types

**Decision**:

- The acting card's Stop sends `ui.agent.pill-stop` as today. The worker re-derives the mode on arrival:
  - `acting`: as today: a panel conversation is stopped (034 FR-519); an outside agent is held (034).
  - `idle`: nothing is stopped or held, and the reply is `{ accepted: true, outcome: "nothing" }`; the page
    shows the worker-supplied `nothingToStop` text for about 3 s and keeps the idle card (FR-651).
- New `ui.agent.pill-hold` (the idle menu's "Stop this agent", outside agents only, Q2, FR-652) runs the
  exact hold path of `pill-stop` for an outside agent (agent-runtime.ts ~2850-2882), whether or not a call
  is in flight. For a panel session it is refused (`accepted: false`), because the menu never offers it
  there.
- `ui.agent.focus-main`, the open press and the move press are unchanged; they move into the menu.
- The 034 resend at 1 s and the not-delivered note at 2 s (`PILL_RESEND_MS`, `PILL_UNDELIVERED_MS`) apply
  to `pill-stop`, `pill-resume` and `pill-hold`.

**Rationale**: the hold logic is reused, not changed, so the risk class stays UI. The answer the owner
lacked in the trial ("Stop did nothing") becomes a visible sentence.

## R-602 The corner card in the page

**Decision**:

- The indicator's host element keeps the existing marker attribute (`data-hallpass-pill`) and the
  exclusion that keeps it out of `find` and page reads. Its content moves into an **open shadow root**
  with one `<style>` element, so the card's hover, focus, menu and dark styles are CSS rules that the page's
  CSS cannot reach. Open, not closed, so the packaged gate can read the card's words.
- Light or dark comes from `matchMedia("(prefers-color-scheme: dark)")` inside the shadow CSS (the
  browser's scheme, not the page's `color-scheme`), FR-659.
- Palette: the side panel's warm tokens from spec 037 (apps/extension/src/side-panel/agent/agent.css),
  copied as values into the shadow style; the Hallpass mark is the existing extension icon's shape drawn as
  inline SVG.
- Layout per the picked prototype variant V1:
  - acting: mark, a live dot, "Working in this tab", a filled Stop button, a "⋯" button; radius 12 px;
  - idle: mark and "Hallpass · idle"; at most 40 × 200 px (SC-292); the whole card is one button that
    opens the menu;
  - held: mark, "Stopped", a Resume button, "⋯";
  - the menu: a list under the card (above it at the bottom edge), items back to the agent's tab, open
    side panel, move to the other edge, and for outside idle agents "Stop this agent".
- The page-edge glow (`drawGlow`) is drawn only in `acting`.
- 035's places and stepping aside (`placeFor`, `placePill`, `refreshPlace`) are kept; they now move the
  host element.
- Every pressable element goes through the existing owner-press check (`isTrustedEvent ?? isTrusted`,
  content-runtime/indicator.ts ~494); the menu button and the idle card do not open the menu on an agent's
  press (FR-654).
- All words still come from the worker message (R-603); the page holds no text of its own.

**Alternatives**: keeping inline styles (no hover or focus states, no menu styling, no dark rule without
script); a closed shadow root (the gate could not read the words).

## R-603 The message to the page

**Decision**: the worker-to-page `IndicatorMessage` (agent-tools/indicator.ts ~38-54, page guard
content-runtime/indicator.ts ~128-139) is internal to the extension bundle and has no contract schema. It
gains `mode: "acting" | "idle" | "held"`, `kind: "panel" | "outside"` and the strings `actingLabel`,
`idleLabel`, `heldLabel` (kept), `stop`, `resume`, `menu`, `backToTab`, `openPanel`, `moveTop`,
`moveBottom`, `stopAgent`, `nothingToStop`, `stopUndelivered`, `resumeUndelivered`. The page guard accepts
the new shape only. See [contracts/pill-messages.md](contracts/pill-messages.md).

Content runtime and worker ship in one bundle, and 033's re-injection replaces an old page runtime after an
update, so no mixed-version state needs handling.

## R-604 The extension's name

**Decision**: `extName.agent` and `agent.appTitle` in `apps/extension/src/locales/zh-TW.ts` become
"Hallpass". `extActionTitle.agent` and `extCommandDescription.agent` stay localized. The manifest has no
description field and no `extDescription` key exists, so FR-661's "description stays localized" is read as
the action title and the command description (spec amended). Pins to update:
`tests/contract/hallpass-identity.contract.test.ts` ~44-53, `tests/contract/release-build.contract.test.ts`
~55-68.

## R-605 Session card titles for side-panel conversations

**Decision**: the worker's session projection (agent-runtime.ts ~3676-3696) adds `conversationId` for a
panel session (via `panelTokenOf` and `panelTokens.conversationOf`), and leaves `label` out for it.
`agentSessionViewSchema` (packages/contracts/src/agent-tools.ts ~4262) gains an optional
`conversationId`. `SessionCard.tsx` titles such a card with the matching `ConversationView.title` from the
same panel state (`conversation.conversations`), else "Usher" (the agent's name, not translated). The title
is one line with an ellipsis and the full title on hover. Outside agents' cards are unchanged.

**Rationale**: both lists already arrive in one state object, so the title follows renames with no new
message.

## R-606 Slices, review and acceptance

See [plan.md](plan.md). No R1 trigger fires: the hold path and the owner-press check are reused unchanged;
the new press type only routes to the existing hold. No `code-reviewer` by default.
