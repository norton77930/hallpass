# Design sources: palette A2 + settings layout L2

Picked by the owner on 2026-12-05 from the prototype comparison (a private artifact made during the spec
discussion). These captures come from the throwaway prototype branch `worktree-prototype-retheme-047`
(T1336): the `capture-settings.mjs` / `capture-panel.mjs` pages, run with palette A2. They are the `source`
of the 047 visual gates and are judged as a list of differences, not pixel by pixel.

All files are zh-TW. English states are `live` gates against the spec.

| Files | State | Size |
|---|---|---|
| `settings-L2-overview.A2.<light\|dark>.zh-TW.png` | Overview, full fixture: verdict, attention rows, six tiles | 1280 px page, 1.5× |
| `settings-L2-overview.empty.A2.*` | Overview, fresh-install fixture | same |
| `settings-L2-usher[.empty].A2.*` | Usher tab | same |
| `settings-L2-outside[.empty].A2.*` | Outside agents tab (empty: no paired agent, skills not installed) | same |
| `settings-L2-sites[.empty].A2.*` | Sites & permissions tab | same |
| `settings-L2-connection.A2.*` | Connection & diagnostics tab, with Appearance (no empty variant: it has no list) | same |
| `panel-conversation.A2.*` | Side panel, a conversation with a consent card | 400 px panel, 2× |
| `panel-sessions.A2.*` | Side panel, session cards | same |
| `panel-not-connected.A2.*` | Side panel, no agent connected | same |
| `corner-acting.A2.*`, `corner-menu.A2.*` | Corner card acting, and its menu open, on a schematic page | 900 px page, 2× |

## Where the spec wins over these pictures

The prototype is a look, not a specification. Where it differs from spec 047, the spec is followed and the
verifier reads the difference as expected:

1. **Panel not-connected**: the prototype has only "Check again". The product follows FR-688. With a known
   MCP server location, "Copy MCP setup" is primary, "Setup for other clients" is quiet and "Check again" is
   secondary. Without one, a run-the-installer sentence is shown and "Check again" is primary.
2. **Attention badge**: the prototype draws a pale amber disc with an amber "!". The product draws FR-684's
   badge: a filled `--warn` (or `--danger`) disc with the `--on-warn` glyph (R-616). Its place and size are
   as pictured.
3. **Overview items**: the prototype lists an informational row ("no outside agent connected", "i" mark)
   among the attention items and counts it in the verdict. The product lists only the items of
   data-model.md (bridge, Usher, skills with an update). Informational facts only mark their tile.
4. **Connection tab and Outside agents**: the MCP setup actions of FR-694 appear in both in the product. The
   prototype shows a copy button only in the Outside agents empty state, and its words are placeholders.
5. **Prototype faults not to copy** (found by the comparison's verifier):
   - the untinted strip above the panel's tab bar (the product's header band runs edge to edge, R-620);
   - a tile sub-line cut after one line (the product wraps to two lines first, R-622);
   - the upload-folder empty card without a next step (FR-689).
6. **Words**: the prototype's copy is the starting text. Catalog entries may reword it (R-622).
