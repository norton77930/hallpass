# Data Model: 042

## Panel agent entry (contracts `panel-agents.ts`, R-553)

| Field | Type | Rule |
|---|---|---|
| `id` | string literal | unique; becomes a member of `CONVERSATION_AGENTS` |
| `names` | `{ "en-US": string; "zh-TW": string }` | both required, non-empty |
| `notes` | `{ "en-US": string[]; "zh-TW": string[] }` | same length in both locales |
| `mark` | one character | unique across entries |
| `obtain` | `adapter` \| `installed` \| `fetched` | with `package`, `version` (exact) for adapter/fetched; `downloadSize` text; `installTimeoutMs` |
| `start` | `{ cliFile?, launchArgs?, expectedAccepts? }` | as in 021 descriptions |
| `continueWith` | `load` \| `resume` | Usher `load` |
| `lock` | `claude-tool-list` \| `hermes-managed` \| `browser-only-by-build` | with `minVersion` for `claude-tool-list` (R-557) |
| `takesBrowserTools` | `true` | every offered entry; retired entries keep their old value |
| `signIn` | `{ check: "usher-status" \| "none"; nextStep: { "en-US", "zh-TW" } }` | Usher `usher-status` (R-559) |
| `retired` | `{ since: string; route: "mcp" }` optional | Codex, DeepSeek (R-554) |
| `profile` | `{ source?, version?, signature? }` optional | reserved, unused (FR-598) |

Host-only hooks (broker): `launchSettings(entry)` (Hermes managed layer), `beforeLaunch(entry)`; keyed by
entry id, absent for most entries.

Derived: `CONVERSATION_AGENTS = PANEL_AGENT_ENTRIES.map(e => e.id)`; `panelAgents()` = entries without
`retired`.

## Conversation entry (index, contracts `conversation.ts`)

Unchanged fields. `agent` accepts every entry id including retired. `mode` keeps parsing `strict` and
`agent-review`; it no longer changes behaviour (R-556). Derived state: `retired` when the entry is
retired → listed and explained, no messages shown (owner ruling A, 2026-11-22; no Hallpass transcript
store); open, send and `set-model` answer the error code `agent-retired` (the relay keeps the
conversation open, as for `cannot-resume`).

## Availability (contracts `CONVERSATION_AVAILABILITIES`)

`missing` | `needs-install` | `needs-sign-in` (new, R-559) | `ready` | `version-problem` (also: Claude
Code below the lock's `minVersion`, R-557) | `checking` (new 2026-11-30, with 024 R-374 / #25: a readiness
command ran out of its 5 s bound and is asked once more in the background; not known yet - neither ready nor
a definite not-ready, and no default, first-open choice or setup card treats it as an answer; a later
overview replaces it).

## Tool row (`ToolView`)

Adds optional `reason`: `tab-busy` \| `queue-timeout` \| `refused-by-site` \| `not-a-browser-tool` \|
`other` (closed set; locale words; R-562).

## Per-tab call queue (agent-host router, R-561)

State per tab: `inFlight: callId | null`, `waiting: Call[]` (max 4). Transitions: arrive → send if idle,
else enqueue (or refuse `busy/tab-in-flight` when 4 wait); finish → send next; wait > 60 s →
`busy/queue-timeout`; session stop (or a dropped link) → drop waiting with the stopped-call answer. A
closed tab has no transition here: its waiting calls are sent in turn and get the worker's `stale` /
`tab-gone`. The time bound of a call starts when it is sent.
