# Data model: 044 the side panel keeps only Usher

## Panel agent entry (`packages/contracts/src/panel-agents.ts`)

| Id | 0.28.7 | 044 |
|---|---|---|
| `usher` | offered, fetched | offered, fetched (unchanged) |
| `claude-code` | offered, adapter, locked | **retired** `{ since: "<release>", route: "mcp" }` |
| `hermes` | offered, installed, managed | **retired** `{ since: "<release>", route: "mcp" }` |
| `codex` | retired (0.28.0) | retired |
| `deepseek` | retired (0.28.0) | retired |

- Offered list (`panelAgents()`): `["usher"]`.
- Id enum (`CONVERSATION_AGENTS`): all five, so stored files parse (R-590).
- Rule: no request naming a retired id reaches agent-specific code; the launcher refuses it.

## Conversation index entry (host data `conversations.json`)

Fields unchanged (`conversationEntrySchema`): conversationId, agent, agentSessionId, title, folder, mode,
times, resumable, model, lease. No content.

- At every broker start: entries whose `agent` is retired are removed, and the file is rewritten only if
  something was removed (R-591).
- Usher entries are untouched and stay continuable (SC-288).

## Stored agent choices (extension `chrome.storage.local`)

| Key | 0.28.7 | 044 |
|---|---|---|
| `agentChoices` `{ enabled: Record<agent, boolean>, default: agent \| null }` | read/written by the worker | removed at every worker start; schema and writer deleted (R-592) |
| `conversationLastAgent` | legacy, removed on first seed | removed at every worker start |

## Per-agent host files

| Path under host data | 044 |
|---|---|
| `agents/claude-code/…` (adapter version folders, pointer, `install-state.json`, `last-test.json`) | let go by #96's retired-entry cleanup (R-593) |
| `agents/hermes/…` (managed settings folder, `install-state.json`, `last-test.json`) | folder removed by the same cleanup (R-593) |
| `agent-models.json` keys for retired ids | left; harmless, parsed by the kept enum, never offered |

## First-open card states (side panel, new conversation, Usher not startable)

Derived from Usher's availability, its install state (`phase`, `percent`, `etaSeconds`) and the panel
consent. Exactly one state at a time; the welcome and suggestions are hidden while any of them shows.

| State | When | Card shows | Action |
|---|---|---|---|
| `needs-download/consent` | not downloaded, consent not given | what will be downloaded and run, size | *Allow and download* → consent, then install |
| `needs-download` | not downloaded, consent given | Usher must be downloaded first, size | *Download and install* → install |
| `downloading` | phase preparing / downloading / finishing | progress bar, percent, time left | *Cancel* → install-cancel |
| `download-failed` | phase failed / interrupted / cancelled | what happened (phase wording), link to diagnostics | *Try again* → install |
| `needs-sign-in` | downloaded, sign-in check reports no model | the missing sign-in, the terminal command (copy) | *Check again* → check-agents |
| `checking` | availability being checked | checking line | *Check again* |
| — (no card) | Usher ready | welcome + suggestions, composer enabled | — |

Every card state ends with the MCP pointer (FR-638). Transitions follow the install and readiness updates
the broker already sends; `done` leads to `needs-sign-in` or to no card, after the existing re-check.
