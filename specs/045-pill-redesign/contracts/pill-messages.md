# Contract: indicator messages (045)

Internal to the extension bundle (worker ⇄ content runtime). Supersedes the message shapes of
`specs/034-pill-stop/contracts/pill-messages.md` and `specs/035-pill-move/contracts/pill-messages.md` for
the pill's display; the press messages of 034 and 035 are kept, one is added.

## Worker → page: show

```ts
{
  type: <unchanged indicator type>,    // as in agent-tools/indicator.ts today
  show: true,
  mode: "acting" | "idle" | "held",
  kind: "panel" | "outside",
  edge?: "top" | "bottom",             // 035, unchanged
  // words, in the owner's locale, plain text:
  actingLabel: string,                 // "Working in this tab"
  idleLabel: string,                   // "Hallpass · idle"
  heldLabel: string,                   // "Stopped"
  stop: string, resume: string,
  menu: string,                        // accessible name of "⋯" and of the idle card
  backToTab: string, openPanel: string,
  moveTop: string, moveBottom: string,
  stopAgent: string,                   // menu item, outside agents only
  nothingToStop: string,
  stopUndelivered: string, resumeUndelivered: string,
  panelUnopened: string                // 035: the open press found no way to open the panel
}
```

`{ type, show: false }` hides the card and the glow (unchanged). The page refuses a show message missing any
listed field.

## Page → worker: presses

Each is sent only for a press the browser marks as the user's own.

| Body | From | Worker answer |
|---|---|---|
| `{ type: "ui.agent.pill-stop" }` | acting card's Stop | acting: 034 behaviour, `{accepted:true}`; idle: `{accepted:true, outcome:"nothing"}` |
| `{ type: "ui.agent.pill-resume" }` | held card's Resume | 034, unchanged |
| `{ type: "ui.agent.pill-hold" }` **new** | menu "Stop this agent" | outside agent: hold as 034, `{accepted:true}`; panel session: `{accepted:false}` |
| `{ type: "ui.agent.focus-main" }` | menu | unchanged |
| open side panel, move | menu | 035, unchanged; an open answer that the panel did not open shows `panelUnopened` on the card as 035 did |

The page resends a stop, resume or hold press once after 1 s without an answer, and shows `stopUndelivered`
or `resumeUndelivered` after 2 s (034 FR-522). An `outcome: "nothing"` answer shows `nothingToStop` for
about 3 s.

### Note words (settled 2026-12-02, after the first visual verdicts)

The page shows a note in place of the card's label, in the warn look, with the warning mark and the "⋯"
button only (no Stop or Resume while the note shows, as in the prototype's not-delivered capture). Each note
must fit one line from a 360 px window (FR-658), so the words are short; what to do next is one press away
in the "⋯" menu (open side panel):

| Field | en-US | zh-TW |
|---|---|---|
| `stopUndelivered` | Stop didn't reach Hallpass | 停止沒有送達 |
| `resumeUndelivered` | Resume didn't reach Hallpass | 繼續沒有送達 |
| `panelUnopened` | Side panel didn't open | 側邊欄沒有打開 |
| `nothingToStop` | Nothing to stop right now | 目前沒有要停止的動作 |

The page-edge glow while acting is a faint glow in the panel's accent colour (prototype V1: 「淡淡的品牌色光暈」),
not the earlier red.

## Worker → side panel: session view

`agentSessionViewSchema` gains `conversationId?: string` (same bounds as the conversation index id), set
only for side-panel conversation sessions; `label` is not set for them.
