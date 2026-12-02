# Feature Specification: 045 the page indicator, the extension's name and session titles

**Feature Branch**: `spec-045-pill-redesign`

**Created**: 2026-12-02

**Status**: Clarified (owner direction 2026-12-02; Q1-Q3 answered as recommended, owner 「照建議」 2026-12-02); plan not started

**Input**: Owner, 2026-12-02, after trying 0.29.0: 「1. 點選停止沒反應 2. 紅框中沒有多國語系...然後有夠沒有美感的 跟不像產品
3. 黑色這條也是 … 我覺得UI的設計很重要, 影響到人使用的意願」; on the recommended direction and on the prototype
variant: 「好 依照你建議」 (twice).

Numbering starts at FR-646, SC-290, R-599 and T1270.

## What happens today

When an agent holds a tab, Hallpass puts a dark bar (the *pill*) on the page. It reads "the agent is working
in this tab" and has four outlined controls: Stop (or Resume), back to the agent's tab, open side panel, and
move to the other edge (specs 034 and 035). The pill is shown for as long as the session holds the tab,
whether or not the agent is doing anything at that moment.

The owner's trial on 0.29.0 found four problems:

1. **Stop seems to do nothing.** The pill was on screen while a side-panel conversation was idle. Stop on a
   side-panel conversation ends its running turn (034 FR-519). There was no running turn, so nothing
   changed, and the pill did not say so.
2. **The side panel header does not follow the language setting.** Chrome draws the panel header from the
   extension's name, in Chrome's own language, not in the language chosen in Hallpass. The Traditional
   Chinese name is the long "Hallpass 瀏覽器代理橋接", so the owner saw it beside an English panel.
3. **The bar does not look like a product.** A black strip with four equal outlined buttons, in a palette
   unrelated to the side panel.
4. **Session cards of side-panel conversations show an id** (the name of a working folder) instead of
   anything the owner would recognise.

## Clarifications

### Session 2026-12-02

- Q1: After an outside agent's browser call ends, how long does it count as acting? → A: about 5 s more,
  so the card does not flicker between steps and Stop is still there while the agent thinks (FR-648).
- Q2: Can the owner stop an idle outside agent from the page? → A: yes, "Stop this agent" in the menu, for
  outside agents only, holding the session as 034 does (FR-652).
- Q3: Does the idle indicator hide after a while? → A: no, it stays while the session holds the tab
  (FR-655).

## Decisions

- **D-045-1** The indicator has two states, set by whether the agent is acting right now. *Acting*: the
  agent is doing something in the browser for that session (FR-648, from Q1, says where acting ends for an agent
  outside the side panel). The indicator shows Stop as its one main control. *Idle*: the session still
  holds the tab and nothing runs. The indicator is small and quiet, and has no Stop on its face. The
  *stopped* state of 034 (an outside agent held by the owner, with Resume) and the not-delivered message
  (034 FR-522, FR-523) stay.
- **D-045-2** The look is the prototype's variant V1, the *corner card*, picked by the owner on 2026-12-02:
  - a rounded card at the top-right corner of the page, or the bottom-right when the owner moved it (035's
    two places and its stepping aside are kept);
  - the side panel's warm palette and the Hallpass mark;
  - while acting: a live dot, "Working in this tab" / 「正在操作這個分頁」, a Stop button, and a "⋯" button
    whose menu holds back to the agent's tab, open side panel, and move to the other edge;
  - while idle: the mark and "Hallpass · idle" / 「Hallpass · 閒置」, with no button; pressing the card opens
    the same menu;
  - the glow along the page edge only while acting;
  - light or dark by the browser's colour scheme.
- **D-045-3** The Traditional Chinese extension name becomes "Hallpass", the same as English. The toolbar
  tooltip and the shortcut description stay translated (amended at plan time, R-604: the manifest has no
  description field to keep the longer wording in).
- **D-045-4** A side-panel conversation's session card is titled with the conversation's title, or "Usher"
  while the conversation has none. It never shows a working-folder id. Sessions of outside agents keep the
  folder name their host reports (016 FR-226, FR-227).
- **D-045-5** Usability statements, confirmed by the owner on 2026-12-02. Each one is named by at least one
  acceptance gate:
  - **S1** A glance tells whether the agent is acting right now or only holds the tab.
  - **S2** While the agent acts, Stop is the one obvious control, and a press visibly answers within about
    2 s (stopped, or not delivered).
  - **S3** While idle, the indicator is quiet and covers as little of the page as it can.
  - **S4** It reads clearly on light and dark pages and in English and Traditional Chinese, without
    wrapping.
  - **S5** Back to the agent's tab, open side panel and move are each one extra press away.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Stop while the agent acts (Priority: P1)

The owner watches the agent work in a tab and wants it to stop. The indicator shows that the agent is
acting, Stop is the obvious control, and pressing it visibly stops the agent.

**Why this priority**: Stop that seems to do nothing was the first problem found, and stopping is the
owner's main safety control on the page.

**Independent Test**: start a side-panel conversation that clicks through several pages, and separately an
outside agent over MCP doing the same. Press Stop on the page while each one acts and watch the indicator
and the side panel.

**Acceptance Scenarios**:

1. **Given** a side-panel conversation's turn is running and using the tab, **When** the owner looks at the
   page, **Then** the indicator shows the acting state with Stop as its one main control.
2. **Given** that state, **When** the owner presses Stop, **Then** the turn ends as the conversation's own
   Stop ends it (034 FR-519), and within about 2 s the indicator leaves the acting state.
3. **Given** an outside agent is acting, **When** the owner presses Stop, **Then** the session is held as in
   034, and within about 2 s the indicator shows "Stopped" with Resume.
4. **Given** the press does not reach the worker, **When** about 2 s pass, **Then** the indicator shows the
   not-delivered message and keeps its previous state (034 FR-522).
5. **Given** the agent itself presses any part of the indicator, **Then** nothing happens (only the owner's
   own press counts, 034 and 035 FR-533).

---

### User Story 2 - A held tab while nothing runs (Priority: P1)

The agent has finished its turn but still holds the tab. The owner keeps using the page. The indicator
stays small and quiet, says the tab is held, and offers no Stop on its face.

**Why this priority**: this is the state the owner was in when Stop seemed broken, and it is the state the
indicator is in most of the time.

**Independent Test**: let a side-panel conversation finish a task that used a tab, then look at that tab.
Repeat with an outside agent after it stops sending calls.

**Acceptance Scenarios**:

1. **Given** a session holds the tab and is not acting, **When** the owner looks at the page, **Then** the
   indicator shows the idle state: the mark and "Hallpass · idle", no Stop, no glow.
2. **Given** the idle state, **When** the owner presses the indicator, **Then** the menu opens with back to
   the agent's tab, open side panel, and move to the other edge.
3. **Given** the idle state, **When** the agent starts acting again, **Then** the indicator turns to the
   acting state without the owner doing anything.
4. **Given** an outside agent that is idle, **When** the owner opens the menu and chooses "Stop this agent",
   **Then** the session is held as with 034's Stop and the indicator shows "Stopped" with Resume (FR-652).
5. **Given** an idle session keeps the tab for a long time, **Then** the idle indicator stays until the
   session lets the tab go (FR-655).

---

### User Story 3 - The indicator looks like part of Hallpass (Priority: P1)

Whatever the page looks like, the indicator reads as part of the same product as the side panel: the same
palette and mark, one main control, the rest in a menu.

**Why this priority**: the owner judged the current bar "not like a product" and said the look affects
whether people want to use Hallpass.

**Independent Test**: capture the indicator in each state on a light page and a dark page, in English and
Traditional Chinese, at a desktop width and a narrow width, and compare with the picked prototype.

**Acceptance Scenarios**:

1. **Given** any state, page colour and language, **Then** every word on the indicator is on one line and
   nothing is cut off.
2. **Given** the browser uses a dark colour scheme, **Then** the indicator uses its dark look; otherwise
   the light look.
3. **Given** the menu is open, **When** the owner presses outside it or presses Escape, **Then** it closes
   and the page gets its press as usual.
4. **Given** the owner moved the indicator to the bottom (035), **Then** the card and its menu appear at
   the bottom-right, and the menu opens upward.

---

### User Story 4 - The extension's name in Chrome (Priority: P2)

With Chrome in Traditional Chinese, the side panel header, the extensions page and the toolbar menu show
"Hallpass".

**Why this priority**: it is what the owner sees at the top of the side panel each time.

**Independent Test**: load the build in a Chrome whose language is Traditional Chinese, and in one whose
language is English, and read the side panel header.

**Acceptance Scenarios**:

1. **Given** Chrome in Traditional Chinese, **When** the owner opens the side panel, **Then** its header
   reads "Hallpass".
2. **Given** Chrome in English, **Then** the header reads "Hallpass", as today.
3. **Given** either language, **Then** the toolbar button's tooltip and the keyboard-shortcut description
   stay in that language.

---

### User Story 5 - Session cards name the conversation (Priority: P2)

The Sessions tab of the side panel lists one card per session. A card for a side-panel conversation shows
the conversation's title, so the owner can tell which conversation holds which tabs.

**Why this priority**: an id on the card gives the owner nothing to act on, but it does not block any task.

**Independent Test**: start two side-panel conversations about different things, then open the Sessions
tab.

**Acceptance Scenarios**:

1. **Given** a side-panel conversation with a title, **When** the owner opens the Sessions tab, **Then**
   its card is titled with that title.
2. **Given** a side-panel conversation that has no title yet, **Then** its card is titled "Usher".
3. **Given** the conversation gets its title later, **Then** the card shows it without the panel being
   reopened.
4. **Given** an outside agent's session, **Then** its card is titled as today (agent name and the folder
   its host reports).

---

### Edge Cases

- **Stop pressed as the step ends.** The press answers as in 034: stopped, or nothing left to stop, which
  the indicator shows briefly rather than staying silent.
- **Several tabs held by one session.** Each held tab shows the indicator in the same state, and they
  change together.
- **The agent's pointer or target is under the card.** The card steps aside and comes back as in 035
  FR-529, FR-530, in both states.
- **A page whose own colours match the card.** The card keeps its own background, border and shadow, so it
  stays distinct on a page of the same colour.
- **A narrow window (about 360 px).** The acting card keeps the status words and Stop on one line. The
  menu fits inside the window.
- **The language is changed in Hallpass while the indicator is shown.** The indicator's words change on
  the next state change at the latest, as the pill's words do today.
- **A long conversation title.** The card shows the start of the title on one line, and the whole title on
  hover.
- **The menu is open when the state changes.** The menu stays open with the same items. Only the card's
  face changes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-646 - two states**: the indicator in a held tab is in exactly one of these states: acting, idle,
  stopped (outside agents only, 034), or the not-delivered message (shown over the previous state).
- **FR-647 - acting for a side-panel conversation**: a side-panel conversation's session is acting while
  one of its turns is running and has used a browser tool in this tab or is waiting for one. When the turn
  ends, the session becomes idle.
- **FR-648 - acting for an outside agent**: an outside agent's session is acting while one of its browser
  calls is running, and for about 5 s after its last browser call ends (Q1). A new call within that time keeps it
  acting without a change on the page; after it, the session turns idle.
- **FR-649 - acting look**: in the acting state the indicator shows a live dot, "Working in this tab" /
  「正在操作這個分頁」, a Stop button as its one main control, and a "⋯" button, and the page edge glows.
- **FR-650 - idle look**: in the idle state the indicator shows the Hallpass mark and "Hallpass · idle" /
  「Hallpass · 閒置」, with no Stop, no other button and no edge glow. It is smaller than the acting card.
- **FR-651 - Stop only while acting**: Stop is never shown in the idle state. A Stop press that reaches the
  worker when the session has turned idle answers "nothing to stop" on the indicator instead of being
  silent.
- **FR-652 - idle stop for outside agents**: for an outside agent, the menu also holds "Stop this agent",
  which holds the session exactly as 034's Stop does, so its next call is refused (Q2). A side-panel
  conversation's menu has no such item, because an idle conversation has nothing to stop.
- **FR-653 - the menu**: the "⋯" button (acting) and the card itself (idle) open one menu holding back to
  the agent's tab, open side panel, and move to the other edge (the item names the other edge, 035
  FR-527). Each item does what the same control does today (035 FR-531, FR-532). The menu closes on
  Escape, on a press outside it, and after an item is chosen.
- **FR-654 - only the owner's press**: Stop, Resume, the "⋯" button, the idle card and every menu item act
  only on a press the browser marks as the user's own (034, 035 FR-533). A press from the agent does
  nothing and opens nothing.
- **FR-655 - long idle**: the idle indicator stays for as long as the session holds the tab, however long
  that is (Q3). It goes away when the session lets the tab go or ends.
- **FR-656 - stopped and not-delivered kept**: the stopped state shows "Stopped" and Resume in place of
  Stop, and the not-delivered message shows as in 034 FR-520 to FR-523, both in the corner card's look.
- **FR-657 - places kept**: the card sits at the top-right, or at the bottom-right when the owner chose the
  bottom (035 FR-526, FR-528), and steps aside for the agent's pointer and targets in every state (035
  FR-529, FR-530). The menu opens toward the middle of the page.
- **FR-658 - one line**: every word on the indicator and its menu fits on one line in English and
  Traditional Chinese, from a 360 px wide window upward.
- **FR-659 - colours**: the indicator uses the side panel's palette in a light and a dark variant, chosen by
  the browser's colour scheme, with its own background, border and shadow so it stays distinct on any
  page.
- **FR-660 - state changes reach every held tab**: when a session's state changes, every tab it holds
  shows the new state within about 1 s.
- **FR-661 - the extension's name**: the extension's name is "Hallpass" in every language Hallpass ships.
  The toolbar button's tooltip and the keyboard-shortcut description stay localized (the manifest has no
  description field, R-604).
- **FR-662 - side-panel conversation titles on session cards**: a side-panel conversation's session card
  is titled with that conversation's title, or "Usher" while it has none, and follows title changes while
  the panel is open. It never shows a working-folder name or another id.
- **FR-663 - outside agent cards unchanged**: outside agents' session cards keep the title of 016 FR-226,
  FR-227.

### Key Entities

- **Indicator state**: per session and held tab, one of acting, idle, stopped. Derived from whether the
  session is running a turn or a browser call, and from 034's hold. Not stored.
- **Indicator place**: top or bottom, the owner's choice for the browser (035, unchanged).
- **Conversation title**: the title the side-panel conversation already has in its stored list. Read for
  the session card; not changed by this feature.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-290**: In every captured idle state there is no Stop control and no edge glow. In every captured
  acting state, Stop is the only control on the card's face besides "⋯". (S1, S2)
- **SC-291**: In live runs, a Stop press while acting changes the indicator (to stopped, idle or the
  not-delivered message) within 2 s, in every run, for a side-panel conversation and an outside agent.
  (S2)
- **SC-292**: The idle card is no more than 40 px tall and 200 px wide, in both languages. (S3)
- **SC-293**: In captures of each state on a light and a dark page, in English and Traditional Chinese, at
  1280 px and 360 px wide, no word wraps or is cut off. (S4)
- **SC-294**: Back to the agent's tab, open side panel and move each take exactly two presses from either
  state ("⋯" or the card, then the item). (S5)
- **SC-295**: With Chrome in Traditional Chinese and in English, the side panel header reads "Hallpass".
- **SC-296**: No session card of a side-panel conversation shows a folder name or id. Each shows the
  conversation's title or "Usher".
- **SC-297**: The owner, looking at the built indicator in both states, confirms it reads as part of the
  same product as the side panel (owner gate).

## Assumptions

- "Acting" for a side-panel conversation is known exactly, because Hallpass runs the turn. For outside
  agents Hallpass only sees browser calls, so their acting state is inferred (Q1).
- The prototype's words are the starting copy. Final words are settled in the plan with both locales,
  within FR-658's one-line limit.
- The tab group colour and name (spec 016) are unchanged.
- Turning the long Traditional Chinese name into "Hallpass" also changes the toolbar and the extensions
  page in that language, which the owner wants.
- The side panel's in-app title string (`agent.appTitle`) also becomes "Hallpass" in Traditional Chinese
  (R-604).

## Out of scope

- The side panel's layout, the conversation view and the settings page, beyond the session card title.
- A spring-animated cursor and any change to the agent's pointer.
- New controls on the indicator beyond those listed (no chat box, no task progress on the page).
- Changing how 034's hold works for outside agents.

## Supersedes

- **034 FR-519**: Stop on the page for a side-panel conversation is shown only while its turn runs; what it
  does is unchanged.
- **035 FR-527, FR-531**: the move and open controls move from the pill's face into the menu (FR-653).
- **016 FR-227** for side-panel conversations only: their card title is the conversation title (FR-662).
- The pill's look from 034 and 035 (dark bar, four outlined controls) is replaced by FR-649, FR-650 and
  FR-659.

## Risk

UI behaviour that live runs and screenshots can confirm, so no code review by default. The indicator runs
inside pages the agent drives, so FR-654 keeps 034's rule that only the owner's own press acts; the plan
reuses that check rather than adding a new one. No change to consent, grants, the agent protocol or stored
data formats.

## Change log

- 2026-12-02: Draft from the owner's 0.29.0 trial findings and the picked prototype variant V1.
- 2026-12-02: Q1-Q3 answered as recommended (owner 「照建議」); FR-648, FR-652, FR-655 filled.
- 2026-12-02 (plan): D-045-3 and FR-661 amended: no manifest description exists, so the tooltip and the
  shortcut description are what stays translated (R-604).
- 2026-12-02 (#98, #99): while an outside agent is held the state is said once, on the card (Stopped + Resume);
  the pointer shows no Stopped caption and is taken off the held pages, so nothing lingers after Resume. Supersedes
  034 R-519 (the `agent.pointer.stopped` words are removed).
