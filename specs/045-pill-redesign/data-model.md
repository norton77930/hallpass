# Data model: 045

Nothing new is stored. Everything below is derived in the worker or drawn in the page.

## Indicator state (per session, shown in every tab it holds)

| Field | Source |
|---|---|
| `mode` | R-599: `held` if the 034 hold has the session; else `acting` if a call is in flight, a call ended < 5 s ago, or (panel) the conversation is `starting` / `running` / `waiting-for-owner`; else `idle` |
| `kind` | `panel` when the live session is a side-panel conversation, else `outside` |
| `edge` | 035 stored edge, unchanged |

Transitions (raised to every held tab on each change, R-600):

```text
idle ──call starts / conversation running──▶ acting
acting ──last call ended 5 s ago and no running conversation──▶ idle
acting ──owner Stop, outside agent──▶ held
acting ──owner Stop, panel conversation──▶ idle (when the conversation stops)
idle ──owner "Stop this agent", outside agent──▶ held
held ──owner Resume──▶ idle (or acting at the next call)
any ──session lets the tab go / ends──▶ hidden
```

The page adds two transient overlays on the current state: the not-delivered note (2 s rule, 034) and the
nothing-to-stop note (about 3 s).

## Activity watcher (worker, in memory)

Per outside or panel session: `lastCallEndedAt?`, one linger timer, `lastRaisedMode`. Lost on a worker
restart (R-600).

## Session view (worker → side panel)

`conversationId?` added for side-panel conversation sessions (R-605). The card title is that conversation's
`title` from the panel state's conversation list, else "Usher".
