# Contract: tool answers changed by 042 (all routes)

## Same-tab calls (R-561, FR-606)

A call for a tab that already has a call in flight waits (FIFO, at most 4 waiting per tab) instead of
being refused. Refusals that remain:

- `{"outcome":"busy","reason":"tab-in-flight"}` — a fifth waiting call.
- `{"outcome":"busy","reason":"queue-timeout"}` — waited more than 60 s.

A waiting call dropped because the session stopped gets the answer a stopped call gets today (a dropped
link ends the waiting calls too). The router has no tab-close path: when a tab closes, its waiting calls
are still sent in turn and get the worker's answer for a closed tab (`stale` / `tab-gone`). A call's own
time bound starts when it is sent. The `tabs_context` description says that a call still waiting after
60 s (for example behind a consent card) is answered `queue-timeout`.

## tabs_create (R-563, FR-608)

Answer: `{ "tabId": number, "url": string, "title": string }` (url may be `about:blank` before the page
commits). Description updated to say so. `tabs_context` description corrected to its existing fields:
`tabId, url, title, active, windowId, holder`.

## Failed step reason (R-562, FR-607)

The panel's tool row for a failed hallpass call carries `reason` from the result's `reason` field mapped
to the closed set in [data-model.md](../data-model.md); the MCP answer itself is unchanged.
