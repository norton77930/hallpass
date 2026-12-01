# First-open card mockups (design gate G, T1248-T1250)

The owner picked **variant A** on 2026-12-01: the download and sign-in steps are listed together, the
current one is marked, and a step that cannot be done yet is grey with no button. Variant B (only the
current step, the next one named below) was not picked.

The screenshots are the source of the `visual` gates in the acceptance file. They are drawn at a 600 px
panel height in zh-TW and are not pixel-exact: a capture is judged on layout, what is read first, which
buttons show and the statements below. The en-US and 925 px captures are judged against the same
pictures.

| State (data-model.md) | Mockup |
|---|---|
| `needs-download/consent` | `a-needs-download-consent.zh-TW.png` |
| `needs-download` | same picture; the button reads *Download and install* instead of *Allow and download* |
| `downloading` | `a-downloading.zh-TW.png` |
| `download-failed` | `a-download-failed.zh-TW.png` |
| `needs-sign-in` | `a-needs-sign-in.zh-TW.png` |

`checking` and "Usher ready" (no card, the welcome as today) have no mockup; they are `live` gates.

## Usability statements (settled with the owner, 2026-12-01)

- **S1**: at a 600 px panel height the current step and its button are visible without scrolling.
- **S2**: the panel has at most one scroll area.
- **S3**: no button is shown that cannot work in that state.
- **S4**: when Usher is ready, the welcome is the same as before this spec.
- **S5**: before pressing the download button, the user can tell the download size and where Usher runs.
- **S6**: after a failed download, the user can tell what to do next.

Both variants met all six; the pick was a preference for seeing the whole flow at once.
