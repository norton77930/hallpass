import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AttentionMark } from "../src/ui-shared/AttentionMark.js";
import { Mark } from "../src/settings/parts.js";

/**
 * 047 FR-684, R-616: one attention badge for the panel and the settings page. A 16 px round disc with a "!" in
 * `--on-warn` / `--on-danger` on `--warn` / `--danger`; the text beside it names the problem, so without a label
 * the badge is decoration.
 */

const SHEET = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/ui-shared/attention.css"), "utf8");

afterEach(cleanup);

describe("AttentionMark (R-616)", () => {
  it.each(["warning", "error"] as const)("renders a round badge with a ! for severity %s", (severity) => {
    const { container } = render(<AttentionMark severity={severity} />);
    const badge = container.querySelector<HTMLElement>(".attention-mark");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("!");
    expect(badge?.getAttribute("data-severity")).toBe(severity);
    // Decoration while the text beside it names the problem.
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
  });

  it("names itself to assistive technology when given a label", () => {
    const { getByRole } = render(<AttentionMark severity="warning" label="Waiting for you" />);
    const badge = getByRole("img", { name: "Waiting for you" });
    expect(badge.getAttribute("aria-hidden")).toBeNull();
  });

  it("is 16 px and round, with the filled warn / danger grounds and their glyph colours", () => {
    expect(SHEET).toMatch(/\.attention-mark\s*\{[^}]*width:\s*16px/);
    expect(SHEET).toMatch(/\.attention-mark\s*\{[^}]*height:\s*16px/);
    expect(SHEET).toMatch(/\.attention-mark\s*\{[^}]*border-radius:\s*50%/);
    expect(SHEET).toMatch(/\.attention-mark\[data-severity="warning"\]\s*\{[^}]*background:\s*var\(--warn\)[^}]*color:\s*var\(--on-warn\)/);
    expect(SHEET).toMatch(/\.attention-mark\[data-severity="error"\]\s*\{[^}]*background:\s*var\(--danger\)[^}]*color:\s*var\(--on-danger\)/);
  });
});

describe("the settings Mark (R-616)", () => {
  it.each([
    ["warn", "warning"],
    ["bad", "error"],
  ] as const)("renders AttentionMark for kind %s", (kind, severity) => {
    const { container } = render(<Mark kind={kind} />);
    const badge = container.querySelector(".attention-mark");
    expect(badge?.getAttribute("data-severity")).toBe(severity);
    expect(badge?.textContent).toBe("!");
  });

  it.each(["ok", "muted"] as const)("keeps the quiet glyph for kind %s", (kind) => {
    const { container } = render(<Mark kind={kind} />);
    expect(container.querySelector(".attention-mark")).toBeNull();
    const quiet = container.querySelector(`.mark.${kind}`);
    expect(quiet?.getAttribute("aria-hidden")).toBe("true");
    expect(quiet?.textContent).toBe(kind === "ok" ? "✓" : "–");
  });
});
