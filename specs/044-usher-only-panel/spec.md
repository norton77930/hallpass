# Feature Specification: 044 the side panel keeps only Usher

**Feature Branch**: `spec-044-usher-only`

**Created**: 2026-12-01

**Status**: Clarified (owner direction 2026-12-01; Q1-Q3 answered as recommended, owner 「照建議」 2026-12-01); plan not started

**Input**: Owner, 2026-12-01: 「既然我們都開發了Usher 側邊攔就只要保留這個Agent就好, Claude Code 跟 Hermes
感覺可以拿掉 … 假設使用者要用Coding Agent 可以掛載MCP就好 側邊攔保持相對單純就好」; on the subscription
route: 「走MCP沒差吧? … 可以用Claude Code CLI 訂閱走MCP阿」; on earlier conversations: 「這個可以拿掉,
現在還沒人使用 不用保留」.

Numbering starts at FR-630, SC-285, R-590 and T1220.

## What happens today

Since 0.28.0 (spec 042) the side panel offers three agents: Claude Code started by Hallpass with only the
browser tools left (D-042-1 b), Usher fetched by Hallpass (D-042-1 a), and Hermes installed by the user.
On first open the panel picks the first agent that can run, else shows a setup card naming all three
(D-042-4, FR-599). A chip under the message box opens an agent menu. The settings page has one card per
agent with an *Enabled* switch, *Make default*, *Check again* and *Test*. Conversations of the agents
removed in 0.28.0 (Codex, DeepSeek) stay listed and read-only (D-042-5, FR-600, FR-601).

Choosing between agents, checking each one and explaining which one can run is where the panel's
first-open problems came from (#94, fixed in 0.28.7; #97, open). Each agent also carries its own special
cases: Claude Code's lock and sign-in, Hermes's exact version pin and managed settings layer.

## Decisions

- **D-044-1** The side panel offers only Usher. Claude Code and Hermes are removed from the side panel and
  from the settings page. Supersedes D-042-1 b and the Hermes part of D-042-1.
- **D-044-2** Users who want a coding agent (Claude Code CLI on their own subscription, Codex and others) use
  Hallpass over MCP from a terminal, unchanged (Direction A). The browser tools and the per-site consent
  cards are the same on that route. The settings page and the release notes point there.
- **D-044-3** Earlier side-panel conversations that name an agent other than Usher are not kept, because
  nobody uses the panel agents yet. This includes the read-only conversations of Codex and DeepSeek kept
  by 0.28.0. Supersedes D-042-5's handling of earlier conversations (FR-600, FR-601).
- **D-044-4** #97 (the setup card and the welcome share a short panel, both scroll, the card's last section
  is cut off) is solved here, because the first-open card is rewritten for Usher alone. Supersedes the
  first-open choice of D-042-4 / FR-599.
- **D-044-6** (Q1) The first-open card downloads Usher itself: it carries the same *Download and install*
  action as the settings page, shows progress and failure, and then names the next step (model sign-in).
- **D-044-7** (Q2) The agent chip and agent menu go; the header subtitle names Usher ("Usher · <folder>"),
  so the user knows who they are talking to.
- **D-044-8** (Q3) The settings page has no *Enabled* switch and no *Make default*; a user who does not want
  a panel agent simply does not download Usher.
- **D-044-5** Before release the owner tries Usher for real: download, model sign-in, one browser task.
  Findings may change the first-open flow (US2) and are recorded in this spec's change log.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One agent in the panel (Priority: P1)

A user opens the side panel and starts a conversation. There is no agent to choose: the conversation is
with Usher. Nothing in the panel names Claude Code or Hermes.

**Why this priority**: it is the change itself. Without it the panel keeps its three-agent choices.

**Independent Test**: with Usher downloaded and signed in, open the panel, send a message and finish a
browser task. Read every panel screen (new conversation, conversation, list, menus) for agent choices or
the names of removed agents.

**Acceptance Scenarios**:

1. **Given** Usher is ready, **When** the user opens the panel, **Then** a new conversation with Usher is
   ready to send, with no agent choice in the message box area.
2. **Given** a conversation with Usher, **When** Usher uses a browser tool on a site, **Then** the site's
   consent mode applies exactly as in 0.28.7 (FR-602, FR-603 unchanged).
3. **Given** Claude Code and Hermes are installed on the computer, **When** the user opens the panel or the
   settings page, **Then** neither is offered, checked or named as a panel agent.

---

### User Story 2 - First open when Usher is not ready (Priority: P1)

A new user opens the panel before Usher is downloaded or before a model is signed in. The panel says what
is missing and the next step, in one place that fits a short panel, and points coding-agent users to the
MCP route.

**Why this priority**: every new user starts here. It replaces the three-agent setup card and closes #97.

**Independent Test**: with Usher not downloaded (and, separately, downloaded without a model sign-in),
open the panel at 600 px and 925 px tall in en-US and zh-TW and capture it.

**Acceptance Scenarios**:

1. **Given** Usher is not downloaded, **When** the user opens the panel, **Then** the panel says Usher must
   be downloaded first and gives the way to do it. The card itself starts the download, shows its
   progress, and on failure says why and offers a retry (D-044-6).
2. **Given** Usher is downloaded but has no model sign-in, **When** the user opens the panel, **Then** the
   panel names the missing sign-in and the next step (FR-593, kept).
3. **Given** either state, **When** the panel is 600 px tall, **Then** the card's text and buttons are
   reachable with at most one scroll area on screen, and no other element overlaps it (#97).
4. **Given** either state, **Then** the card also says that Claude Code, Codex and other coding agents can
   use this browser over MCP from a terminal, with the way to set it up.
5. **Given** either state, **Then** the message box does not accept a message, and nothing on screen offers
   an action that cannot work yet (such as a suggestion that fills a disabled box).

---

### User Story 3 - Settings page with one panel agent (Priority: P2)

The settings page's agents section shows Usher alone, with what it needs, and a short way to the MCP
route for coding agents. Controls that only made sense with several agents are gone.

**Why this priority**: the settings page would otherwise still show removed agents or empty choices; the
panel works without it being perfect.

**Independent Test**: open the settings page in both locales with Usher not downloaded, downloaded, and
ready; read the agents section.

**Acceptance Scenarios**:

1. **Given** any Usher state, **When** the user opens the settings page, **Then** only Usher is listed as a
   panel agent, with its state, its next step, *Check again* and *Test*.
2. **Given** the settings page, **Then** *Make default* is not shown. The *Enabled* switch is not shown either (D-044-8).
3. **Given** the settings page, **Then** a short section says coding agents use Hallpass over MCP and links
   to the existing pairing steps.

---

### User Story 4 - Upgrade from 0.28.x (Priority: P2)

A user who has used the panel with Claude Code or Hermes (or kept 0.28.0's read-only Codex/DeepSeek
conversations) upgrades. The panel opens without error, those conversations are gone, and a stored choice
of a removed agent does not break the first open.

**Why this priority**: the upgrade must not crash or show leftovers, even with no outside users yet; the
owner's own browser has such conversations.

**Independent Test**: start from a profile with stored conversations of Claude Code, Hermes, Codex and
DeepSeek, a stored default of Claude Code, and the agent switches set; upgrade; open the panel and the
settings page.

**Acceptance Scenarios**:

1. **Given** stored conversations of removed agents, **When** the new version starts, **Then** they no
   longer appear in the conversation list, and their stored records are deleted.
2. **Given** a stored default or enable choice that names a removed agent, **When** the panel opens,
   **Then** it opens on Usher (or on US2's card) without an error.
3. **Given** stored Usher conversations, **When** the new version starts, **Then** they stay listed and can
   be continued as before.

### Edge Cases

- A conversation with Claude Code or Hermes is running when the extension updates: the update ends it like
  any extension reload; after the update it is not listed.
- An outside agent paired over MCP is named Claude Code or Hermes: the MCP route is untouched; its session
  cards and consent cards keep showing its name.
- The host is older than the extension, or newer (a version mismatch): host and extension ship together and
  the owner's paths update both, but nothing refuses the mismatch at run time (the pairing is pinned at build
  time only). An older host's overview still parses (the ids, setup steps and notes it sends are kept as
  accepted-on-read, R-597) and the panel offers Usher alone; an older panel's start of a removed agent is
  refused by the new host. No removed agent runs in either direction. (Corrected after the R2 review: the
  first wording said the existing pairing refuses the mismatch.)
- Usher's download fails or is cancelled: the card shows the failure and the way to retry (as the settings
  page does today).
- The user had switched Usher off under 0.28.x: the stored switch is cleared (FR-642); the panel offers Usher
  again, through US2's card if it is not ready.

## Requirements *(mandatory)*

### Functional Requirements

**One panel agent (D-044-1)**

- **FR-630**: The side panel MUST offer Usher as its only conversation agent.
- **FR-631**: The panel MUST NOT show an agent choice (the agent chip and agent menu). The conversation header subtitle MUST name Usher ("Usher ·
  <folder>") (D-044-7).
- **FR-632**: Hallpass MUST NOT start, check or offer Claude Code or Hermes as a panel agent, whatever is
  installed on the computer.
- **FR-633**: The list of agents the extension and the host agree on MUST hold Usher only; a request naming
  another agent MUST be refused at the boundary.
- **FR-634**: What the panel and the settings page needed only for several agents (picking the first
  agent that can run, the stored default, per-agent wording for removed agents) MUST be removed, not left
  unreachable.

**First open (D-044-4, #97)**

- **FR-635**: When Usher cannot start, the panel MUST show one card that says what is missing (download or
  model sign-in) and the next step, in both locales.
- **FR-635a**: When Usher is not downloaded, that card MUST offer *Download and install* itself, show the
  download's progress, and on failure say why and offer a retry; once downloaded it MUST name the next
  step (D-044-6).
- **FR-636**: While that card shows, it MUST take the place of the welcome and its suggestions, so at most
  one area on screen scrolls and nothing overlaps the card, at panel heights from 600 px up.
- **FR-637**: While that card shows, the message box MUST NOT accept a message and MUST NOT name an agent
  that cannot run (0.28.7 behaviour kept).
- **FR-638**: The card MUST say that Claude Code, Codex and other coding agents can use this browser over
  MCP from a terminal, and give the way to set it up.

**Settings page (D-044-1, D-044-2)**

- **FR-639**: The settings page MUST list Usher as the only panel agent, with its state, next step,
  *Check again* and *Test*; neither *Make default* nor an *Enabled* switch MUST be shown (D-044-8).
- **FR-640**: The settings page MUST include a short section that points coding agents to the MCP route.

**Earlier conversations and stored choices (D-044-3)**

- **FR-641**: On the first start of the new version, stored panel conversations that name an agent other
  than Usher MUST be deleted, and MUST NOT be listed afterwards. Files an agent wrote itself (its own
  session history in its own folders) are not Hallpass's records and are left alone.
- **FR-642**: A stored default or enable choice naming a removed agent MUST NOT cause an error or a
  different first open; it MUST be cleared.
- **FR-643**: Downloads and files Hallpass made for a removed agent (Claude Code's adapter, Hermes's managed
  settings folder) MUST be removed by the
  existing removal of retired installs (#96).

**Unchanged**

- **FR-644**: The MCP route (Direction A), its pairing, session cards and consent cards MUST be unchanged.
- **FR-645**: Usher's download, pinning, model sign-in reporting (FR-591, FR-593), continuation
  (FR-592), consent (FR-602, FR-603) and the absence of extra MCP servers for panel agents (FR-609) MUST be
  unchanged.

### Key Entities

- **Panel agent list**: the agents the panel may start. Usher only.
- **Panel conversation record**: title, date, agent, folder; no message content (Hallpass stores none).
  Records naming another agent are deleted on upgrade.
- **Stored agent choices**: the default agent and per-agent enable switches from 024/042. The default goes;
  the enable switch goes too (D-044-8).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-285**: On every panel and settings screen, in both locales, the names Claude Code and Hermes appear
  zero times as panel agents (they may appear only as examples of the MCP route).
- **SC-286**: A new user with Usher ready sends a first message in one step after opening the panel, with
  no agent choice.
- **SC-287**: With Usher not ready, at 600 px and 925 px panel heights, the first-open card's text and
  buttons are reachable with at most one scroll area, and nothing overlaps it (captures in en-US and
  zh-TW).
- **SC-288**: Upgrading a profile that holds conversations of Claude Code, Hermes, Codex and DeepSeek opens
  the panel without error, lists none of them, and keeps every Usher conversation continuable.
- **SC-289**: The owner completes D-044-5's trial (download, sign-in, one browser task) on the release
  candidate before release.

## Assumptions

- Usher stays the owner's own package, fetched by Hallpass at a pinned version (042 FR-591); its model
  sign-in stays outside Hallpass (Pi's own credential store), and the panel only reports it (FR-593).
- No outside users depend on panel conversations with Claude Code or Hermes (owner, 2026-12-01).
- The MCP route already covers Claude Code CLI on a Claude subscription, Codex and others, with the same
  browser tools and consent cards; this spec adds only pointers to it.
- The test seam for a fake agent (`HALLPASS_BROKER_TEST_AGENT`) keeps working for tests with Usher as the
  only real agent.

## Out of scope

- Signing in to a model from inside the panel (a later Usher change, 042 open item).
- Usher profiles (D-042-2, later phase).
- Any change to the MCP route, its tools or consent.
- Visual redesign of the panel beyond the first-open card.

## Supersedes

- 042 D-042-1 b (locked Claude Code in the panel) and the Hermes part of D-042-1.
- 042 D-042-4 / FR-599 (first-open choice among agents), and the setup card that names several agents.
- 042 D-042-5's handling of earlier conversations: FR-600, FR-601.
- 024 *Make default* (the default agent choice) and the per-agent *Enabled* switch.
- #94's setup-card wait rule (0.28.7) becomes moot with one agent; its composer rule (FR-637) is kept.

## Risk

R2: removal of shipped features; stored conversation records deleted on upgrade; the agent list the
extension and the host agree on narrows. Code review and architecture review before merge.

## Change log

| Date | Change | By |
|---|---|---|
| 2026-12-01 | Draft from the owner's direction (D-044-1..5), three questions open (Q1-Q3) | owner direction |
| 2026-12-01 | Q1-Q3 answered as recommended: D-044-6 (download from the card), D-044-7 (header names Usher, no chip), D-044-8 (no Enabled switch, no Make default); FR-635a added | owner 「照建議」 |
| 2026-12-01 | Plan: FR-641 leaves agent-owned files alone; FR-643 names Claude Code's adapter and Hermes's managed settings folder (R-591, R-593) | plan |
