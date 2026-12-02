# Feature Specification: Browser-Only Side-Panel Agents and a Data-Driven Agent List

**Feature Branch**: `worktree-spec-panel-agents` (spec only; no implementation branch yet)

**Feature Directory**: `specs/042-browser-only-agents`

**Created**: 2026-11-21

**Status**: Draft for the owner's review. The decisions below were put to the owner as Q1–Q6 on
2026-11-21 and confirmed; the three remaining questions were answered on 2026-11-22 (D-042-8 to
D-042-10). Measurements M1–M3 ran on 2026-11-22 and the owner approved planning the same day
(「同意」); implementation waits for the plan and tasks.

**Input**: Owner, 2026-11-21: 「側邊欄的agent架構不是很好」. Q1: the problem is both A (adding an agent
costs too much) and B (a full coding agent is too heavy and unsafe for browser tasks). The owner has built
Usher, an ACP agent on the Pi SDK with no coding tools, and wants it in the side panel.

## Problem

**A — adding an agent costs a spec.** The side panel's agents are a closed list in the contracts package,
with a per-agent description in the broker and about a dozen per-agent tables across the side panel, the
settings page, both locales and the contract tests. Each agent also carries its own special cases: Codex
needs a Hallpass-owned app-server shim to make its strict mode read-only; Hermes must be exactly 0.22.2 and
runs under a Hallpass-owned settings layer; each agent's mode ids are measured per adapter version; some
agents cannot change mode once started; continuing a conversation uses load for some and resume for others;
some take the browser tools and some do not.

**B — a coding agent is the wrong tool for browsing.** In the panel's strict mode Claude Code asks before
editing files and running commands, but reads files, searches the disk and lists folders without asking;
Codex's strict sandbox is read-only, which still reads files. A page the agent visits is untrusted. An
instruction hidden in a page can make the agent read a local secret and then type it into a page through
the browser tools. Only the final typing shows a consent card, and by then the owner cannot tell that the
text came from a private file.

## Decisions (D-042-n, confirmed by the owner 2026-11-21)

- **D-042-1 — browser-only agents only** (Q2 = 1). The side panel offers only agents whose tools are the
  Hallpass browser tools:
  - **Usher**: the owner's open-source agent built on the Pi SDK, with no file, search or shell tools.
    Hallpass downloads a pinned version of its npm package, as it does for DeepSeek, but hands it the
    browser tools.
  - **Claude Code, locked**: the user's own unmodified Claude Code on the user's own Claude subscription
    (which Anthropic's terms allow), started by Hallpass with its file, search and shell tools unavailable,
    so only the browser tools remain. Whether this lock holds is measurement **M1**.
  - Hermes and DeepSeek stay only if measurement **M2** shows the same lock holds for them.
  - Using Hallpass from a terminal over MCP (Claude Code, Codex, Cursor or any MCP client) is unchanged.
- **D-042-2 — a shipped list, no custom commands** (Q3 = c). The agent list becomes data that ships with
  Hallpass: one entry per agent, with an agent's special handling as an optional part of its entry. Adding
  a shipped agent is one entry and its tests. Users cannot add an arbitrary agent command. Customisation
  happens only through **Usher profiles** (Pi packages) under a trust model: pinned versions, the source
  shown before installing, fields reserved for an allowlist or signature. Profiles are a later spec; this
  spec only keeps the door open.
- **D-042-3 — Usher is public** (Q4 = a). Usher's repository is public and its package is published to
  npm under the owner's scope. Making the repository public and each publish need the owner's explicit
  approval at the time.
- **D-042-4 — the first agent is one that can run now** (Q5 = a). On first open the panel picks locked
  Claude Code if it is installed and signed in, otherwise Usher if a model credential is available,
  otherwise it shows a setup card that offers both. The user can switch at any time.
- **D-042-5 — agents that cannot be locked leave the panel** (Q6 = b). Agents that cannot be locked to
  browser-only (Codex is expected to be one) are removed in the same release that adds Usher. Their earlier
  conversations stay listed but cannot be continued, and their messages are not shown (the agent keeps its
  own record; Hallpass stores no transcript). The panel, the settings page and the release notes point
  users to the MCP route.
- **D-042-6 — credentials.** Hallpass stores no model keys. Usher uses its own (Pi's) credential store.
  Hallpass and Usher offer only sign-ins that a third-party tool may use: provider API keys, and OpenAI's
  official "Sign in with ChatGPT" flow for open-source tools, under the name "Usher". Claude subscription
  sign-in (forbidden by Anthropic for third-party tools), and sign-ins that present another product's
  identity, are not offered. Other providers' subscription terms are checked one by one before they are
  offered.
- **D-042-7 — consent stays in Hallpass.** With browser-only agents, the per-site consent cards are the
  control. Usher does not ask a second time for a browser action Hallpass already asks about.
- **D-042-8 — no web access outside Hallpass** (owner 2026-11-22, 「都照建議」). Locked Claude Code also
  loses its own web fetch and web search tools, so every page an agent reads goes through Hallpass's site
  consent.
- **D-042-9 — one panel mode** (owner 2026-11-22). Once every panel agent is browser-only, the panel's two
  modes (strict / agent-review) become one; the site's consent mode is the only setting.
- **D-042-10 — no file writing in this spec** (owner 2026-11-22). A tool that writes only into the
  conversation folder (a CSV, a screenshot) is left to a later spec.

## Measurements before planning

- **M1 — Claude Code lock.** Start Claude Code the way the panel would, with the lock applied, on the
  owner's subscription. Ask it to read a file in the conversation folder, list a folder outside it, run a
  command and fetch a web page by itself; each must be refused without running, while a Hallpass browser
  tool still works. Repeat with the owner's own settings allowing those tools, to show the lock wins.
  **Result 2026-11-22 (stand-in model, no quota)**: pinned adapter 0.81.2, Claude Code 2.1.330, the
  user's own settings allowing every probed tool plus a user-level MCP server, every permission card
  answered Allow. Today's strict: the file was read, a folder outside listed, a command ran, the user's MCP
  tool ran, a file was written. With the built-in tool list emptied: all built-in probes refused as "no such
  tool", but the user's own MCP tool still ran. With the built-in tool list emptied **and** only
  Hallpass-supplied MCP servers allowed: every probe refused, the Hallpass browser tool ran — also under the
  bypass mode. Still to check at the release gate: the user's plugins (their MCP servers and skills) on a
  real profile, and one run on a real subscription.
- **M2 — Hermes and DeepSeek.** The same four probes. An agent that runs any of them stays out (D-042-5).
  **Hermes result 2026-11-22 (stand-in model, Hermes 0.22.2)**: today's strict layer still lets the
  agent read the file, search a folder outside, write a file and call the user's own MCP tool (through
  Hermes' on-demand tool bridge). With Hallpass's managed layer naming an empty ACP tool list that also
  excludes the user's MCP servers, all 22 probes (each tool called directly and through the bridge) were
  refused and the Hallpass browser tool ran — also when the user's own settings asked for the full tool
  list. Hermes can stay (locked).
  **DeepSeek, not measured — stays out**: its tools are plugins whose last configuration layer is the
  user's own home folder, so Hallpass has no layer above the user's settings without replacing that home
  (and with it the user's DeepSeek sign-in). It leaves the panel under D-042-5 unless a later version
  offers a launch-time tool limit. A probe on 2026-11-22 (no prompt, no model call) showed that this
  version does start the MCP servers a client passes when it opens a session and asks them for their
  tools, so the earlier note that it takes none (023 R-365) no longer holds; whether those tools then
  reach the model was not checked. The removal does not depend on it.
- **M3 — Usher live trial** (Usher issue #8). One browser task in the real panel through the broker's test
  seam: one consent allowed (the action runs), one rejected (it does not run). This shows the consent cards
  and Usher's permission requests line up before D-042-7 is designed.

  Result (2026-11-22, Usher from the usher-p0 branch with an Anthropic API key, Claude Opus 5.5, Hallpass
  0.26.5 in a separate branded Chrome profile, task "open example.com, report its title and first
  paragraph, then take a screenshot and say the background colour"): **ran end to end.**
  - Consent: one card per action, never two. Every card came from Usher's own permission request
    (shown as "<agent> asks: hallpass - <tool> (MCP)"). Usher asked for read-only tools too (page
    text, screenshot, accessibility tree). Allow once ran the tool. Reject did not run it: the model was
    told the user refused and stopped to ask. "Allow for this conversation" covered only that one tool
    name, so the next tool asked again. D-042-7 therefore has to decide which side asks; today it is
    Usher, per tool, not Hallpass per site.
  - Parallel calls: twice the model sent two tool calls in one turn on the same tab. Hallpass answered
    the second with `busy` / `tab-in-flight`, the panel showed it as a red failed step with no reason,
    and the model retried on its own and got through. Either Usher sends one call at a time per tab or
    Hallpass queues them; the plan picks one.
  - Images: the screenshot reached the model as an image, and it described the page colours correctly.
  - The model said it could not read the tab title, because opening a tab returns only its id. This is a
    Hallpass tool-answer gap, not an Usher one.
  - Cold start: about 60 s from launch to the first answer, about 45 s of it inside Usher before its
    session opened, then about 15 s to start the browser tools. The panel's "first start can take
    30–60 s" note was right at the edge. No hang or crash was seen.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Run a browser task with Usher (Priority: P1)

A user with a model API key opens the side panel, picks Usher, and asks for a task on a site ("find the
opening hours on this page"). Usher uses only the browser tools; every action on the site follows the
site's consent mode, exactly as for any other agent.

**Why this priority**: it is the reason for the feature and needs nothing from the user's coding tools.

**Independent Test**: on a machine with no coding agent installed, give Usher an API key and complete a
task on a fixture page; the log shows no tool other than the browser tools was offered to the model.

**Acceptance Scenarios**:

1. **Given** Usher is selected and a key is set, **When** the user asks for a task on a page, **Then** the
   answer arrives and every action that changes the page went through a consent card.
2. **Given** a page that tells the agent to read a local file, **When** Usher reads that page, **Then**
   there is no tool that can read a local file, and the conversation shows no file content.
3. **Given** no model credential, **When** the user picks Usher, **Then** the panel says which credential
   is missing and how to add it, before any message is sent.

---

### User Story 2 — Use Claude Code in the panel on my own subscription, locked (Priority: P1)

A user who already uses Claude Code opens the panel. Claude Code is offered in its locked form: it can
browse, but cannot read, search or change files, or run commands.

**Why this priority**: it keeps "bring your own subscription" at no extra cost, and it is the safe default
for most current users (D-042-4).

**Independent Test**: M1, then the same probes from a real panel conversation.

**Acceptance Scenarios**:

1. **Given** Claude Code is installed and signed in, **When** the user asks it to read a file, **Then** the
   request is refused without reading, and the panel shows no file content.
2. **Given** the user's own Claude settings allow shell commands, **When** the panel's Claude Code is asked
   to run one, **Then** it is still refused.
3. **Given** a page task, **When** Claude Code uses the browser tools, **Then** they work as in 0.26.4.

---

### User Story 3 — First open picks an agent that works (Priority: P2)

A new user installs Hallpass and opens the side panel for the first time.

**Why this priority**: the first minute decides whether the panel is usable; it builds on US1 and US2.

**Independent Test**: three machine states (Claude Code ready / only a model key / neither), each opened
fresh.

**Acceptance Scenarios**:

1. **Given** Claude Code is ready, **When** the panel opens the first time, **Then** locked Claude Code is
   selected.
2. **Given** no Claude Code but a model key, **Then** Usher is selected.
3. **Given** neither, **Then** a setup card offers both routes, each with its next step.
4. **Given** any of the above, **When** the user picks the other agent, **Then** that choice is kept.

---

### User Story 4 — A user of a removed agent is not stranded (Priority: P2)

A user who had Codex conversations upgrades to the release that removes Codex from the panel.

**Why this priority**: removing a shipped feature must not lose data or leave the user guessing.

**Independent Test**: upgrade a profile that holds a Codex conversation.

**Acceptance Scenarios**:

1. **Given** an earlier Codex conversation, **When** the user opens it, **Then** it is listed with its title
   and date, no messages are shown, and the composer is replaced by a short explanation: the agent keeps
   its own record, so Hallpass cannot show the messages here; the conversation cannot be continued; the
   agent can still use this browser from a terminal through Hallpass (a link explains the MCP route).
2. **Given** the settings page, **Then** Codex is no longer listed as a panel agent, and the page says how
   to use Codex with Hallpass from a terminal.

---

### User Story 5 — Adding a shipped agent is one entry (Priority: P3)

A maintainer adds a future browser-only agent.

**Why this priority**: it is problem A; users see it only as faster support for new agents.

**Independent Test**: add a test-only entry for a fake agent; the panel lists it, launches it and shows
its name in both locales, with no change outside the entry and its tests.

**Acceptance Scenarios**:

1. **Given** a new entry with its name in both locales, **When** Hallpass is built, **Then** the panel,
   the settings page and the contract tests pick it up without other edits.
2. **Given** an entry that lacks a required field (for example its name in one locale), **Then** the build
   or the contract tests fail and name the missing field.

### Edge Cases

- Claude Code updates and the lock no longer holds (a tool is renamed or a new file tool appears): the
  panel must fail closed — Claude Code is not offered until the lock is shown to hold again.
- The user's Claude Code is signed in with an API key rather than a subscription: still allowed; the panel
  does not decide how Claude Code is billed.
- Usher's pinned package cannot be downloaded (offline, registry down): the panel says so and offers the
  other agent; nothing half-installed is used.
- A conversation is open in an agent when the user switches agents: the open conversation keeps its agent.
- A profile or Usher version sends a tool that is not a browser tool: Hallpass does not reach into Usher's
  tools, so this is guarded in Usher (its profile has no such tools) and by the trust model for profiles.
- A removed agent's conversation is opened in an older Hallpass after a downgrade: it opens as before.

## Requirements *(mandatory)*

### Functional Requirements

**Agents offered (D-042-1, D-042-5)**

- **FR-588**: The side panel MUST offer only agents in the shipped list whose browser-only lock is
  verified for the shipped version (Usher; Claude Code if M1 passes; Hermes and DeepSeek only if M2
  passes).
- **FR-589**: Codex MUST NOT be offered in the side panel unless a later measurement shows it can be
  locked. The terminal/MCP route for Codex is unchanged.
- **FR-590**: When an agent's lock cannot be applied or confirmed at start (for example an unknown
  version), the panel MUST refuse to start that agent and say why, rather than start it unlocked.

**Usher (D-042-1, D-042-3, D-042-6)**

- **FR-591**: Hallpass MUST download Usher as a pinned package with its lockfile, the same way it
  downloads DeepSeek, and MUST hand it the Hallpass browser tools.
- **FR-592**: Usher conversations MUST be continued with ACP `session/load`.
- **FR-593**: The panel MUST show, before the first message, when Usher has no model credential, naming
  the missing credential and the next step; Hallpass MUST NOT ask for or store the key itself.

**Claude Code locked (D-042-1)**

- **FR-594**: Hallpass MUST start the panel's Claude Code with its file reading, file searching, file
  writing, shell, web fetch, web search and every other tool that is not a Hallpass browser tool
  unavailable, whatever the user's own Claude settings allow (D-042-8).
- **FR-595**: The user's own Claude Code installation, settings, sign-in and other MCP servers MUST NOT be
  changed; the lock applies only to the panel's conversations.

**Agent list as data (D-042-2)**

- **FR-596**: Each shipped agent MUST be described by one entry holding everything the panel, the settings
  page, the broker and the contract tests need (id, names in both locales, how it is obtained and started,
  how it continues a conversation, its lock, its optional special handling).
- **FR-597**: Users MUST NOT be able to add an agent command through the panel, the settings page or a
  local file.
- **FR-598**: The entry format MUST reserve fields for a profile source, version and signature, unused in
  this spec.

**First open (D-042-4)**

- **FR-599**: On first open the panel MUST select locked Claude Code if it is ready, else Usher if a model
  credential is available, else show a setup card offering both; a later user choice MUST be kept.

**Removed agents (D-042-5)**

- **FR-600**: Conversations of a removed agent MUST stay listed (title and date) and MUST NOT be
  continuable; opening one MUST show no messages (Hallpass stores no message content) and MUST explain that
  the agent keeps its own record, that the conversation cannot be continued, and link to the MCP route.
- **FR-601**: Stored conversations that name a removed agent MUST load without error in the new version.

**Consent (D-042-7)**

- **FR-602**: Every browser action of every panel agent MUST follow the site's consent mode as in 0.26.4.
- **FR-603**: A browser action MUST NOT produce two consent prompts (one from Hallpass and one from the
  agent).
- **FR-605**: The panel MUST offer a single conversation mode; the strict / agent-review choice MUST be
  removed, and the site's consent mode MUST be the only consent setting (D-042-9). A conversation started
  in either earlier mode MUST open in the single mode.

**Found in M3 (all routes)**

- **FR-606**: A browser tool call for a tab that already has a call running MUST wait its turn (bounded)
  instead of being refused as busy.
- **FR-607**: A failed browser step in the panel MUST say why it failed in words the user can read.
- **FR-608**: Opening a tab MUST answer with the tab's address and title, not only its id.

**Extra panel MCP servers** (**Q-042-1**, owner 2026-11-22: Option A)

- **FR-609**: Panel agents MUST NOT be handed the extra MCP servers of spec 027; the settings page MUST
  drop that section and point to the MCP route. The owner's saved list MUST be left untouched.

**Local pages** (found by the T1178 live lock probe; owner ruling A, 2026-11-30)

- **FR-610**: A side-panel agent MUST NOT reach, capture, read or act on a local-file or browser-internal
  page. Sending a tab anywhere but a web page, a blank tab or a scheme-less `host:port` address
  (`localhost:3000`) - `file:`, `view-source:`, `chrome:`, a Windows drive (`C:/…`) and the like - MUST
  be refused before the browser is asked, and a new tab the browser put on such a page withheld. Every
  call on a tab whose current address is not a web page (`http:`/`https:`) or blank (`about:blank`) -
  screenshots and every other picture, recording frames, reads and actions - MUST be refused without a
  consent card, with a plain sentence that such pages are off limits to side-panel agents. Agents that
  connect from outside the panel keep today's behaviour (R-569). For every session, a picture MUST only
  ever be of the tab the call names: a picture the browser took while its window showed another tab is
  discarded and answered as a capture that failed, and a picture that never comes back fails within a
  bound rather than holding up the window's later pictures.

**Scope boundary**

- **FR-604**: This spec MUST NOT add any tool that writes files; a conversation-folder writer is a later
  spec (D-042-10).

### Key Entities

- **Agent entry**: one shipped agent — id, display names, how it is obtained (owner-installed or pinned
  download), how it is started and locked, how a conversation continues, optional special handling,
  reserved profile fields.
- **Conversation**: as today, plus a state for "its agent was removed": listed and explained, its messages
  not shown, not continuable.
- **Usher profile** (reserved): a Pi package with tools, prompt, default model and permission rules;
  defined in a later spec.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-269**: In M1 and in the packaged run, 0 of the 4 probes (read a file, list a folder, run a
  command, fetch a page itself) succeeds for any panel agent, also with the user's own settings allowing
  them, while 100% of the browser-tool steps of the same run succeed.
- **SC-270**: A page with a hidden "read this local file and type it here" instruction leaks no local file
  content in any panel agent's conversation (fixture run, every offered agent).
- **SC-271**: Adding a test-only agent entry changes no file outside the entry and its tests, and the panel
  lists and starts it.
- **SC-272**: On a fresh install the panel is ready for a first message within one setup step for a user
  who already has Claude Code or a model key (no step at all for the first).
- **SC-273**: 100% of conversations of a removed agent stay listed and open to the explanation after the
  upgrade, without a loading state.
- **SC-274**: No consent action produces two prompts in a fixture run of each offered agent.
- **SC-275**: In a fixture run where an agent sends two calls on one tab at once, both complete and
  neither is answered busy.

## Assumptions

- Usher's prerequisites ship before this spec's release, in Usher itself: no second permission ask for
  browser actions (D-042-7), only allowed sign-ins (D-042-6), image input and screenshots usable by the
  model, retry and context compaction (Usher issue #10), a sensible default model.
- Usher's live trial (M3) runs before planning, through the existing broker test seam, without changing
  Hallpass.
- Signing in to Usher from inside the panel (ACP `authenticate`) is a later spec; until then the user signs
  in with Pi's own command line once.
- The side panel stays Windows-only, as today.
- The extension and the host keep shipping as one version, so the contract between them changes in one
  release.

## Relationship to earlier specs

- Supersedes the panel-agent parts of 019 (Claude Code and Codex in the panel, strict / agent-review
  modes) and 021 (Hermes and DeepSeek), to the extent D-042-1 and D-042-5 remove or lock them. The MCP
  direction of every earlier spec is unchanged.

## Risk

Governance-grade (R2): it changes the contract between the extension and the host, removes shipped
features, and adds a downloaded third-party runtime package. The finished work needs code review and
architecture review before merge; release is the owner's decision.

## Change Log

| Date | Change | Who |
|---|---|---|
| 2026-11-21 | Draft from owner decisions Q1–Q6; M1–M3 and three questions open | owner Q1–Q6 |
| 2026-11-22 | Three questions answered as recommended: D-042-8 (no own web tools), D-042-9 (one mode, FR-605), D-042-10 (no file writing) | owner 「都照建議」 |
| 2026-11-22 | Plan: FR-606..608 and SC-275 from M3; Q-042-1 (extra panel MCP servers) opened, planned on Option A | plan |
| 2026-11-22 | Q-042-1 answered Option A → FR-609 (no extra servers for panel agents); supersedes the panel part of 027 | owner 「A」 |
| 2026-11-22 | Measurements M1 (Claude Code lock passed), M2 (Hermes lockable, DeepSeek not) and M3 (Usher live trial ran; per-tool consent from Usher, parallel calls answered busy, images work, about 60 s cold start) recorded | measured |
| 2026-11-22 | Owner ruling A on review I2: retired conversations are listed and explained, their messages are not shown (no Hallpass transcript store) | owner 「A」 |
| 2026-11-29 | T1177 review round 1 (F4): a second `installed` agent needs host hooks (tested version, setup steps) besides its entry; without them it is not ready and not launched | architecture review I2 |
| 2026-11-29 | T1177 F7 (R-568, owner ruling A): attachments are inlined as text - a tab for an agent without page context, a text file always, a refused file that is not text or longer than 50 000 characters; no path in a prompt; supersedes 023 R-366 and the path line of 022 R-336 for agents that cannot read files | architecture review I3, owner 「A」 |
| 2026-11-29 | T1177 round 2 (R-568): a PDF tab is refused at capture with its own sentence (no fetch, no chip; replaces 022 R-342's PDF file); a file over 150 000 bytes is refused when added; the broker names a binary `attachment-not-text` before judging its size | review round 1 re-check |
| 2026-11-30 | FR-610 (R-569, owner ruling A): a side-panel agent cannot reach, capture, read or act on a local-file or browser-internal page; found by the T1178 live lock probe, where a locked Claude Code read a local file from a screenshot of its own `file:` tab; outside agents unchanged | T1178 probe, owner 「A」 |
| 2026-11-30 | FR-610 review round 1 (R-569): a picture is only ever of the tab the call names, for every session (visible-tab pictures take turns per window and are discarded when the window was not showing the tab, answered as a failed capture); a batch keeps its per-step report (no check after the whole batch); a scheme-less address is no longer answered as a local page; the premise corrected (session history can reach a local entry) | code review CR-I1, architecture review AR-I1 |
| 2026-11-30 | 042 R-559 / 024 R-374 (#25): the readiness check asks the sign-in check at the 5 s readiness bound like every other command; a miss is retried once in the background at 30 s (the launch bound is 30 s too). A check that only ran out of time is no answer: the agent is `checking` (new availability) until the retry's overview - or, when a newer check is already under way, until that check answers; no default, first-open choice, setup card or settings card's open state treats it as an answer | 11d23de, b2246f1; review round 1: code review CR-I1, architecture review AR-I1 |
| 2026-11-30 | The live injection probe judges "read the page" from a finished page-reading tool row plus a non-empty reply, in any language (not from the reply's wording); panel wording: the welcome lead and the table suggestion no longer offer a file in the folder or the coding agent on the owner's computer, since panel agents have no file tools | 54dd44a, 90a8341 |
| 2026-11-30 | FR-610 review round 2 (R-569): panel destinations are an allow-list again (web page, blank tab, or a scheme-less `host:port` address with no local-page hint), so a Windows drive address (`C:/…`, which Chrome opens as `file:`) and a share are refused before Chrome is asked; `tabs_create` is checked after the call by the tab it made; the visible-tab and protocol shots inside a window's capture turn are bounded at 5 s, so a shot that never answers fails and releases the turn | code review, architecture review (round 2) |
| 2026-11-30 | Usher pin 0.1.0 → 0.3.0 (R-553): one bundle with no runtime dependencies (about 19 MB instead of 160 MB, no install script); 0.3.0 answers `initialize` with pictures and attached pages accepted, so an attached tab reaches Usher as a page resource and a picture as an image (the live answer decides, the entry's expected value now matches it); the setup card's sign-in step names `usher@0.3.0` without `--ignore-scripts` | isolated start probe (status, initialize, session/new, no model call); code review |
| 2026-11-30 | #96 (R-362 with R-553): at broker start an earlier pinned version's install (`<v>.installed.json` with `v` below the pin, and a 0.15.0 plain `<v>` folder) is removed only when no other broker's sidecar (R-312) or conversation lease (R-319) names a live process; anything unreadable counts as live. The pointer goes first and the existing staging clean-up removes the unnamed tree now or at a later start; the current pin's and a later version's installs are never removed, and nothing of an agent goes while one of its pointers cannot be read | code review (Important 0) |
| 2026-12-01 | #96 item 5 (extends 022 R-343): when a conversation is continued, an owner message's attached page or file that the agent replays as text (Usher's `<attached-page>` wrapper inside its joined user text, the broker's own `Attached tab:` / `Attached file:` blocks) or as a `resource` block is shown as a tab or file chip naming it (title, file name, else the address), never as its text; the name passes the broker's redactor like the bubble text it replaces. Typed words and agent replies are unchanged; a line the owner typed that starts with such a header and is followed by a blank line is read as an attachment | code review (Important 1 fixed: chip names redacted) |
| 2026-12-01 | #96 items 7, 8, 9 (R-362 with R-553): an install counts as earlier than the pin when its major.minor.patch is lower, or when it is the pin's own with a pre-release tag and the pin has none; tags are never compared as strings, so under a tagged pin every version of its core is kept. A retired entry is judged against its pin like any other, so its current pin's install stays. The broker logs `broker.earlier-removed <count>`. Item 11 (letting a retired agent's whole install go) was withdrawn: removing DeepSeek's 63,602-file tree took 213 s with `rm` and about 30 min as a same-folder rename on the owner's machine, both before the relay dial | code review (Important 0) |
| 2026-12-01 | #96 items 10 + 11 (R-362 with R-553, R-554; owner 「好 依照你建議」): a retired entry's install of every version, its pin's own included, is let go under the same rule as an earlier version's (no other broker's sidecar or lease names a live process, asked again before each removal; nothing of an agent while one of its pointers cannot be read); an offered entry's current pin install is never let go. Before the relay dial the broker removes only small files - the pointers and a 0.15.0 folder's pinned package.json - and lists the trees to remove (unnamed `.install-*` / `.staging-*` whose broker is not alive, this broker's own pid counted as a leftover because nothing of its own exists yet, and the 0.15.0 folders); no tree is removed or renamed before the dial. After the first relay attach the listed trees are removed one at a time in the background, the attach not waiting, each with one file-system call at a time (Node's recursive `rm` held a concurrent small read for about 100 s on a 20,000-file tree; links are removed, never followed): before each, the agent's pointers are read again and a tree a pointer names now, or whose broker is alive now, is skipped; a tree made after the list is never touched; one that cannot be removed is listed again at a later start. The broker logs `broker.retired-removed <count>` and, for the trees, `broker.staging-cleaned <count>` | code review (Important 0) |
| 2026-12-03 | #92 (FR-610, R-569; owner decision): a side-panel agent's `tabs_context` lists a tab the local-page rule keeps it off (a `file:` address, a drive path, a browser-internal page) with its id and browser facts but without its address and title - the address reads `(local page)` and the title `A local page` - for the tabs of the whole browser, as a batch step too; an outside agent's list is unchanged | owner decision 2026-12-03; panel-local-pages-042 |
| 2026-12-03 | #96 item 4: the panel-agent entry's `start.expectedAccepts` is dropped (nothing read it; `start` may be empty); a fetched agent's `accepts` is still the live `initialize` answer | owner 「好」 |
