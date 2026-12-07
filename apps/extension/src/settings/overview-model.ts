import type { AgentSkillState, ConversationAgent, SettingsState } from "@hallpass/contracts";
import { agentOrder, agentState, type AgentState } from "./agent-model.js";
import { HELPER_TEXT, helperStatus, versionsText } from "./connection/helper-status.js";
import type { SettingsSection } from "./routes.js";
import type { TextVars, Translate } from "./settings-text.js";

/**
 * 047 FR-685, R-617, data-model.md "Overview model": what the Overview says, as a pure function of the
 * projection - no React, no new detection. An item is something today's page already flags:
 *
 * 1. the bridge (an error when not connected, a warning when the helper needs updating);
 * 2. Usher needing a download, an install or a sign-in (the three kinds `summarize` counts);
 * 3. each installed skill with an update.
 *
 * Informational facts - no outside agent paired, no site, no upload folder, a skill not installed - only
 * set their tile's state to `info`; they never count in the verdict.
 */
export type OverviewTab = Exclude<SettingsSection, "overview">;
export type Severity = "warning" | "error";

export type AttentionItem = {
  id: string;
  severity: Severity;
  titleKey: string;
  reasonKey: string;
  params: TextVars;
  tab: OverviewTab;
  /** Usher's item opens its card (`#usher/<agent>`). */
  agent?: ConversationAgent;
  actionKey: string;
};

export type TileId = "connection" | "usher" | "outside" | "sites" | "uploads" | "skills";

export type Tile = {
  id: TileId;
  state: "ok" | "attention" | "info";
  /** Only with `attention`: which badge it shows. */
  severity?: Severity;
  valueText: string;
  subText: string;
  /** The whole of what `subText` shortens (the upload folders' full paths, one per line), for the element's title. */
  subTitle?: string;
  tab: OverviewTab;
};

export type Overview = { verdict: "fine" | "attention"; items: AttentionItem[]; tiles: Tile[] };

const USHER_ITEM: Partial<Record<AgentState, "download" | "install" | "signIn">> = {
  needsDownload: "download",
  notInstalled: "install",
  needsSignIn: "signIn",
};

export function overviewModel(state: SettingsState, t: Translate, nameOf: (agent: ConversationAgent) => string): Overview {
  const items: AttentionItem[] = [];
  const helper = helperStatus(state);

  // 1. The bridge.
  if (helper !== "connected") {
    const kind = helper === "notConnected" ? "bridge" : "bridgeUpdate";
    items.push({
      id: "bridge",
      severity: helper === "notConnected" ? "error" : "warning",
      titleKey: `settings.overview.item.${kind}.title`,
      reasonKey: `settings.overview.item.${kind}.reason`,
      params: {},
      tab: "connection",
      actionKey: "settings.overview.item.bridge.action",
    });
  }

  // 2. Usher (every offered agent; since 044 that is Usher alone).
  const offered = agentOrder();
  const agents = state.agents.filter((entry) => offered.includes(entry.agent));
  for (const entry of agents) {
    const name = nameOf(entry.agent);
    const kind = USHER_ITEM[agentState(entry, name)];
    if (kind === undefined) continue;
    items.push({
      id: entry.agent,
      severity: "warning",
      titleKey: `settings.overview.item.${kind}.title`,
      reasonKey: `settings.overview.item.${kind}.reason`,
      params: { agent: name },
      tab: "usher",
      agent: entry.agent,
      actionKey: `settings.overview.item.${kind}.action`,
    });
  }

  // 3. Each installed skill with an update.
  for (const skill of state.skills ?? []) {
    if (skill.state !== "update-available") continue;
    items.push({
      id: `skill-${skill.location}`,
      severity: "warning",
      titleKey: "settings.overview.item.skill.title",
      reasonKey: "settings.overview.item.skill.reason",
      params: { location: t(`settings.skill.location.${skill.location}`) },
      tab: "outside",
      actionKey: "settings.overview.item.skill.action",
    });
  }

  const separator = t("settings.overview.separator");
  const tiles: Tile[] = [
    {
      id: "connection",
      ...(helper === "connected" ? { state: "ok" as const } : { state: "attention" as const, severity: helper === "notConnected" ? ("error" as const) : ("warning" as const) }),
      valueText: t(HELPER_TEXT[helper].key),
      subText: versionsText(state, t),
      tab: "connection",
    },
    usherTile(agents[0], t, nameOf),
    {
      id: "outside",
      state: state.paired.length > 0 ? "ok" : "info",
      valueText: t("settings.overview.tile.outside.count", { count: state.paired.length }),
      subText: state.paired.length > 0 ? state.paired.map((agent) => agent.displayName).join(separator) : t("settings.overview.tile.outside.none"),
      tab: "outside",
    },
    {
      id: "sites",
      state: state.sites.length > 0 ? "ok" : "info",
      valueText: t(state.sites.length === 1 ? "settings.nav.siteCountOne" : "settings.nav.siteCount", { count: state.sites.length }),
      subText:
        state.sites.length > 0
          ? t("settings.overview.tile.sites.breakdown", {
              ask: state.sites.filter((site) => site.mode === "ask").length,
              plan: state.sites.filter((site) => site.mode === "follow-a-plan").length,
              skip: state.sites.filter((site) => site.mode === "skip-checks").length,
            })
          : t("settings.overview.tile.sites.none"),
      tab: "sites",
    },
    uploadsTile(state, t, separator),
    skillsTile(state.skills, t),
  ];

  return { verdict: items.length > 0 ? "attention" : "fine", items, tiles };
}

function usherTile(entry: SettingsState["agents"][number] | undefined, t: Translate, nameOf: (agent: ConversationAgent) => string): Tile {
  if (entry === undefined) {
    return { id: "usher", state: "info", valueText: t("settings.overview.tile.unknown"), subText: t("settings.overview.tile.helperNeeded"), tab: "usher" };
  }
  const kind = agentState(entry, nameOf(entry.agent));
  const needs = USHER_ITEM[kind] !== undefined;
  const ready = kind === "ready" || kind === "readyWarnings";
  return {
    id: "usher",
    ...(needs ? { state: "attention" as const, severity: "warning" as const } : { state: ready ? ("ok" as const) : ("info" as const) }),
    valueText: t(`settings.state.${kind}`),
    subText: t(needs ? "settings.overview.tile.usher.needs" : ready ? "settings.overview.tile.usher.ready" : "settings.overview.tile.usher.busy"),
    tab: "usher",
  };
}

function uploadsTile(state: SettingsState, t: Translate, separator: string): Tile {
  const roots = state.uploadRoots?.roots;
  if (roots === undefined) {
    return { id: "uploads", state: "info", valueText: t("settings.overview.tile.unknown"), subText: t("settings.overview.tile.helperNeeded"), tab: "sites" };
  }
  return {
    id: "uploads",
    state: roots.length > 0 ? "ok" : "info",
    valueText: t(roots.length === 1 ? "settings.overview.tile.uploads.countOne" : "settings.overview.tile.uploads.count", { count: roots.length }),
    // 047 acceptance: a full path cut by an ellipsis never showed the folder's name; the name is its last segment.
    ...(roots.length > 0 ? { subText: roots.map(folderName).join(separator), subTitle: roots.join("\n") } : { subText: t("settings.overview.tile.uploads.none") }),
    tab: "sites",
  };
}

/** The last segment of a Windows or POSIX path, a trailing separator ignored; the path itself when it has none. */
function folderName(path: string): string {
  const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
  return segments.at(-1) ?? path;
}

function skillsTile(skills: readonly AgentSkillState[] | undefined, t: Translate): Tile {
  if (skills === undefined) {
    return { id: "skills", state: "info", valueText: t("settings.overview.tile.unknown"), subText: t("settings.overview.tile.helperNeeded"), tab: "outside" };
  }
  // 047 acceptance: "<location>: <state>" per folder needed three lines of a tile at 800 px. The value says the
  // state; the sub-line names the folders in that state (the tab lists every folder with its own).
  const named = (state: AgentSkillState["state"]): string =>
    skills
      .filter((skill) => skill.state === state)
      .map((skill) => t(`settings.skill.location.${skill.location}`))
      .join(t("settings.overview.separator"));
  const updates = skills.filter((skill) => skill.state === "update-available").length;
  const other = skills.find((skill) => skill.state !== "up-to-date");
  if (updates > 0) {
    return {
      id: "skills",
      state: "attention",
      severity: "warning",
      valueText: t("settings.overview.tile.skills.updates", { count: updates }),
      subText: named("update-available"),
      tab: "outside",
    };
  }
  const shown = other?.state ?? "up-to-date";
  return {
    id: "skills",
    state: other === undefined ? "ok" : "info",
    valueText: t(`settings.skill.state.${shown}`),
    subText: named(shown),
    tab: "outside",
  };
}
