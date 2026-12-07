import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * 047 FR-678, FR-679, FR-680, R-615: palette A2, and one palette in four places (037 FR-559 extended to the corner
 * card and `--header-bg`). tokens.css follows the browser's scheme; appearance.css (the panel) and settings.css (the
 * settings page) pin the owner's choice and repeat the palette on purpose (024 D-024-20); the corner card's style
 * string in content-runtime/indicator.ts repeats the tokens it uses (045). A value changed in one place and not the
 * others fails here.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), "utf8");
const TOKENS = read("../src/side-panel/agent/tokens.css");
const APPEARANCE = read("../src/side-panel/agent/appearance.css");
const SETTINGS = read("../src/settings/settings.css");
const INDICATOR = read("../src/content-runtime/indicator.ts");

/** The colour declarations of the first block that starts at `opener`. */
function colours(css: string, opener: string): Map<string, string> {
  const start = css.indexOf(opener);
  expect(start, `a block starting with ${opener}`).toBeGreaterThanOrEqual(0);
  const body = css.slice(start + opener.length, css.indexOf("}", start));
  const found = new Map<string, string>();
  for (const match of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) found.set(match[1]!, match[2]!.toLowerCase());
  return found;
}

const browserLight = colours(TOKENS, ":root {");
const browserDark = colours(TOKENS.slice(TOKENS.indexOf("@media (prefers-color-scheme: dark)")), ":root {");

const LIGHT: Record<string, string> = {
  "bg": "#f8f8fd",
  "surface": "#f0f0fa",
  "surface-2": "#e7e7f5",
  "code": "#eeeef8",
  "line": "#dfdff0",
  "line-strong": "#cdcde6",
  "line-soft": "#e8e8f4",
  "header-bg": "#ecebf8",
  "text": "#191a2b",
  "text-2": "#45475f",
  "text-3": "#5a5c76",
  "accent": "#3a3e9e",
  "accent-text": "#ffffff",
  "accent-soft": "#e4e3f6",
  "accent-line": "#c4c2ea",
  "ok": "#23703f",
  "warn": "#8f520e",
  "warn-soft": "#fbf0dc",
  "on-warn": "#ffffff",
  "danger": "#a33128",
  "danger-soft": "#fae8e5",
  "on-danger": "#ffffff",
  "focus": "#3a3e9e",
};
const DARK: Record<string, string> = {
  "bg": "#15162a",
  "surface": "#1c1d34",
  "surface-2": "#25263f",
  "code": "#1e1f37",
  // R-615: raised from the prototype's #2f3050 / #3c3d60 so a dark card's edge stays visible against the ground.
  "line": "#383a62",
  "line-strong": "#4a4c78",
  "line-soft": "#262746",
  "header-bg": "#1c1d3a",
  "text": "#ecedfa",
  "text-2": "#babcd6",
  "text-3": "#9597b5",
  "accent": "#a4a6f2",
  "accent-text": "#14152e",
  "accent-soft": "#2a2b55",
  "accent-line": "#4c4e94",
  "ok": "#7fcf96",
  "warn": "#eeb466",
  "warn-soft": "#33291a",
  "on-warn": "#14152e",
  "danger": "#f19a8f",
  "danger-soft": "#3a2022",
  "on-danger": "#14152e",
  "focus": "#a4a6f2",
};

/** The corner card's two `.wrap{...}` blocks: the light one, and the one inside the dark scheme rule. */
const cardLight = colours(INDICATOR, '".wrap{');
const cardDark = colours(INDICATOR, "(prefers-color-scheme:dark){.wrap{");
/** The tokens the card paints with that FR-678 names. */
const CARD_TOKENS = ["bg", "surface", "line-strong", "text", "text-2", "text-3", "accent", "accent-text", "ok", "warn", "warn-soft", "danger", "focus"];
/** R-615: a warning-family edge and the Stop button's text are the card's own and are not in the FR-678 table. */
const CARD_OWN: Record<string, [light: string, dark: string]> = {
  "warn-line": ["#e3c9a0", "#6b4d22"],
  "danger-text": ["#ffffff", "#3b0f0a"],
};

describe("047 palette A2", () => {
  it("gives the browser-scheme palette the FR-678 values in light and dark", () => {
    for (const [name, value] of Object.entries(LIGHT)) expect(browserLight.get(name), `light --${name}`).toBe(value);
    for (const [name, value] of Object.entries(DARK)) expect(browserDark.get(name), `dark --${name}`).toBe(value);
  });

  it.each([
    ["appearance.css", APPEARANCE],
    ["settings.css", SETTINGS],
  ])("pins every colour of tokens.css with the same value in %s (FR-679)", (_name, css) => {
    const pinnedLight = colours(css, ':root[data-theme="light"] {');
    const pinnedDark = colours(css, ':root[data-theme="dark"] {');
    for (const [name, value] of browserLight) expect(pinnedLight.get(name), `pinned light --${name}`).toBe(value);
    for (const [name, value] of browserDark) expect(pinnedDark.get(name), `pinned dark --${name}`).toBe(value);
  });

  it("carries the same value for every token the corner card uses (FR-679)", () => {
    for (const name of CARD_TOKENS) {
      expect(cardLight.get(name), `card light --${name}`).toBe(LIGHT[name]);
      expect(cardDark.get(name), `card dark --${name}`).toBe(DARK[name]);
    }
    for (const [name, [light, dark]] of Object.entries(CARD_OWN)) {
      expect(cardLight.get(name), `card light --${name}`).toBe(light);
      expect(cardDark.get(name), `card dark --${name}`).toBe(dark);
    }
    for (const name of cardLight.keys()) expect(CARD_TOKENS.includes(name) || name in CARD_OWN, `card light --${name} is a known token`).toBe(true);
  });

  it("keeps the page-edge glow equal to --accent in each theme (FR-680)", () => {
    const rgb = (hex: string): string => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ");
    const glow = (name: string): string | undefined => new RegExp(`${name} = "([^"]+)"`).exec(INDICATOR)?.[1];
    expect(glow("GLOW_ACCENT_LIGHT")).toBe(rgb(LIGHT["accent"]!));
    expect(glow("GLOW_ACCENT_DARK")).toBe(rgb(DARK["accent"]!));
  });

  it("moves the corner card's green pulse to the A2 --ok (R-615)", () => {
    expect(INDICATOR).toContain("rgba(35,112,63,.5)");
    expect(INDICATOR).not.toContain("rgba(44,116,67");
  });
});
