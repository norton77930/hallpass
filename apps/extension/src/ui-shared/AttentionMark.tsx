import type { ReactElement } from "react";
import "./attention.css";

/**
 * 047 FR-684, R-616: the one badge for "this needs the owner", in the side panel (a waiting session card) and on the
 * settings page (every warning or error row). A round 16 px disc with a "!": `--warn` for a warning, `--danger` for
 * an error, the glyph in `--on-warn` / `--on-danger`. The text beside it names the problem, so with no `label` the
 * badge is decoration and is hidden from assistive technology; a caller that has no such text passes the label.
 */
export type AttentionSeverity = "warning" | "error";

export function AttentionMark(props: { severity: AttentionSeverity; label?: string }): ReactElement {
  return (
    <span
      className="attention-mark"
      data-severity={props.severity}
      {...(props.label === undefined ? { "aria-hidden": "true" as const } : { role: "img", "aria-label": props.label })}
    >
      !
    </span>
  );
}
