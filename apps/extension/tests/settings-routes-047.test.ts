import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute, SETTINGS_SECTIONS, type SettingsRoute } from "../src/settings/routes.js";

/**
 * 047 FR-686, SC-307, contracts/settings-routes.md: every row of both tables - the five tabs and their
 * hashes, and the old addresses the side panel still sends - and `formatRoute` writing only new heads.
 */
describe("047 settings routes", () => {
  it("has the five tabs in order", () => {
    expect(SETTINGS_SECTIONS).toEqual(["overview", "usher", "outside", "sites", "connection"]);
  });

  describe("the tabs table", () => {
    const rows: Array<[string, SettingsRoute]> = [
      ["#overview", { section: "overview" }],
      ["#usher", { section: "usher" }],
      ["#usher/usher", { section: "usher", agent: "usher" }],
      ["#outside", { section: "outside" }],
      ["#sites", { section: "sites" }],
      ["#sites?site=https%3A%2F%2Fgithub.com", { section: "sites", site: "https://github.com" }],
      ["#connection", { section: "connection" }],
    ];
    it.each(rows)("%s parses to its tab and formats back", (hash, route) => {
      expect(parseRoute(hash)).toEqual(route);
      expect(formatRoute(route)).toBe(hash);
    });
  });

  describe("the old addresses table", () => {
    const rows: Array<[string, SettingsRoute]> = [
      ["#agents", { section: "usher" }],
      ["#agents/usher", { section: "usher", agent: "usher" }],
      ["#sites?site=https%3A%2F%2Fgithub.com", { section: "sites", site: "https://github.com" }],
      ["#sites", { section: "sites" }],
      ["#tools", { section: "usher" }],
      ["#connection", { section: "connection" }],
      ["", { section: "overview" }],
      ["#", { section: "overview" }],
      ["#nothing-here", { section: "overview" }],
      ["#agents/retired-agent", { section: "usher" }],
    ];
    it.each(rows)("%j opens %j", (hash, route) => {
      expect(parseRoute(hash)).toEqual(route);
    });

    it("writes only new heads for the routes the old addresses parse to", () => {
      for (const [hash] of rows) {
        const written = formatRoute(parseRoute(hash));
        expect(written, hash).not.toMatch(/^#(agents|tools)\b/u);
        expect(SETTINGS_SECTIONS as readonly string[]).toContain(written.slice(1).split(/[/?]/u)[0]);
      }
    });
  });
});
