# Contract: broker answers to agent permission requests (R-555)

For a panel conversation, on `session/request_permission`:

| Request names | Broker answer | Panel shows |
|---|---|---|
| a tool of the session's `hallpass` server (`mcp__hallpass__<t>` in `_meta`, or title `hallpass - <t> (MCP)`), `<t>` in the contracts tool list | the request's allow-once option | tool row; no card |
| anything else | the request's reject option (or `cancelled` if it offers none); log `permission.non-browser` | refused row, reason `not-a-browser-tool` |
| no live turn | `cancelled` (as today) | nothing |

Consent for the browser action is then Hallpass's site gate, unchanged (effect tools on an `ask` site
raise Hallpass's card; reading, screenshots and tab tools are ungated on every route). The 019
"allow for this conversation" rules are removed. If Q-042-1 is answered Option B, requests naming an
extra panel server get a card every time (no rule).
