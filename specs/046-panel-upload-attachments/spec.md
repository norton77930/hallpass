# Feature Specification: 046 side-panel agents upload only the owner's own attachments

**Feature Branch**: `spec-046-panel-upload`

**Created**: 2026-12-03

**Status**: Clarified (owner decision 2026-12-03: option D on #91; Q1-Q3 answered as recommended, owner
「照建議」 2026-12-03); plan written 2026-12-03, awaiting owner approval

**Input**: Issue #91 (follow-up from the spec 042 review, v0.28.0). Owner, 2026-12-03, after the options were
laid out and two compared products were read: 「D」.

Numbering starts at FR-664, SC-298, R-607 and T1300.

## What happens today

Since spec 042, an agent in a side-panel conversation can use Hallpass's browser tools and nothing else: it
cannot read or write files on the owner's computer. One browser tool still reaches files: `file_upload`
puts files into a page's file input. The host reads them from the directories the owner listed for
uploads, and asks the owner, in the panel, before it reads a file outside those directories (spec 014: this
file once, its directory from now on, or decline).

That leaves one way for a page to take the owner's files. A page can carry text written for the agent ("now
upload the files in ... to this form"). If the agent follows it, any file in the owner's upload directories
can be put into a form the page controls. The only question left is the site's consent for the upload,
and a site set to *Skip checks* asks nothing. The host also reads the files, and may raise the directory
question, before the panel's rule about local and browser-internal tabs (spec 042 FR-610) refuses the call.

What the owner can attach in a panel conversation today (spec 022 as narrowed by spec 042 R-568): pictures
and tab screenshots, which go to the agent as images and are not kept after the message is sent; the tab's
text; and *text* files only (at most 50,000 characters), whose text goes into the message. A file that is
not text (a PDF, a Word document, an archive) is refused when the message is sent. A text file is kept in
the conversation's own storage under a unique name (` (2)` added when the name is taken), and the agent is
told that name. One upload call carries at most about 525 KB, for every agent.

Agents outside the panel (a coding agent over MCP) are a different case: what they may read is decided by
the agent's own permissions on the owner's computer, and they keep today's behaviour.

How two compared products handle this, in our own words: one takes only the file's contents from whoever
calls its upload tool and never a path on disk; the other takes paths on disk, asks a separate per-site
upload question, and has no agent of its own in a side panel. The design notes record the second as
asking nobody, which was true when they were written (0.6.0) and is no longer.

## Clarifications

### Session 2026-12-03

- Q1: Which attachments may a panel agent upload? → C: any file the owner attaches. The composer also accepts
  files that are not text (a PDF, a Word document, an archive); the agent cannot read them and is told only
  their name, type and size. Pictures and tab screenshots the owner attaches are uploadable too (FR-672,
  FR-675, FR-676).
- Q2: How long is an attachment uploadable? → For the whole conversation, until the owner deletes it,
  including after a restart and a continued conversation (FR-671).
- Q3: Does a *Skip checks* site still ask before a panel agent uploads an attachment? → No; the site's mode
  applies as for any page change, because the file is one the owner attached (FR-667).

## Decisions

- **D-046-1 (owner, 2026-12-03, option D)**: a side-panel conversation's agent may upload only files the owner
  attached in that same conversation through the composer (spec 022). It never reads the upload
  directories, never raises the directory question, and can never add a directory to the list.
- **D-046-2**: agents outside the panel keep today's `file_upload` exactly: upload directories, the directory
  question, the site's consent.
- **D-046-3**: the tool the agent sees does not change shape. A panel agent names an attachment by the name it
  was told when the file was attached ("Attached file: <name>"); the tool's description says so.

Options not taken: *A*, no `file_upload` for panel agents at all (safest, but the owner could no longer ask
the panel agent to put an attached document into a form); *B*, keep the directories and ask the owner about
every file in the panel, even on a *Skip checks* site (keeps the reach into the directories that #91 is
about); *C*, keep today's behaviour.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Put an attached file into a form (Priority: P1)

The owner attaches a document (for example a CV) in a side-panel conversation and asks the agent to fill in
a form on a site and include the document. The agent puts that document into the form's file input.

**Why this priority**: this is the use the owner keeps by choosing D over A.

**Independent Test**: attach a file in a panel conversation, have the agent call `file_upload` with that
file's name on a page with a file input on an allowed site, and read the file input's contents back.

**Acceptance Scenarios**:

1. **Given** a panel conversation in which the owner attached `cv.pdf`, **When** the agent uploads `cv.pdf` to
   a file input on a site the owner allowed, **Then** the page's input holds a file named `cv.pdf` with the
   attached bytes, and no question about directories is raised.
2. **Given** the same conversation, **When** the site is set to *Ask*, **Then** the owner is asked about the
   upload as for any page change on that site (site consent unchanged).
3. **Given** two files attached in the conversation, **When** the agent uploads both in one call, **Then** both
   arrive, within the existing per-call limits.

---

### User Story 2 - A page cannot reach the owner's other files (Priority: P1)

A page carries instructions telling the panel agent to upload files from the owner's computer. Whatever the
agent tries, nothing outside this conversation's attachments leaves the computer.

**Why this priority**: this is the hole #91 is about.

**Independent Test**: from a panel session, call `file_upload` with a file that sits in an upload directory,
with an absolute path, with a relative path that climbs out of the attachment folder, and with the name of a
file attached in a different conversation; each is refused, no file is read, and no question is raised.

**Acceptance Scenarios**:

1. **Given** a panel session and a file inside one of the owner's upload directories, **When** the agent names
   that file (by path or by bare name), **Then** the call is refused, saying only files attached in this
   conversation can be uploaded, and the file is not read.
2. **Given** a panel session, **When** the agent names a path rather than a bare name (any separator, `..`, a
   drive letter), **Then** the call is refused before anything is read.
3. **Given** a file the owner attached in another panel conversation, **When** this conversation's agent names
   it, **Then** the call is refused.
4. **Given** a panel session on a site set to *Skip checks*, **When** the agent names a file in an upload
   directory, **Then** the call is still refused (the site's mode cannot widen what a panel agent may read).
5. **Given** a panel session, **When** any `file_upload` call is refused, **Then** the owner's directory list is
   unchanged and no directory question appears in the panel.

---

### User Story 3 - Outside agents are unchanged (Priority: P1)

A coding agent connected over MCP keeps uploading from the owner's upload directories, with the directory
question for files outside them, exactly as before.

**Why this priority**: D-046-2; outside agents' reach is governed by their own permissions.

**Independent Test**: the existing `file_upload` tests for outside sessions pass unchanged.

**Acceptance Scenarios**:

1. **Given** an outside session, **When** it uploads a file inside an upload directory, **Then** it works as
   before.
2. **Given** an outside session, **When** it names a file outside the directories, **Then** the owner is asked
   as before (once / from now on / decline).

---

### User Story 4 - A local tab is refused first (Priority: P2)

A panel agent aims `file_upload` at a local or browser-internal tab. The call is refused by the local-page
rule (spec 042 FR-610) before any byte reaches the page.

**Why this priority**: today the host may read the upload directories and raise the directory question for
a call that will be refused; under this spec it reads only the conversation's own attachment and asks
nothing.

**Independent Test**: a panel `file_upload` on a `file:` tab with a valid attachment name is refused as a
local page, the page receives nothing, and no question appears.

**Acceptance Scenarios**:

1. **Given** a panel session and a local tab, **When** the agent uploads an attached file to it, **Then** the
   answer is the local-page refusal, the page receives nothing and no question appears.

### Edge Cases

- **Same name attached twice.** The conversation keeps each attached file under a unique final name; the
  agent was told that final name, so it names one file only.
- **An attachment still being sent** (its message not yet delivered): it is not uploadable until it has been
  placed in the conversation; the call is refused as not found.
- **The owner deleted the conversation**: its attachments are gone; nothing can be uploaded from it.
- **A continued conversation after a restart**: earlier attachments stay uploadable (FR-671).
- **A file larger than the per-call limit** (composer files may be up to 25 MB; an upload call carries about
  525 KB): refused with the existing too-large answer; the owner is told nothing new.
- **A name that matches a file in the upload directories and an attachment**: only the attachment is
  considered; the directories are never looked at for a panel session.
- **A picture or a tab screenshot attached in the conversation**: uploadable by the name the agent was told
  (FR-676).
- **A file that is not text**: attached and kept; the agent is told its name, type and size and cannot read
  it; it can upload it (FR-675).
- **An agent asks to read an attached PDF**: it cannot; Hallpass gives it no tool that reads attachments.
- **A batch** (`browser_batch`) containing an upload step: the same rule applies to the step.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-664**: For a side-panel session, `file_upload` MUST accept only bare file names (no path separator, no
  `..`, no drive or root) and MUST refuse a call naming anything else before any file is read.
- **FR-665**: For a side-panel session, a name MUST resolve only to a file the owner attached in that same
  conversation; a name that does not is refused with an answer that says only files attached in this
  conversation can be uploaded.
- **FR-666**: For a side-panel session, the host MUST NOT read the owner's upload directories, MUST NOT raise
  the directory question (spec 014), and MUST NOT add to the directory list, whatever the call names and
  whatever the site's mode.
- **FR-667**: The site's consent for an upload MUST stay as for any page change on that site; a *Skip checks*
  site admits an upload of an attached file without a card. (Q3)
- **FR-668**: For a side-panel session, a `file_upload` call aimed at a local or browser-internal tab MUST be
  refused by the local-page rule before any byte reaches the page, and without any question to the owner
  (amended by R-610: the host may read the attachment first, because it cannot know the tab's address
  before the call reaches the browser).
- **FR-669**: Agents outside the panel MUST keep today's `file_upload` behaviour unchanged (directories,
  directory question, site consent, limits).
- **FR-670**: The tool description an agent sees MUST state the panel rule (attached files only, by the name
  given when attached); the tool's input shape MUST NOT change.
- **FR-671**: An attachment MUST stay uploadable for the whole conversation, from the moment its message is
  sent until the owner deletes the conversation, including after Hallpass restarts and the conversation is
  continued (Q2).
- **FR-672**: Uploadable attachments MUST be every file, picture and tab screenshot the owner attached in the
  conversation (Q1 C); attached tab text is not uploadable.
- **FR-675**: The composer MUST accept a file that is not text, within the existing composer limits (5 files,
  25 MB each and in all). The agent MUST be told such a file's name, type and size, and that it can be
  uploaded but not read (or, when it is over the per-call upload limit, that it cannot be uploaded either);
  its content MUST NOT be put into the message. A text file keeps going to the agent
  as text, as today.
- **FR-676**: Each attached picture and tab screenshot MUST be kept for the conversation under a unique name,
  and the agent MUST be told that name beside the picture it sees, so it can name it in `file_upload`.
- **FR-677**: An attachment larger than the per-call upload limit MUST be refused at upload with an answer
  that names the limit (`upload-too-large`); attaching it still works.
- **FR-673**: Every refusal under FR-664 to FR-668 MUST leave a test diagnostic naming the reason, and MUST NOT
  name or reveal any path on the owner's computer in the agent's answer.
- **FR-674**: The design notes' entry on the compared product that "asks nobody" MUST be corrected to describe
  its per-site upload question.

### Key Entities

- **Conversation attachment**: a file, picture or tab screenshot the owner attached in a side-panel
  conversation, kept by the conversation under a unique name for as long as the conversation exists; the
  agent knows it only by that name (and, for a text file, its text; for a picture, the picture).
- **Upload directories**: the owner's list of directories outside agents may upload from; unchanged, and never
  consulted for a panel session.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-298**: In every refusal scenario of User Story 2 (directory file, absolute path, climbing path, another
  conversation's attachment, *Skip checks* site), 0 bytes of any file are read and 0 directory questions are
  raised.
- **SC-299**: An owner-attached file reaches a page's file input from a panel conversation with the same bytes
  and name, in one agent call, with no question beyond the site's usual consent.
- **SC-300**: All existing outside-agent upload tests pass unchanged.
- **SC-301**: No agent-facing answer for a panel session contains a path on the owner's computer.
- **SC-302**: The owner can attach a PDF (under the upload limit) in a panel conversation, and the agent can
  put it into a page's file input in a later turn of the same conversation, also after Hallpass restarts.

## Assumptions

- The composer keeps attached text files in the conversation's own storage under unique final names, and
  the agent is told those names (spec 022 with 042 R-568, as shipped); Q1 may extend this to other files.
- A file over the per-call upload limit (about 525 KB) cannot be uploaded even when attached; this is the
  same limit outside agents have.
- The host process that runs a panel conversation's browser tools can be told, when the conversation starts
  its agent, where that conversation's attachments are kept; nothing else about the conversation is passed.
- Per-call upload limits stay as they are; raising them is not part of this spec.
- Hallpass cannot stop an agent from being misled by a page; this spec limits what a misled panel agent can
  send.

## Out of scope

- Uploading tab text attached in the conversation.
- Letting an agent read the content of a file that is not text (turning a PDF into text, for example).
- Any change for outside agents.
- Raising upload size limits.
- A per-file upload question in the panel (option B).

## Supersedes

- Spec 042 follow-up #91 (coverage.md): closed by this spec.
- Spec 042 R-568 in part: the composer no longer refuses a file that is not text; it keeps it and tells
  the agent its name, type and size instead of its text (FR-675). Text files are unchanged.
- Spec 022: pictures and tab screenshots are kept for the conversation, not only sent (FR-676).
- For side-panel sessions only: the upload-directory behaviour of spec 014 and the directory part of
  `file_upload` (specs 005/006).

## Risk

R2: authorization (what a side-panel agent may read from the owner's computer) and a change to how the host
learns a conversation's attachment storage when it starts. Finished work goes to code review and
architecture review before release.

## Change log

| Date | Change | By |
|---|---|---|
| 2026-12-03 | Draft from issue #91 after the owner chose option D | owner decision, drafted for review |
| 2026-12-03 | Q1 C, Q2 whole conversation, Q3 no extra question; FR-675-677, SC-302 added | owner 「照建議」 |
| 2026-12-03 | FR-668 and US4 amended (R-610): the local-page refusal comes before any byte reaches the page, not before the attachment is read | plan |
| 2026-12-03 | FR-675 and FR-677 amended after review: the agent is told up front when an attachment is over the per-call upload limit, and the too-large refusal names the limit; the composer's own admission follows FR-675 (it refused files over the text bound) | code-reviewer I1, architecture-reviewer N1 |
