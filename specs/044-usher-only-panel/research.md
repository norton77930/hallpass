# Research: 044 the side panel keeps only Usher

Decisions R-590 onward. Sources: the clarified spec (D-044-1..8), two read-only inventories of the code at
0.28.7 (contracts + host, extension + tests), spec 042 (R-553, R-554) and #96.

## R-590 Claude Code and Hermes are retired, not deleted from the agent list

- **Decision**: the `claude-code` and `hermes` entries in `packages/contracts/src/panel-agents.ts` get the
  same `retired: { since, route: "mcp" }` marker Codex and DeepSeek got in 0.28.0. `CONVERSATION_AGENTS`
  keeps every id that was ever shipped; `panelAgents()` (the offered list) then holds Usher alone.
- **Rationale**: the host reads `conversations.json` and `agent-models.json` with one schema over the whole
  file (`index-store.ts`, `model-store.ts`). An id that leaves the enum while a stored entry still names
  it makes the whole file fail its parse and be put aside, which would also hide every Usher
  conversation (SC-288 fails). The retired marker is also what makes #96's start-up cleanup let go of an
  agent's downloads (`install.ts` `letGoOfInstalls` iterates the list and only clears retired entries).
- **Alternatives**: (a) remove the ids and filter raw JSON before the parse: loses #96's cleanup for the
  Claude Code adapter folders, and needs a second list of folder names; (b) a separate "stored ids" enum
  next to an "offered ids" enum: two lists to keep in step for no user-visible gain.
- **FR-633 reading**: "the list the extension and host agree on" is the offered list (`panelAgents()`),
  which holds Usher only; a start, install, test or check naming a retired id is refused by the existing
  retired refusal in the launcher (`commands.ts`), before any agent-specific code runs.

## R-591 Earlier non-Usher conversations are pruned by the host at every start

- **Decision**: when the broker starts, after the index is read and before the first overview is sent,
  it removes every index entry whose agent is retired and writes the index back if anything was removed.
  Idempotent; no version marker.
- **Rationale**: the host is the only writer of the conversation index (the extension only projects the
  broker's list and its `remove` command needs a live link). Running at every start costs one filter over
  a short list and needs no "already migrated" state that could itself go wrong.
- **What is deleted**: Hallpass's index entries (title, folder, agent, times; no content). Files the agent
  itself wrote (Claude Code's or Hermes's own session history in their own folders) are not Hallpass's
  and are left alone, as 042 FR-595 left the owner's Claude files alone.
- **Alternatives**: a one-time migration keyed on a stored version (more state, same result); deleting
  from the extension through `ui.conversation.remove` (only while linked, removes from the list only).

## R-592 Stored agent choices are removed from extension storage at every worker start

- **Decision**: the `agentChoices` record (default agent + per-agent enable switches) and its legacy key
  `conversationLastAgent` are removed from `chrome.storage.local` when the service worker starts; the
  module that kept them (`service-worker/agent-choices.ts`), its contract (`agentChoicesSchema`,
  `ui.settings.choices-set`) and the panel-side choice helper (`side-panel/agent/conversation/agent-choice.ts`)
  are deleted.
- **Rationale**: with one agent there is nothing to choose (D-044-8). Removing a key that is not there is a
  no-op, so every start is safe and needs no marker (FR-642).
- **Alternatives**: keep the record and ignore it (leaves a dead setting behind; FR-634 says remove).

## R-593 Downloads and files Hallpass wrote for Claude Code and Hermes go through #96's cleanup

- **Decision**: Claude Code's adapter folders under the host data `agents/claude-code/` are let go by the
  existing retired-entry path once R-590 marks it retired. Hermes has no download, but Hallpass wrote a
  managed settings folder (`agents/hermes/managed/…`, from `agent-launch-settings.ts`); the start-up
  cleanup removes the whole `agents/hermes` folder for a retired installed-kind entry. Per-agent
  `install-state.json` / `last-test.json` go with their agent folders.
- **Rationale**: FR-643; one cleanup path, already reviewed under #96 (one fs call at a time, links skipped).
- **Spec note**: FR-643's "Hermes's connector, if any" means this managed settings folder (amended in the
  spec's change log).

## R-594 What is removed, layer by layer

| Layer | Removed | Kept |
|---|---|---|
| contracts | `agentChoicesSchema`, `ui.settings.choices-set`, the panel state's choices field, setup step `hermes`, note `git-missing`, retired-conversation projection fields used only by the 0.28.0 read-only view | `CONVERSATION_AGENTS` (all ids), retired marker, install/check/test/diagnostics commands (now only ever name Usher), MCP pairing (free `agentId`), skill locations (026, MCP route) |
| host broker | Claude Code hooks, `sessionMeta` lock and tool-list floor, Claude question shape, "own default (Claude)" model offer, the shipped manifest `packages/agent-host/agents/claude-code/`; Hermes hooks, exact-version check, `agent-launch-settings.ts`, Hermes parts of `user-environment.ts`, `test-machine.ts`, key-name check, Git Bash lookup, `lockUnmet`/`hooksUnmet` guards that only Hermes reaches | fetched kind, pinned install, Usher sign-in check, readiness, launcher (with retired refusal), conversation lifecycle, test seam, #96 cleanup, MCP panel mode |
| extension panel | agent chip, `AgentMenu`, `SetupCard`, `NotReadyCard`, `agent-choice.ts`, the retired conversation view and its relay refusal, per-agent avatar styles | `FirstUseCard` consent, folder and model chips, composer, drawer, header (subtitle becomes "Usher · <folder>") |
| extension settings | *Make default*, *Enabled* switch, Hermes setup steps and checks, retired note, default hint | Usher card: state, Download and install / progress / Try again, *Check again*, *Test*, consent switch; skill section (MCP route) |
| locales | keys used only by removed pieces (agent chip/menu, setup card, retired, Hermes, Make default/Enabled, Codex/DeepSeek wording) | the rest; new keys for the first-open card and the MCP pointer |
| tests | multi-agent choice, menu, setup-card, retired-view, Claude lock, Hermes lock/launch-settings tests | everything else, with fixtures moved to Usher where they used another id |

## R-595 Slice order

1. **S1 contracts** (blocks S2, S3): retire markers, removed schemas and commands, contract tests.
2. **S2 host** and **S3 extension removal** in parallel (disjoint paths: `packages/agent-host` vs
   `apps/extension`; both rebuild `packages/contracts/dist` only through `tsc -b`, so S1 lands first and
   neither edits contracts).
3. **Design gate** (owner): prototype of the Usher first-open card, two variants, usability statements;
   the owner picks (CLAUDE.md §6). Can run while S2/S3 are in progress.
4. **S4 first-open card** (after S3 and the pick): new card in place of the welcome, in-card download.
5. **S5 docs and e2e**: README, CHANGELOG (both locales), operations guide, CONTRIBUTING, verify-hallpass
   SKILL.md line on panel agents, packaged specs and capture spec for the card.
6. Reviews (code-reviewer + architecture-reviewer, R2), owner's Usher trial (D-044-5), release.

## R-596 First-open card: one card in place of the welcome, download in the card

- **Decision**: while Usher cannot start, the new-conversation view shows one card in the middle area
  instead of the welcome and its suggestions (the #97 variant 1 layout): no height cap, the middle area is
  the only scroll area, the composer stays below, disabled, without an agent chip. The card's states
  follow Usher's availability and install state (data-model.md). Its download button sends the same
  `ui.conversation.install { agent: "usher" }` the settings page sends; *Cancel* and *Check again* send
  `install-cancel` and `check-agents`, which S4 adds to the panel command union (they were settings-only;
  corrected during S4, see contracts/interfaces.md); progress reuses `InstallProgress`'s text helpers.
- **Consent**: downloading needs the one-time panel consent (`ui.conversation.consent`). When it is not yet
  given, the card says what will be downloaded and run (size, where it runs) and its button reads
  "Allow and download"; one press sends consent, then install. When consent is given, the button reads
  "Download and install".
- **Failure ("say why", FR-635a)**: the install state carries only its phase. The card names the phase
  (failed, interrupted, cancelled) in plain words, offers *Try again*, and links to the settings page's
  diagnostics for details. If `install.ts` already records a cause at the point it fails, the
  implementing slice surfaces it as a coarse reason; it adds no new failure detection.
- **Sign-in step**: after the download, the card shows Usher's sign-in step from its entry (the command to
  run in a terminal, with a copy button) and *Check again* (FR-593 kept).
- **MCP pointer**: the card ends with one short paragraph: Claude Code, Codex and other coding agents can
  use this browser over MCP from a terminal, with a link to the settings page's pairing steps (FR-638).
- **Before implementation**: the exact arrangement is settled by the design gate in R-595 (two variants,
  owner picks, screenshots saved as the visual gates' source).

## R-597 Version pairing and mixed versions

- Host and extension ship in one release with one version (`SERVER_VERSION`, `AGENT_EXTENSION_VERSION`,
  pinned by contract tests); the owner's paths update both together (`npm ci` + build in the main checkout).
- **New extension, old host (0.28.x)**: the old host may list Claude Code and Hermes in its overview; the
  new extension still parses those ids (R-590) and shows only offered entries, so it offers Usher alone.
  The old host also sends Hermes' five setup steps (including `hermes`) and the `git-missing` note; the link
  schemas are strict, so those members stay in the contracts as accepted-on-read, or the whole overview
  would be dropped and the panel left blank (R2 review I1, fixed in review round 1 with a contract test that
  parses a 0.28.7-shaped overview). Such a host also lists its Claude Code and Hermes conversations, so the
  worker keeps only offered agents' conversations from every overview and answers an open of a dropped one
  `agent-retired` without forwarding it (review round 2), mirroring the host's own listing filter. The other
  conversation commands rely on the panel never holding such an id. Both filters can go once 0.28.x hosts no
  longer matter, together with the accepted-on-read members above.
- **Old extension, new host**: the old panel may show Claude Code or Hermes from its own bundled list; a
  start naming them is refused by the new host's retired refusal, which the old panel already shows as
  "agent retired" (0.28.0). No crash, no removed agent runs.
- No new version check is added; the existing `host-outdated` path (no broker greeting) is unchanged.

## R-598 Acceptance

- `visual` gates per first-open card state × locale (en-US, zh-TW) × panel height (600, 925 px) against the
  screenshots the owner picks in the design gate; states: not downloaded (consent not given), not
  downloaded (consent given), downloading, download failed, downloaded without sign-in. 5 × 2 × 2 = 20.
- `live` gates: Usher ready (welcome back, no chip, header "Usher · <folder>"), settings page with Usher
  in three states × two locales, upgrade from a profile holding Claude Code, Hermes, Codex and DeepSeek
  conversations (fixture extended from `tests/e2e/fixtures/live-042/conversations-0.26.json`), SC-285
  name sweep over every panel and settings screen.
- `machine`: typecheck, `npm test`, build, `npm run test:contract`, `npm run snapshot:check`.
- `review`: code-reviewer and architecture-reviewer on the finished branch (R2).
- `human`: owner's Usher trial (SC-289), merge, release.
