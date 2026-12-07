# Research: 047 one product look

Decisions R-615 to R-624. Facts were read on main 6a137a5; file references are repository-relative.

## R-615 - where the palette lives, and one test for all four places

- **Decision**: The FR-678 values replace the 037 values in the three token blocks:
  - `apps/extension/src/side-panel/agent/tokens.css`: light `:root` and the dark `prefers-color-scheme` block;
  - `side-panel/agent/appearance.css`: the pinned `data-theme` blocks;
  - `settings/settings.css`: the pinned blocks.

  The corner card's style string in `content-runtime/indicator.ts` (the light and dark `.wrap{...}` blocks)
  takes the same values for the tokens it uses. `--header-bg` is added to the three CSS places.
  `tests/palette-037.test.ts` becomes `palette-047.test.ts`. It keeps the 037 parser (first `{...}` after an
  opener, `--name: #hex;`) and adds a fourth source: the two `.wrap{` blocks of indicator.ts, matched the same
  way. A palette change that misses one place then fails one test.
- **Dark edges (FR-678 note)**: dark `--line` moves from #2f3050 to #383a62, and `--line-strong` from #3c3d60
  to #4a4c78. Against `--bg` #15162a the edge goes from 1.41:1 to 1.65:1, close to light mode's
  `--line-strong` at 1.47:1 and `--line` at 1.24:1. The verifier had found the dark edges the faintest of the
  candidates. No other FR-678 value changes.
- **Corner card extras**: the card also has `--warn-line` (#e3c9a0 / #6b4d22, a tan warning edge) and a
  green pulse `rgba(44,116,67)`. `--warn-line` is a warning-family colour, not ground, and stays. The pulse
  moves to the A2 `--ok` (#23703f, i.e. `rgba(35,112,63)`). The dark `--danger` text on the Stop button
  (#3b0f0a) stays.
- **Glow**: `GLOW_ACCENT_LIGHT/DARK` (indicator.ts:106-107) already equal `--accent`; unchanged (FR-680).
  `palette-047.test.ts` asserts that they equal the accent's RGB.
- **Rationale**: 037 proved that one parser over all places stops drift. The corner card was the one place
  outside it; 045 hand-copied the 037 values into the string.
- **Alternatives**: having the card read CSS custom properties from the page was rejected. The card lives in
  a shadow root on arbitrary pages, and 045 kept it self-contained on purpose.

## R-616 - one attention badge

- **Decision**: one small React component and one CSS block, `AttentionMark`:
  - a 16 px round badge with a "!" glyph;
  - `--warn` ground for a warning and `--danger` for an error;
  - the glyph in new tokens `--on-warn` / `--on-danger`: #ffffff / #ffffff in light, #14152e / #14152e in
    dark.

  Contrast: warn 6.21 and 9.65, danger 6.94 and 8.30 (light and dark). The tokens are in all four places
  (R-615) and in the 006 FR-092 pair list.

  The component lives where both bundles can import it, as `apps/extension/src/ui-shared/AttentionMark.tsx`
  plus `attention.css` (new folder; the extension's Vite configs already resolve any `src/` path).
  - Panel: the session card's state dot (`agent.css:598-605` `::before`) becomes the badge. The amber edge and
    3 px ring of `[data-attention]` (`agent.css:390-394`) become a 1 px `--warn` edge with no ring. The
    consent and pairing cards keep their indigo top edge, which marks "a question for you" (it is not a
    warning) and is unchanged by the palette.
  - Settings: `parts.tsx` `Mark` keeps its API. Its warn and error variants render `AttentionMark`, so every
    caller (AgentCard rows, tools table, connection checks, Overview rows) changes at once. The info
    variant keeps its quiet glyph. The side-list dot is replaced by the tab dot of L2.
- **Rationale**: the verifier found S3 missed on every palette because there were two styles. The settings
  glyph was the one that read in both surfaces once it got a ground.
- **Alternatives**: the panel's amber dot plus bold text everywhere was rejected. On the settings page's
  long rows the dot alone was too small to find.

## R-617 - settings information architecture (L2)

- **Decision**: `routes.ts` `SETTINGS_SECTIONS` becomes `overview`, `usher`, `outside`, `sites`,
  `connection`. `parseRoute` maps the old heads:

  | Old head | New tab |
  |---|---|
  | `agents`, `agents/<id>` | `usher`, with the agent still in the route |
  | `tools` | `usher` |
  | `sites`, `sites?site=` | `sites` |
  | `connection` | `connection` |
  | anything else | `overview` |

  `formatRoute` writes only new heads. `open-settings.ts` and the panel keep sending the old hashes, which
  now parse to the new tabs (FR-686).

  Content per tab, reusing today's components:
  - **usher**: `AgentsSection` (Usher card, notes) + `BrowserToolsSection` (switch and table).
  - **outside**: `OutsideAgents` (moved from `SitesSection`) + `SkillSection` (moved from `AgentsSection`) +
    the MCP setup actions (R-618). The purple `mcp-route` note becomes this tab's one-line description
    instead of a box, which removes the overlap defect.
  - **sites**: `SiteRows` + `RememberedMoves` + `UploadFolders`.
  - **connection**: `ConnectionSection` + `DiagnosticsSection` + the MCP setup actions + appearance (the
    theme and language selects move out of the top bar into an "Appearance" block here).

  The top bar keeps the mark, the title and a bridge pill (connected / not connected / needs update, from
  `helperStatus`), then the tab row on `--header-bg`.
- **Overview model**: a pure function `overviewModel(state, t)` in `settings/overview-model.ts` returns the
  verdict, the attention items in a fixed order, and the six tiles. Item sources, all from existing state:
  - the bridge not connected or needing an update (`helperStatus`);
  - Usher needing a download, an install or a sign-in (`summarize` in `agent-model.ts`, the same three kinds
    it counts today);
  - an installed skill with an update (the skill state `SkillSection` already reads).

  Tiles: connection, Usher, outside agents (paired count), sites (count and mode breakdown), upload folders
  (count), agent skills. Unit-tested without React.
- **Rationale**: the prototype's L2 already proved the grouping. Reusing the section components keeps every
  behaviour and most tests. Only containers and routes move.
- **Alternatives**: rewriting the sections as the prototype did (its own `parts.tsx`) was rejected. That
  would re-implement working settings and lose their tests; the prototype is a look, not code (FR-691).

## R-618 - the helper reports its MCP server (Q1 = B)

- **Decision**:
  - **Host**: `native-host.ts` adds `mcpServerPath` to the `relay-started` frame it already sends
    (native-host.ts:280). It computes the path with `fileURLToPath(new URL("./mcp-server.js", import.meta.url))`,
    the same expression `broker.ts:275` uses. `mcp-server.js` sits beside `native-host.js` both in the release
    `host/` folder and in `packages/agent-host/dist`. The field is sent only when that file exists.
  - **Contract**: `packages/contracts/src/agent-tools.ts`, the `relay-started` member (3779-3786) gets
    `mcpServerPath: z.string().min(1).max(4096).optional()`, and `agentBridgeDiagnosticsSchema` (4351-4362)
    gets the same optional field. The settings state already forwards `diagnostics` (`settings.ts:107-109`,
    `settings-port.ts:158`).
  - **Worker**: `agent-runtime.ts` stores the value in `chrome.storage.local` under `agentMcpServerPath` on
    every `relay-started` that carries it, and reads it back into `readBridgeDiagnostics()`. Other greeting
    facts stay in `storage.session`. This value must outlive a browser restart, because the not-connected
    page is exactly when the relay may be absent (spec edge case).
  - **Texts**: a pure function `mcpSetupTexts(path)` in `apps/extension/src/ui-shared/mcp-setup.ts` (shared by panel and settings)
    returns the two strings the installers print:
    - `claude mcp add hallpass --scope user -- node "<path>"`;
    - `{ "command": "node", "args": ["<path with \ escaped as \\ and " as \">"] }`.

    A unit test reads `scripts/package/install.ps1` and `install.sh` and asserts that their templates
    produce the same two strings for a sample path. A change to either side then fails.
- **Compatibility**: every schema on the path is `strictObject`. An extension older than the helper would
  refuse a frame with the new key. The helper and the extension carry one version (`tool-offering.ts`
  `SERVER_VERSION` pinned to the extension by a contract test) and are built and installed together. An
  older helper without the field still parses, and the button falls back (FR-693). This is the same
  additive pattern `recordPath` used (comment at agent-tools.ts:3783-3784).
- **Privacy**: the path is a local file path. It is stored only in this browser's local extension storage,
  shown only in the panel's folded details and the copy actions, and never sent anywhere. The settings
  diagnostics copy keeps excluding paths (024 FR-395).
- **Risk**: cross-module compatibility between helper, contracts and worker → R1, `code-reviewer` after the
  slice.
- **Alternatives**: a new host request, "where is your MCP server", was rejected: it needs the host to be
  up at the moment of asking, which the not-connected case lacks. Reading the native host manifest from
  the extension is impossible (no file access).

## R-619 - the panel's not-connected page

- **Decision**: `NotConnected.tsx` becomes the centred empty state of FR-688:
  - the mark (CSS-drawn, as the prototype's `panel-polish.css` did), the title and the variant body;
  - the actions.

  With `diagnostics.mcpServerPath`:
  - primary "Copy MCP setup" (Claude Code line);
  - quiet "Setup for other clients" (definition);
  - secondary "Check again".

  Without it, the body is a variant sentence that says to run the installer from the downloaded folder, and
  "Check again" is primary.

  Copy uses `navigator.clipboard.writeText` from the click (the panel is an extension page, so a user
  gesture suffices). It confirms in place ("Copied"), and on refusal says so and puts both texts in the
  folded details. New `agent.*` keys go in both catalogs and `AGENT_PANEL_KEYS`.
- **Settings**: the same two actions appear in `connection` and in the `outside` empty state, through one
  `McpSetupActions` component in `settings/connection/`.

## R-620 - header ground

- **Decision**: the shell's 12 px padding is what leaves the untinted strip (`agent.css:15-31`). The tab bar
  becomes the panel's top band:
  - it moves to the top of the shell with negative inline and top margins equal to the shell padding, so
    its `--header-bg` runs edge to edge;
  - the prompt and notice cards that render above the tablist today (`AgentShell.tsx:729,735`) render
    directly below it.

  Without a conversation there are no tabs. The status row then takes the same band. Settings: `.top`
  gets `--header-bg` full width.
- **Rationale**: the order change is the only way to have a header edge-to-edge while a card is showing.
  The cards stay on every tab, so nothing is hidden. This counts as styling, not behaviour; the design
  captures show it.

## R-621 - shipped defects

- **Decision**:
  - The info note (`settings.css:532-535`) gets `box-sizing: border-box; max-width: 100%` and its own margin.
    It no longer sits in the `mcp-route` place (R-617).
  - Headings focused on navigation keep `tabIndex=-1` for screen readers, and get
    `:focus:not(:focus-visible){outline:none}` (`settings.css:146-149`), so only keyboard arrival shows a ring.

## R-622 - copy and keys

- **Decision**:
  - New keys go in `locales/en-US.ts` and `zh-TW.ts`, listed in `SETTINGS_KEYS` or `AGENT_PANEL_KEYS`, as
    literals (the contract test scans for them).
  - Tab names follow the spec's Assumptions.
  - Every empty state of FR-689 gets a `*.empty.next` sentence.
  - Words are taken from the prototype copy where it read well (`proto-src` copy.ts), rewritten as catalog
    entries.
  - Text is never clipped: no `white-space: nowrap` on empty-state lines, and tiles wrap their sub-line to
    two lines with an ellipsis only on the third.

## R-623 - design sources (G0)

- **Decision**: before implementation, main recaptures the prototype in palette A2, light and dark,
  zh-TW:
  - L2 Overview, each L2 tab, full and empty fixture;
  - the panel's conversation, sessions and not-connected views;
  - the corner card (acting, menu).

  The prototype branch has every switch needed (`palette=A2&scheme=…&layout=L2&data=…`), from
  `worktree-prototype-retheme-047` in a scratch checkout. The captures go to `specs/047-product-retheme/design/`
  with a README stating:
  - locale, theme, fixture, width;
  - "not pixel-exact";
  - the known prototype faults the product must not copy: the untinted strip, the clipped empty sentence,
    the upload card without a next step, and the panel empty state's prototype button text (the real one
    is FR-688's).

  English states are `live` gates against the spec.

## R-624 - slices and review

See plan.md "Slices and dispatch".
- Review: the R1 trigger is cross-module compatibility (R-618) → `code-reviewer` on S1.
- No `architecture-reviewer`: the frame gains one optional field and no boundary moves.
- Everything else closes with tests, live captures and visual gates.
