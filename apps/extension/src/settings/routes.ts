import { panelAgents, type ConversationAgent } from "@hallpass/contracts";

/**
 * 047 FR-683, FR-686, R-617 (contracts/settings-routes.md): the page's routes are its hash - one per tab,
 * `#overview` (the default), `#usher`, `#usher/<agent>`, `#outside`, `#sites`, `#sites?site=<canonical
 * origin>`, `#connection`.
 *
 * The side panel keeps sending the 024 addresses (R-372), which parse to the new tabs: `#agents`,
 * `#agents/<agent>` and `#tools` open Usher, `#sites` and `#connection` keep their tab. Anything else
 * opens the Overview. `#usher/<id>` of a retired agent (042 R-554), which has no card, is plain Usher.
 */
export const SETTINGS_SECTIONS = ["overview", "usher", "outside", "sites", "connection"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The 024 heads the side panel's links still send, and the tab each one opens now. */
const OLD_HEADS: Readonly<Record<string, SettingsSection>> = { agents: "usher", tools: "usher" };

export type SettingsRoute = {
  section: SettingsSection;
  /** `#usher/<agent>` (or `#agents/<agent>`): open and show this agent's card. */
  agent?: ConversationAgent;
  /** `#sites?site=<origin>`: mark this site's row, or say it is no longer listed. */
  site?: string;
};

export function parseRoute(hash: string): SettingsRoute {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const queryAt = raw.indexOf("?");
  const path = queryAt < 0 ? raw : raw.slice(0, queryAt);
  const query = queryAt < 0 ? "" : raw.slice(queryAt + 1);
  const slashAt = path.indexOf("/");
  const head = slashAt < 0 ? path : path.slice(0, slashAt);
  const tail = slashAt < 0 ? "" : path.slice(slashAt + 1);
  const section: SettingsSection = (SETTINGS_SECTIONS as readonly string[]).includes(head)
    ? (head as SettingsSection)
    : (OLD_HEADS[head] ?? "overview");
  if (section === "usher" && head !== "tools") {
    return panelAgents().some((entry) => entry.id === tail) ? { section, agent: tail as ConversationAgent } : { section };
  }
  if (section === "sites") {
    const site = new URLSearchParams(query).get("site");
    return site === null || site === "" ? { section } : { section, site };
  }
  return { section };
}

/**
 * Writes only the new heads (FR-686). An old address opened from outside keeps its hash as typed; the
 * next move to a tab writes that tab's new head.
 */
export function formatRoute(route: SettingsRoute): string {
  if (route.section === "usher" && route.agent !== undefined) return `#usher/${route.agent}`;
  if (route.section === "sites" && route.site !== undefined) return `#sites?site=${encodeURIComponent(route.site)}`;
  return `#${route.section}`;
}
