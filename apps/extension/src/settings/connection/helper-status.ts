import type { SettingsState } from "@hallpass/contracts";
import type { MarkKind } from "../parts.js";
import type { Translate } from "../settings-text.js";

/**
 * 024 FR-395: whether the helper is there, without React - read by Connection & diagnostics, the top bar's
 * bridge pill and the Overview (047 R-617), so the three never disagree.
 */
export type HelperStatus = "connected" | "notConnected" | "needsUpdate";

export const HELPER_TEXT: Record<HelperStatus, { key: string; mark: MarkKind }> = {
  connected: { key: "settings.connection.helperConnected", mark: "ok" },
  notConnected: { key: "settings.connection.helperNotConnected", mark: "bad" },
  needsUpdate: { key: "settings.connection.helperNeedsUpdate", mark: "warn" },
};

/** FR-395: not connected first; then too old (the host said so, or the pair does not match); else connected. */
export function helperStatus(state: SettingsState): HelperStatus {
  if (state.bridge !== "connected") return "notConnected";
  if (state.agentsUnavailable === "host-outdated" || (state.versions.host !== undefined && !state.versions.match)) return "needsUpdate";
  return "connected";
}

/** The versions line: the extension's, and the helper's when it greeted (with whether the two match). */
export function versionsText(state: SettingsState, t: Translate): string {
  return state.versions.host === undefined
    ? t("settings.connection.versionsUnknown", { extension: state.versions.extension })
    : t(state.versions.match ? "settings.connection.versionsMatched" : "settings.connection.versionsMismatched", {
        extension: state.versions.extension,
        helper: state.versions.host,
      });
}
