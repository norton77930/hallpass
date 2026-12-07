import type { ReactElement } from "react";
import { SkillSection } from "../agents/SkillSection.js";
import { useSettings } from "../context.js";
import { OutsideAgents } from "../sites/OutsideAgents.js";

/**
 * 047 R-617, FR-683: the Outside agents tab - the paired outside agents (from Sites & permissions, with the
 * MCP setup actions in their empty state) and the agent skill (from the Agents section). The tab's
 * description line is the old MCP-route note.
 */
export function OutsideSection(): ReactElement {
  const { state } = useSettings();
  // 026: the skill rows only while a helper of this release reports the folders.
  const helperProblem = state.agentsUnavailable !== undefined || state.bridge !== "connected";
  return (
    <div className="stack narrow" data-section-body="outside">
      <OutsideAgents />
      {!helperProblem && state.skills !== undefined ? <SkillSection skills={state.skills} /> : null}
    </div>
  );
}
