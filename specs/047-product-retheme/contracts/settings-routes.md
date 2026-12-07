# Contract: settings addresses (FR-683, FR-686, R-617)

Fixed before S3 starts.

## Tabs

| Tab | Hash | English | Traditional Chinese |
|---|---|---|---|
| overview | `#overview` (default) | Overview | 總覽 |
| usher | `#usher`, `#usher/<agent>` | Usher | 側欄 Usher |
| outside | `#outside` | Outside agents | 外部代理程式 |
| sites | `#sites`, `#sites?site=<origin>` | Sites & permissions | 網站與權限 |
| connection | `#connection` | Connection & diagnostics | 連線與診斷 |

## Old addresses (must keep working; senders are not changed)

| Sent today by | Hash | Opens |
|---|---|---|
| panel status row, Usher setup card | `#agents`, `#agents/<agent>` | usher (agent card marked) |
| panel site row | `#sites?site=<origin>` | sites (row marked or "no longer listed") |
| Usher setup card | `#sites` | sites |
| (none today) | `#tools` | usher |
| (none today) | `#connection` | connection |
| anything else, empty | | overview |

`formatRoute` writes only the new hashes. A test walks every row of both tables.

## Data handles kept for tests and captures

Every `data-section-body="<old section>"` and existing `data-*` handle on the moved components stays on
the component, so the packaged settings spec and verify-hallpass reach conditions keep matching.

New handles:
- `data-settings-tab="<tab>"` on each tab button;
- `data-overview-verdict="fine|attention"`;
- `data-overview-item="<id>"`;
- `data-overview-tile="<id>"`;
- `data-mcp-setup="claude|definition"` on the copy actions (panel and settings).
