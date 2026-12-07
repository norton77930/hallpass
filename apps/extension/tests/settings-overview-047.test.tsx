import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SettingsState } from "@hallpass/contracts";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";

/**
 * 047 FR-683, FR-685, D-047-4, contracts/settings-routes.md: the tab shell and the Overview - the page opens
 * on the Overview, the verdict, a row per item with one primary button that opens its tab, a dot on a tab
 * with a pending item, and the new data handles.
 */
const TABS = ["overview", "usher", "outside", "sites", "connection"] as const;

const skills = (claude: string): SettingsState["skills"] =>
  [
    { location: "claude-code", state: claude, folder: "%USERPROFILE%\\.claude\\skills\\hallpass" },
    { location: "agents", state: "up-to-date", folder: "%USERPROFILE%\\.agents\\skills\\hallpass" },
  ] as SettingsState["skills"];

/** Usher not downloaded and the Claude Code skill out of date: two things need the owner. */
const needing = (): SettingsState => ({
  ...withAgent(prototypeAState(NOW), "usher", (entry) => ({ ...entry, availability: "needs-install" })),
  skills: skills("update-available"),
});

const tab = (container: HTMLElement, id: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-settings-tab="${id}"]`);
  if (found === null) throw new Error(`no tab ${id}`);
  return found;
};

describe("047 the tab shell", () => {
  it("opens on the Overview for an empty or unknown address", () => {
    for (const route of ["", "nothing-here"]) {
      const { container, unmount } = renderSettings({ route });
      expect(tab(container, "overview").getAttribute("aria-current")).toBe("page");
      expect(container.querySelector("[data-overview-verdict]")).not.toBeNull();
      unmount();
    }
  });

  it("has the five tabs in order, named in both languages, keyboard reachable", () => {
    for (const language of ["en-US", "zh-TW"] as const) {
      const { container, unmount } = renderSettings({ route: "", appearance: { theme: "system", language } });
      const nav = screen.getByRole("navigation", { name: ui("settings.nav.label", {}, language) });
      const tabs = [...nav.querySelectorAll<HTMLElement>("[data-settings-tab]")];
      expect(tabs.map((element) => element.dataset.settingsTab)).toEqual([...TABS]);
      expect(tabs.map((element) => element.tagName)).toEqual(TABS.map(() => "BUTTON"));
      for (const id of TABS) expect(tab(container, id).textContent).toContain(ui(`settings.tabs.${id}`, {}, language));
      unmount();
    }
    expect(ui("settings.tabs.usher", {}, "zh-TW")).toBe("側欄 Usher");
    expect(ui("settings.tabs.connection")).toBe("Connection & diagnostics");
  });

  it("opens a tab when it is pressed, and moves the reader to its heading", () => {
    const { container, routes } = renderSettings({ route: "" });
    fireEvent.click(tab(container, "sites"));
    expect(routes.at(-1)).toEqual({ section: "sites" });
    expect(tab(container, "sites").getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: ui("settings.tabs.sites") }));
  });

  it("shows the bridge pill in the top bar, and no theme or language select there", () => {
    const { container } = renderSettings({ route: "" });
    const top = container.querySelector<HTMLElement>("header.top")!;
    expect(top.querySelector("[data-bridge-pill]")?.textContent).toContain(ui("settings.connection.helperConnected"));
    expect(top.querySelector("select")).toBeNull();
  });

  it("puts a dot on a tab that has a pending item, and only there", () => {
    const { container, project } = renderSettings({ route: "", state: { ...prototypeAState(NOW), skills: skills("update-available") } });
    const dotted = (): string[] => TABS.filter((id) => tab(container, id).querySelector(".tab-dot") !== null);
    expect(dotted()).toEqual(["outside"]);
    expect(tab(container, "outside").querySelector(".sr-only")?.textContent).toContain(ui("settings.tabs.pending"));
    project({ ...needing(), bridge: "disconnected" });
    expect(dotted()).toEqual(["usher", "outside", "connection"]);
    project(prototypeAState(NOW));
    expect(dotted()).toEqual([]);
  });
});

describe("047 the Overview", () => {
  it("says everything is fine when nothing needs the owner, and shows the six tiles", () => {
    const { container } = renderSettings({ route: "overview" });
    const verdict = container.querySelector<HTMLElement>("[data-overview-verdict]")!;
    expect(verdict.dataset.overviewVerdict).toBe("fine");
    expect(within(verdict).getByRole("heading", { level: 2 }).textContent).toBe(ui("settings.overview.verdict.fine"));
    expect(container.querySelectorAll("[data-overview-item]")).toHaveLength(0);
    expect([...container.querySelectorAll<HTMLElement>("[data-overview-tile]")].map((tile) => tile.dataset.overviewTile)).toEqual([
      "connection",
      "usher",
      "outside",
      "sites",
      "uploads",
      "skills",
    ]);
    // A tile states its area in a word or a count.
    const sites = container.querySelector<HTMLElement>('[data-overview-tile="sites"]')!;
    expect(sites.textContent).toContain(ui("settings.nav.siteCount", { count: 3 }));
    expect(sites.textContent).toContain(ui("settings.overview.tile.sites.breakdown", { ask: 1, plan: 1, skip: 1 }));
  });

  it("lists what needs the owner, with one primary button, the first row's", () => {
    const { container } = renderSettings({ route: "overview", state: needing() });
    const verdict = container.querySelector<HTMLElement>("[data-overview-verdict]")!;
    expect(verdict.dataset.overviewVerdict).toBe("attention");
    expect(within(verdict).getByRole("heading", { level: 2 }).textContent).toBe(ui("settings.overview.verdict.many", { count: 2 }));
    const rows = [...container.querySelectorAll<HTMLElement>("[data-overview-item]")];
    expect(rows.map((row) => row.dataset.overviewItem)).toEqual(["usher", "skill-claude-code"]);
    expect(rows[0]!.textContent).toContain(ui("settings.overview.item.download.title", { agent: "Usher" }));
    expect(rows[1]!.textContent).toContain(ui("settings.overview.item.skill.title", { location: ui("settings.skill.location.claude-code") }));
    const primaries = container.querySelectorAll("[data-section-body=overview] button.primary");
    expect(primaries).toHaveLength(1);
    expect(rows[0]!.contains(primaries[0]!)).toBe(true);
  });

  it("says one thing in the singular", () => {
    const { container } = renderSettings({ route: "overview", state: { ...prototypeAState(NOW), skills: skills("update-available") } });
    expect(within(container.querySelector<HTMLElement>("[data-overview-verdict]")!).getByRole("heading", { level: 2 }).textContent).toBe(
      ui("settings.overview.verdict.one"),
    );
  });

  it("opens the tab holding the fix from a row's button, Usher's with its card", () => {
    const { container, routes } = renderSettings({ route: "overview", state: needing() });
    const row = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-overview-item="${id}"]`)!;
    fireEvent.click(within(row("skill-claude-code")).getByRole("button", { name: ui("settings.overview.item.skill.action") }));
    expect(routes.at(-1)).toEqual({ section: "outside" });
    expect(tab(container, "outside").getAttribute("aria-current")).toBe("page");
    fireEvent.click(tab(container, "overview"));
    fireEvent.click(within(row("usher")).getByRole("button", { name: ui("settings.overview.item.download.action") }));
    expect(routes.at(-1)).toEqual({ section: "usher", agent: "usher" });
    expect(container.querySelector('[data-agent="usher"]')).not.toBeNull();
  });

  it("opens a tile's tab when the tile is pressed", () => {
    const { container, routes } = renderSettings({ route: "overview" });
    fireEvent.click(container.querySelector<HTMLElement>('[data-overview-tile="uploads"]')!);
    expect(routes.at(-1)).toEqual({ section: "sites" });
    fireEvent.click(tab(container, "overview"));
    fireEvent.click(container.querySelector<HTMLElement>('[data-overview-tile="skills"]')!);
    expect(routes.at(-1)).toEqual({ section: "outside" });
  });

  it("marks an informational tile without counting it, in no warning colour", () => {
    const state = prototypeAState(NOW);
    const { container } = renderSettings({ route: "overview", state: { ...state, paired: [], sites: [] } });
    expect(container.querySelector<HTMLElement>("[data-overview-verdict]")!.dataset.overviewVerdict).toBe("fine");
    const outside = container.querySelector<HTMLElement>('[data-overview-tile="outside"]')!;
    expect(outside.dataset.state).toBe("info");
    expect(outside.querySelector(".attention-mark")).toBeNull();
    expect(outside.textContent).toContain(ui("settings.overview.tile.outside.none"));
  });
});

describe("047 acceptance fixes on the settings page", () => {
  it("marks a skill with an update on the Outside agents tab with the same badge as its Overview row", () => {
    // FR-684, S3: one badge marks every "needs the owner" item. 047-final2 showed the Overview row badged
    // and the same skill's row on its tab as plain text.
    const { container } = renderSettings({ route: "outside", state: needing() });
    const claude = container.querySelector<HTMLElement>('[data-section="agent-skill"] [data-location="claude-code"]')!;
    const mark = claude.querySelector<HTMLElement>(".skill-state .attention-mark");
    expect(mark?.dataset.severity).toBe("warning");
    expect(claude.querySelector(".skill-state")?.textContent).toContain(ui("settings.skill.state.update-available"));
    // An up-to-date skill needs nothing.
    expect(container.querySelector('[data-section="agent-skill"] [data-location="agents"] .attention-mark')).toBeNull();
  });

  it("names the upload folders on their tile and keeps each full path in its title", () => {
    const { container } = renderSettings({ route: "overview" });
    const sub = container.querySelector<HTMLElement>('[data-overview-tile="uploads"] .ov-tile-sub')!;
    expect(sub.textContent).toBe(["shared-assets", "test-fixtures"].join(ui("settings.overview.separator")));
    expect(sub.getAttribute("title")).toBe("D:\\Projects\\shared-assets\nD:\\Projects\\test-fixtures");
  });

  it("wraps a tile's sub-line at the text's own spaces and punctuation, never inside a zh word", () => {
    // 047-final2: the skills tile read "有更/新" in zh. keep-all leaves CJK runs whole and breaks at spaces and
    // punctuation; break-word only splits a run that cannot fit a line at all. jsdom cannot lay out.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../src/settings/settings.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const sub = css.match(/\.settings-page \.ov-tile-sub\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(sub).toMatch(/word-break:\s*keep-all/);
    expect(sub).toMatch(/overflow-wrap:\s*break-word/);
  });
});
