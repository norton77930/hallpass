<p align="center">
  <img src="docs/logo.svg" width="64" height="64" alt="Hallpass logo">
</p>

<h1 align="center">Hallpass</h1>

<h3 align="center">Your coding agent asks before it clicks.</h3>

<p align="center">
  Any MCP agent, your own Chrome and logins — you allow each site and each action,<br>
  and take your tabs back anytime.
</p>

<p align="center">
  <img src="docs/media/readme-hero-en.gif" width="100%"
    alt="A coding agent is about to act in Chrome: the side panel shows a consent card, Allow once is pressed, the page gets a Working in this tab card with a glow at its edge, and Stop is pressed to end the work">
</p>

<p align="center"><sub>The real extension, recorded: the agent waits for a consent card, Allow once lets one action through, and Stop ends it.</sub></p>

<table align="center">
  <tr>
    <td align="center" width="220"><h2>37</h2>browser tools<br><sub>read, click, type, upload, record</sub></td>
    <td align="center" width="220"><h2>Any</h2>stdio MCP agent<br><sub>Claude Code, Codex, Cursor, Claude Desktop…</sub></td>
    <td align="center" width="220"><h2>0</h2>servers, 0 telemetry<br><sub>everything stays on your machine</sub></td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/norton77930/hallpass/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/norton77930/hallpass/ci.yml?branch=main&style=flat-square&labelColor=16181d&label=CI" alt="CI"></a>
  <a href="https://github.com/norton77930/hallpass/releases/latest"><img src="https://img.shields.io/github/v/release/norton77930/hallpass?style=flat-square&labelColor=16181d" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-2ea44f?style=flat-square&labelColor=16181d" alt="Apache-2.0 licence"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-2ea44f?style=flat-square&labelColor=16181d" alt="Platform: Windows, Linux, macOS">
</p>

<p align="center">

<sub>Windows 11, Linux and macOS, for Google Chrome, Chromium, Microsoft Edge and Brave. The acceptance suite runs on Google Chrome on Windows; Brave is registered but not live-verified ([issue #2](../../issues/2)). Apache-2.0.</sub>

</p>

<p align="center">
  <a href="#install"><b>Install</b></a> · <a href="#it-asks-before-every-click">How consent works</a> · <a href="#ask-from-the-side-panel">Side panel</a> · <a href="#how-it-differs">Compare</a> · <a href="README.zh-TW.md">繁體中文</a>
</p>

## It asks before every click

<p align="center">
  <img src="docs/media/readme-consent-en.gif" width="100%"
    alt="A consent card in the side panel is answered with Always allow on this site, then the settings page lists three sites with their modes: Ask, Follow a plan and Skip checks">
</p>

Reads are free. The first click, keystroke or navigation on a site shows a consent card in Chrome's
side panel and the agent waits. You answer *only this time*, *always on this site* or *refuse*, and
pick how much to trust each site from then on:

| Site mode | Meaning |
| --- | --- |
| **ask** (default) | Every page-changing action shows a consent card |
| **follow-a-plan** | A multi-step `browser_batch` is approved once as a plan; single actions still ask |
| **skip-checks** | Nothing is asked on this site; marked with a warning in the list |

Keep sites with an account on **ask**; banking and health do not belong in **skip-checks**. Session
site plans, questions in your agent's own client, diagnostics, uploads, downloads, form values and
dialogs are in the [consent reference](docs/usage.md#consent).

## Stop anytime, take your tabs back

<p align="center">
  <img src="docs/media/readme-stop-en.gif" width="100%"
    alt="Stop on the page's corner card ends the agent's work and the card shows Stopped with Resume; then Take back tabs on the session card hands the tabs back and the Hallpass tab group disappears">
</p>

- **End session** ends the session and tells the agent you stopped it.
- **Interrupt this step** ends only the step that is running and keeps the session.
- **Take back tabs** hands every tab back to you while the session continues.
- The corner card on the page has its own **Stop**. Only your own press counts; a page cannot press it.

## Ask from the side panel

<p align="center">
  <img src="docs/media/016-panel-en-US-light.png" width="420"
    alt="The side panel: a question card, the status row Connected · 2 sessions, and two session cards named by project folder, one waiting for you and one idle, each with its colour stripe">
</p>

The panel's **Conversation** tab talks to **Usher**, a browser-only agent, about the page you are looking at.

- **Locked to the browser tools.** No files, no shell, no web fetch of its own; if Hallpass cannot confirm the lock it does not start Usher.
- **One download, with your consent.** About 19 MB, pinned and hash-checked, no install script; nothing is fetched before you agree.
- **Your own provider key.** Usher uses the model of a provider you sign in to; Hallpass never asks for or stores the key.
- **Windows-only for now.** On Linux and macOS your coding agents still use the browser through MCP.

How a conversation works is in [side-panel conversations](docs/usage.md#side-panel-conversations); the standing decisions are on the
[settings page](docs/usage.md#the-settings-page).

## How it differs

| | **Hallpass** | Claude in Chrome | BrowserMCP | playwright-mcp | chrome-devtools-mcp |
| --- | --- | --- | --- | --- | --- |
| Your everyday Chrome and logins | yes | yes | yes (your real profile) | its own persistent profile; an extension mode attaches to a running Chrome | starts its own Chrome; can attach to a running one |
| Agents it serves | any stdio MCP client | Claude only: its own side panel, Claude Code, Claude Desktop and Cowork | any MCP client | any MCP client | any MCP client |
| Account or plan | none | a paid Anthropic plan (Pro, Max, Ultra, Team, Enterprise); not with an API key | not stated | not stated | not stated |
| Asks per site and per action | yes — ask / follow-a-plan / skip-checks, cards in the side panel | yes — per action or always on a site; modes manual, auto, skip (side panel defaults to auto) | one Allow at pairing, then no questions | not stated | not stated |
| Stop and take tabs back from the browser | yes | not stated | yes | not stated | not stated |

<sub>Compared from each product's public documentation on 2026-12-07. Corrections are welcome as an issue.</sub>

The other MCP servers give an agent a browser: BrowserMCP gives it yours, with one Allow when you pair
and a Stop button. Claude in Chrome asks per action, but for Claude, under a paid Anthropic plan.
Hallpass asks per site and per action for any stdio MCP agent, with no account. The design behind
that is in [docs/design-notes.md](docs/design-notes.md).

The whole idea in 40 seconds:

https://github.com/user-attachments/assets/4f31c164-1ff8-4099-b5b2-82092e157ccb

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

<details>
<summary><b>From source</b> instead of the zip</summary>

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

</details>

## First use

1. With Chrome open, tell your agent: *"Use hallpass to open https://en.wikipedia.org and tell me
   the page title."* If it does not have Hallpass yet, the side panel says **No agent is connected to
   this browser** and has **Copy MCP setup** for your AI tool.
2. The first tool call shows a **pairing card** in the side panel (click the toolbar icon or press
   Alt+A): "Claude Code wants to connect to this browser". Allow it; you pair once.
3. The first action that **changes a page** shows a **consent card**: "Claude Code wants to click on
   wikipedia.org". Choose *only this time*, *always on this site*, or *refuse*.

What the tab group, session card and corner card look like is in
[first use, in detail](docs/usage.md#first-use-in-detail).

## Security and privacy

**What stays on your machine.** Hallpass has no server, no account and no telemetry. The MCP server
talks to its relay over loopback TCP, the relay to the extension over Chrome native messaging, and
the extension makes no network requests of its own. The relay log records stable codes, never page content.

**What leaves it.** Whatever a tool answers — page text, form values, screenshots — goes to your
coding agent, and from there to the model provider that agent uses. Hallpass redacts password,
hidden, one-time-code and payment-card fields; everything else the agent reads, its provider sees.
Side-panel conversations go to your own provider, and Hallpass stores none of them (see
[PRIVACY.md](PRIVACY.md)).

**Prompt injection.** A web page is untrusted input and can try to instruct the agent that reads it.
Hallpass does not detect that and does not claim to; it gives you a decision point. Under **ask**,
every page-changing action waits for you, so read the card before you allow it.

Found a vulnerability? Report it privately as [SECURITY.md](SECURITY.md) describes.

## Tools

The agent sees these as `mcp__hallpass__<name>` in Claude Code.

<details>
<summary><b>All 37 tools</b></summary>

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

</details>

## Known limitations

- Side-panel conversations are Windows-only. Linux and macOS agents use the browser over MCP.
- macOS follows the browsers' documented folders but has not been verified on a Mac yet.
- Brave is registered but not live-verified ([issue #2](../../issues/2)).
- With several browsers running Hallpass, the agent asks which one to use and each browser keeps its own
  consent. Details: [more than one browser](docs/usage.md#more-than-one-browser).
- Prompt injection is not detected; the consent card is the decision point.

## Testing

```powershell
npm run typecheck
npm test                 # unit + panel tests
npm run test:contract    # contract tests on the built artifacts
```

These three run in CI. Two more suites need a real Chrome and run locally before a release; see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the build, the
test suites, the two-attempts rule and the clean-room boundary, and [SECURITY.md](SECURITY.md) for
reporting a vulnerability privately. The specifications behind every feature are under
[specs/](specs/). What each release added is in [CHANGELOG.md](CHANGELOG.md); how to
[upgrade](docs/usage.md#upgrading) is the same every time.

## Licence

[Apache-2.0](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
