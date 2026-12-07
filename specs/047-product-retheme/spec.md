# Feature Specification: 047 one product look - cool indigo palette and an overview settings page

**Feature Branch**: `spec-047-retheme`

**Created**: 2026-12-05

**Status**: Implemented 2026-12-05; acceptance done (results in coverage.md); two owner rulings and the owner's look open before merge

**Input**: Owner, 2026-12-05: 「目前操作畫面有進行調整(藍色系), 但側邊攔 + 設定畫面 還是之前的模板 我覺得風格不一致」,
「就是Hallpass在操作網頁的時候 那層藍藍的光暈」, 「主要我是想看起來風格一致, 然後像個產品 因為我準備去推廣」; the
five usability statements and the three settings layouts approved with 「可以」; and, on the prototype comparison
(artifact 98NZCVsNxhra6XWmyv8vr8, prototype branch `worktree-prototype-retheme-047` at 47dadf6), the pick of
palette A2 and settings layout L2: 「依照你建議」.

Numbering starts at FR-678, SC-303, R-615 and T1336.

## What happens today

While an agent acts in a tab, Hallpass draws an indigo glow along the page edge (045). On a white page the
glow reads as cool blue. The side panel, the settings page and the corner card on the page sit on spec 037's
warm paper ground (D-037-1). The indigo accent is the same everywhere (D-037-2), so the mismatch the owner sees
comes from the warm ground beside a cool glow, not from the accent.

The prototype review against the owner's statements also found problems that exist whatever the palette:

1. The side panel and the settings page mark "needs your attention" in two ways. The panel uses an amber
   dot and bold amber text on a session card, and a warm amber edge and ring around that card. The settings
   page uses a bare "!" glyph in amber, without a badge. The ring does not follow the palette. In dark mode the "!" is dark brown on dark amber and hard to read.
2. The settings page opens on "Agents". It does not say whether everything is fine. Its side list says
   "1 needs attention" without saying which item.
3. The purple notice on the settings page is wider than the card below it and overlaps its top edge. Each
   section heading shows a thick focus box after the owner picks the section in the side list.
4. The side panel's "no agent connected" page offers only "check the connection again". It does not tell the
   owner how to connect an agent. The command that adds Hallpass to an agent names the folder Hallpass was
   installed in (README, Install), and today only the local host knows that folder; the extension does not.
5. Several empty lists only say "none yet" and do not say what to do next.

## Clarifications

### Session 2026-12-05

- Q1: The MCP command names the folder Hallpass was installed in, which only the local host knows. What does
  the panel's connect-an-agent button do? → B: the host reports where its MCP server is, and the button
  copies the exact command (FR-688, FR-693).

## Decisions


- **D-047-1 - palette A2, cool white with a faint indigo tint.** The side panel, the settings page and the
  corner card move from the warm paper ground to the cool ground of prototype palette A2, in light and dark.
  This supersedes 037 D-037-1 and D-037-3's warm ground. Cards still share the page ground and are set apart
  by their edge (D-037-3 otherwise kept).
- **D-047-2 - the accent and the glow stay as they are.** Indigo #3a3e9e (light) and #a4a6f2 (dark) carry the
  primary action, the selected state, the focus ring and the page-edge glow (037 D-037-2 kept, 045 glow
  colours unchanged). No colour of another product is used (clean room).
- **D-047-3 - a tinted header.** The panel's top area (status row and tabs) and the settings page's top bar
  sit on a faint indigo header ground, edge to edge, with no untinted strip above or beside it.
- **D-047-4 - the settings page is layout L2.** It opens on an **Overview**. The Overview gives one verdict
  ("Everything is fine" or "N things need you"), then a row for each item that needs the owner, each row
  with the button that resolves it, then six status tiles. The other settings move to tabs across the top,
  grouped by who acts:
  - **Usher** (the side-panel agent)
  - **Outside agents** (coding agents that reach the browser over MCP)
  - **Sites & permissions**
  - **Connection & diagnostics**, which also holds appearance (theme and language)
- **D-047-5 - one attention style.** Wherever the panel or the settings page marks something that needs the
  owner, it uses the same mark:
  - a round warning badge with a "!" glyph that reads at 4.5:1 in both themes;
  - the item's text, which says what is wrong.

  There is no halo, glow or tinted ring around a card. A card that waits for the owner, such as a consent
  card, may carry a thin edge in the warning colour. Errors use the same shape in the danger colour.
  Informational hints use no warning colour.
- **D-047-6 - empty states say the next step.** Every empty list and empty page of the panel and the settings
  page says in one line what makes it fill. Where one action fills it, that action is the empty state's
  button. The panel's "no agent connected" page gets a primary button for the first step of connecting an agent
  (FR-688), with "Check again" beside it.
- **D-047-7 - unchanged.** The following stay as they are:
  - session colours (`--group-*`, matching Chrome's tab groups; 037 D-037-4);
  - the red Stop on the corner card (a dangerous action keeps the danger colour);
  - the narrow build (006 FR-090);
  - every behaviour of the panel and the corner card.
- **D-047-8 - usability statements**, approved by the owner on 2026-12-05. Each one is named by at least one
  acceptance gate:
  - **S1** The side panel, the settings page, the corner card and the glow look like one product.
  - **S2** The first screen of the settings page tells whether things are fine and where to act.
  - **S3** Each section has one primary button, and "needs attention" looks the same everywhere, without
    large colour blocks.
  - **S4** Dark mode is as readable (4.5:1), and the accent and the glow are one colour family.
  - **S5** Every empty state says the next step.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One look from the page to the panel (Priority: P1)

The owner watches an agent work. The glow on the page, the corner card, the side panel and the settings page
share one cool ground and one indigo accent, in light and in dark, so Hallpass reads as one product in a demo
or a screenshot.

**Why this priority**: it is the owner's stated goal before promoting Hallpass.

**Independent Test**: open the panel, the settings page and a page with the corner card in light and dark.
Compare them with the design captures and check the contrast list.

**Acceptance Scenarios**:

1. **Given** light mode, **When** the owner opens the panel, the settings page, or a page where an agent acts,
   **Then** every surface uses the light column of FR-678 and no warm paper colour is left.
2. **Given** dark mode, **Then** the same holds for the dark column.
3. **Given** a theme pinned on the settings page (024 D-024-20), **Then** the panel and the settings page show
   exactly the browser-scheme palette of that theme.
4. **Given** either theme, **Then** every text/surface pair reads at 4.5:1 or more.

---

### User Story 2 - The settings page says how things are (Priority: P1)

The owner opens settings from the panel. The first screen says whether everything is fine. When something
needs them, it says what, and one press takes them to where they fix it.

**Why this priority**: the first screen of settings is the page most likely to be shown when promoting, and
today it does not answer "is everything OK?".

**Independent Test**: open the settings page with nothing pending, then with one item pending, then on a
fresh install. Check the verdict, the rows, the buttons and the tiles.

**Acceptance Scenarios**:

1. **Given** nothing needs the owner, **When** the settings page opens, **Then** it shows the Overview with
   "Everything is fine" and six status tiles, and no primary button is needed.
2. **Given** one item needs the owner (for example, a skill has an update), **Then** the verdict says that one
   thing needs them. The item's row says what it is, and its button opens the tab where it is resolved.
3. **Given** two or more items, **Then** the verdict gives the count. Only the first row's button is a
   primary button and the others are secondary.
4. **Given** a tab with a pending item, **Then** that tab shows the attention dot.
5. **Given** a link from the side panel to an old address (`#agents`, `#agents/<agent>`, `#tools`, `#sites`,
   `#sites?site=<origin>`, `#connection`), **Then** the page opens on the tab that now holds that setting. A
   site link still marks that site's row, or says the site is no longer listed.

---

### User Story 3 - "Needs attention" means one thing (Priority: P2)

Whether in the panel or in settings, light or dark, the owner sees the same mark for "this needs you". The
mark is readable, and no card is wrapped in a coloured halo.

**Independent Test**: show a consent card in the panel and a pending item in settings, in both themes, and
compare the marks.

**Acceptance Scenarios**:

1. **Given** a consent card in the panel and a pending item in settings, **Then** both use the badge of FR-684,
   and the panel card has no halo.
2. **Given** dark mode, **Then** the "!" glyph reads at 4.5:1 or more against its badge.

---

### User Story 4 - Empty means "here is what to do" (Priority: P2)

On a fresh install the owner meets several empty places. Each one says what fills it, and the first step is a
button where one exists.

**Independent Test**: the empty fixture: no Usher downloaded, no outside agent paired, no site, no upload
folder, no agent connected.

**Acceptance Scenarios**:

1. **Given** no agent is connected, **When** the owner opens the panel, **Then** a centred empty state shows
   the Hallpass mark, a title, one line that names the next step, the connect-an-agent action of FR-688 as the primary
   button and "Check again" as a secondary button. The technical details are still available folded below.
2. **Given** pressing that primary button, **Then** the owner gets the step that connects an agent, as FR-688
   decides, and the button answers visibly.
3. **Given** any empty list of the settings page, **Then** it says in one line what makes it fill. No line is
   cut off at the panel widths and page widths of FR-689.

---

### User Story 5 - The screenshots match the product (Priority: P3)

The screenshots the owner promotes with (README, store listing) show the new look.

**Acceptance Scenarios**:

1. **Given** the release with this spec, **Then** every screenshot under `docs/media/` that shows the panel,
   the settings page or the corner card is retaken in the new look.

### Edge Cases

- A colour mix (shadows, rings, the consent edge, the attention dot) follows the palette because it is built
  from tokens. No literal warm colour is left in a stylesheet or in the corner card's style string.
- A page with a dark background under the corner card: the card keeps its own ground and stays readable, as
  in 045.
- The settings page opened in a narrow window: the tabs wrap or scroll and stay reachable. The six tiles
  reflow into fewer columns without cutting text.
- An item that needs the owner appears while the Overview is open: the verdict and the rows update the same
  way the current page updates its count.
- Usher not installed and no outside agent paired at the same time: both rows show, the count is two, and
  the tiles still show.
- A locale switch while the Overview is open changes every label at once (024 behaviour, issue #78 kept).
- An address that names no tab opens the Overview.
- The link to the helper is down when the panel shows "no agent connected": the copy uses the last location
  the helper reported. The helper reports again at every connect, so a moved install corrects itself at the
  next connect.
- The clipboard refuses the write: the button says so in place and the command stays readable in the folded
  details, so it can be copied by hand.
- Linux and macOS: the command uses the path the helper reports on that system, as `install.sh` prints it.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-678 - the palette**: the colour tokens of the side panel, the settings page and the corner card take
  these values (light / dark), from prototype palette A2 (39a665b):

| Token | Light | Dark |
|---|---|---|
| `--bg` | #f8f8fd | #15162a |
| `--surface` | #f0f0fa | #1c1d34 |
| `--surface-2` | #e7e7f5 | #25263f |
| `--code` | #eeeef8 | #1e1f37 |
| `--line` | #dfdff0 | #2f3050 |
| `--line-strong` | #cdcde6 | #3c3d60 |
| `--line-soft` | #e8e8f4 | #262746 |
| `--header-bg` (new) | #ecebf8 | #1c1d3a |
| `--text` | #191a2b | #ecedfa |
| `--text-2` | #45475f | #babcd6 |
| `--text-3` | #5a5c76 | #9597b5 |
| `--accent` | #3a3e9e | #a4a6f2 |
| `--accent-text` | #ffffff | #14152e |
| `--accent-soft` | #e4e3f6 | #2a2b55 |
| `--accent-line` | #c4c2ea | #4c4e94 |
| `--ok` | #23703f | #7fcf96 |
| `--warn` | #8f520e | #eeb466 |
| `--warn-soft` | #fbf0dc | #33291a |
| `--danger` | #a33128 | #f19a8f |
| `--danger-soft` | #fae8e5 | #3a2022 |
| `--focus` | #3a3e9e | #a4a6f2 |

  Dark card edges must stay visible against the ground (the prototype's were the faintest of the candidates).
  The plan may raise dark `--line` and `--line-strong` to fix this. It must not change any other value
  without a contrast reason recorded in research.
- **FR-679 - one palette, every place**: the browser-scheme palette, the panel's pinned themes, the settings
  page's pinned themes and the corner card carry the same value for every token of FR-678. A test keeps
  them equal (037 FR-559 extended to the corner card and `--header-bg`).
- **FR-680 - the glow**: the page-edge glow keeps its colours, which equal `--accent` in each theme.
- **FR-681 - contrast**: every text/surface pair checked by 006 FR-092 is 4.5:1 or more in both themes, and so
  is the attention badge's glyph against the badge.
- **FR-682 - header ground**: the panel's status row and tab bar, and the settings page's top bar, sit on
  `--header-bg` from edge to edge, with no strip of `--bg` above, beside or between them.
- **FR-683 - the settings tabs**: the settings page has the tabs Overview, Usher, Outside agents, Sites &
  permissions, and Connection & diagnostics, in this order. Overview is the default. Settings move as
  follows:
  - Usher: Usher's card and install, and the side-panel browser-tools switch, from today's Agents and
    Browser tools.
  - Outside agents: paired outside agents and the agent skills, from today's Sites and Agents.
  - Sites & permissions: sites and upload folders.
  - Connection & diagnostics: connection, browsers, browser name, MCP setup and agent outputs, plus
    appearance.

  No setting is removed. The browser-tools status table moves with the switch.
- **FR-684 - attention badge**: one badge component marks every "needs the owner" item in the panel and the
  settings page. It is round, with a "!" glyph, `--warn` for warnings and `--danger` for errors. The text
  beside it names the problem. The warm ring around the panel's waiting session card is removed. A waiting card may
  carry a 1 px or 2 px edge in `--warn`.
- **FR-685 - the Overview**: the Overview shows:
  - the verdict;
  - one row per item that needs the owner, with a title, a one-line reason and a button that opens the tab
    holding the fix (first row primary, the others secondary);
  - six tiles: Connection, Usher, Outside agents, Sites, Upload folders and Agent skills. Each tile shows its
    state in a word or a count and opens its tab.

  An item needs the owner when today's page already counts or flags it:
  - Usher needs a download, an install or a sign-in;
  - the bridge is not connected;
  - an installed agent skill is out of date.

  Informational hints, such as "no outside agent paired yet", appear in their tile and do not count in the
  verdict.
- **FR-686 - old addresses**: `#agents` and `#tools` open Usher. `#agents/<agent>` opens Usher with that
  agent's card. `#sites` and `#sites?site=<origin>` open Sites & permissions with today's site marking.
  `#connection` opens Connection & diagnostics. Any other address opens the Overview. Every link the side
  panel sends keeps working without change.
- **FR-687 - one primary button per section**: each tab and each card section has at most one filled primary
  button at a time.
- **FR-688 - panel empty state**: the panel's "no agent connected" page is a centred empty state. It shows:
  - the Hallpass mark;
  - a title and one next-step line;
  - when the MCP server's location is known (FR-693), a primary button "Copy MCP setup" that copies the
    Claude Code command exactly as the installer prints it, and a quiet "Setup for other clients" action
    that copies the server definition the installer prints for other clients; both confirm in place;
  - when the location has never been reported (the helper was never reached from this browser), the
    next-step line says to run the installer from the downloaded folder, and the primary button is
    "Check again";
  - "Check again" as a secondary button;
  - the folded technical details below.

  This button order applies to the "no agent paired" variant. On the "helper unreachable" and "connection
  lost" variants the link is down, so "Check again" stays the one primary button. When the location is
  known, the two copy actions follow it as quiet buttons (ruled by main during S4, 2026-12-05).
- **FR-689 - empty lists**: every empty list of the settings page (Usher not downloaded, no outside agent
  paired, no site, no upload folder, no browser) says in one line what fills it. The Outside agents empty state offers the connect action of FR-688.
  Where an action fills it,
  the empty state offers that action as a button. No line is clipped at a panel width of 320 px to 500 px
  or a page width of 800 px and up.
- **FR-690 - shipped defects fixed**: the settings notice is never wider than the content column and never
  overlaps the card below it. A section heading that receives focus on navigation shows no visible focus box
  unless it was reached by keyboard.
- **FR-691 - both languages**: every new or changed label exists in English and Traditional Chinese in the
  locale catalogs. The prototype's hard-coded copy is not reused as code.
- **FR-692 - screenshots**: the `docs/media/` screenshots of the panel, the settings page and the corner card
  are retaken in the new look for the release.

- **FR-693 - the helper reports its MCP server**: each time the helper connects to the extension, it reports
  the absolute location of its MCP server (the file the installer's command names). The extension keeps the
  last reported location across restarts and builds from it the same two texts the installers print
  (`install.ps1`, `install.sh`): the Claude Code command and the server definition. The location appears
  only in this copy action and in the folded details. The diagnostics copy of the settings page still leaves
  out every path (024 FR-395). A helper too old to report the location leaves it unknown, and the button
  falls back as when it was never reported.
- **FR-694 - MCP setup in settings**: Connection & diagnostics and the Outside agents empty state offer the
  same "Copy MCP setup" and "Setup for other clients" actions, with the same fallback.

### Key Entities

- **Palette token**: a named colour with a light value and a dark value (FR-678), shared by four stylesheet
  places (FR-679).
- **Attention item**: something that needs the owner. It has a severity (warning or error), a title, a
  reason, the tab that resolves it, and the button label.
- **Status tile**: one area's state in a word or a count, with the tab it opens.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-303**: the panel (conversation with a consent card, sessions, no agent connected), the corner card
  (acting, menu open) and the settings page (Overview with one pending item, each tab, the empty fixture)
  match the design captures in light and dark, in Traditional Chinese, by a judged list of differences (not
  pixel-exact). No surface keeps a warm paper colour.
- **SC-304**: the contrast check passes in both themes, with the tightest pair at 4.5:1 or more, including the
  attention badge glyph.
- **SC-305**: a test proves FR-679 (the same token values in every place).
- **SC-306**: from the settings page's first screen, the owner can tell within 5 seconds whether anything
  needs them, and reaches the place to fix a pending item in one press.
- **SC-307**: every old address of FR-686 opens the tab named there, checked by a test.
- **SC-308**: the empty fixture shows no empty place without a next-step line, and no clipped line, in both
  languages.
- **SC-310**: with a helper connected once, "Copy MCP setup" puts on the clipboard exactly the Claude Code
  command the installer printed for that install, checked on Windows by reading the clipboard back.
- **SC-309**: S1-S5 are each judged on the final captures by a reviewer who did not implement the change, with
  every miss listed.

## Assumptions

- The design source is the prototype at 47dadf6 rendered in palette A2. The prototype captured the Overview
  in A2 light and dark, but captured L2's other tabs and the empty fixture in palette A only. The plan
  recaptures those in A2, light and dark, with the known prototype faults corrected, and stores the captures
  under `specs/047-product-retheme/design/` as the source. The faults are the untinted strip, the clipped
  empty text and the upload-folder card without a next step. English captures are judged against the spec
  (`live` gates), because the prototype copy was Traditional Chinese only.
- The settings tab names in English are "Overview", "Usher", "Outside agents", "Sites & permissions" and
  "Connection & diagnostics". In Traditional Chinese they are 「總覽」「側欄 Usher」「外部代理程式」「網站與權限」
  「連線與診斷」. The plan may shorten one where a narrow page wraps it.
- The verdict only counts what today's page already detects (FR-685). No new detection is added.
- The attention style of D-047-5 is main's choice from the prototype review. The panel used three signals and
  settings used a badge, and the badge was the one that worked in both surfaces once its dark glyph is fixed.
  The owner may change it when reviewing this spec.

## Non-goals

- A new accent hue, a change of the glow, the corner card's layout, or session colours.
- New settings, new detections, or any behaviour change of consent, pairing, tools or uploads.
- The narrow build, the store listing text, or a redesign of the panel's conversation or session layout
  (036 and 045 layouts kept).

## Change log

- **2026-12-05**: first draft from the owner's pick of A2 + L2 on the prototype comparison. Q1 answered B the
  same day: FR-688 resolved, FR-693, FR-694 and SC-310 added.
- **2026-12-05**: the owner approved spec and plan. During S4, FR-688's button order was narrowed to the
  "no agent paired" variant. The helper-down and connection-lost variants keep "Check again" primary, with
  the copy actions quiet.
- **2026-12-05**: acceptance close-out. Owner ruling (option A): the SC-310 live gate proves the copy after a
  service-worker restart with the relay absent; it stands in for a browser restart, which the capture
  cannot do without wiping the profile. The quickstart's manual browser-restart step stays as written.
