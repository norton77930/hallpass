import { describe, expect, it } from "vitest";
import type { SettingsState } from "@hallpass/contracts";
import { overviewModel } from "../src/settings/overview-model.js";
import { makeTranslate } from "../src/settings/settings-text.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";

/**
 * 047 FR-685, R-617, data-model.md "Overview model": the verdict, the items in their fixed order (bridge,
 * Usher, skills with an update), informational facts that only mark their tile, and the six tiles.
 */
const NOW = new Date(2026, 9, 24, 12, 0, 0);
const t = makeTranslate("en-US");
const nameOf = (agent: string): string => (agent === "usher" ? "Usher" : agent);
const model = (state: SettingsState) => overviewModel(state, t, nameOf);
const base = (): SettingsState => prototypeAState(NOW);

const withUsher = (state: SettingsState, availability: SettingsState["agents"][number]["availability"]): SettingsState => ({
  ...state,
  agents: state.agents.map((entry) => ({ ...entry, availability })),
});

const skills = (claude: string, agents: string): SettingsState["skills"] =>
  [
    { location: "claude-code", state: claude, folder: "%USERPROFILE%\\.claude\\skills\\hallpass" },
    { location: "agents", state: agents, folder: "%USERPROFILE%\\.agents\\skills\\hallpass" },
  ] as SettingsState["skills"];

describe("047 overview model", () => {
  it("is fine with nothing to do", () => {
    const overview = model({ ...base(), skills: skills("up-to-date", "up-to-date") });
    expect(overview.verdict).toBe("fine");
    expect(overview.items).toEqual([]);
  });

  it("lists bridge, Usher and each skill with an update, in that order", () => {
    const state: SettingsState = {
      ...withUsher(base(), "needs-install"),
      bridge: "disconnected",
      skills: skills("update-available", "update-available"),
    };
    const overview = model(state);
    expect(overview.verdict).toBe("attention");
    expect(overview.items.map((item) => [item.id, item.severity, item.tab])).toEqual([
      ["bridge", "error", "connection"],
      ["usher", "warning", "usher"],
      ["skill-claude-code", "warning", "outside"],
      ["skill-agents", "warning", "outside"],
    ]);
    // An item opens the tab with the fix; Usher's opens its card.
    expect(overview.items[1]?.agent).toBe("usher");
    expect(overview.items[2]?.params).toMatchObject({ location: t("settings.skill.location.claude-code") });
  });

  it("says a helper too old as a warning, and each of Usher's three kinds", () => {
    const old = model({ ...base(), versions: { extension: "0.31.1", host: "0.30.0", match: false } });
    expect(old.items.map((item) => [item.id, item.severity])).toEqual([["bridge", "warning"]]);
    expect(old.items[0]?.titleKey).not.toBe(model({ ...base(), bridge: "disconnected" }).items[0]?.titleKey);
    const kinds = (["needs-install", "missing", "needs-sign-in"] as const).map((availability) => model(withUsher(base(), availability)).items[0]?.titleKey);
    expect(new Set(kinds).size).toBe(3);
    // Downloading, checking and ready are not things the owner must do.
    for (const availability of ["checking", "ready"] as const) expect(model(withUsher(base(), availability)).items).toEqual([]);
  });

  it("does not count informational facts: no outside agent, no site, no upload folder, skills not installed", () => {
    const state = base();
    const overview = model({
      ...state,
      paired: [],
      sites: [],
      uploadRoots: { ...state.uploadRoots!, roots: [] },
      skills: skills("not-installed", "not-installed"),
    });
    expect(overview.verdict).toBe("fine");
    expect(overview.items).toEqual([]);
    const tile = (id: string) => overview.tiles.find((entry) => entry.id === id);
    for (const id of ["outside", "sites", "uploads", "skills"]) expect(tile(id)?.state, id).toBe("info");
    expect(tile("outside")?.subText).toBe(t("settings.overview.tile.outside.none"));
    expect(tile("sites")?.subText).toBe(t("settings.overview.tile.sites.none"));
    expect(tile("uploads")?.subText).toBe(t("settings.overview.tile.uploads.none"));
  });

  it("has the six tiles with their counts, the sites mode breakdown and the tab each opens", () => {
    const overview = model({ ...base(), skills: skills("update-available", "up-to-date") });
    expect(overview.tiles.map((tile) => [tile.id, tile.tab])).toEqual([
      ["connection", "connection"],
      ["usher", "usher"],
      ["outside", "outside"],
      ["sites", "sites"],
      ["uploads", "sites"],
      ["skills", "outside"],
    ]);
    const byId = Object.fromEntries(overview.tiles.map((tile) => [tile.id, tile]));
    expect(byId.connection).toMatchObject({ state: "ok", valueText: t("settings.connection.helperConnected") });
    expect(byId.connection?.subText).toContain("0.16.0");
    expect(byId.usher).toMatchObject({ state: "ok", valueText: t("settings.state.ready") });
    expect(byId.outside).toMatchObject({ state: "ok", valueText: t("settings.overview.tile.outside.count", { count: 2 }) });
    expect(byId.outside?.subText).toContain("Claude Code");
    expect(byId.outside?.subText).toContain("Codex CLI");
    expect(byId.sites).toMatchObject({
      state: "ok",
      valueText: t("settings.nav.siteCount", { count: 3 }),
      subText: t("settings.overview.tile.sites.breakdown", { ask: 1, plan: 1, skip: 1 }),
    });
    expect(byId.uploads).toMatchObject({ state: "ok", valueText: t("settings.overview.tile.uploads.count", { count: 2 }) });
    expect(byId.skills).toMatchObject({ state: "attention", valueText: t("settings.overview.tile.skills.updates", { count: 1 }) });
  });

  it("marks the connection tile as an error when the helper is not connected", () => {
    const tile = model({ ...base(), bridge: "disconnected" }).tiles[0];
    expect(tile).toMatchObject({ id: "connection", state: "attention", severity: "error", valueText: t("settings.connection.helperNotConnected") });
  });

  it("uses the singular for one site and one folder", () => {
    const state = base();
    const overview = model({ ...state, sites: state.sites.slice(0, 1), uploadRoots: { ...state.uploadRoots!, roots: state.uploadRoots!.roots.slice(0, 1) } });
    expect(overview.tiles.find((tile) => tile.id === "sites")?.valueText).toBe(t("settings.nav.siteCountOne", { count: 1 }));
    expect(overview.tiles.find((tile) => tile.id === "uploads")?.valueText).toBe(t("settings.overview.tile.uploads.countOne", { count: 1 }));
  });

  it("names each upload folder by its last path segment and keeps the full paths for the tile's title", () => {
    // 047 acceptance (047-final2/retheme-settings-overview-en-light): the full path, cut by an ellipsis,
    // never showed the folder's name. Windows and POSIX separators, with or without a trailing one.
    const state = base();
    const roots = ["D:\\Work\\billing\\invoices", "/home/me/receipts/", "C:\\Scans\\"];
    const tile = model({ ...state, uploadRoots: { ...state.uploadRoots!, roots } }).tiles.find((entry) => entry.id === "uploads");
    expect(tile?.subText).toBe(["invoices", "receipts", "Scans"].join(t("settings.overview.separator")));
    expect(tile?.subTitle).toBe(roots.join("\n"));
    const none = model({ ...state, uploadRoots: { ...state.uploadRoots!, roots: [] } }).tiles.find((entry) => entry.id === "uploads");
    expect(none?.subTitle).toBeUndefined();
  });

  it("names on the skills tile only the folders in the state its value says, so it fits two lines", () => {
    // 047 acceptance (047-final2, 800 px): "Claude Code: Update available; Codex and other agents: Update…"
    // needed three lines of a tile and was cut. The value says the state; the line names where.
    const both = model({ ...base(), skills: skills("update-available", "update-available") }).tiles.find((tile) => tile.id === "skills");
    expect(both?.subText).toBe(["Claude Code", "Codex and other agents"].join(t("settings.overview.separator")));
    const one = model({ ...base(), skills: skills("up-to-date", "update-available") }).tiles.find((tile) => tile.id === "skills");
    expect(one?.subText).toBe("Codex and other agents");
    const fine = model({ ...base(), skills: skills("up-to-date", "up-to-date") }).tiles.find((tile) => tile.id === "skills");
    expect(fine).toMatchObject({ valueText: t("settings.skill.state.up-to-date"), subText: ["Claude Code", "Codex and other agents"].join(t("settings.overview.separator")) });
    const missing = model({ ...base(), skills: skills("not-installed", "up-to-date") }).tiles.find((tile) => tile.id === "skills");
    expect(missing).toMatchObject({ valueText: t("settings.skill.state.not-installed"), subText: "Claude Code" });
    const zh = overviewModel({ ...base(), skills: skills("update-available", "update-available") }, makeTranslate("zh-TW"), nameOf).tiles.find((tile) => tile.id === "skills");
    expect(zh?.subText).toBe("Claude Code、Codex 和其他代理");
  });
});
