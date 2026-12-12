# Changelog

What each Hallpass release changed, newest first. Every release is on the
[releases page](https://github.com/norton77930/hallpass/releases) with its zip. Upgrading is
the same every time unless a section says otherwise: reinstall the host (`install.ps1` from the
zip, or `npm run agent-host:install` from source) and reload the extension.

## 0.32.4 — 2026-12-12

- **A refused model key is said as such.** When Usher's model provider refuses its key (HTTP 401 or 403, for example an API key that was revoked), the side panel used to say the agent "could not reach its model" and show the provider's English error. It now says the key was refused and may have expired or been revoked, shows the command that gives Usher a new key with a **Copy** button, and says that you can simply send your message again afterwards. The agent's own words are folded under **Show the agent's own words**. Hallpass still never asks for or keeps a key.
- **Upgrade.** Reinstall the host and reload the extension.

## 0.32.3 — 2026-12-08

- **No change to the extension or the host.** The 40-second video in the README is remade without the zoom: every shot shows the real screens at full size from sharper captures, and only the consent card gets one gentle push.
- **Upgrade.** Nothing to do if you run 0.32.2.

## 0.32.2 — 2026-12-07

- **Hallpass has an icon.** The toolbar, the extensions menu and `chrome://extensions` now show the Hallpass logo, an indigo pass with a check, instead of a grey letter.
- **Upgrade.** Reload the extension; the host is unchanged.

## 0.32.1 — 2026-12-07

- **No change to the extension or the host.** The README is rewritten in English and Traditional Chinese: a logo, one GIF per idea (asking before every click, stopping and taking your tabs back), a comparison with similar tools checked on 2026-12-07, and a 40-second video. The detail it no longer carries is in the new [docs/usage.md](docs/usage.md).
- **Upgrade.** Nothing to do if you run 0.32.0.

## 0.32.0 — 2026-12-07

- **One look for the side panel, the settings page and the card on the page.** They now share the cool blue of the page-edge glow instead of the warm paper colours, with the same header band, in light and dark.
- **One way to say "this needs you".** A round **!** badge marks every such item, in the side panel and on the settings page; the warm ring around a waiting session card is gone and the "!" is readable in dark mode.
- **The settings page opens on an Overview.** It says whether everything is fine or how many things need you, lists each one with a button that opens the tab holding the fix, and shows six status tiles. The sections are now tabs: **Usher**, **Outside agents**, **Sites & permissions** and **Connection & diagnostics**. Older links (`#agents`, `#tools`, `#sites`, `#connection`) still open the right tab. Theme and language moved to **Connection & diagnostics**; the browser-tools switch is on **Usher**; paired agents and the agent skill are on **Outside agents**; upload folders are on **Sites & permissions**. No setting was removed.
- **The side panel's "no agent connected" page tells you how to connect one.** Once the helper has told the extension where its MCP server is, the page offers **Copy MCP setup** (the Claude Code command exactly as the installer prints it) and **Setup for other clients** (the server definition). If the helper has never been reached, it says to run the installer from the folder you downloaded. When the helper is unreachable or the connection was lost, **Check the connection again** stays the main button and the copy buttons are quiet. The same two copy buttons are on the settings page, under **Connection & diagnostics** and in the **Outside agents** empty state. The location is used only for these buttons and the technical details; the diagnostics copy still leaves out every path.
- **Every empty list says what to do next**, and the settings notice no longer overlaps the card below it or shows a focus box on section headings.
- **Upgrade.** Reinstall the host (the helper now reports where its MCP server is) and reload the extension.

## 0.31.1 — 2026-12-03

- **No change to the extension or the host.** A test added in 0.31.0 used a file name longer than Linux allows, which stopped the Linux check of the public build; it now uses a shorter name.

## 0.31.0 — 2026-12-03

- **A side-panel agent uploads only what you attached in that conversation (#91).** `file_upload` there takes the names of the files, pictures and tab screenshots you attached to the conversation, and never reads your upload directories; any other name or a path is refused and the agent is told what is attached. Agents outside the panel keep the upload directories and the questions as before.
- **The composer accepts any file.** A file that is not text is kept for upload and is not read into the message; the agent is told its name.

## 0.30.5 — 2026-12-03

- **Screenshot of this tab no longer switches your window (#101).** If you change tabs while the side panel's picture is waiting its turn behind the agent's, it is refused (press it again) instead of bringing the tab forward and putting yours back.
- **A side-panel agent no longer sees local pages' addresses and titles (#92).** In `tabs_context` a local file, a drive path or a browser-internal page is listed as "A local page" with the address `(local page)`; the agent could not use those tabs anyway. Agents outside the panel see tabs as before.
- **Removed an unused field from side-panel agent descriptions (#96).** What an agent accepts is still decided by its own answer when it starts.

## 0.30.4 — 2026-12-02

- **A tab moved out of a minimized window is no longer called minimized (#102).** If you moved the agent's tab to another window while its old window was minimized, the refused screenshot told the agent to restore the window; it now says the capture was refused, which is the real cause.
- **Proposing sites no longer waits on a stuck plan read (#103).** If reading the session's earlier site plan gets no answer within a few seconds, Hallpass treats it as no earlier plan and asks you about the proposal instead of waiting forever.

## 0.30.3 — 2026-12-02

- **A screenshot that runs out of time says so (#95).** The answer now carries a short hint (retry, or read the page instead), and it stays "page not responding" even when the fallback picture then fails for another reason. A screenshot also checks the tab again when its turn comes: if you brought another tab to the front meanwhile, the agent's tab is brought forward for the shot and yours is put back; if you moved the tab to another window, the shot is refused and neither window is changed.
- **A stuck permission read no longer stalls a call (#85).** If reading an earlier "This session" answer or the site's plan gets no answer within a few seconds, Hallpass asks you again instead of waiting forever.

## 0.30.2 — 2026-12-02

- **The pointer caption stays off a stopped agent's page (#100).** When a call ended normally in the same moment you pressed Stop, the agent's pointer and its caption could come back on the page while the card said Stopped; they no longer do.

## 0.30.1 — 2026-12-02

- **No second "Stopped" on the page (#98, #99).** When you stop an outside agent from the corner card, only the card says Stopped (with Resume); the agent's pointer no longer shows a Stopped caption, so nothing stale stays on the page after Resume.

## 0.30.0 — 2026-12-02

- **A corner card on the page instead of the pill (spec 045).** In a tab an agent holds, a small
  card sits at the top right of the page (bottom right if you chose that) and follows the browser's
  light or dark scheme. While the agent acts it reads "Working in this tab", with **Stop**, a
  **⋯** menu and the page-edge glow. While the session only holds the tab it shrinks to a quiet
  "Hallpass · idle" card with no Stop and no glow; pressing it opens the menu: back to the agent's
  tab, open side panel, move to the other edge and, for an outside agent, "Stop this agent". A Stop
  pressed when nothing is running now says "Nothing to stop right now" instead of doing nothing.
  A stopped outside agent still shows Stopped and Resume. Only your own press counts, as before.
  The card changes within about a second of the session's state changing, in every tab it holds.
- **The Traditional Chinese extension name is now "Hallpass"** (it was a longer descriptive name), the
  same as in English; the side panel header reads "Hallpass" too.
- **Side-panel Usher conversations are titled by the conversation.** Their session cards now show the
  conversation's title (or "Usher" while it has none) and follow title changes, never a folder name
  or id. Outside agents' cards keep their title.
- **Upgrading:** as usual, reinstall the host and reload the extension.

## 0.29.0 — 2026-12-02

- **The side panel runs Usher alone.** Claude Code and Hermes are no longer offered in the side panel
  or on the settings page, and the agent chip and menu are gone. To use Claude Code, Codex or another
  coding agent with this browser, connect it over MCP as before: the same browser tools, site rules
  and consent cards; pair it under Sites & permissions.
- **Earlier side-panel conversations with Claude Code, Hermes, Codex or DeepSeek are removed** when the
  new version first starts. Usher conversations are kept and can be continued. Hallpass's own
  downloads and settings files for Claude Code and Hermes are removed too; the agents' own sign-in,
  settings and terminal sessions are not touched.
- **First open is one card.** When Usher is not downloaded or has no model sign-in yet, one card takes
  the place of the welcome and walks you through it: download and install from the card, then sign
  in (a terminal command or an API-key environment variable), then Check again. It no longer overlaps
  the suggestions or gets cut off in a short panel (#97).
- **Upgrading:** reinstall the host and reload the extension as usual; the side panel needs a host of
  the same version.

## 0.28.7 — 2026-12-01

- **The setup card appears sooner.** When no agent is ready on first open, the side panel now
  waits only for Claude Code and Usher to answer their check, not for Hermes or an agent you
  switched off (#94).
- **While the setup card shows, the panel no longer names an agent that cannot run.** The agent
  chip and the conversation header read "Choose an agent" (the chip still opens the agent list),
  and the message box is off and reads "No agent can start yet" (#94).
- **An agent stuck on "Checking" in the settings page offers Check again** (#94).

## 0.28.6 — 2026-12-01

- **Removing old downloads is safer.** When a file in an old download is read-only, Hallpass now
  leaves a shortcut (a link) as it is instead of changing the file the shortcut points to, and a
  very old (0.15.0) download folder is removed only if no other browser with Hallpass is running
  at that moment (#96).
- **A failed or cancelled download no longer holds Hallpass up while its folder is removed.** The
  answer comes within about 2 s; a large folder goes on being removed in the background (#96).

## 0.28.5 — 2026-12-01

- **Agents no longer offered (Codex, DeepSeek) have their downloads removed.** They used to stay
  for good; now they go under the same rule as an earlier version: only when no other browser with
  Hallpass is running (#96).
- **Removal no longer slows the start.** A starting browser removes only small files; the large
  folders go one at a time in the background after Hallpass connects, without holding up a
  conversation meanwhile (#96).
- **A continued conversation shows an attached page or file as a chip,** naming the page or file,
  instead of pouring its text into your message. A page without a title is named by its address,
  with token-like parameters masked (#96).
- Earlier-version removal is complete: a pre-release download (such as an rc) goes once the final
  release of the same version is the pin, and each removal is logged (#96).

## 0.28.4 — 2026-12-01

- **An agent's earlier version is removed from your disk.** When Hallpass moves an agent's connector
  or Usher to a new version, the earlier download used to stay for good. Now it is removed when a
  browser with Hallpass starts and no other browser with Hallpass is running (another one might
  still be using it); the version in use and anything Hallpass cannot read are never removed (#96).
- The README describes Usher as a panel agent.

## 0.28.3 — 2026-11-30

- **Usher 0.3.0.** The side panel now fetches Usher 0.3.0: one bundle of about 19 MB instead of
  160 MB, with no install script. Usher now takes pictures and attached pages, so a tab you attach
  reaches it as the page itself and a picture as an image. If you downloaded Usher before, the
  settings page asks you to download it once more; the setup card's sign-in step names the new
  version.

## 0.28.2 — 2026-11-30

- **The session card shows the agent's whole name.** In English at the panel's default width,
  "Claude Code" was cut to "Claud…"; now the name stays whole and the tab count gives way first (#79).
- **A screenshot of a page that does not answer says so.** A picture that runs out of time is answered
  as the page not responding instead of as a refused capture, and a page slow to report where it is
  scrolled can no longer hold up later pictures in the same window or produce a picture of the wrong
  place. After a picture of a background tab, the window goes back to the tab you were on when the
  picture was taken, not the one it showed when the agent asked (#93).

## 0.28.1 — 2026-11-30

- No change to what Hallpass does. A test of 0.28.0 expected the wrong path separator on Linux and macOS;
  it is fixed so the release checks pass on every platform. Follow-ups from the 0.28.0 review are #91-#94.

## 0.28.0 — 2026-11-30

**Side-panel agents are now locked to the browser.** If you used Codex or DeepSeek in the side panel,
read the second item: they move to the MCP route.

- **The side panel offers only agents locked to the browser tools: Claude Code, Usher and Hermes.**
  Claude Code and Hermes are started so that the only tools they have are Hallpass's browser tools - no
  files, no shell, no web fetch or search of their own - whatever their own settings allow. Your own Claude
  Code and Hermes settings, sign-in and terminal sessions are not changed. A version Hallpass has not
  measured the lock on (Claude Code older than 2.1.330, Hermes other than the tested one) is shown as a
  version problem and not started, instead of being started unlocked. **Usher** is new: a small agent made
  for the browser, which the settings page downloads for you; it uses your own model provider key
  (`usher login <provider>` in a terminal), and Hallpass never reads or stores the key.
- **Codex and DeepSeek leave the side panel.** Hallpass cannot confirm that they stay locked to the
  browser tools there, so they are no longer offered, and their connectors are no longer shipped.
  They keep working through the MCP route: see "Other agents through the MCP route" in the README.
  Whatever they downloaded earlier stays where it is under `%LOCALAPPDATA%\hallpass\agents\`; you may
  delete those folders.
- **Old conversations stay listed, without their messages.** A conversation you had with Codex or
  DeepSeek stays in the list with its title and date. Opening it shows no messages - the agent keeps its
  own record, and Hallpass stores no message content - and explains that it cannot be continued and how
  that agent can still use this browser from a terminal. Your stored conversations load as before.
- **The first open picks an agent that can run.** On a first run the panel chooses Claude Code when it is
  installed and signed in, else Usher when it is downloaded and signed in. When neither is ready, a card
  names what each agent still needs and offers the settings page or the MCP route. While an agent's check
  is still running (Usher's can take several seconds) its card reads "Checking…" instead of a wrong answer.
- **Panel agents cannot open your files or the browser's own pages.** A side-panel agent cannot open,
  read, screenshot or act on `file://` addresses, Windows drive paths or browser-internal pages; only web
  pages (`http`, `https`) and a blank tab.
- **Attached files and tabs reach the agent as text.** Since the agents cannot read files, a text file you
  attach is put into the message itself, and so is the tab for an agent that cannot take page context -
  no file path is sent any more. A file that is not text (a zip, a picture saved as a file, a spreadsheet
  binary) or longer than 50,000 characters is refused when you send, naming the file; nothing is sent and
  your message and attachments stay. Pictures work as before.
- **One conversation mode.** The strict / the agent's own review choice is gone, and so are the
  "Allow for this conversation" and similar cards. A conversation that was started in either earlier
  mode opens in the one mode.
- **Consent comes only from Hallpass's site card.** A browser action of a panel agent follows the
  site's mode (ask, follow-a-plan, skip-checks) exactly as an outside agent's does, and never raises a
  second prompt from the agent itself.
- **Parallel calls on one tab are queued, not refused.** A call for a tab that already has a call
  running waits its turn (up to four waiting, up to a minute) instead of failing as busy.
- **Failed steps say why.** A browser step that fails in the panel names the reason in words you can
  read.
- **`tabs_create` names the tab.** Opening a tab answers with the tab's address and title, not only
  its id.
- **The extra MCP servers section is gone from the settings page.** Panel agents are no longer handed
  extra servers, so the browser-only lock holds. The list you saved is left exactly as it
  was on disk and nothing reads it.

Upgrading: as every release. No stored data is migrated. If you used Codex or DeepSeek in the panel,
add Hallpass to them as an MCP server (README, "Other agents through the MCP route").

## 0.27.1 — 2026-11-23

- **A site setting changed while a question is open now applies to that call.** When an agent runs a script
  on a page (`evaluate`) and Hallpass first asks whether diagnostics may attach, the site's setting is read
  again after you answer. Setting the site back to *Ask every time* while that question was open now makes
  the script ask too; before, that one call still ran under the earlier *Skip checks* (#87).
- **Recent activity names page scripts.** On the session card, the activity row for a page-script question
  now reads "Page scripts" instead of "Page actions", matching the "page scripts" grant line (#88).
- More tests around the page-scripts grant of 0.27.0 (#84).

## 0.27.0 — 2026-11-23

- **"This session" for page scripts on your own dev site.** On `localhost`, `127.0.0.1` or `[::1]` (any port,
  http or https), the question for running a script on the page (`evaluate`) now also offers *This session*,
  in the side panel and in the terminal. Answer it once and that agent session runs later scripts on that
  site without asking, until the session ends; the session card lists it as "page scripts". It covers
  scripts only: clicks and typing on the site still ask, another session still asks, and every other site
  still asks for every script. Look-alike hosts such as `app.localhost` or `127.0.0.1.nip.io` do not count.
- **The terminal says how to stop being asked.** When a question in the terminal has no *This session*
  choice, it now names the two places that stop the questions for that site: *Always allow on &lt;site&gt;* on
  the side panel, or *Skip checks* for the site on the settings page.

## 0.26.5 — 2026-11-22

- **One agent pointer on the page, always.** If the extension was reloaded while an agent held a tab, the
  page could fill with agent pointers - one more for every step, each keeping its caption ("Click", "Type
  text") instead of fading. The page now shows a single pointer, and when the tab leaves the session every
  pointer goes with it. Pointers already stranded on an open page go at the agent's next step there, or
  when you refresh it.

## 0.26.4 — 2026-11-21

- **The consent card names the control.** For a click, hover, `type`, `key` or `form_input` on one element,
  the card now says what kind of control it is and quotes the name the page gives it ("It would act on this
  button, which the page names: “Sign in”"). A control with no name, or one that could not be read in time,
  is said to be so instead of left blank.
- **The quoted name is what you see on the control.** A submit, button or reset `<input>` is named by the
  label it shows (an image button by its alt text), never by a hidden attribute; a slider is not called a text
  field. Quotation marks in a page's name, and marks drawn like them, are shown as `'`, so a page cannot end
  the card's quotation and make its own words read as Hallpass's.
- **Agents see sliders and date, time and colour inputs as what they are.** `read_page` reports a range input
  as `slider` and date, time, month, week, datetime-local (`datetime`) and colour inputs by their own kind
  instead of `textbox`; the interactive read still lists them. `find` knows the words for them in English and
  zh-TW ("volume slider", "音量欄位", "the date field", "生日輸入框").
- **A page cannot break `find` with an odd role.** A `role` attribute named like a built-in object property
  (`constructor`) made every `find` on that page fail; it is now an unknown role.

## 0.26.3 — 2026-11-20

- **`type` and `key` send nothing when focus cannot be checked.** When a call names a field and the check of
  where focus went cannot answer (the field's frame was removed or replaced by the focusing click, or the page
  did not reply within 2 seconds), the call now sends no key and answers the new verdict `focus-unconfirmed`.
  Before, `type` went on typing, into whatever field held focus.
- **`key` checks focus before the key, too.** As `type` already did, a `key` that names a field is refused
  with `focus-lost` before the key is sent when focus left that field after the click. The answer says the key
  was not sent.
- **`key` with no target answers `verified`.** It used to answer `focus-lost` every time.

## 0.26.2 — 2026-11-19

- **A drag inside one element is verified.** A drag between two points on the same canvas, slider track or
  map used to come back `not-moved`, since nothing on the page moves. It is now judged the way a click is,
  by whether the press landed on that element, and reports `verified` when it did.
- **Labels name their controls.** An input, checkbox or select named by a `<label for>` or a label around it
  is now called by that label's text in `read_page` and `find`, after any `aria-labelledby` or
  `aria-label`, instead of by its `name` attribute.
- **`find` knows more kinds of control.** "the remember me checkbox", "the pricing link", "dark mode toggle"
  and "the settings tab" now resolve: every role's own name counts as a word for its kind, and checkboxes,
  radio buttons, switches and links have their everyday English and Chinese words.

## 0.26.1 — 2026-11-18

- **Typing at a point inside an editor.** `type` at coordinates on the text of a rich-text editor (whose
  text sits in nested elements) used to refuse with `focus-lost` and type nothing. Focus on the editor
  around the point now counts, as does the field a `<label>` points to; when the text goes to a field other
  than the one named, the answer says which. A click that moves focus to an unrelated field is still
  refused before any key is sent.
- **Dragging within one element.** A drag between two points on the same canvas, slider track or map used
  to be refused as `same-endpoints`. It is now refused only when the two points are the same.
- **Text inside a link counts as the link.** A press on the text inside a link that does nothing yet now
  gets the same "a link was pressed" hint as a press on the link itself.

## 0.26.0 — 2026-11-18

- **Clicks on menu items go through.** On sites that build their menus from their own elements (GitHub's
  token form, its branch picker and the like), a click at an item's coordinates, or on the ref `find`
  returned for it, used to answer `target-not-located`. Hallpass now locates any element an earlier read
  or click named, whatever its tag, so those clicks land and are confirmed.
- **A click by coordinates lands at those coordinates.** It used to go to the centre of the element found
  there, which on a large element could press another control sitting at its centre, and the page could
  scroll first. Now the press lands at the point the agent named and the page does not scroll. The site
  and frame under that point still decide what needs your permission. A click on a ref is unchanged.
- **Menus, options and tabs read by name.** `read_page` and `find` now list the items a page builds with
  ARIA roles (menu items, options, tabs, radio buttons, combo boxes, sliders, tree items and the like) with
  their role and their visible text as their name, and `filter: "interactive"` keeps menu items and tree
  items.

## 0.25.1 — 2026-11-17

- **Up-to-date screenshots (#78).** The side-panel and settings screenshots in the README's media now
  show the current panel: the warm palette and the new session cards, in English and Traditional
  Chinese, light and dark. The test run that takes them reaches its second language again. Nothing in
  the extension or the helper changed.

## 0.25.0 — 2026-11-17

- **A warmer, calmer panel.** The side panel and the settings page move from cool grey to a warm
  paper ground in light mode and a warm charcoal ground in dark mode. Buttons, the selected tab and the
  focus ring keep the same indigo, every text stays at the same contrast or better, and session
  colours still match Chrome's tab groups. Only colours changed: layout, wording and behaviour are as
  before.

## 0.24.0 — 2026-11-17

- **Session cards that read at a glance.** The side panel's Sessions tab now puts the sessions that
  need you on top, open, and folds idle ones into an "Idle" list underneath; you can open or fold any
  card yourself. Each card's header shows the state in words and one main button for what to do next:
  Answer (brings the question's card into view), Resume (a session you stopped from the page) or
  Interrupt. Inside, "Sites and permissions" lists each site once with its marks (tab here, in the
  site plan), its permissions and where you gave them, and a manage button per site; "Recent activity"
  shows the newest three entries, merges a Stop followed by its Resume, and expands to all of them.
  Take back tabs and End session sit at the bottom of the card. The look is quieter: thin lines
  instead of nested boxes, and colour only where it means something. Only the panel changed: agents,
  tools and permissions behave exactly as before.

## 0.23.0 — 2026-11-16

- **Stop an agent from the page (#64).** The pill on a tab an agent is working in now has a Stop
  button. For an agent connected from outside (Claude Code, Codex and the like), Stop ends the calls it
  has in flight and holds the session: every further call is refused with the new reason `owner-held`
  and nothing is done, until you press Resume on the pill or on the session's card in the side panel.
  The hold has no timeout and survives a restart of the extension's background worker. For a side-panel
  conversation, Stop ends the turn, as the conversation's own Stop does. Only a real press counts; the
  page cannot press it for you.
- **Move the pill, and it steps out of the agent's way (#65).** "Move to bottom" / "Move to top" puts
  the pill at the top right or bottom right of the page, and the choice is kept for the whole browser:
  every tab and site, across restarts. When the agent's pointer, its click point or the element it aims
  at is under the pill, the pill moves to the other edge for that moment and comes back afterwards.
  A new "Open side panel" button on the pill opens Hallpass's side panel in that window; if Chrome does
  not open it, the pill says to use the toolbar icon or Alt+A.
- **A drag between two sites names both (#51).** A drag that starts in one site's frame and ends in
  another site's frame used to raise a card saying the frame's site could not be established. The card
  now names both sites. It still offers only Allow once.
- **The debugger is let go after a worker restart (#60).** The debugger attachment Hallpass keeps for
  20 s after an action is now also released when Chrome restarted the extension's background worker in
  the meantime. Two overlapping allow-once diagnostics calls on one tab no longer cut each other off,
  and `tabs_close` hears the page's "Leave site?" prompt again after that idle release. As with
  `navigate`, Chrome's "being debugged" bar can show briefly while a tab is closed.
- **A bounded viewport read (#76).** The page-size read Hallpass makes before deciding about a screen
  point now has a time bound; a page that does not answer is decided as before instead of holding the
  call. Dependency patch and minor updates.
- Agents see one change: the new stop reason `owner-held`. Host and extension upgrade together:
  reinstall the host and reload the extension.

## 0.22.5 — 2026-11-15

- **A frame two levels deep is decided by its own site (#75).** For a frame inside an embedded frame,
  where each level is another site in its own process, an action by point used to be asked about as
  an unknown site, and an action by ref allowed on the card then failed with `target-not-located`.
  Hallpass now reaches that frame directly: the card names its site, Allow once performs the action,
  and Allow always remembers that frame's site. Nothing that used to ask now runs without asking.
- **A click in a nested frame never lands on a sibling frame (#54).** To place a click inside a frame
  from another origin, Hallpass matches the page's frames with the browser's own frame list. That match
  used the order of the frames alone, so when the two lists differed (a frame inside a shadow root, a
  frame missing from one list), the click could land in the frame next to the target. Frames are now
  matched only when both lists agree; otherwise the click answers that the target was not located,
  instead of clicking somewhere else. Consent is not affected.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.22.4 — 2026-11-15

- **No card for a point that cannot be reached (#55).** When an element tool aims at a screen point
  outside the page's viewport (a `click`, `type` or `key` target point, either end of a `drag`), or
  `upload_image` drops at such a point, Hallpass used to ask the owner about it first and only then
  find that nothing was there. It now refuses the point before asking, with the same answer the agent
  got before (`no-match`, or `point-outside-viewport (...)` for a drop). Points inside the viewport are
  asked about exactly as before.
- **Typing into a frame Hallpass cannot follow always asks (#52).** Keys sent without a target go to
  the frame that holds focus, and that frame's site decides whether to ask. When focus is inside a
  `<fencedframe>`, or the browser cannot open closed shadow roots for the read, the site is now treated
  as unknown, so the owner is always asked, instead of possibly being decided by the page's own site.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.22.3 — 2026-11-15

- **Actions wait for a stuck frame once, not once per lookup (#70).** On a page holding a frame
  that never answers (for example an `<iframe loading="lazy">` far below the fold), one click or
  key looked up the page's frames several times and waited up to 2 s on each lookup. A tool call
  now waits for such a frame at most once; the lookups after it in the same call use that answer.
  The frame is still treated as one whose site is not known, so the action is still asked about as
  before.
- **The frame consent card names the site it asks about (#51).** For an action inside an embedded
  frame from another known site, the card's first line now names the frame's site, the line below
  says which page holds the frame, and the remember button reads "Always allow on <frame site>"
  instead of "Always allow on this site". Cards for actions outside frames are unchanged.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.22.2 — 2026-11-15

- **Reads are fast on pages with a frame that has not loaded (#71).** On a page holding an
  `<iframe loading="lazy">` below the fold, `get_page_text`, `read_page` and `find` waited 2 s
  for that frame before answering. They now answer at once (measured: well under a second). A frame
  that has not loaded its page yet is listed as not readable and the read says `truncated: true`;
  once the frame has loaded (for example after scrolling to it), its content is read as usual.
  Actions that decide which site a frame belongs to still wait for the frame, as before.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.22.1 — 2026-11-14

- **Fix: the right site decides a click on a scrolled page (#67).** Before an action at a screen
  point (`computer` clicks, a ref's point, an `upload_image` drop), Hallpass looks up which frame is
  under the point so that frame's own site decides whether to ask. Since 0.20.0 that lookup ignored
  how far the page was scrolled. On a scrolled page it could find nothing and ask with a frame card
  where none was needed (in #67 the card went unanswered and the call looked hung), or look at the
  spot one scroll distance higher. In the second case, a click over another site's frame could be
  decided by the page's own site mode instead of the frame's. The lookup now accounts for the scroll
  of the page and of each frame it passes through, and when the scroll cannot be read it asks.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.22.0 — 2026-11-14

- **The page pointer says what the agent is doing.** A short caption next to the agent's pointer
  names the current step (click, type, scroll, key, read the page, find "…", open a site, wait…) in
  your language (English or Traditional Chinese). It stays inside the window, flipping to the other
  side near an edge, and fades shortly after the step unless the pointer is resting.
- **A rest spot for steps that do not point.** Navigating, opening tabs, filling a form by value or
  uploading moves the pointer to the bottom-left corner with its caption; reading tools change the
  caption without moving the pointer.
- **Clearer motion.** The pointer's travel time grows with distance on a slightly curved path, a
  short ring shows where a press lands after the pointer arrives, and reduced-motion settings make
  it jump.
- **Not part of the page.** The caption is not found by the page's own search or by `get_page_text`,
  `read_page` and `find`, and the pointer, caption, status label and page-edge glow are hidden from the agent's
  screenshots.
- **Fix: reads no longer hang on pages with a lazy frame.** On a page holding an
  `<iframe loading="lazy">` that has not loaded yet (for example a comments frame at the bottom of a
  blog post), `get_page_text`, `find` and `read_page` waited 30 s and then timed out. They now answer
  within about 2 s with the page's own content. Actions that look up the frame under the pointer on
  such a page are bounded the same way and ask when the frame's site cannot be told.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.21.0 — 2026-11-10

- **Questions also come to the agent's own client.** A consent question is also asked in the coding
  agent's client (for example Claude Code's terminal) when the client supports MCP form questions:
  page actions, dialogs, leaving a page with unsaved work, diagnostics, a move to a site you have not
  decided about, and a site plan. The client offers only short-lived answers (once, this session,
  deny); "always" and the plan and upload-folder cards stay in Chrome. The first answer counts, and
  the card in Chrome is withdrawn. The toolbar mark shows whenever a question is waiting.
- **Every question gets its full 120 s** from when it is shown, not from when the call started (#61).
- **Diagnostics ask instead of refusing.** `read_console`, `read_network` and `evaluate` on a site
  without the diagnostics grant now ask; the card can also grant it for the site.
- **Revoking a site takes back session allowances** (#58): every live session loses its page-action
  and diagnostics allowances on that site, its site-plan entry and its allowed moves into it, so the
  next action there asks again.
- **The activity list names each answer** (#59): site, the answer, and where it was given
  (terminal or Chrome).
- **Screenshots of covered or minimized windows** are taken without bringing the window forward. The
  debugger detaches after 20 s idle unless a recording, an emulated viewport, a diagnostics grant or an
  open page dialog needs it, and a screenshot that times out no longer keeps it attached.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.20.1 — 2026-11-08

- **Dependencies.** Patch and minor updates: `@modelcontextprotocol/sdk` 1.32.2, koffi 3.3.6 (its
  Windows binary re-checked against the registry before the release zip pins it), hono 4.13.13,
  React 19.3.1, vite 8.3.5, vitest 5.1.0, axe-core 4.14.0, Testing Library patches, and fast-uri
  3.1.9 for the side-panel Claude Code agent. Major updates (TypeScript 7, jsdom 30, the agent
  protocol SDK 2.x and others) are not in this release.
- **Maintainers.** A host test that depended on timing failed on fast Linux machines; it now checks
  each write's temporary file directly.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.20.0 — 2026-11-07

- **Embedded frames are asked about by their own site** (#35). An action inside a frame from another
  site, such as a payment or sign-in form embedded in a shop page, is decided by that frame's site,
  not by the page around it. A site's mode set to skip checks no longer covers another site's frame
  inside it. The card says the action is inside an embedded frame from the frame's site on the page's
  site; Allow always stores the frame's site. A frame whose site cannot be established (a sandboxed
  frame, for example) always asks and offers Allow once and Refuse only. This covers clicks, hovers,
  drags, typing, keys, coordinate actions (the frame under the point decides), typing and keys with no
  target (the frame holding focus decides), batches and uploads.
- If the frame changes site between your answer and the action, nothing is done and the agent is told
  the frame moved. A plan you approved covers only its own site; a step in another site's frame asks.
  `read_page` and `find` mark each frame and reference with its site. A frame's site is taken from the
  browser, never from what the frame says about itself. Pages without frames from other sites behave
  as before.
- The third-party notices now carry koffi's licence text for its Windows binary, and the file comes
  out the same on Windows, Linux and macOS (the 0.19.0 check of it failed on Linux and macOS).
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.19.0 — 2026-11-07

- **Agent questions as cards** (#17). When a side-panel Claude Code or Codex asks you something with
  choices or fields, the question is a card above the box: Send your answer, Skip it, or Stop the
  turn. Nothing is answered unless you press Send. Claude Code's own question tool, off in the side
  panel until now, works again. Codex is no longer told you gave no answer to a question you never saw.
  The card names the agent and, when the question belongs to a tool call, that call. A secret field
  hides what you type and is never shown again. Hallpass shows form questions only, never links.
  Hermes and DeepSeek are unchanged. Checked with real Claude Code and Hermes sessions; the Codex
  steps are covered by tests but not yet by a real Codex run.
- **Downloads** (#36). An agent is told the saved file's name, not a path on your disk. A download
  belongs to the session acting on the site it came from; a file a page builds itself (a `data:` or
  `blob:` link with no site) belongs to the session whose page action is running.
- **Page text** (#37). `get_page_text` leaves out text you cannot see on the page.
- **Safer sessions and consent**. A stated plan admits only the session that stated it. A session id
  belongs to one agent: a second agent greeting with it is refused while the first is ending, and an
  answer never follows the id to another connection. Pairing shows one card at a time. `evaluate`
  re-checks the tab's site right before it runs. An upload-folder revoke survives a worker restart,
  and an allowed upload file is read through the handle that was checked.
- **Side panel**. Text written by a page or an agent is shown without formatting or control
  characters. The broker redacts header values, passwords in URLs and AWS key ids from what it shows
  and logs, starts Windows system programs by their full path, and a timed-out command answers even
  when a grandchild keeps its output open. The host's data folder and files are readable by you only.
- **Release zip** (#38). Built by a tag-triggered workflow, with a `.sha256` file beside it and build
  provenance (`gh attestation verify`). The zip lists every shipped package with its licence. zod 4.6.7.
- **Linux and macOS** (#29). Running the tests no longer leaves files named `\tmp\hallpass-…` in the
  checkout: the host builds its data-folder paths in the host's own form.
- **Maintainers** (#28). The contract check for private citations finds its candidates with one
  `git grep`, instead of reading every tracked file (17–27 s on a slow Windows machine).
  `HALLPASS_TEST_TIME_SCALE` stretches test timeouts on slow or busy machines, and the jsdom tests
  load jsdom once per worker (#22).
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.18.2 — 2026-11-02

- **Maintainers**: `publish:snapshot` sets file modes through the index only, so a CRLF file stays LF in the public tree on Linux and macOS too (0.18.1 could re-read it from disk there). Contract tests for file modes and `uninstall.sh --purge` now pass on Linux and macOS. No behaviour change for users.

## 0.18.1 — 2026-11-01

- **Linux and macOS from a clone**: `install.sh` and `uninstall.sh` are executable in the public repository again (the 0.18.0 snapshot dropped the bit; the zip was not affected, since it runs them with `sh`).
- **Tests and CI**: test-only fixes for the first Windows/Linux/macOS CI run - file locking on Windows, case-insensitive volumes on macOS and a timing margin on slow machines. No behaviour change.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.18.0 — 2026-11-01

- **Linux and macOS** (#1). `install.sh` / `uninstall.sh` install the host for this user (no sudo) into
  `~/.local/share/hallpass` or `~/Library/Application Support/hallpass`, with a host manifest in each
  installed browser's native-messaging folder (Chrome, Chromium, Edge, Brave). Your coding agents use the
  browser through Hallpass as on Windows; side-panel conversations are Windows-only for now, and the side
  panel and settings page say so. Linux verified with Chromium; macOS not yet verified on a Mac. CI now
  runs on Windows, Linux and macOS.

- **A skill for your coding agents** (#16). The settings page's Agents section can install a short guide
  into Claude Code's skills folder and the shared agents' skills folder in your profile. It tells an outside
  agent how the browser tools fit together, that pairing and consent cards wait for you, and that a
  declined or unanswered card is your answer, not something to retry. Installed only on your click, never
  into a project; shown as up to date, update available or changed by you; a copy you changed is replaced
  only after you confirm. The uninstall removes it unless you changed it. The text is also in the
  repository at `skills/hallpass/SKILL.md`.
- **Extra MCP servers for side-panel conversations** (#21). The settings page's Browser tools section has a
  list of servers to hand side-panel conversations besides the browser tools: a command, its arguments, the
  names of the variables it needs, and which of Claude Code, Codex and Hermes get it. The agents' own
  settings are not changed, so terminal use is unaffected. **Check** starts a server once and lists its
  tools. Values are read from your environment and never stored, shown or logged. DeepSeek takes no MCP
  servers.
- **Busy machine** (#25). A program's `--version` that missed the 5 s check is asked again for up to 30 s
  (was 15 s); if that times out too, its card says the computer may be busy and to press Check again.
- **Model changes** (#23, #24). An agent that switched and then exited no longer shows the switch after its
  exit notice; a late answer to a timed-out change no longer undoes an effort you changed meanwhile.
- **Maintainers**: `npm run publish:snapshot -- <public checkout>` makes the public release commit and tag.
- Host and extension upgrade together: reinstall the host and reload the extension.

## 0.17.0 — 2026-10-26

**Pick the model and reasoning effort for a side-panel conversation.**

- **Model chip.** The composer has a model chip after the mode chip. Its popup lists the models the agent
  offers (its default first) and, where the agent has them, the reasoning-effort levels. Works for Claude
  Code, Codex, Hermes and DeepSeek, with whatever each agent reports; an agent that reports no models shows
  no chip.
- **Before and during a conversation.** Pick before the first message, or between turns; a change adds one
  line to the conversation. While the agent answers or a card waits, the chip says when it can change.
- **Remembered.** Hallpass remembers each agent's list and your last choice in its own data folder and
  applies the choice when a conversation starts or continues. It never writes an agent's own settings.
- **Honest fallbacks.** If an agent refuses a change, the conversation keeps its model and shows what the
  agent said; if a remembered model is no longer offered, the agent's default is used and the panel says so.
  An agent that does not answer a change within 30 s is treated as refusing it, so the conversation never
  waits longer than that.
- **Settings page.** DeepSeek's card shows its download size; the download row shows the time left; clearer
  toast close button, "Not known yet" for unknown input types, visible Theme and Language labels, and zh-TW
  wording.
- Host and extension must both be 0.17.0: reinstall the host and reload the extension.

## 0.16.1 — 2026-10-26

**Clearer answers when an agent is slow or out of quota.**

- **Slow `--version`.** An agent found on the machine whose `--version` does not answer within the
  check's time (Hermes can take several seconds) is now described as such on its card, not as
  "did not report a version number". Hallpass asks it once more in the background, and the card turns
  Ready when it answers.
- **The agent's own words on failure.** When an agent's turn or the settings page's Test fails, the
  side panel and the card show what the agent said (for example Codex's usage-limit message and when it
  lifts) instead of a bare "Internal error".
- **Stopping a background check** now also ends its Windows environment query at once.

## 0.16.0 — 2026-10-25

**A settings page for agents, sites and the connection; the side panel keeps to what is happening now.**

- **Settings page.** A full tab (side panel menu, or the extension's Options) with four sections: Agents,
  Sites & permissions, Browser tools, and Connection & diagnostics. It works without network, in English
  and zh-TW, light or dark, and down to a 375 px wide window.
- **Agents at a glance.** Each agent is a card with one of five states (ready, ready with warnings, needs a
  download, downloading, not installed), its version, prerequisites, model server and browser tools, all
  from local checks. The navigation says how many are ready.
- **Prepare an agent from its card.** Hallpass's helper downloads run there with progress and Cancel, and
  keep going when the page is closed; Hermes shows its setup steps and Check again.
- **Test an agent.** One short model call that says whether the agent starts, answers and gets the browser
  tools, in the owner's words, with the last result kept.
- **Choose the panel's agents.** An Enabled switch per agent and Make default decide what the side panel's
  picker offers, per browser.
- **Sites & permissions moved here.** Paired outside agents, each site's mode, the diagnostics grant, who
  made the last change, Revoke with Undo, and the upload folders. A session card links straight to its site.
- **Connection & diagnostics.** Whether the helper is connected, the versions, this browser's name with
  Rename, and each agent's last lines of output on request, with secrets removed.
- **The side panel has two tabs, Conversation and Sessions.** Sessions shows the connection and the live
  sessions; standing permissions are managed on the settings page.
- No API key is asked for, shown or stored; key variables are named only.

## 0.15.2 — 2026-10-24

**Fixes from the first real Hermes trial: saved logins really off, clear waiting feedback, and the tab for every agent.**

- **Hermes never gets the saved-logins tool.** 0.15.0 and 0.15.1 switched it off under a name Hermes does
  not use, so the tool was still in Hermes' look-up catalog. It is now off in both modes; Hermes' own
  browser tools go with it (Hallpass's browser tools are the ones it uses).
- **The panel says what it is waiting for.** While an agent starts: "Starting <agent>… (the first start can
  take 30–60 s)". While a message waits for the model: the seconds waited, and after 30 s a hint to check
  that the model server is reachable (network or VPN). Before, the panel could show nothing for minutes.
- **Missing browser tools are explained.** When Hermes runs without its optional MCP component, or with
  DeepSeek (which has no MCP support), the panel says the agent cannot use the browser and what to do:
  install Hermes' MCP component, or attach a screenshot or the tab.
- **"Attach this tab" works with Hermes and DeepSeek.** For an agent that does not take page context, the
  tab's title and text are saved as a `.txt` file in the conversation folder and named by path.
- **A key the browser cannot see is explained.** When an agent fails to start and the key variable its own
  settings name is set for your user but missing from what Chrome passed on (Chrome was started before you
  set it), the panel says to quit Chrome completely, including background mode, and reopen it. Hallpass
  checks the name only, never the value.
- **The agent's own output on request.** Conversation details can show the agent's last lines of output,
  with environment values removed; kept in memory only and dropped with the conversation.
- **Agent installs are sturdier**: an interrupted install by a process that has since ended is picked up
  again, and a file held by another program is no longer taken for a damaged install.
## 0.15.1 — 2026-10-23

**DeepSeek's first download is several times faster, and dependency security fixes.**

- **Faster first install.** An agent Hallpass downloads (DeepSeek, and the Claude and Codex adapters) is
  now used where it was downloaded instead of being moved into place afterwards. On a machine with a
  real-time file scanner, that move alone took about 41 minutes for DeepSeek; the first DeepSeek
  download now took 5.5 minutes there. Installs made by earlier versions keep working without a new
  download.
- **Dependency updates** for reported vulnerabilities: the MCP SDK 1.32.0 (with hono 4.13.11 and
  ip-address 10.7.4), and the build tools vite 8.2.4 and vitest 5.0.3. DeepSeek's own pinned packages
  are unchanged until its next release.
- **DeepSeek's mode stays fixed** even if a mode change arrives while its first start is still running;
  choosing the same mode during the start is now accepted.

## 0.15.0 — 2026-10-23

**Attachments in the composer, and two more side-panel agents: Hermes and DeepSeek.**

- **Attach things to a message.** A "+" button in the composer adds images (picked, pasted or dropped;
  large ones are scaled down), other files (copied into the conversation folder and named to the agent;
  up to 25 MB), a screenshot of the tab you are looking at, or the current tab as text (a PDF tab is
  saved as a file). Entries an agent cannot accept are disabled with the reason. Attachments show as
  chips above the text and stay with their conversation.
- **Hermes Agent** (tested 0.22.2) joins Claude and Codex. Hallpass does not install it: it finds the
  Hermes you set up and shows how to install the tested version otherwise. Ask first makes Hermes ask
  before every edit and gives it no command tool; Agent review restarts Hermes in place and keeps the
  conversation. Running commands needs Git for Windows.
- **DeepSeek Harness** (the official `@deepseek-ai/dsh`, pre-release 0.2.1-rc.2) joins too. Hallpass
  downloads it on first use, which can take about 30 minutes; the panel says so and offers Cancel.
  Ask first is read-only, Agent review is workspace-write, and full access is never used. Usage
  reporting is switched off. Its mode is fixed once a conversation has started (start a new one to
  change it). Opening an old DeepSeek conversation says its earlier messages cannot be shown. A card for
  an action DeepSeek did not describe offers only Reject.
- **Keys stay with the agents.** Hallpass never asks for, reads or stores a model key; Hermes and
  DeepSeek use their own settings, and the panel says where to set one when it is missing.
- **A new conversation always starts on Ask first**, unless you pick another mode for it before the
  first message.
- Known limitations: DeepSeek Harness is a pre-release; a resumed Hermes conversation may still believe
  its earlier tool limits after you change mode.

## 0.14.0 — 2026-10-21

**A redesigned conversation in the side panel.**

- **Composer first.** The message box sits at the bottom in every state, with the agent, folder and
  mode as chips inside it and Send/Stop beside them; their menus open upwards. The header is a
  compact row with the conversation list and a new-conversation button. A new look (palette A),
  light and dark.
- **Easier to follow.** Your messages are bubbles on the right, the agent's replies run on the page,
  steps fold into one "N steps" line (a failed step stands out), an answered permission card stays as
  one line saying how you answered, and a "Jump to latest" button appears when you scroll up.
- **A conversation chosen from the list opens at once**, showing that it is starting and then its
  history, or its own "cannot be continued" page; an unsent draft stays with its conversation.
- **Messages in your language.** Refusals and notices from the helper are shown in the panel's
  language; what the agent itself writes is shown as written.
- **Connections & sites, tidied.** Section headings, one row per site with its mode as a chip, a
  "⋯" menu per row, upload folders shown by name over their path, sites without `https://`, and a
  clear page with a fix when the helper cannot be reached.

## 0.13.1 — 2026-10-20

**Side-panel agent stability.**

- **Closing the browser ends panel agents at once.** The broker now watches the browser's own
  process: when the browser is gone, every panel agent ends straight away (it took about 16 s in
  0.13.0). When only the host connection was recycled, the broker waits up to 35 s for the browser to
  reconnect instead of 15 s.
- **First use goes straight to the conversation.** After the one-time connector download the
  conversation you asked for starts, in the folder you chose, instead of returning to the agent list.
- **No stale "In use in another browser" label** right after an extension reload.
- **One folder, one row.** A project folder added with or without a trailing `\` is the same folder;
  existing duplicates merge.
- **Hardening.** Withdrawing the side-panel consent leaves no moment in which a browser connection is
  still handed to a starting agent, a connection the withdrawal revoked is not accepted again when
  the broker reconnects, and the broker's record file is created exclusively.

## 0.13.0 — 2026-10-20

**Talk to your own Claude Code or Codex in the side panel.**

- **A Conversation tab.** The side panel has two tabs: *Conversation* and *Connections & sites*
  (everything that was there before). A consent card from an external agent stays above both. The
  conversation drives the Claude Code or Codex you already installed and signed in to, through a
  small pinned connector downloaded once with your consent (`npm ci` against a lockfile in the
  package, hashes checked, no install scripts). See "Talk to your agent in the side panel" in the
  README.
- **Strict by default.** Every conversation starts in the agent's asking mode, file edits and
  changing commands raise *Allow once / Reject / Allow for this conversation*, and one conversation
  can switch to the agent's own automatic review. A mode that approves everything is never offered.
  Codex's strict turns run read-only, so it asks before changing files in its own folder too.
  Every action the agent reports is listed.
- **Browser access under the same rules.** After a one-time consent, the panel's agent uses this
  browser with the same site modes and consent cards as an external agent; the site list says which
  surface last changed a site. Withdrawing the consent cuts every running panel agent off at once.
- **History without content.** Hallpass keeps only an index of recent conversations (title, agent,
  folder, mode, last used; the newest 50 within 30 days) and replays a conversation from the
  agent's own store. Each conversation has one folder: its own scratch folder or a project folder you
  add.
- **Lifetime.** A broker started by the host owns the agents: closing the panel keeps them running,
  closing the browser ends them all (Windows job object, no orphans), an idle agent stops after 10
  minutes and comes back on the next message, at most three run at once.
- **Upgrading.** Reinstall the host as usual. The package gains `host\broker.js`, a minimal `koffi`
  and `host\agents\`; `uninstall.ps1` removes the conversation files and keeps `scratch\`. The 37
  browser tools are unchanged.

## 0.12.5 — 2026-10-18

**A page too busy to answer is reported as such, and `viewport` reset states its size on one basis.**

- **A busy page before the first action answers `page-not-responding` with the retry-safe hint.**
  When reaching the page itself (checking or injecting the in-page runtime) runs out of time
  before any input was sent, the agent is told `page-not-responding` and that it may retry,
  instead of failing with `content.probe` / `content.injection` or being told the input may
  have taken effect. A timeout after an input went out still says it may have taken effect.
- **An action that arrives after its own cancel answers `cancelled`** instead of a stale-page
  refusal; any other late request still gets the stale refusal.
- **`viewport` reset reports the tab's size in page pixels, the same basis as the screenshot**,
  whether or not the page had been measured (a measured page used to come back one scrollbar
  narrower), and no longer measures the page for it.

## 0.12.4 — 2026-10-18

**An effect the agent was told did not happen stays not done, and points stay right on a zoomed,
emulated page.**

- **A late in-page effect no longer lands after the answer.** When `scroll`, `form_input` or
  another in-page effect runs out of its call's time and the agent is told `page-not-responding`,
  the worker stops the rest of that call, and a page that only receives the request after that
  moment refuses it before changing anything. An action the page had already started cannot be
  stopped; the hint still says it may have taken effect.
- **One slow in-page round trip answers `page-not-responding`.** A single request the page did not
  answer within 10 s used to fail the call with `content.execution`; it now gives the same answer
  and hint as the call's overall time limit.
- **Points on a zoomed page under `viewport`.** While a `viewport` size is set, a page zoomed in or
  out lays out at the set size divided by the zoom (500 px wide at 125 % is 400 page pixels). The
  page size and the point conversion now follow that, the screenshot still shows the whole page,
  including when it is scrolled, and a zoom change while a size is set is caught by the
  `viewport-changed` refusal.
- **A zoom level that cannot be read is not taken as 100 %.** The screenshot then reports no page
  size and leaves points unconverted instead of converting them through a wrong size; a tab with a
  `viewport` size set refuses the screenshot instead.
- **`viewport` reset reports the page size on the same basis as the screenshot** on a zoomed page
  (it reported the unzoomed size).

## 0.12.3 — 2026-10-18

**Smaller screenshots, and a point is never read off a picture of another page width.**

- **Whole-viewport screenshots are JPEG.** `screenshot` without a `region` and `computer`'s
  `screenshot` now return `image/jpeg` at quality 0.75, the same pixel size as 0.12.2. A picture
  still over the answer's size limit is re-encoded at 0.05 lower quality, down to 0.10, before it is
  refused; `computer`'s screenshot now refuses an oversized picture with the same `retry with
  scale ≤ …` hint as `screenshot` instead of failing the call. Region screenshots stay PNG at the
  display's own density.
- **`upload_image` names a picture after its type.** Without a `filename`, a whole-viewport
  screenshot is uploaded as `screenshot.jpg` and a region as `screenshot.png`; a given name is kept.
- **A point after the page changed width is refused.** When the tab's page is no longer as wide as
  it was in the last whole-viewport screenshot (the window was resized or snapped, or the page was
  zoomed), a point action — `computer`, the point form of the pointer tools, `drag`, `scroll`,
  `upload_image`'s drop point, a screenshot `region` — is refused with `viewport-changed` before
  anything happens, and the agent is told to take a new screenshot. A change in height only (an
  info bar appearing) is not refused.
- **Page zoom is part of the page size.** The page size a screenshot reports, and points are
  converted through, now accounts for the tab's zoom level; on a zoomed page 0.12.2 converted
  points through the unzoomed size.
- The GIF recorder's fallback frames are unchanged (lossless, encoded by the recorder).

## 0.12.2 — 2026-10-17

**A point read off a screenshot is where the click lands.**

- **Screenshots and points share one pixel space.** A whole-viewport screenshot used to come back
  at the display's own density (1 484 pixels wide for a 1 187-pixel page on a 125 % display), while
  a point the agent acted at was taken as page (CSS) pixels — so a click aimed off the picture
  landed off-target, often on a neighbouring element or outside the page. A whole-viewport
  screenshot now comes back at page size, fitted to at most 1 568 pixels on its long edge and
  about 1.15 megapixels, and every point the agent gives afterwards (`computer`, the point form of
  `click` and the other pointer tools, `drag`, `scroll`, `upload_image`'s drop point, and a
  screenshot's `region`) is read in that picture's pixels and converted to the page's.
- **Until the first screenshot, points are page pixels as before.** Resizing the window or setting
  or resetting a `viewport` drops the conversion until the next whole-viewport screenshot.
- **Region screenshots keep their full detail.** A `region` is still cropped at the display's own
  density.

## 0.12.1 — 2026-10-12

**Keys and in-page actions follow the same rules as presses.**

- **Keys typed into whatever has focus check the site too.** `type` and `key` without a target, and
  `computer` key or type actions without a point, now check the tab's site right before the first
  key, as a click already does. If the tab has moved to another site, or has begun loading one, no
  key is sent and the agent is told so.
- **In-page scrolls and form fills answer within the call's time.** A `scroll` or `form_input` on a
  page that keeps stalling now answers `page-not-responding` within the call's 25 s budget, instead
  of running past the host's wait and coming back with no answer.
- **The page-not-responding hint no longer names a fixed wait.** It says the page did not answer the
  input in time, which is true whichever limit ended the wait.

## 0.12.0 — 2026-10-11

**The site is checked again right before a press or a screenshot.**

- **Checked again after the cursor arrives.** A click, hover, scroll or drag checks the tab's site once
  more after the cursor has glided into place and before the button goes down; a screenshot checks it
  right before the capture. If the tab has moved to another site, or has begun loading one, nothing
  is sent or captured and the agent is told so; the next call on that tab asks you if that site needs
  your decision.
- **A tab you drag out of the agent's group is yours again.** The session stops holding it at once,
  and `tabs_context` / `tabs_close` tell the agent which tabs were taken back or whose group is gone,
  and that closing the group closed nothing outside it.
- **One time budget per call.** A click or key press whose page keeps stalling now answers
  `page-not-responding` within 25 s, instead of running past the host's wait and coming back with no
  answer. Each `browser_batch` step has its own budget.
- **Smaller fixes.** A screenshot of a background tab waits for one paint, so it no longer shows a
  stale frame; a pairing card the host withdraws leaves at once even when browser storage is slow;
  an input that works as a combobox now matches a description such as "search box"; the hint on
  `tabs_context` reaches the agent.

## 0.11.2 — 2026-10-05

**Small fixes.**

- **Choosing a browser behind a closed side panel says so.** While `request_browser_choice` waits and a
  browser's side panel is closed, the agent's progress text now tells you to open the panel in the
  browser you want and confirm there, and an unanswered request ends with the same sentence. It no
  longer borrows the consent-card sentence, which named Chrome.
- **`uninstall.ps1` restores every browser.** When it puts a backed-up host back, it now re-registers
  it for Edge and Brave too, not only Chrome and Chromium.

## 0.11.1 — 2026-10-04

**Reliability fixes.**

- **The host starts even when the browser cannot find `node`.** A browser started from a shell can hand
  the host an environment whose `PATH` does not reach Node.js; the host then exited at once and the
  side panel only said no agent was connected. The host launcher now runs the Node.js that installed it,
  by its full path, and falls back to `node` from `PATH` only when that file is gone. The host therefore
  keeps using the Node.js it was installed with until you reinstall it.
- **Microsoft Edge: `navigate` right after `tabs_create` no longer times out.** The new tab had not yet
  begun loading its own page, and Edge dropped the second navigation; `navigate` now waits for a new
  tab's first page (at most five seconds, inside the usual bound). A tab closed during that wait is
  reported as gone.
- **The pairing card leaves when the request is withdrawn**, even if the browser's extension storage
  is slow to answer.

Upgrading: reinstall the host (this is what writes the new launcher) and reload the extension.

## 0.11.0 — 2026-10-03

**Several browsers at once; you choose which one an agent uses.** Every browser (or profile) running
Hallpass is now served at the same time — no browser waits for another to close. With one browser
running nothing changes. With several, an agent's first browser tool is refused until you say which
one: three new tools (37 now) let it list the browsers (`list_browsers`), select the one you named
(`select_browser`), or ask you to pick it in the browser itself (`request_browser_choice`: every side
panel shows *"Use this browser for …?"*, and the one you confirm in is used; no answer in two minutes
ends the request). Hallpass never picks for you. The choice is remembered for the agent and used
whenever that browser is running; if it is closed, the agent is told and asks again — nothing moves to
another browser on its own. Each browser keeps its own consent: the agent pairs, and every site asks,
separately in each browser, and an approval in one never allows anything in another. The side panel
shows this browser's name — rename it there — and how many other browsers are connected.

Upgrading: reinstall the host and reload the extension in **every** browser. A browser whose extension
has not been reloaded yet is listed with a generic name ("Browser") and cannot show the in-browser
choice; a browser still talking to the host it started before the upgrade is listed as "Browser
(older Hallpass)" until it restarts. Both keep working, one browser each. The "another browser is
serving your agents" page of 0.10.0 is gone with this change.

**Also**: a click or drag on a spot nothing can be found at now tells the agent to take a screenshot
or use a reference instead of guessing coordinates; site plans unticked on a card survive another
question taking its place; internationalised site names show in your script with the plain-ASCII name
beside them; the session card only shows a site plan to the agent it was approved for.

## 0.10.0 — 2026-10-02

**An agent can ask for its sites once, up front.** A new tool, `propose_sites`, lets an agent name the
sites a task needs and say why (34 tools now). The side panel shows one card listing every site with
the purpose; you can untick sites you do not want, and the card warns that a web page can try to
steer an agent, so approve only the sites you expect for the task. Nothing is granted until you press
**Approve selected sites**; no agent argument can approve for you. The approval lets that one agent
session press, type, fill and scroll on exactly those sites (scheme, host and port) without a card
per action. It
ends when the session ends, when you unpair the agent, or when the browser closes, is never added to
your remembered site list, and the session card shows it with **Withdraw site plan** to end it at
once. Running page JavaScript, uploading files and a page moving the tab to a site you have not
decided about still ask; sites outside the list, and other sessions, behave exactly as before. This
needs the 0.10.0 extension: with an older one, the tool answers that the extension should be
reloaded, and grants nothing.

**Fixed: two browsers with Hallpass no longer knock each other out.** With Hallpass in two browsers
on one computer (Chrome and Edge, say), the two kept taking the connection from each other every
few seconds, and agent calls in either browser timed out. Now the browser that connected first keeps
serving your agents; the other one's panel says another browser is serving them, and takes over by
itself once you close the first. Both browsers need this version of the extension: with an older one
in either browser, the two still take the connection from each other.

## 0.9.0 — 2026-09-27

![The 0.9.0 side panel: a question card, the status row "Connected · 2 sessions", and two session cards named by project folder, one waiting for you and one idle, each with its colour stripe](docs/media/016-panel-en-US-light.png)

**The panel reads once.** The status row says the connection is up and how many sessions use it
("Connected · 2 sessions"); it no longer names an agent. The paired agents are listed under
**More options**, each with its own **Unpair**. The product name is no longer repeated as a heading
inside the panel.

**A session card says which project it is.** Each card is titled with the agent and the session's
project folder (`Claude Code · shop-frontend`), and its second line gives the start time and the
tabs it holds (without a folder the title carries the start time, and the second line does not
repeat it). The internal session id moved into **Technical details**. A card is in one of three
states: **Working** (a call is in flight), **Waiting for you** (a question from it is waiting on
you; the card is marked), or **Idle** with the time of its last action ("Idle · last action 12 min
ago"). It shows only the buttons that can act: **End session** always, at the same place;
**Interrupt this step** only while it is working; **Take back tabs (N)** only while it holds tabs.

**A site row is read once.** The permissive mode ("act without asking") is marked by a warning
border on its select, not by a second label; the diagnostics checkbox says what it allows —
"Allow reading console and network logs"; the revoke button reads just **Revoke** (screen readers
still hear the site). **Allowed upload directories** says what the list is for, says so when it is
empty and how a directory gets onto it, and shows the list file as a quiet last line.

**The tab strip tells sessions apart.** Each session's tab group is titled `Hallpass`, with `⌛`
in front while it works and `🔔` while it waits for you, in the session's own colour — the same
colour as the stripe on its panel card. Groups left over from a restart (titled `Agent` by 0.8.0
and earlier, or `Hallpass` with or without a prefix) are cleared when the extension starts.

**A keystroke that opens a dialog is answered with the dialog**, as a click that opens one is,
instead of ending as `page-not-responding`.

**Upgrading from 0.8.0:** reinstall the host (`npm run agent-host:install`, or `install.ps1` from
the zip) and reload the extension, in either order. The project name comes from the new host: with
a 0.8.0 host, a card shows the session's start time instead of the project name
(`Claude Code · started 14:02`); a 0.9.0 host with a 0.8.0 extension works as 0.8.0 did.

## 0.8.0 — 2026-09-26

**A press says what it did.** The answer to a click (and every other press, standalone or as a
batch step) now reports what followed it within the observation window: the tab went to a new
page (with the new address), it opened new tabs (each with its id and address — not held by the
session; take one with `tabs_claim`), it started downloads (named as `downloads_context` names
them), or nothing happened. When a link was pressed and nothing followed, the answer says so and
suggests reading the page or waiting before assuming the press did nothing.

**A page that does not answer is not called stale.** When a page does not answer for 10 seconds,
the call now ends as `page-not-responding` with a hint that the page is still open. If the page
stopped answering before anything was sent, the call can simply be retried; if it stopped answering
a click or keystroke that had already reached it, the hint says the input may have taken effect and
to look at the page before sending it again. `stale` is left for a page that was replaced and a tab
that is gone.

**Every finished download, once.** `wait` for a finished download answers each finished, failed or
cancelled download of the session exactly once, earliest-finished first — including ones that
finished before the wait began.

**Uploads inside a batch.** `file_upload` and `upload_image` work as `browser_batch` steps, under
the very same checks as a standalone call. Any folder question is asked before the batch runs, one
at a time in step order, and a "no" runs nothing at all. A screenshot taken inside the same batch
cannot be uploaded by that batch; upload it in a later call.

**A pairing card leaves when nobody is waiting.** When the agent behind a pairing card stops
waiting (its wait ran out, or it disconnected), the card disappears from the panel and the "!"
badge clears.

**Upgrading:** reinstall the host (`npm run agent-host:install`, or `install.ps1` from the zip) and
reload the extension, in either order. During the upgrade the host and the extension may be on
different versions: a new host names each pairing request only once the extension says it
understands that, so a 0.8.0 host with a 0.7.0 extension (or the other way round) keeps working as
0.7.0 did.

## 0.7.0

**Pairing asks only when the agent acts.** Connecting an agent no longer puts a card in the panel;
the first tool call does. When several connections of the same agent wait, the card says how many,
and marks a new one joining.

**Ignore answers at once.** Ignoring a pairing card now ends the waiting call straight away as a
refusal of that one request — the agent is told not to retry, and its next call simply asks again.
Unpairing still refuses every later call of the session, and the answer now tells the agent to
reconnect with `/mcp`.

**The panel you can see decides.** The "!" badge and the two-minute wait follow the window you are
in: a panel open in another window no longer hides a card from you or shortens the wait.

**The red edge shows where it should.** A held tab that loads or navigates (F5 included) keeps its
red edge, and so does a tab that was already open before the extension was reloaded.

**Upgrading:** reinstall the host (`npm run agent-host:install`, or `install.ps1` from the zip) —
the silent connect and the one-request Ignore live in the host. An installed 0.6.0 host keeps
refusing every later call of the session after an Ignore, as it always did.

## 0.6.0 — 2026-09-23

**Interrupt** sits beside Stop on the session card. It ends the step that is running — within a
second, whatever that step was waiting for — and keeps everything else: the pairing, the tabs and
their group, the site modes, an open recording, an emulated viewport. The agent is told you ended
the step, and whether anything had already reached the page, so it can decide for itself whether
to try it again. Stop is unchanged: it ends the session.

**A move to another site is a question.** When a tab the agent is driving leaves the site it was on
for one you have never decided about — a redirect after a click, a login provider, a shortened link
— the call that caused it says so in its answer, and the *next* call on that tab shows a card
naming both sites: **continue** (this session), **always allow** (this pair, remembered), or
**decline** (this call only; the session keeps going and the question waits for the next call).
Calls that leave are never held: a navigation elsewhere, closing the tab or handing it back go
through. Remembered pairs are listed in the panel with when each was last used, and a **Revoke**
beside each.

**A file outside your upload directories is a question too.** `file_upload` used to refuse it
outright, which meant editing `config.json` by hand before the agent could be useful. Now the local
host holds the call and the panel asks, naming every file in full and the directory each one sits
in: **this file once**, **this directory from now on** (added to your list), or **decline**. A
drive or a share root is never added to the list — those files go through as a one-call yes, and
the answer says why. The allowed directories are listed in the panel, each with a **Revoke**, and
the list is still writable only from there and from the file itself: nothing an agent can call
reads it or widens it.

And the three tails 013 left: a successful `file_upload` leaves a line on the session card the way
`upload_image` does; the `upload_image` card says which of the two deliveries you are being asked
about (a file field, or a point on the page); and `viewport` now adds a frame to a recording, so a
page that suddenly narrows on the GIF says why.

**Upgrading:** reinstall the host (`npm run agent-host:install`, or `install.ps1` from the zip) —
a 0.5.0 host refuses files outside the allowed directories with `upload-not-allowed` instead of
asking. The extension asks the host what it can do, so a 0.6.0 extension with an old host behind it
simply behaves as 0.5.0 did.

## 0.5.0

`upload_image` puts a screenshot the session just took into the page it is working on — no file on
your disk, and no writing one. Every screenshot answer now carries an `imageId`, and the agent
quotes it: to a file input by `ref` (a hidden one behind the page's own button works too), or to a
drop `coordinate` for a page that takes dragged files, one level into a same-origin frame. The
picture is held for five minutes, in the local MCP server's own memory and nowhere else, and the
upload is a page change like any other — the site's mode decides, the card says what is about to
happen, and the panel keeps one line about it afterwards. Files of your own still go through
`file_upload` and its allowed roots.

## 0.4.0

`viewport` gives one tab an emulated size — a phone, a tablet, a wide desktop — so the agent can
check a layout without touching your window; your window stays exactly where you left it, and the
two tools are independent of each other. A screenshot of an emulated tab is a picture of that
viewport, and `screenshot` takes a `scale` (0.1 to 1) for a smaller picture and crops a `region` at
the picture's own density, so the rectangle you ask for in CSS pixels is the rectangle you get. The
emulation is cleared whenever the session lets the tab go — reset, release, your take-back from the
panel, or the session ending — so no agent can leave your tab at a phone width.

## 0.3.0 — 2026-09-19

First release under the name Hallpass. Moving from 0.2.0 is described in the
[README](README.md#upgrading-from-020).
