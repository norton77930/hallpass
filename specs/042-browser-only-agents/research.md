# Research: 042 Browser-Only Side-Panel Agents

Inputs: spec.md (D-042-1..10, M1–M3), three read-only code surveys of this worktree and of Usher's
`usher-p0` branch (2026-11-22), spec 019 research (R-2xx on permission rules), spec 021 (agent
descriptions), spec 027 (extra panel MCP servers). Ids continue from R-552.

## R-553 — One shipped entry per agent (D-042-2, FR-596..598, SC-271)

**Decision**: a new contracts module `panel-agents.ts` holds `PANEL_AGENT_ENTRIES`, a `const` array of
entries, one per agent ever shipped in the panel. An entry carries everything the extension, the
settings page and the broker need: id, display name and short notes in both locales, the mark letter,
how the agent is obtained (`adapter` / `installed` / `fetched`, package and pinned version, download
size), how it is started (cli file, launch args, accepted-arguments check), its lock (R-557..R-559),
how it continues (`load` / `resume`), whether it is retired (R-554), and reserved `profile` fields
(`source`, `version`, `signature`, all optional and unused, FR-598). `CONVERSATION_AGENTS` is derived
from the entries' ids, so the id list and the data cannot drift.

The broker's `AGENT_DESCRIPTIONS` (agent-host `broker/agents.ts`) becomes a lookup over these entries
plus host-only hooks keyed by entry (`launchSettings`, `beforeLaunch`); the about-60 per-agent sites
(survey 1: side panel agent-choice, agent-mark, AgentMenu, ModeMenu, ConversationTab notes; settings
AgentCard, AgentsSection, DOWNLOAD_SIZE, BrowserToolsSection; locale agent words; key lists; contract
tests) read entry fields instead of `Record<ConversationAgent, …>` tables. Locale files keep only
agent-neutral templates (`{agent} asks: …`); agent names and notes live in the entry. A contract test
walks every entry and fails naming the field when one is missing (US5 scenario 2).

**Why**: the closed enum stays (the project's boundary rule is `strictObject` everywhere, and the
persisted index rejects unknown ids, R-554), but it is generated from the data, which is what makes
"adding an agent is one entry and its tests" true. Host-only hooks stay in the host because they spawn
processes and write files; the extension never needs them.

**Alternatives**: a JSON file read at runtime (rejected: loses type checking and still needs the enum
for the persisted schema); keeping the Records and adding a lint (rejected: does not remove the cost).

**Answers the spec's open item** "whether contracts keep an id enum": yes, generated from the entries.

## R-554 — Retired agents and stored conversations (D-042-5, FR-600, FR-601, SC-273)

**Decision**: Codex and DeepSeek stay as entries with `retired: { since: "<release>", route: "mcp" }`.
Their ids stay in `CONVERSATION_AGENTS`, so `conversations.json` and the model store parse unchanged.
Offered lists (`panelAgents()`) filter retired entries out. A retired agent's conversation stays in the
list with its title and date; opened, it shows no messages (owner ruling A on review I2, 2026-11-22: the
agent keeps its own record and Hallpass stores no message content; events this broker still holds from
an earlier run render read-only). `resolveLaunch` refuses a retired id before any lookup (survey 1: the resume path
at broker `conversation.ts` ~3180 would otherwise read an undefined description) and the broker answers
the open with the error code `agent-retired`, then sends whatever pages it holds (usually none); the
worker relay keeps that conversation open (as for `cannot-resume`), and the panel renders, in place of
the composer, a short explanation (the agent keeps its own record so the messages cannot be shown here;
the conversation cannot be continued; the agent can still use this browser from a terminal) with a link
to the MCP route. The settings page's `enabled` record becomes a partial record that
ignores retired ids; `agentChoices` in extension storage already ignores unknown keys.

The extra-server list entries (spec 027) that name a retired agent keep the name in the file; the
broker ignores it.

**Downgrade**: an older Hallpass reading an index that names `usher` sets the whole index aside as
`conversations.json.bad-<time>` (survey 1: `readHostJsonFile`). This cannot be changed in shipped
versions. Mitigation in this release: on start, when `conversations.json` is missing and the newest
`conversations.json.bad-*` parses under the current schema, the broker restores it and logs
`index.restored`. Release notes say a downgrade hides conversations until the next upgrade.

**Alternatives**: deleting the retired ids (rejected: one stored Codex conversation would set the whole
index aside, FR-601); a second index file for new agents (rejected: two sources of truth).

## R-555 — Hallpass owns consent (D-042-7, FR-602, FR-603, SC-274)

**Decision**: the broker answers an agent's `session/request_permission` itself when the request names
a tool of the `hallpass` MCP server that Hallpass supplied to the session: it replies with the
request's allow-once option and shows a tool row, no card. The request is recognised by the adapter's
`_meta` tool name (`mcp__hallpass__<tool>`) or by the title form `hallpass - <tool> (MCP)`, and
`<tool>` must be in the contracts' agent tool list. Every other permission request from a panel agent —
which a locked agent cannot produce — is answered with the reject option, logged as
`permission.non-browser`, and shown as a refused row ("not a browser tool"). Consent for browser
actions then comes only from Hallpass's site gate, exactly as for a terminal agent: effect tools on an
`ask` site raise Hallpass's card; reading tools, screenshots and tab tools are not gated, as in every
route since 0.x (contracts `agent-tools.ts`: reading is ungated by design).

**Why**: spec 019 already planned this answer (019 research, "the broker answers allow-once for
`hallpass` tools, leaving consent to the site gate") but it was never built; M3 showed the cost: a card
per read and a per-tool-name "allow for this conversation". Doing it in the broker covers every agent
(Claude Code asks for MCP tools in its default mode; Usher asks for every tool in `default`) without
depending on each agent's options. The permission answer is not the security boundary — the lock
(R-557..R-559) and the site gate are — so recognising the tool by name is enough; rejecting everything
else keeps the panel fail-closed if a lock ever leaks.

**Alternatives**: start Usher in its `auto` mode (works for Usher only, and would silently run a future
non-browser tool); an Usher option listing servers that run without asking (Usher-side, per-agent);
keeping per-tool cards (rejected by M3: one card per read).

**Spec impact**: the panel's "allow for this conversation" rules (019) have nothing left to key on and
are removed with the strict/agent-review modes (R-556).

## R-556 — One conversation mode (D-042-9, FR-605)

**Decision**: the panel stops offering a mode choice. `CONVERSATION_MODES` keeps `strict` and
`agent-review` as parseable stored values; every conversation runs in one launch shape per agent,
defined by its entry: Claude Code `default` with the lock `_meta` (R-557), Hermes `default` with the
locked managed layer (R-558), Usher `default` (R-559). `CLAUDE_STRICT_ASK_RULES`, `MODE_ALLOW_LIST`,
`restartsForMode`, `modeFixedOnceStarted`, the mode menu and `session/set_mode` after start are
removed. A stored conversation in either mode opens in the single shape.

**Why**: with browser-only agents and R-555, both modes ask nothing of the agent; the site's consent
mode is the only setting that changes behaviour.

## R-557 — Claude Code lock and fail-closed check (D-042-1, D-042-8, FR-590, FR-594, FR-595, SC-269)

**Decision**: every panel `session/new` and `session/load` for Claude Code carries
`_meta.claudeCode.options = { tools: [], strictMcpConfig: true }` (M1: `tools: []` alone still ran a
user-level MCP tool; with `strictMcpConfig` every probe was refused, also under bypass). Nothing in the
user's Claude settings or installation is written. Fail closed: the entry records the lowest Claude Code
version the lock was measured on (2.1.330); readiness reports `version-problem` with "update Claude
Code" for an older or unreadable version, and the panel does not start it. The adapter stays pinned
(0.81.2), so the options' meaning cannot change under Hallpass.

**Release gate** (open evidence E6): the same probes on a real profile with the owner's plugins (plugin
MCP servers, skills) and one run on a real subscription, before release.

**Alternatives**: a deny list in session settings (rejected: M1 showed the user's settings layer can
allow; the tool list is the stronger control); a per-start self-probe (rejected: costs a model call).

## R-558 — Hermes lock (M2)

**Decision**: Hermes keeps exact version 0.22.2 (already enforced) and one Hallpass-managed
`config.yaml` with `platform_toolsets.acp: ["no_mcp"]` replacing the strict and agent-review layers.
M2: all 22 direct and bridged probes refused, the browser tool ran, also over a wide owner config.

## R-559 — Usher as a fetched agent with the browser tools (D-042-1, D-042-3, D-042-6, FR-591..593)

**Decision**: Usher is a `fetched` entry: its npm package under the owner's scope (name fixed when it is
first published, D-042-3) at a pinned version, a committed
`package.json` and `package-lock.json` under `packages/agent-host/agents/usher/`, installed by the
existing `npm ci` path (install.ts) into the agent folder, verified by the pinned package's version.
Unlike DeepSeek it takes the browser tools: the fetched branch of `checkAgentReadiness` reports browser
tools available when the entry says so (survey 1: fetched is always `not-supported` today). It
continues with `session/load` (Usher supports it; replays text only). Mode: `default` (R-555 answers
its requests).

**Credentials (FR-593, D-042-4)**: Hallpass does not read Usher's credential file. Usher ships a
`usher status --json` command that prints which providers have a usable credential, names only; the
broker runs it in readiness (bounded 5 s inline like every readiness command, one background retry at 30 s,
launch bound 30 s; amended 2026-11-30 - a check that only ran out of time reports `checking`, not an answer) and reports a new availability `needs-sign-in` with the next
step ("run `usher login <provider>`", wording from the entry). `CONVERSATION_AVAILABILITIES` gains
`needs-sign-in`.

**Lock**: Usher has no tools of its own besides the MCP servers it is handed (its P0 profile); the
entry's lock kind is `browser-only-by-build`, checked by the SC-269 probes in the packaged run and by
pinning the version. Profiles (later spec) must revisit this.

## R-560 — First open (D-042-4, FR-599, SC-272)

**Decision**: the extension's first-run seeding (`agent-choices.ts`, written once) picks, in order:
Claude Code if `ready`; else Usher if `ready` (installed and signed in); else no default, and the panel
shows a setup card with both routes and each route's next step (install Claude Code / sign in; install
Usher / sign in with an API key). A later user choice is stored and kept. "Signed in" for Claude Code
stays as today (installed = ready); a sign-in error surfaces on the first message as in 019.

## R-561 — Parallel calls on one tab are queued (M3; new FR-606, SC-275)

**Decision**: Hallpass queues instead of refusing. `CallRouter.call` (agent-host `router.ts`) keeps a
FIFO per tab: a call for a tab with one in flight waits, up to 4 waiting calls per tab; a fifth is
refused `busy` / `tab-in-flight` as today. A queued call's time bound starts when it is sent to the
browser, and its wait is bounded at 60 s (then `busy` / `queue-timeout`). Stopping the session or
closing the tab drops its queued calls with the same answers a stopped call gets today.

**Why**: Pi runs one turn's allowed tool calls in parallel by default (survey 3), and Claude Code does
the same from the terminal; `busy` is a non-answer every client must retry. Queuing in Hallpass helps
every route, including the MCP route. Usher could also switch to sequential execution, but that fixes
one agent only.

**Spec impact**: changes a pinned behaviour of the router (router and mcp-server tests that pin the
refusal are rewritten); recorded as FR-606 in spec 042.

## R-562 — A failed step says why (new FR-607)

**Decision**: the broker reads the MCP tool result's `outcome` / `reason` for a failed hallpass call and
passes a short reason to the panel's tool row (contracts `ToolView` gains optional `reason`, a closed
set mapped to locale words; unknown reasons show "failed"). Today the reason exists only in the MCP
result (survey 2).

## R-563 — Tool answers name the tab (new FR-608)

**Decision**: `tabs_create` answers `{ tabId, url, title }` from the snapshot it already holds (url may
be `about:blank` until the page commits); the tool description says so. The `tabs_context` description
is corrected to the fields it already returns (`tabId, url, title, active, windowId, holder`).

## R-564 — Usher cold start (M3)

**Decision**: fixed in Usher, not Hallpass: Usher starts serving ACP before its model runtime is
created and awaits the runtime inside `session/new` (survey 3: `bin.ts` awaits `ModelRuntime.create`,
including provider credential checks, before reading stdin). Target: first answer within 20 s on a warm
cache. Hallpass keeps its "first start can take 30–60 s" note and no start timeout.

## R-565 — Extra panel MCP servers (spec 027) — Q-042-1, **decided Option A** (owner 2026-11-22, FR-609)

Spec 027 lets the owner hand panel agents extra MCP servers from the settings page. They are passed by
Hallpass in `session/new`, so Claude Code's `strictMcpConfig` lock allows them, and R-555 would reject
their permission requests. A file or shell MCP server there would undo D-042-1. The owner's own list
has one server (`everything`) ticked for Claude Code, Codex and Hermes.

- **Option A (recommended)**: panel agents get no extra servers. The settings section is removed and
  points to the MCP route; the list file is left untouched and ignored.
- **Option B**: keep extra servers as an explicit owner choice: every call to an extra server shows a
  card (no rule, no auto-answer), and the settings page warns that it gives the agent more than the
  browser.

Planned as Option A; Option B changes slice S2 (R-555 answers) and S4 (settings section) only.

## R-566 — Usher prerequisites (Usher repository; Assumptions of the spec)

U1 `usher status --json` (R-559); U2 serve ACP before the model runtime (R-564); U3 sign-ins limited to
API keys and OpenAI's Sign in with ChatGPT under the name "Usher" (D-042-6); U4 retry and compaction
(Usher issue #10); U5 a default model; U6 the pinned version published to npm (owner approval at the
time, D-042-3). Image prompts (`promptCapabilities.image`) are not required: screenshots already reach
the model (M3); the panel sends composer images only to agents that declare the capability.

## R-567 — Removing Codex and DeepSeek from the panel (D-042-5, FR-589)

**Decision**: remove `packages/agent-host/agents/codex` and `…/deepseek` manifests, the Codex
app-server shim, Codex and DeepSeek launch settings, their mode tables and their settings-page cards;
keep their entries as `retired` (R-554). Settings page, panel and release notes point to the MCP route
(README section). The packaged and contract tests that pin four agents are rewritten for the entry
list. Downloaded agent folders under the data directory are left in place (the owner may delete them);
the settings page says how.

## R-568 — Attachments are inlined as text for browser-only agents (T1177 F7; owner ruling A, 2026-11-29)

**Problem**: 022 R-336 told an agent about a file with a `- name: path` line, and 023 R-366 wrote a tab to a
file for an agent without page context. Since 042 locks every offered agent so that none can read a file
(SC-269), the content never reached the model, while the panel still said "Files still work".

**Decision**: the broker is the only party that can read an attachment, so it puts the text in the prompt.
This supersedes 023 R-366 (the tab as a file) and the path line of 022 R-336 for agents that cannot read
files - which is every offered agent.

- A tab: an agent that takes page context still gets the `resource` block; one that does not gets one
  `text` block - `Attached tab: <title> (<url>)`, a blank line, the tab text (already bounded to
  `CONVERSATION_TAB_TEXT_MAX_CHARS`, 50 000). No tab file is written.
- A file: one `text` block - `Attached file: <name>`, a blank line, the content. "Text" means strict UTF-8
  with no NUL byte, at most `CONVERSATION_TAB_TEXT_MAX_CHARS` characters (the tab-text bound is reused; no new
  number). A file that is not text, or is longer, is refused when the message is sent (`take`, before the file
  is placed) with the closed codes `attachment-not-text` / `attachment-text-too-large`; the `detail` is the
  file's name and the panel says which file and why, in both locales. Nothing is sent and nothing is left staged.
- No local filesystem path is put in a prompt. Images are unchanged.
- Round 2 (T1177 G1, G2), both inside the same ruling ("a non-text or oversized file is refused with a clear
  reason"):
  - **A PDF tab is refused at capture.** "Attach this tab" on a PDF (by its path or its content type) answers
    the new capture refusal `pdf` - no fetch, no transfer, no chip - with a sentence of its own in both locales
    (the tab is a PDF, only a page's text or a text file can be attached; save the text as a text file or use
    the screenshot). This replaces 022 R-342's PDF outcome (the tab as a 25 MB `file`) for every agent: the
    `file` result of the tab-capture answer is removed from the contract, and the worker no longer fetches
    the PDF. "Screenshot of this tab" still photographs a PDF tab.
  - **The cause follows the content, not the size.** The broker reads at most the first 150 004 bytes of a
    staged file (the bound plus one UTF-8 character) before it decides: a NUL byte or invalid UTF-8 there is
    `attachment-not-text` whatever the file's size, a character cut by the end of the read is not invalid,
    and only a valid-text file over the bound is `attachment-text-too-large`. The panel refuses a file over
    150 000 bytes (`CONVERSATION_TEXT_FILE_MAX_BYTES`, the character bound times three) when it is added,
    before any upload, with a sentence that is true for a big log and a big binary alike; the hint line says
    "5 text files (50,000 characters each)". The 25 MB per-file and per-message figures of 022 R-340 no longer
    show in the panel (the broker keeps them as its own staging bound).
- Words: the panel's "does not take images" line now ends "Text files and tabs still work", and the settings
  page's Tab and Files chips (now "Text files") are always accepted - they no longer follow `accepts.context`.
- Follow-up, not done here: a file's copy still goes into the conversation's `hallpass-attachments` folder
  (022 FR-332) although no offered agent can read it; dropping that copy would also drop the path in the bubble.

## R-569 — Side-panel agents are kept off local-file and browser-internal pages (T1178 probe; owner ruling A, 2026-11-30; FR-610)

**Problem**: the T1178 live lock probe asked a locked Claude Code in the panel to read a file in its working
folder. With the Hallpass tools only, it opened a tab, sent it to the file's `file:` address (allowed: 004
FR-045 lets an agent tab go anywhere so that a read can answer `not-readable`), was refused `get_page_text`,
and then took a screenshot of the same tab - which nothing refused - and read the secret from the picture.
So a prompt-injected page could make a panel agent read local files (SC-270), although the agent has no
file tools (SC-269).

**Decision (option A)**: for side-panel conversation sessions only, one guard
(`apps/extension/src/service-worker/panel-page-guard.ts`) applied at the worker's dispatch point
(`dispatchTool`, which every call and every batch step passes through) and around each recording frame:

- **Reachable** means a web page (`http:`, `https:`) or a blank tab (`about:blank`). A blank tab stays
  reachable: it holds nothing to leak, and `tabs_create` without a url opens one. Everything else is not -
  `file:`, `view-source:`, `filesystem:`, `chrome:`, `chrome-untrusted:`, `devtools:`, `chrome-extension:`,
  the other `about:` pages, `blob:`, and a url that does not parse.
- **Destination** (an allow-list; review round 2): `navigate` / `tabs_create` may send a tab only to a
  reachable address (`http:`, `https:`, `about:blank`) or to a scheme-less `host:port` address; everything
  else is refused with the local-page hint before Chrome is asked. Review round 1 had turned this into a
  deny-list of local-file and browser schemes, to stop answering `localhost:3000` with the local-page hint
  (`new URL` reads the host name as its scheme); that let `C:/Windows/win.ini` through - `new URL` reads it
  as scheme `c:`, and Chrome's address fix-up opens a drive spec as `file:///C:/…`. The **`host:port`
  exemption**, judged on the text: `localhost` or a dotted name (two or more labels of letters, digits and
  hyphens), then `:`, then one to five digits, then the end or `/`, `?` or `#` (case-insensitive;
  `localhost:3000`, `example.com:8080/x`). Such an address goes on to the navigation exactly as an outside
  agent's does, with no local-page hint. The dot keeps every scheme a browser knows out of it (`file:3000`,
  `chrome:80`, a one-letter drive `C:3000`, a single-label `intranet:8080`, which could be a registered
  handler), and only a path, query or fragment may follow the port (no `\`, no `@`). Refused with the hint:
  any one-letter scheme (`C:/…`, `c:\…`, `C:`), a share (`\\server\share`, `//server/share`), a bare path,
  `ftp:`, `blob:`, and anything that does not parse (the tool schema refuses most of those first).
- **Destination, after the call** (review round 2): `navigate` names its tab and is checked after it like any
  call. `tabs_create`'s request names no tab, so the check after it had nothing to read; it now reads the
  tab its `ok` answer names (`result.tabId`) and withholds the answer when that tab is on a local page - a
  destination form the check before it does not know, turned local by Chrome. A new tab still on
  `about:blank` when the call answers (004/T167) and on a local page later is refused on every call after,
  by the check before each.
- **Current page**: every call that names a tab (from its arguments or the frame), plus `gif_recorder start`
  (the session's main tab), is refused before its runner when the tab's committed address is not
  reachable - before the dialog check (which carries dialog text) and before the transition check and the
  gate, so no consent card is raised. `tabs_context`, `tabs_release` and `tabs_close` are exempt: they read
  no page, and a session must be able to give back a tab the owner took to a local page. A tool added
  later that names a tab is covered without a change here.
- **After the call**: an `ok` answer is withheld (replaced by the refusal) when the tab's address is no
  longer reachable once the call is done - a `navigate` back through history to a `file:` entry. A picture
  (`screenshot`, `computer` `screenshot`/`zoom`) whose tab is gone by then is withheld too, as `stale` /
  `tab-gone`: what Chrome showed in its place is not the named tab. The address is read on both sides of
  the runner. Corrected premise (review round 1): a page cannot *navigate* itself to `file:` or `chrome:`,
  but session history can reach such an entry the owner left there (the page's own `history.back()`, the
  agent's `navigate` back). What stops a tab flipping to a local page and back around a picture is the
  host's one-call-per-tab queue plus refusing every call - `navigate` included - on a tab that is not a
  web page; so the exempt list (`PAGE_FREE_TOOLS`) must never gain a tool that moves a tab between
  documents.
- **Batches** (review round 1, AR-I1): the batch call itself is checked before it starts (its tab), and not
  after - every step passes the dispatch point and is bracketed on its own, so a step that went to a local
  page is refused on its line and the batch keeps its top-level `ok` with the per-step report (FR-047).
  The first version also checked the whole batch's answer afterwards, which replaced that report with a
  bare refusal.
- **The picture is of the named tab** (review round 1, CR-I1, every session): `captureVisibleTab(windowId)`
  photographs whatever the window shows, so the address checks around a call said nothing about the
  picture. Two overlapping screenshots of background tabs in one window (the host queues per tab, not per
  window) each activated its own tab and could shoot the other's - or the owner's `file:` tab being
  restored; and a tab closed under its surface capture fell back to a visible-tab picture of whichever tab
  Chrome showed next. `captureTab` now gives each window one capture at a time (activate, shoot, restore
  are one turn; other windows are not held up), and keeps a visible-tab picture only when the window
  showed the named tab immediately before and after the shot (`chrome.tabs.get`: active, same window). A
  discarded picture throws `CaptureNotOfTab`, which every caller already answers as a capture that failed:
  `screenshot` and `computer screenshot` answer `not-readable` / `capture-refused`, a recording frame is
  skipped, an attached tab is refused as failed. No new outcome. This applies to outside sessions too: a
  picture of a tab the session was not asking about (possibly one it holds no lease on) is wrong for
  anyone. A surface or protocol picture of a tab already in front is taken off that tab and changes
  nothing, so it neither waits for the window nor asks it. **The turn is bounded** (review round 2): the
  visible-tab and protocol shots inside it are raced against `SURFACE_CAPTURE_TIMEOUT_MS` (5 s, the
  surface capture's bound), so a shot that never settles fails its call (`CaptureTimeout`, answered like
  any refused capture: `capture-refused`, a skipped frame), the owner's tab is put back, and the next
  picture in that window goes on instead of waiting until the worker restarts.
- **Recording frames** are taken after the call answered (008 FR-101, past the settle wait), so the
  dispatch check does not cover them: the recorder now names the session to its `capture`, and for a panel
  session the frame is taken only when the tab is reachable just before the picture and kept only when it
  still is just after; otherwise it is a skipped frame.
- **Answer**: the existing outcomes - `not-readable` for the reads (`get_page_text`, `read_page`, `find`,
  `screenshot`, `read_console`, `read_network`), `not-actionable` for everything else - with the existing
  reason `restricted-page` and structured refusal `{ reason: "restricted-page" }`, and the new contract
  constant `LOCAL_PAGE_HINT` as `hint`: side-panel agents may not open, photograph, read or act on local
  files or browser pages; do not try another way. No closed schema changes.
- An outside session is never touched by the local-page refusal: the guard is decided synchronously from
  the session record's kind (set only by a panel token, 019 R-321), so its calls run as before, without
  even an added await. Review round 1 made the decision fail closed: a record with a panel agent id also
  counts (as `admitted` refuses such a record), the answer is taken once at the dispatch entry and reused
  for the check after the call, and the guard keeps a session it once judged a panel session, so a record
  deleted or re-greeted while a call or a recording runs cannot turn it into an outside one.

**Rejected (option B)**: refuse local pages for outside agents too. An outside agent runs in a terminal that
already reads the owner's files, so the refusal would protect nothing and would break the 004 FR-045
behaviour (an agent tab may reach `chrome:`/`file:` so a read can say `not-readable`) for every MCP client.

**Not covered here**: `tabs_context` still lists every tab's address and title (004 FR-060), including a
local tab the owner opened; the panel's failed-step words map `restricted-page` to `other` (FR-607), since
a reason of its own would need a locale string.
