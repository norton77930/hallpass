# Interface changes: 044

All frames stay `strictObject`. Host and extension ship together (R-597).

## Panel agent list (`packages/contracts/src/panel-agents.ts`)

- `claude-code` and `hermes` gain `retired: { since, route: "mcp" }`.
- `panelAgents()` returns `[usher]`; `CONVERSATION_AGENTS` unchanged (all ids).
- Contract tests pin: offered list = `["usher"]`; every retired id still parses in a stored index entry.

## Removed from `packages/contracts`

| Item | File | Why |
|---|---|---|
| `agentChoicesSchema`, the panel state's choices field | `conversation.ts` | D-044-8, R-592 |
| `ui.settings.choices-set` (and its result) | `settings.ts` | D-044-8 |
| setup step `hermes` in `CONVERSATION_SETUP_STEPS` | `conversation.ts` | Hermes retired |
| note `git-missing` in `CONVERSATION_AGENT_NOTES` (and `pre-release` if only DeepSeek used it) | `conversation.ts` | retired agents only |
| projection fields used only by the 0.28.0 read-only retired view | `conversation.ts` | D-044-3 |

## Commands the panel now also sends

The first-open card uses the commands below. `consent` and `install` were already panel commands.
`install-cancel` and `check-agents` were settings-only (`conversationPanelCommandSchema` did not list
them), so S4 adds them to the panel command union with their existing shapes; the settings union is
unchanged. (Corrected during S4: the plan said the port already accepted every `ui.conversation.*`
command.)

| Command | Payload | Sent by before 044 | Panel command before 044 |
|---|---|---|---|
| `ui.conversation.consent` | `{ granted: true }` | panel (FirstUseCard), settings | yes |
| `ui.conversation.install` | `{ agent: "usher" }` | settings | yes |
| `ui.conversation.install-cancel` | `{ agent: "usher" }` | settings | no, added |
| `ui.conversation.check-agents` | `{ agent: "usher" }` | settings | no, added |

The usher entry's `signIn` gains an optional locale-independent `command` (the terminal sign-in line the
card shows with *Copy*).

A command naming a retired id is refused by the broker's launcher (existing retired refusal).

## Host start-up (no new frame)

- Broker start: the existing `prepareAgentsAtStart` lets go of retired agents' folders, now including
  `claude-code` and `hermes` (R-593), then retired entries are pruned from the conversation index (R-591),
  before the relay dial. An entry leased by another live broker is kept for a later start, and the overview's
  listing leaves out retired entries whatever the index holds (R2 review round 1).

## Extension start-up (no new frame)

- Worker start: `chrome.storage.local.remove(["agentChoices", "conversationLastAgent"])` (R-592).

## UI contract: first-open card

States and actions are in `data-model.md`. Layout (#97 variant 1, R-596):

- The card occupies the new-conversation middle area in place of the welcome; no `max-height`; the middle
  area is the only scroll area.
- The composer stays below, disabled, placeholder "No agent can start yet"-style wording for Usher, no agent chip.
- Header subtitle: "Usher · <folder>" in every state (D-044-7).
