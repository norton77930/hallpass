import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsState } from "@hallpass/contracts";
import { mcpSetupTexts } from "../src/ui-shared/mcp-setup.js";
import { NOW, renderSettings, ui, withAgent } from "./fixtures/settings-harness.js";
import { prototypeAState } from "./fixtures/settings-prototype-a.js";

/**
 * 047 FR-694, FR-688, FR-689, D-047-6: the MCP setup actions in Connection & diagnostics and in the Outside
 * agents empty state (copy the installer's texts, confirm in place, say a refusal, fall back without a
 * location), and the next-step sentence of every empty list.
 */
const SHEET = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/settings/settings.css"), "utf8");
const PATH = "C:\\Hallpass\\host\\mcp-server.js";
const TEXTS = mcpSetupTexts(PATH);

const withPath = (state: SettingsState = prototypeAState(NOW)): SettingsState => ({ ...state, diagnostics: { mcpServerPath: PATH } });
const body = (container: HTMLElement, section: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-section-body="${section}"]`);
  if (found === null) throw new Error(`no ${section} body`);
  return found;
};

describe("047 McpSetupActions", () => {
  const written: string[] = [];
  let refuse = false;
  beforeEach(() => {
    written.length = 0;
    refuse = false;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          if (refuse) throw new Error("denied");
          written.push(text);
        }),
      },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("copies the Claude Code command and the definition the installers print, confirming in place", async () => {
    const { container } = renderSettings({ route: "connection", state: withPath() });
    const claude = container.querySelector<HTMLButtonElement>('[data-section-body=connection] [data-mcp-setup="claude"]')!;
    const definition = container.querySelector<HTMLButtonElement>('[data-section-body=connection] [data-mcp-setup="definition"]')!;
    expect(claude.textContent).toBe(ui("settings.mcpSetup.copyClaude"));
    expect(claude.classList.contains("primary")).toBe(true);
    expect(definition.textContent).toBe(ui("settings.mcpSetup.copyDefinition"));
    expect(definition.classList.contains("primary")).toBe(false);
    await act(async () => {
      fireEvent.click(claude);
    });
    expect(written).toEqual([TEXTS.claudeCode]);
    expect(claude.textContent).toBe(ui("settings.mcpSetup.copied"));
    await act(async () => {
      fireEvent.click(definition);
    });
    expect(written).toEqual([TEXTS.claudeCode, TEXTS.definition]);
    expect(definition.textContent).toBe(ui("settings.mcpSetup.copied"));
    expect(claude.textContent).toBe(ui("settings.mcpSetup.copyClaude"));
  });

  it("says a refused clipboard and shows both texts to copy by hand", async () => {
    refuse = true;
    const { container } = renderSettings({ route: "connection", state: withPath() });
    await act(async () => {
      fireEvent.click(container.querySelector<HTMLButtonElement>('[data-mcp-setup="claude"]')!);
    });
    expect(screen.getByRole("alert").textContent).toBe(ui("settings.mcpSetup.copyFailed"));
    expect(screen.getByText(TEXTS.claudeCode)).toBeTruthy();
    expect(screen.getByText(TEXTS.definition)).toBeTruthy();
  });

  it("says to run the installer when no location was ever reported", () => {
    const { container } = renderSettings({ route: "connection" });
    const connection = body(container, "connection");
    expect(connection.querySelector('[data-mcp-setup="claude"]')).toBeNull();
    expect(connection.querySelector('[data-mcp-setup="unknown"]')?.textContent).toBe(ui("settings.mcpSetup.unknown"));
  });

  it("appears in the Outside agents empty state, and not beside paired agents", () => {
    const empty = renderSettings({ route: "outside", state: withPath({ ...prototypeAState(NOW), paired: [] }) });
    const outside = body(empty.container, "outside");
    expect(outside.textContent).toContain(ui("settings.outside.none"));
    expect(outside.textContent).toContain(ui("settings.outside.empty.next"));
    expect(outside.querySelector('[data-mcp-setup="claude"]')).not.toBeNull();
    empty.unmount();
    const paired = renderSettings({ route: "outside", state: withPath() });
    expect(body(paired.container, "outside").querySelector("[data-mcp-setup]")).toBeNull();
  });

  it("keeps the diagnostics copy free of the location", async () => {
    const { container } = renderSettings({ route: "connection", state: withPath() });
    await act(async () => {
      fireEvent.click(within(body(container, "connection")).getByRole("button", { name: ui("settings.connection.copy") }));
    });
    expect(written).toHaveLength(1);
    expect(written[0]).not.toContain("mcp-server");
    expect(written[0]).not.toMatch(/C:\\/u);
  });
});

describe("047 FR-689 every empty list says its next step", () => {
  it("no site", () => {
    renderSettings({ route: "sites", state: { ...prototypeAState(NOW), sites: [] } });
    expect(screen.getByText(ui("settings.sites.empty"))).toBeTruthy();
    expect(screen.getByText(ui("settings.sites.empty.next"))).toBeTruthy();
  });

  it("no upload folder", () => {
    const state = prototypeAState(NOW);
    renderSettings({ route: "sites", state: { ...state, uploadRoots: { ...state.uploadRoots!, roots: [] } } });
    expect(screen.getByText(ui("settings.uploads.empty"))).toBeTruthy();
    expect(screen.getByText(ui("settings.uploads.empty.next"))).toBeTruthy();
  });

  it("no browser", () => {
    const { browser: _gone, ...state } = prototypeAState(NOW);
    renderSettings({ route: "connection", state: { ...state, browsers: [] } });
    expect(screen.getByText(ui("settings.connection.browsers.empty"))).toBeTruthy();
    expect(screen.getByText(ui("settings.connection.browsers.empty.next"))).toBeTruthy();
  });

  it("no outside agent (with the connect action)", () => {
    const { container } = renderSettings({ route: "outside", state: { ...prototypeAState(NOW), paired: [] } });
    expect(screen.getByText(ui("settings.outside.empty.next"))).toBeTruthy();
    // Without a reported location, the connect action is the run-the-installer sentence (FR-688).
    expect(body(container, "outside").querySelector('[data-mcp-setup="unknown"]')).not.toBeNull();
  });

  it("Usher not downloaded: its card says the download and offers it", () => {
    const state = withAgent(prototypeAState(NOW), "usher", (entry) => ({ ...entry, availability: "needs-install" }));
    const { container } = renderSettings({ route: "usher", state });
    const card = container.querySelector<HTMLElement>('[data-agent="usher"]')!;
    // "Not installed. Press Download and install" - the sentence before the size and the estimate.
    expect(card.textContent).toContain(ui("settings.note.notInstalled").split(";")[0]);
    expect(within(card).getByRole("button", { name: /Download and install/u })).toBeTruthy();
  });

  it("never keeps an empty-state line on one line (no nowrap), and never cuts a tile's sub-line", () => {
    for (const rule of SHEET.match(/\.settings-page \.empty[^{]*\{[^}]*\}/gu) ?? []) expect(rule).not.toMatch(/nowrap/u);
    // 047-final3: a two-line clamp cut the Outside agents tile's next-step sentence at 800 px ("…use this…").
    const sub = SHEET.match(/\.ov-tile-sub\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(sub).not.toMatch(/line-clamp/u);
    expect(sub).not.toMatch(/overflow:\s*hidden/u);
    expect(sub).not.toMatch(/text-overflow/u);
  });
});
