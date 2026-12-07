# Hallpass

**Let coding agents drive your own Chrome, one permission at a time.**

[![CI](https://github.com/norton77930/hallpass/actions/workflows/ci.yml/badge.svg)](https://github.com/norton77930/hallpass/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/norton77930/hallpass)](https://github.com/norton77930/hallpass/releases/latest)
[![Licence](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2011-lightgrey)

English · [繁體中文](README.zh-TW.md)

Hallpass is a Chrome extension plus a local MCP server. Claude Code, Codex CLI, Cursor, Claude
Desktop or any stdio MCP client gets 37 browser tools that work in the Chrome you already use, with
your logins. Every site the agent touches, and every action that changes a page, is gated by a
decision you make in the side panel: allow once, allow this site from now on, or refuse. You can
stop the agent at any moment and take your tabs back.

> **Platform**: Windows 11, Linux and macOS. The installer registers the host for Google Chrome,
> Chromium, Microsoft Edge and Brave. Google Chrome on Windows is the browser the acceptance suite runs
> on; Edge was live-verified on 2026-10-03 and Brave is registered but not live-verified — see
> [issue #2](../../issues/2). On Linux and macOS your coding agents use the browser through Hallpass as
> on Windows; **side-panel conversations are Windows-only for now**. Linux was verified with Chromium;
> macOS follows the browsers' documented folders and has not been verified on a Mac yet.
> **Licence**: Apache-2.0.

![A coding agent searches DuckDuckGo in the user's Chrome: before it types and before it presses Enter, the side panel asks the user and the agent waits for Allow once. The page half is Hallpass's own recording, with the action label, the step counter and the watermark](docs/media/demo.gif)

- **Your browser, your logins.** No separate profile, no browser started in debugging mode, no
  cookies copied anywhere.
- **You stay in the loop.** Reads are free; the first click, keystroke or navigation on a site asks
  you, and you choose how much to trust that site from then on.
- **You can take it back.** Stop a session, interrupt one step, or pull your tabs out of the agent's
  group at any moment from the side panel.
- **Local only.** The agent, the MCP server, the relay and the extension talk over stdio, loopback
  and Chrome native messaging. Hallpass has no server and no telemetry.

**Quick start** (details under [Install](#install)): download the
[latest release](../../releases/latest), run `install.ps1`, load the `extension\` folder at
`chrome://extensions`, and add the printed MCP server to your agent. Then ask it to *"use hallpass
to open wikipedia.org and tell me the page title"*.

## How it differs

| | **Hallpass** | Claude in Chrome | chrome-devtools-mcp | playwright-mcp | BrowserMCP |
| --- | --- | --- | --- | --- | --- |
| Runs in your everyday Chrome | yes (extension) | yes (extension) | no — a Chrome started in developer mode, separate profile | no — its own browser | yes (extension) |
| Keeps your logins | yes | yes | no | no | yes |
| Coding agents it serves | any stdio MCP client | Claude Code (CLI and VS Code) | any MCP client | any MCP client | any MCP client |
| Account or plan needed | no | a paid Claude plan (Pro, Max, Team, Enterprise); not with an API key or a third-party provider | no | no | not stated |
| Consent per site and per action | yes — three modes, side-panel cards | yes — site permissions; by default approves on its own and pauses when an action needs you | no | no | not stated |
| Stop from the browser, take tabs back | yes | not stated | no | no | not stated |
| Several agents on one browser | yes — one tab group each | a tab group per session | not stated | not stated | not stated |
| Records the run as a GIF | yes — one frame per action, labelled | yes | no | no | no |
| Answers native dialogs | yes — accept is gated | no — a dialog blocks it until you dismiss it | not stated | yes | not stated |
| Platform | Windows | Windows, macOS, Linux (not WSL) | Windows, macOS, Linux | Windows, macOS, Linux | Windows, macOS, Linux |
| Licence | Apache-2.0 | proprietary | Apache-2.0 | Apache-2.0 | MIT |

The official MCP servers give an agent *a* browser. BrowserMCP gives it *your* browser, whole.
Claude in Chrome gives your browser to Claude, under Anthropic's permission model and a paid
plan. Hallpass gives your browser to any coding agent, with you deciding per site and per action.
The design behind that is in [docs/design-notes.md](docs/design-notes.md).

<sub>Compared from each product's public documentation, September 2026. Corrections are welcome
as an issue.</sub>

## Install

You need **Node.js 24 or newer** (`node -v`) and Chrome. Nothing runs outside your machine: the
agent talks to a local MCP server over stdio, the server talks to a relay Chrome starts, the relay
talks to the extension.

1. Download `hallpass-<version>.zip` from the [latest release](../../releases/latest) and unzip it
   into a folder you will not move later (the path is written into the registry), for example
   `D:\hallpass\`. The release is built by the repository's own workflow from the tagged commit;
   beside the zip is `hallpass-<version>.zip.sha256`, and `Get-FileHash .\hallpass-<version>.zip`
   (or `sha256sum -c`) must print the same digest. With the GitHub CLI,
   `gh attestation verify hallpass-<version>.zip -R norton77930/hallpass` checks the build's provenance.
2. In that folder, run the installer (no administrator rights needed; it registers the native host
   under `HKCU` and writes to `%LOCALAPPDATA%\hallpass\`):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```
3. Load the extension: open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked**, choose the `extension\` folder from the zip. The extension is called **Hallpass** and
   its ID is `adgpccmmbgnchnphfaoabfflfcepbopd` (fixed by a key in the manifest; the native host
   accepts only this ID). Pin it to the toolbar.
4. Add the MCP server to your client. The installer prints the definition and copies it to the
   clipboard. For Claude Code:
   ```powershell
   claude mcp add hallpass --scope user -- node "D:\hallpass\host\mcp-server.js"
   ```
   For Claude Desktop, Codex CLI, Cursor and CodeBuddy the zip's `README.md` shows where each keeps
   its MCP configuration and what to paste.

**Linux and macOS**: unzip somewhere you will not move, start your browser once (so its profile
folder exists), then run `sh ./install.sh` (no sudo). It writes the host into
`~/.local/share/hallpass/` (Linux, or `$XDG_DATA_HOME`) or `~/Library/Application Support/hallpass/`
(macOS), and a host manifest into each installed browser's own `NativeMessagingHosts` folder. Steps 3
and 4 are the same; the installer prints the path to give your client. `sh ./uninstall.sh` removes
it (`--purge` also removes your upload-folder list).

**From source** instead of the zip:

```powershell
git clone https://github.com/norton77930/hallpass.git
cd hallpass
npm install
npx tsc -b
npm run build                 # apps\extension\dist\agent
npm run agent-host:install    # registers the host pointing at this checkout (any platform)
claude mcp add hallpass --scope user -- node "<checkout>\packages\agent-host\dist\mcp-server.js"
```

Load `apps\extension\dist\agent` as the unpacked extension. After a rebuild, reload the extension;
the host needs no reinstall.

## First use

1. With Chrome open, tell your agent: *"Use hallpass to open https://en.wikipedia.org and tell me
   the page title."* If the agent does not have Hallpass yet, open the side panel: until an agent
   connects it says **No agent is connected to this browser**. Press **Copy MCP setup** to copy the
   Claude Code command exactly as the installer prints it, or **Setup for other clients** for the
   server definition other tools take, and paste it into your AI tool. (If the helper has never
   reached this browser, the panel tells you to run the installer from the folder you downloaded
   instead; the same copy buttons are also under *Outside agents* and *Connection & diagnostics* on
   the settings page.)
2. The first tool call shows a **pairing card** in the side panel (click the toolbar icon or press
   Alt+A): "Claude Code wants to connect to this browser". Allow it. You pair once; Chrome remembers.
   If the panel is closed, the agent tells you so and the toolbar icon shows a red **!**; the card
   waits up to two minutes for you to open the panel.
3. The first action that **changes a page** (a click, typing, navigation) shows a **consent card**:
   "Claude Code wants to click on wikipedia.org". Choose *only this time*, *always on this site*, or
   *refuse*. If your agent's client can show a question (MCP form elicitation), the same question
   also appears there — *allow once*, *allow on this site for this session*, *deny* — and either
   answer settles it.
4. Tabs the agent drives sit in a tab group named **Hallpass** in the session's own colour — `⌛`
   while it works, `🔔` while it waits for you. The session appears as a card in the panel, titled
   with the agent and its project folder (a side-panel Usher conversation is titled with the
   conversation's title, or "Usher"), with **End session**, **Interrupt this step** and
   **Take back tabs**.
5. In a tab the agent holds, a small card sits at the top right of the page (at the bottom right if
   you chose that), in the browser's light or dark scheme. While the agent acts it reads
   **Working in this tab**, with **Stop**, a **⋯** menu, and a glow at the page edge. While the
   session only holds the tab it shrinks to a quiet **Hallpass · idle** card with no Stop and no
   glow; pressing it opens the same menu: back to the agent's tab, open the side panel, move to the
   other edge and, for an outside agent, **Stop this agent**. A Stop pressed when nothing is running
   says "Nothing to stop right now". A stopped outside agent shows **Stopped** and **Resume**. Only
   your own press counts; a page cannot press them.

![The side panel: a question card, the status row "Connected · 2 sessions", and two session cards named by project folder, one waiting for you and one idle, each with its colour stripe](docs/media/016-panel-en-US-light.png)

### More than one browser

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

### The settings page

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

## Talk to an agent in the side panel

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

Set them up with the steps under [Install](#install): add `node "<folder>\host\mcp-server.js"` as a
stdio MCP server in the agent's own configuration (step 4; the zip's `README.md` shows where Claude
Desktop, Codex CLI, Cursor and CodeBuddy keep it - for Codex CLI, a `[mcp_servers.hallpass]` entry in
its `config.toml`), then ask the agent to use hallpass. The first call shows the pairing card in the
side panel, as in [First use](#first-use). The settings page's *Outside agents* tab has **Skill for your coding agents**, which gives
Codex and other agents a short guide to the cards. The optional extra-MCP-servers list that earlier
versions kept for side-panel conversations is gone from the settings page; a list you saved is left
as it was, in `panel-mcp-servers.json` under `%LOCALAPPDATA%\hallpass\`, and nothing reads it.

## The consent model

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

## Security and privacy

**What stays on your machine.** Hallpass has no server, no account and no telemetry. The MCP server
talks to its relay over loopback TCP, the relay to the extension over Chrome native messaging, and
the extension makes no network requests of its own. The relay log
(`%LOCALAPPDATA%\hallpass\relay.log`) records stable codes, never page content.

**What leaves it.** Whatever a tool answers — page text, form values, screenshots — goes to your
coding agent, and from there to the model provider that agent uses, exactly as a file the agent
reads would. Hallpass redacts password, hidden, one-time-code and payment-card fields; everything
else the agent reads, its provider sees. The same holds for the side-panel conversation: your
messages and the agent's answers go to your own agent's provider, under that agent's terms, and
Hallpass stores none of them (see [PRIVACY.md](PRIVACY.md)).

**Prompt injection.** A web page is untrusted input: its text can try to instruct the agent that
reads it. Hallpass does not detect that and does not claim to. What it gives you is a decision
point: under **ask**, every page-changing action on a site waits for you, and a move to a site you
have not decided about is asked at the next call. Read the card before you allow it, keep sites with
an account on **ask**, and use **End session** if the agent does something you did not expect.

Found a vulnerability? Report it privately as [SECURITY.md](SECURITY.md) describes.

## Tools

The agent sees these as `mcp__hallpass__<name>` in Claude Code.

| Tool | What it does |
| --- | --- |
| `tabs_context` | List every tab in the browser and who holds each one |
| `tabs_create` / `tabs_close` | Open a tab in the session's group; close one it owns |
| `tabs_claim` / `tabs_release` | Take one of your tabs into the session; give it back |
| `navigate` | Go to a URL or back/forward; stays on the page if it asks to (`force` to leave); landing on a site you have not decided about is reported and asked at the next call |
| `resize_window` | Resize the window holding a tab; restored when the session lets go |
| `viewport` | Give a tab an emulated viewport for a layout check; cleared when the session lets go; adds a frame to an open recording |
| `read_page` / `get_page_text` / `find` | Structure with refs and field values; visible text; elements by description |
| `screenshot` | PNG of a tab, optionally cropped to a region and taken at a smaller `scale`; the answer carries an `imageId` for `upload_image` |
| `click` / `right_click` / `double_click` / `triple_click` / `hover` / `drag` | Pointer actions delivered as real input; a click that lands the tab on a site you have not decided about is reported and asked at the next call |
| `type` / `key` / `scroll` / `form_input` | Keyboard, scrolling and form controls |
| `computer` | Act at a viewport point when the page's structure does not describe the target |
| `browser_batch` | Several steps on one tab in one call, approved once under follow-a-plan |
| `wait` | Fixed time, a page condition, or the next download to finish |
| `downloads_context` | The downloads this session caused, with file names and states |
| `read_console` / `read_network` / `evaluate` | Diagnostics; on a site without the grant they ask you first |
| `file_upload` | Put your files into a file input; one outside your allowed directories asks you (this file once / its directory from now on / decline); in a side-panel conversation it uploads only files attached in that conversation |
| `upload_image` | Put a screenshot the session took into a file input or onto a drop target |
| `propose_sites` | Propose the sites a task will use; the owner approves once in the side panel, for this session only |
| `gif_recorder` | Start, stop, export or clear a recording of the session |
| `dialog` | Accept or dismiss an alert, confirm or prompt |
| `list_browsers` / `select_browser` | List the browsers running Hallpass; select one by id when several are connected (remembered for the agent; pairing is still asked in that browser) |
| `request_browser_choice` | Ask you to pick the browser from inside the browsers: each side panel asks *"Use this browser for …?"*, the first confirm selects it; waits up to 2 minutes |

## Testing

```powershell
npm run typecheck
npm test                 # unit + panel tests
npm run test:contract    # contract tests on the built artifacts
```

These three run in CI on Windows. Two more suites need a real Chrome and run locally before a
release: the packaged gate (`tests/e2e/packaged/agent-*.spec.ts`, attaching to a Chrome started
with `--remote-debugging-port=9222`) and the acceptance probes, which drive the bridge with a real
coding-agent session. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to run both.

## Changelog and upgrading

What each release added is in [CHANGELOG.md](CHANGELOG.md). Upgrading between releases is the same
every time unless the changelog says otherwise: reinstall the host (`install.ps1` from the zip, or
`npm run agent-host:install` from source) and reload the extension at `chrome://extensions`, in
either order.

## Upgrading from 0.2.0

0.3.0 renames the product: the MCP server is `hallpass` (was `poc-browser`), the host is
`com.hallpass.host` in `%LOCALAPPDATA%\hallpass\` (was `poc-agent-host`). Your pairing and site
modes are kept — they are stored under the extension's unchanged ID. Steps:

1. Unzip 0.3.0 into a folder and run its `install.ps1`. It removes the old host registration and
   tells you; delete `%LOCALAPPDATA%\poc-agent-host\` yourself when you are done.
2. Re-enter your upload roots in the new `config.json` if you had any.
3. Reload the extension from the new `extension\` folder (`chrome://extensions` → Load unpacked).
4. Re-register the server: `claude mcp remove poc-browser --scope user`, then the `claude mcp add
   hallpass …` line the installer printed.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the build, the
test suites, the two-attempts rule and the clean-room boundary, and [SECURITY.md](SECURITY.md) for
reporting a vulnerability privately. The specifications behind every feature are under
[specs/](specs/).

## Licence

[Apache-2.0](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
