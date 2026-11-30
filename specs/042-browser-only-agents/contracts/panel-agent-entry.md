# Contract: panel agent entry

Source of truth: `packages/contracts/src/panel-agents.ts` (R-553). Fields in [data-model.md](../data-model.md).

- The extension and the host read the same entries; the host and extension ship as one version, so an
  entry change is one release.
- Adding an offered agent = one entry + its manifest folder (for `adapter`/`fetched`) + its tests. No
  other file names the id (SC-271, checked by a contract test that greps shipped source for entry ids
  outside the entry module and the manifest folder, with an allowlist for tests).
- An entry missing a required field fails the contract test with the field and entry named (US5-2).
- A second `obtain.kind: "installed"` agent needs host hooks as well as the data entry (T1177 F4): its tested version (`tested`) and its setup steps (`setupSteps`), plus any notes. What the host does for an installed program is Hermes' today; an installed entry without those hooks is not Hermes - it reports not ready and is never launched (`hooksUnmet`, `packages/agent-host/src/broker/agents.ts`). A host test covers every shipped installed entry.
- Retired entries are never offered, never launched, and always parse in stored data (R-554).
- Users cannot add entries: there is no file, setting or message that creates one (FR-597).
- `firstOpen: true` marks a first-open candidate (FR-599, R-560): on a first open the panel selects the first such entry, in entry order, that is ready, else shows the setup card. Locked Claude Code has it; Usher gets it with its entry. Optional, compile-time data, never sent over a wire.
