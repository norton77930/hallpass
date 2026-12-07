# Data model: 047

## Palette token (FR-678, R-615, R-616)

| Field | Rule |
|---|---|
| name | one of the FR-678 names, plus `--header-bg`, `--on-warn`, `--on-danger` |
| light, dark | `#rrggbb`; dark `--line` #383a62 and `--line-strong` #4a4c78 (R-615) |
| places | `tokens.css` (light `:root`, dark media block), `appearance.css` (both pinned blocks), `settings.css` (both pinned blocks), `indicator.ts` corner card `.wrap{}` (light, dark; only the tokens the card uses) |

Invariants: every place carries the same value per token and theme (test). `GLOW_ACCENT_LIGHT/DARK` equal
`--accent`. Every FR-092 text pair and the badge glyph pairs are 4.5:1 or more.

## MCP server location (FR-693, R-618)

| Where | Shape | Lifetime |
|---|---|---|
| `relay-started` frame | `mcpServerPath?: string` (1..4096 chars), sent only when the file exists | per relay start |
| `chrome.storage.local["agentMcpServerPath"]` | string | until a later report replaces it, or the extension is removed |
| `agentBridgeDiagnostics.mcpServerPath` | optional string | projected to the panel and the settings state |

Transitions: when a frame carries the field, the stored value is replaced, even if it is unchanged. When a
frame lacks it (an older helper), the stored value is kept. Nothing deletes it except extension removal.

## MCP setup texts (R-618)

`mcpSetupTexts(path) → { claudeCode: string, definition: string }`, equal to what `install.ps1` and
`install.sh` print for the same path. Unknown path → no texts, and the UI takes the fallback of FR-688.

## Settings route (FR-686, R-617)

`{ section: "overview" | "usher" | "outside" | "sites" | "connection", agent?: string, site?: string }`.

| Old head | Parses to |
|---|---|
| `agents`, `agents/<id>` | `usher` (with `agent`) |
| `tools` | `usher` |
| `sites`, `sites?site=` | `sites` (with `site`) |
| `connection` | `connection` |
| `""` or any other head | `overview` |

## Overview model (FR-685, R-617)

```
Overview = { verdict: "fine" | "attention", items: AttentionItem[], tiles: Tile[6] }
AttentionItem = { id, severity: "warning" | "error", titleKey, reasonKey, params, tab, actionKey }
Tile = { id: "connection"|"usher"|"outside"|"sites"|"uploads"|"skills", state: "ok"|"attention"|"info",
         valueText, subText, subTitle?, tab }
```

Tile sub-lines (acceptance round 1, 2026-12-05):
- `uploads`: `subText` names each folder by its last path segment (`\` and `/` both separate; a trailing
  separator is ignored); `subTitle` holds the full paths, one per line, for the tile's tooltip.
- `skills`: `subText` names only the skill folders in the state the tile's value states (e.g. the folders
  with an update). The Outside agents tab still lists every folder with its own state.
- A sub-line wraps as far as it needs (no line limit, never cut) and never breaks inside a zh-TW word
  (acceptance round 2: a two-line limit cut the Outside agents tile's next step at 800 px).

Item order:
1. bridge (error when not connected, warning when an update is needed);
2. Usher (warning: download / install / sign-in);
3. each skill with an update (warning).

`verdict` is `attention` when `items` is not empty. Informational facts (no outside agent paired, no site,
no upload folder) only change their tile's `state` to `info`.
