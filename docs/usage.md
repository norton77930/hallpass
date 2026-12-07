# Hallpass usage reference

The detail behind the [README](../README.md): how consent works, the settings page, side-panel
conversations, other agents, more than one browser, and upgrading. For installing Hallpass and
for the tools table, start at the README's [Install](../README.md#install) and
[Tools](../README.md#tools).

Hallpass works in the browser you already use, with your logins: no separate profile, no browser
started in debugging mode, no cookies copied anywhere.

- [Platforms and browsers](#platforms-and-browsers)
- [First use, in detail](#first-use-in-detail)
- [Consent](#consent)
- [The settings page](#the-settings-page)
- [Side-panel conversations](#side-panel-conversations)
- [Other agents through the MCP route](#other-agents-through-the-mcp-route)
- [More than one browser](#more-than-one-browser)
- [Security and privacy, in full](#security-and-privacy-in-full)
- [The test suites](#the-test-suites)
- [Upgrading](#upgrading)

## Platforms and browsers

Windows 11, Linux and macOS. The installer registers the host for Google Chrome, Chromium,
Microsoft Edge and Brave. Google Chrome on Windows is the browser the acceptance suite runs on; Edge
was live-verified on 2026-10-03 and Brave is registered but not live-verified — see
[issue #2](../../../issues/2). On Linux and macOS your coding agents use the browser through Hallpass
as on Windows; **side-panel conversations are Windows-only for now**. Linux was verified with
Chromium; macOS follows the browsers' documented folders and has not been verified on a Mac yet.

## First use, in detail

The README's [First use](../README.md#first-use) has the three steps. The rest of what you see:

- **No agent connected yet.** If the agent does not have Hallpass, open the side panel: until an agent
  connects it says **No agent is connected to this browser**. Press **Copy MCP setup** to copy the
  Claude Code command exactly as the installer prints it, or **Setup for other clients** for the
  server definition other tools take, and paste it into your AI tool. (If the helper has never
  reached this browser, the panel tells you to run the installer from the folder you downloaded
  instead; the same copy buttons are also under *Outside agents* and *Connection & diagnostics* on
  the settings page.)
- **The pairing card.** The first tool call shows a **pairing card** in the side panel (click the
  toolbar icon or press Alt+A): "Claude Code wants to connect to this browser". Allow it. You pair
  once; Chrome remembers. If the panel is closed, the agent tells you so and the toolbar icon shows a
  red **!**; the card waits up to two minutes for you to open the panel.
- **The consent card.** The first action that **changes a page** (a click, typing, navigation) shows a
  **consent card**: "Claude Code wants to click on wikipedia.org". Choose *only this time*, *always
  on this site*, or *refuse*. If your agent's client can show a question (MCP form elicitation), the
  same question also appears there — *allow once*, *allow on this site for this session*, *deny* —
  and either answer settles it.
- **The tab group and the session card.** Tabs the agent drives sit in a tab group named **Hallpass**
  in the session's own colour — `⌛` while it works, `🔔` while it waits for you. The session appears
  as a card in the panel, titled with the agent and its project folder (a side-panel Usher
  conversation is titled with the conversation's title, or "Usher"), with **End session**,
  **Interrupt this step** and **Take back tabs**.
- **The card on the page.** In a tab the agent holds, a small card sits at the top right of the page
  (at the bottom right if you chose that), in the browser's light or dark scheme. While the agent acts
  it reads **Working in this tab**, with **Stop**, a **⋯** menu, and a glow at the page edge. While
  the session only holds the tab it shrinks to a quiet **Hallpass · idle** card with no Stop and no
  glow; pressing it opens the same menu: back to the agent's tab, open the side panel, move to the
  other edge and, for an outside agent, **Stop this agent**. A Stop pressed when nothing is running
  says "Nothing to stop right now". A stopped outside agent shows **Stopped** and **Resume**. Only
  your own press counts; a page cannot press them.

![The side panel: a question card, the status row "Connected · 2 sessions", and two session cards named by project folder, one waiting for you and one idle, each with its colour stripe](media/016-panel-en-US-light.png)

## Consent

| Site mode | Meaning | Use it for |
| --- | --- | --- |
| **ask** (default) | Every page-changing action shows a consent card | Sites you do not know, sites with an account |
| **follow-a-plan** | A multi-step `browser_batch` is approved once as a plan (you can strike steps); single actions still ask | Fixed flows such as filling a form |
| **skip-checks** | Nothing is asked on this site; marked with a warning in the list | Sites you trust with no sensitive data |

- **A session site plan** covers a task that spans several sites. The agent proposes the sites with
  `propose_sites`; you approve them once in the panel and can untick any. For that agent session
  only, page actions on exactly those sites then run without a card, until the session ends, you
  unpair the agent, the browser closes, or you press **Withdraw site plan** on the session card. Page
  JavaScript, uploads and a move to an undecided site still ask, and unlisted sites are unchanged.
- **Questions in the agent's own client.** When an action needs your yes and the agent's MCP client
  supports form elicitation, the question is also asked there, with three choices: allow once, allow
  on this site for this session, deny. A move to a site you have not decided about and a site plan
  are asked there too, with *this session* or *deny*. A question about running page JavaScript has no
  *this session*, except on your own machine (`localhost`, `127.0.0.1`, `[::1]`), where both the client
  and the card offer it for that agent session and that site only. Long-lived choices — always allow, skip checks, diagnostics
  always on — can only be made in Chrome. An unanswered question waits up to 120 seconds and the
  toolbar icon shows a badge while it waits; after that the agent is told nothing was done and to ask
  you to answer in Chrome, then retry.
- **Reads never ask.** Reading the page, finding elements, screenshots and waiting need no consent.
  A screenshot of the active tab of a covered or minimized window is taken without bringing the window
  forward; a background tab is still brought forward briefly. Only when a minimized window cannot be
  captured does the agent get `window-minimized`.
- **Diagnostics** (console, network records, evaluating script) on a site without the diagnostics
  grant ask you instead of being refused, through the same channels; Chrome's card also offers
  *always on this site*, which is the diagnostics checkbox on the settings page (*Sites &
  permissions*). Allow once covers that one call. Evaluating script also needs the site's action
  consent. Chrome's debugger detaches 20 seconds after the last call unless something keeps it (a GIF
  recording, an emulated viewport, the diagnostics grant, an open page dialog).
- **Uploads** are limited to directories you list in `%LOCALAPPDATA%\hallpass\config.json` under
  `uploadRoots` (empty by default). A file outside them is not refused any more: the panel asks,
  and *this directory from now on* adds it to the list for you.
- **A move to a site you have not decided about** is reported by the call that caused it and asked
  at the next call on that tab: continue, always allow this pair, or decline.
- **Downloads** land in Chrome's download folder as usual; the agent is told the name and state and
  never starts, opens, moves or deletes one.
- **Form values** are readable except password, hidden, one-time-code and payment-card fields,
  which are reported as redacted.
- **Dialogs**: cancelling and acknowledging an alert never ask; pressing OK is gated like a click,
  except when it follows an action you just approved. Dialog text is logged on the session card.
- **End session** ends the session and tells the agent you stopped it. **Interrupt this step** ends
  only the step that is running and keeps the session. **Take back tabs** hands every tab back to
  you while the session continues.

Sensitive sites — banking, health, anything you would not hand to a stranger — do not belong in
`skip-checks`. The agent uses your profile and sees what you see.

## The settings page

Standing decisions live on a settings page in a full tab: open it from the side panel's menu, from
the first-open card, or from *Extension options* at `chrome://extensions`. The panel, this page and the
card on the page share one look, matching the blue glow at the page edge; anything that needs you is
marked with the same round **!** badge. The page opens on **Overview** and has four tabs after it:

- **Overview**: a verdict (*Everything is fine*, or how many things need you), one row for each thing
  that needs you with a button that opens the tab holding the fix, and six status tiles (connection,
  Usher, outside agents, sites, upload folders, agent skill) that each open their tab. Older links
  such as `#agents`, `#sites` and `#connection` still open the right tab.
- **Usher**: Usher's card with its state (ready, ready with warnings, needs a download,
  downloading, not installed), version and checks; the download it needs, with progress and Cancel;
  **Test**, one short model call that says whether Usher starts, answers and gets the browser tools;
  and the switch **Let side-panel agents use the browser tools**, with its status table.
- **Outside agents**: the paired agents with Unpair, and **Skill for your coding agents**, which
  installs a short guide (`skills/hallpass/SKILL.md`) into Claude Code's and the shared agents' skill
  folders in your profile, so an outside agent knows how pairing and consent cards work and does not
  retry what you declined. It is written only when you press Install, never into a project, and the
  uninstall removes it unless you changed it. With no agent paired, the tab says what to do and offers
  **Copy MCP setup** and **Setup for other clients**.
- **Sites & permissions**: every site's mode and diagnostics grant with Revoke (and Undo), and the
  upload folders. Revoking a site also takes back what any running session was allowed there for the
  session, so its next action on that site asks again. A session card's *Manage this site's
  permissions ↗* opens this tab at its site.
- **Connection & diagnostics**: whether the helper is connected, the versions, this browser's name,
  **MCP setup** (**Copy MCP setup** and **Setup for other clients**, the two texts the installer
  prints), an agent's last lines of output when you ask, with secrets removed, and **Appearance**
  (theme and language).

Every empty list says what fills it.

No API key is asked for, shown or stored there; key variables are named only.

## Side-panel conversations

Everything above is a coding agent in a terminal using your browser. The side panel can also go the
other way: its **Conversation** tab lets you talk to an agent about the page you are looking at,
without switching to a terminal. The other tab, **Sessions**, shows the connection and the sessions
described above, and a consent card from an external agent stays above both tabs.

The side panel talks to one agent, **Usher** - a browser-only agent made for the panel. It is
**locked to the browser tools**: it can use Hallpass's browser tools and nothing else on your
computer - no files, no shell, no web fetch or search of its own - whatever its own settings allow,
and Hallpass refuses to start it if it cannot confirm the lock instead of starting it unlocked.

Usher is downloaded once, with your consent (one pinned package of about 19 MB, no install script),
and uses the model of a provider you give it a key for: run its `login` command in a terminal (the
first-open card shows it) or set that provider's API key variable. Hallpass never asks for or stores
the key. It takes attached pages and pictures. There is no agent to pick; the conversation header
says "Usher" and the folder. Claude Code, Codex and other coding agents are not in the side panel:
they use the browser over MCP from a terminal (see [Other agents through the MCP
route](#other-agents-through-the-mcp-route)).

How a conversation works:

- **One-time download, with your consent.** Until Usher can start, a new conversation shows one card
  in place of the welcome, with the download, its sign-in step and *Check again*; the card shows what
  it is about to fetch and waits for you, and the box stays off until Usher is ready. Usher is
  downloaded by the `npm` that comes with your Node.js, with `npm ci` against a lockfile shipped in
  the Hallpass package: every file is checked against its pinned hash, no install script runs, and
  Usher never updates itself. The request goes to
  the npm registry (`registry.npmjs.org`, unless your own npm is configured otherwise); Hallpass adds
  no data of its own. It is stored under `%LOCALAPPDATA%\hallpass\agents\`. Nothing is downloaded
  before you agree.
- **One-time consent to use this browser.** The first conversation also asks whether agents started
  from the side panel may use this browser. There is no per-conversation pairing; the same site modes
  apply as for an external agent, and the decisions are shared with them. The settings page's site
  list says whether the panel or an external agent last changed a site. Take the consent back with
  **Let side-panel agents use the browser tools** on the settings page's *Usher* tab.
- **Consent comes only from Hallpass.** There is one conversation mode. A panel agent has no file or
  command of its own to ask about, so the only card you see is Hallpass's own: the site's consent
  card, as for an external agent. A site on **ask** raises it before the action; **follow-a-plan** and
  **skip-checks** apply as they do everywhere else. Every action the agent takes is listed in the
  conversation, and a card left unanswered keeps the agent waiting; it never expires into an approval.
- **One folder per conversation.** A conversation starts in its own *scratch folder* under
  `%LOCALAPPDATA%\hallpass\scratch\`, or in a project folder you add through the Windows folder
  dialog. The folder is shown in the conversation and never changes; to work somewhere else, start a
  new conversation. Hallpass never deletes a scratch folder; the panel can open it.
- **Questions as cards.** When the agent asks you something with choices or a few fields, the question
  appears as a card above the box. Pick or type your answer and press **Send**, or press **Skip** to
  tell the agent you chose not to answer; **Stop** ends the turn without answering. A field that asks
  for a secret hides what you type, and the conversation shows only that it was answered. Hallpass
  shows forms only; it never opens a link an agent asks you to visit.
- **Model and reasoning effort.** The model chip lists the models Usher itself offers (its default
  first) and, where it has them, its reasoning-effort levels. Pick before the first message or between
  turns; a change adds one line to the conversation. Hallpass remembers Usher's list and your last
  choice in its own data folder and never writes Usher's own settings. If Usher refuses, the
  conversation keeps its model and shows what Usher said.
- **The browser tools are the same tools.** When the agent uses the page, the call is listed in the
  conversation and the site's mode applies exactly as for an external agent. Calls on the same tab
  wait their turn instead of being refused, and a step that fails says why. The agent starts on the
  tab you were viewing when you sent the message, and tabs it opens go into its own tab group;
  `tabs_create` answers with the new tab's address and title.
- **Earlier conversations with other agents are removed from the list.** Conversations that Claude
  Code, Hermes, Codex or DeepSeek had in the panel are dropped from Hallpass's list when the helper
  starts (their title, folder and dates; Hallpass stored no message content). What those agents kept
  in their own folders is left alone, and Hallpass's own download folders for Claude Code and Hermes
  are removed. Use them from a terminal over MCP instead.
- **Lifetime.** Closing the side panel does not stop a running agent, and reopening it shows the same
  conversation. Closing the browser ends every agent, and you can continue the conversation later. An
  agent idle for 10 minutes is stopped and comes back on your next message. No agent process
  outlives the browser.

## Other agents through the MCP route

Claude Code, Codex, Hermes, DeepSeek and any other coding agent that speaks stdio MCP - in a terminal
or an editor - use your browser through the same Hallpass MCP server, with the same pairing, site
modes and consent cards as the tools above. They are not offered in the side panel (it keeps Usher
alone), and the terminal route is unchanged.

Set them up with the steps under [Install](../README.md#install): add
`node "<folder>\host\mcp-server.js"` as a stdio MCP server in the agent's own configuration (step 4;
the zip's `README.md` shows where Claude Desktop, Codex CLI, Cursor and CodeBuddy keep it - for Codex
CLI, a `[mcp_servers.hallpass]` entry in its `config.toml`), then ask the agent to use hallpass. The
first call shows the pairing card in the side panel, as in [First use](../README.md#first-use). The
settings page's *Outside agents* tab has **Skill for your coding agents**, which gives
Codex and other agents a short guide to the cards. The optional extra-MCP-servers list that earlier
versions kept for side-panel conversations is gone from the settings page; a list you saved is left
as it was, in `panel-mcp-servers.json` under `%LOCALAPPDATA%\hallpass\`, and nothing reads it.

## More than one browser

Every browser (or browser profile) that runs Hallpass is served at the same time. The settings
page's *Connection & diagnostics* tab shows what this browser is called — rename it there, e.g.
"Work Edge" — and the other browsers connected on this computer.

- With **one** browser running, nothing changes: the agent uses it.
- With **several**, the agent's first browser tool is refused until you say which one: it lists the
  browsers and asks you, then selects the one you named (`select_browser`) — or asks you to pick it
  in the browser itself (`request_browser_choice`): every panel shows *"Use this browser for …?"*
  and the one you confirm in is used. Hallpass never picks one for you.
- The choice is remembered for the agent and used whenever that browser is running. If it is
  closed, the agent is told and asks again; nothing moves to another browser on its own.
- Each browser keeps its own consent: the agent is paired, and every site asks, separately in each
  browser. Approving something in one browser never allows anything in another.

## Security and privacy, in full

The README carries a shorter version; this is the full text.

**What stays on your machine.** Hallpass has no server, no account and no telemetry. The MCP server
talks to its relay over loopback TCP, the relay to the extension over Chrome native messaging, and
the extension makes no network requests of its own. The relay log
(`%LOCALAPPDATA%\hallpass\relay.log`) records stable codes, never page content.

**What leaves it.** Whatever a tool answers — page text, form values, screenshots — goes to your
coding agent, and from there to the model provider that agent uses, exactly as a file the agent
reads would. Hallpass redacts password, hidden, one-time-code and payment-card fields; everything
else the agent reads, its provider sees. The same holds for the side-panel conversation: your
messages and the agent's answers go to your own agent's provider, under that agent's terms, and
Hallpass stores none of them (see [PRIVACY.md](../PRIVACY.md)).

**Prompt injection.** A web page is untrusted input: its text can try to instruct the agent that
reads it. Hallpass does not detect that and does not claim to. What it gives you is a decision
point: under **ask**, every page-changing action on a site waits for you, and a move to a site you
have not decided about is asked at the next call. Read the card before you allow it, keep sites with
an account on **ask**, and use **End session** if the agent does something you did not expect.

## The test suites

`npm run typecheck`, `npm test` (unit and panel tests) and `npm run test:contract` (contract tests
on the built artifacts) run in CI. Two more suites need a real Chrome and run locally before a
release: the packaged gate (`tests/e2e/packaged/agent-*.spec.ts`, attaching to a Chrome started
with `--remote-debugging-port=9222`) and the acceptance probes, which drive the bridge with a real
coding-agent session. [CONTRIBUTING.md](../CONTRIBUTING.md) explains how to run both.

## Upgrading

What each release added is in [CHANGELOG.md](../CHANGELOG.md). Upgrading between releases is the same
every time unless the changelog says otherwise: reinstall the host (`install.ps1` from the zip, or
`npm run agent-host:install` from source) and reload the extension at `chrome://extensions`, in
either order.
