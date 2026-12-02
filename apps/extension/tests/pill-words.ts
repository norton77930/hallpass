/**
 * The indicator message of spec 045 (contracts/pill-messages.md), as the page tests send it: every word the
 * card shows travels with the message, in the owner's locale, so a test names them once here.
 */
export const pillWords = {
  actingLabel: "Working in this tab",
  idleLabel: "Hallpass · idle",
  heldLabel: "Stopped",
  stop: "Stop",
  resume: "Resume",
  menu: "More",
  backToTab: "Back to the agent's tab",
  openPanel: "Open side panel",
  moveTop: "Move to top",
  moveBottom: "Move to bottom",
  stopAgent: "Stop this agent",
  nothingToStop: "Nothing to stop",
  stopUndelivered: "Stop did not arrive",
  resumeUndelivered: "Resume did not arrive",
  panelUnopened: "Side panel did not open",
};

/** A show message; `over` replaces any field, `mode` defaults to acting and `kind` to an outside agent. */
export function showMessage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "indicator", show: true, mode: "acting", kind: "outside", ...pillWords, ...over };
}
