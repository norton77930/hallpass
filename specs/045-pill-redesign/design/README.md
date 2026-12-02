# Design sources: prototype variant V1 (corner card)

Picked by the owner on 2026-12-02. Captured from the prototype page (published as a private artifact during
the spec discussion) by T1270: one PNG per state × page colour × locale, each showing the card on a
schematic page at 2× scale. These are the `source` of the visual gates in the acceptance file. They are
compared as a judged diff list, not pixel by pixel.

| File | State |
|---|---|
| `acting.<light|dark>.<locale>.png` | acting: mark, live dot, "Working in this tab", Stop, "⋯"; edge glow |
| `pressed.<light|dark>.<locale>.png` | right after a Stop press, before the answer (reference only, no gate) |
| `idle.<light|dark>.<locale>.png` | idle: mark, "Hallpass · idle", no Stop, no glow; the card opens the menu |
| `held.<light|dark>.<locale>.png` | stopped (outside agent held): "Stopped", Resume, "⋯" |
| `undelivered.<light|dark>.<locale>.png` | the not-delivered message after 2 s |
| `menu.<light|dark>.<locale>.png` | the "⋯" menu open |

Light pages are drawn with the light card and dark pages with the dark card; the spec chooses the card's
look by the browser's colour scheme (FR-659). The prototype's words are the starting copy (spec
Assumptions).
