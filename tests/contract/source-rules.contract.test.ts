import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source rules that used to live only as prose in CLAUDE.md / REVIEW.md / CONTRIBUTING.md.
 *
 * Each rule is a pure function over `{ path, text }` files (paths relative to the repository root,
 * forward slashes) that returns one line per violation. Each `describe` runs the rule on the real tree
 * (expecting none) and on a seeded snippet (expecting it to be reported), so a rule that silently
 * stopped matching anything would fail here rather than pass for ever.
 */

type SourceFile = { path: string; text: string };

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SKIPPED_DIRS = new Set(["node_modules", "dist", ".git"]);

const tree = new Map<string, SourceFile[]>();

/** Every file under `dir` (relative to the root) with one of `extensions`; read once per directory. */
function filesUnder(dir: string, extensions: readonly string[]): SourceFile[] {
  const key = `${dir}|${extensions.join(",")}`;
  const cached = tree.get(key);
  if (cached !== undefined) return cached;
  const out: SourceFile[] = [];
  const visit = (relative: string): void => {
    for (const entry of readdirSync(join(repoRoot, relative), { withFileTypes: true })) {
      const next = posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) visit(next);
      } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
        out.push({ path: next, text: readFileSync(join(repoRoot, next), "utf8") });
      }
    }
  };
  visit(dir);
  tree.set(key, out);
  return out;
}

/** Direct children only (no recursion) of `dir`. */
function filesIn(dir: string, extensions: readonly string[]): SourceFile[] {
  return filesUnder(dir, extensions).filter((file) => posix.dirname(file.path) === dir);
}

const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

/**
 * `text` with comments blanked out (newlines kept, so line numbers survive). Quotes are tracked so
 * that `//` inside a string such as a URL is not taken for a comment.
 */
function stripComments(text: string): string {
  let out = "";
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    const next = text[i + 1];
    if (quote !== undefined) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        i += 1;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
    } else {
      if (char === '"' || char === "'" || char === "`") quote = char;
      out += char;
    }
  }
  return out;
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split("\n").length;

// ---------------------------------------------------------------------------------------------
// 1. Files Node runs directly under --experimental-strip-types
// ---------------------------------------------------------------------------------------------

/**
 * Node does not map a `.js` specifier onto a sibling `.ts`: typecheck and vitest accept it, and the
 * mistake only surfaces when the gate's webServer exits at startup. A relative `.js` specifier is a
 * violation when no real `.js` file is there but a `.ts` is.
 */
export function stripTypesImportViolations(
  files: readonly SourceFile[],
  fileExists: (path: string) => boolean = (path) => existsSync(join(repoRoot, path)),
): string[] {
  const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']*\.js)["']/g;
  const violations: string[] = [];
  for (const file of files) {
    const text = stripComments(file.text);
    for (const match of text.matchAll(specifier)) {
      const target = posix.normalize(posix.join(posix.dirname(file.path), match[1] as string));
      if (!fileExists(target) && fileExists(target.replace(/\.js$/, ".ts"))) {
        violations.push(`${file.path}:${lineOf(text, match.index)}: ${match[1]} has no .js file, only a .ts sibling`);
      }
    }
  }
  return violations;
}

/**
 * Harness files that only the Playwright specs load. Playwright resolves a `.js` specifier to its
 * `.ts` source, so Node never runs these files itself. A file leaves this list when a script or a
 * webServer starts it.
 */
const LOADED_ONLY_BY_PLAYWRIGHT = new Set(["tests/harness/elicitation-mcp-client.ts"]);

function stripTypesFiles(): SourceFile[] {
  return [
    ...filesIn("scripts", [".ts"]),
    ...filesIn("apps/extension/scripts", [".ts"]),
    ...filesIn("tests/harness", [".ts"]),
    ...filesIn("tests/release", [".ts"]),
    ...filesUnder("tests/acceptance", ["/run.ts"]).filter((file) => /^tests\/acceptance\/probe-[^/]+\/run\.ts$/.test(file.path)),
  ].filter((file) => !isTestFile(file.path) && !file.path.endsWith(".d.ts") && !LOADED_ONLY_BY_PLAYWRIGHT.has(file.path));
}

describe("strip-types entry points import only what Node can resolve", () => {
  it("has no .js specifier that exists only as a .ts file", () => {
    const files = stripTypesFiles();
    expect(files.length, "the rule must see the scripts it governs").toBeGreaterThan(5);
    expect(stripTypesImportViolations(files)).toEqual([]);
  });

  it("still allows a .js specifier backed by a real .js file", () => {
    const files = stripTypesFiles();
    expect(files.some((file) => file.path === "tests/release/run-p1-matrix.ts")).toBe(true);
    expect(existsSync(join(repoRoot, "tests/release/release-environment.js"))).toBe(true);
  });

  it("reports a .js specifier whose target is only a .ts file", () => {
    const seeded = [{ path: "scripts/seed.ts", text: 'import { a } from "./helper.js";\n' }];
    const exists = (path: string): boolean => path === "scripts/helper.ts";
    expect(stripTypesImportViolations(seeded, exists)).toHaveLength(1);
    expect(stripTypesImportViolations(seeded, (path) => path !== "scripts/helper.js")).toHaveLength(1);
    expect(stripTypesImportViolations(seeded, () => true)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. All-frames injections go through executeInAllFrames
// ---------------------------------------------------------------------------------------------

const ALL_FRAMES_WRAPPER = "apps/extension/src/chrome-adapters/all-frames.ts";

/** The text of the parenthesised arguments that open at `open` (the index of the `(`), or the rest of the text. */
function callArguments(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

/**
 * `chrome.scripting.executeScript` with `allFrames: true` waits on every frame, and a lazy frame
 * keeps it pending for ever; `executeInAllFrames` bounds it. Only that wrapper may make the bare call.
 */
export function allFramesViolations(files: readonly SourceFile[]): string[] {
  const call = /\bscripting\s*\.\s*executeScript\s*\(/g;
  const violations: string[] = [];
  for (const file of files) {
    if (file.path === ALL_FRAMES_WRAPPER) continue;
    const text = stripComments(file.text);
    for (const match of text.matchAll(call)) {
      const args = callArguments(text, match.index + match[0].length - 1);
      if (!/\ballFrames\s*:\s*true\b/.test(args)) continue;
      if (/\bexecuteInAllFrames\s*\(\s*$/.test(text.slice(0, match.index))) continue;
      violations.push(`${file.path}:${lineOf(text, match.index)}: bare executeScript with allFrames: true; use executeInAllFrames`);
    }
  }
  return violations;
}

describe("an all-frames injection goes through executeInAllFrames", () => {
  it("has no bare executeScript with allFrames: true outside the wrapper", () => {
    const files = filesUnder("apps/extension/src", [".ts", ".tsx"]);
    expect(files.some((file) => file.path === ALL_FRAMES_WRAPPER)).toBe(true);
    expect(files.some((file) => /executeInAllFrames\(\{[^}]*allFrames: true/s.test(file.text))).toBe(true);
    expect(allFramesViolations(files)).toEqual([]);
  });

  it("reports a bare chrome.scripting.executeScript with allFrames: true", () => {
    const bare = [
      {
        path: "apps/extension/src/chrome-adapters/seed.ts",
        text: "await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => 1 });\n",
      },
    ];
    expect(allFramesViolations(bare)).toHaveLength(1);
  });

  it("accepts the wrapped call, a frame-scoped call and the wrapper's own file", () => {
    const fine = [
      {
        path: "apps/extension/src/chrome-adapters/seed.ts",
        text: [
          "await executeInAllFrames({ target: { tabId, allFrames: true }, func: () => 1 });",
          "await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => (1) });",
          "// chrome.scripting.executeScript({ target: { allFrames: true } })",
        ].join("\n"),
      },
      { path: ALL_FRAMES_WRAPPER, text: "chrome.scripting.executeScript({ target: { allFrames: true } });" },
    ];
    expect(allFramesViolations(fine)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Contract schemas are closed
// ---------------------------------------------------------------------------------------------

/** Lines (trimmed) that may use `z.looseObject(`, each with the file it lives in and why. */
const LOOSE_OBJECT_ALLOWED = [
  {
    path: "packages/contracts/src/agent-tools.ts",
    line: "const agentToolArgStubSchema = z.looseObject({});",
    reason: "placeholder argument schema for tools whose arguments are checked by the host, not the wire",
  },
];

/** Every wire schema is `z.strictObject`: an undeclared field is refused at the boundary. */
export function closedSchemaViolations(files: readonly SourceFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    stripComments(file.text).split("\n").forEach((line, index) => {
      const trimmed = line.trim();
      const at = `${file.path}:${index + 1}`;
      if (/\bz\s*\.\s*object\s*\(/.test(line)) violations.push(`${at}: z.object( is open; use z.strictObject(`);
      if (
        /\bz\s*\.\s*looseObject\s*\(/.test(line) &&
        !LOOSE_OBJECT_ALLOWED.some((allowed) => allowed.path === file.path && allowed.line === trimmed)
      ) {
        violations.push(`${at}: z.looseObject( is open; use z.strictObject(`);
      }
    });
  }
  return violations;
}

describe("contract schemas are closed", () => {
  it("has no z.object( and no z.looseObject( beyond the allow-listed placeholder", () => {
    const files = filesUnder("packages/contracts/src", [".ts"]).filter((file) => !isTestFile(file.path));
    expect(files.length).toBeGreaterThan(3);
    expect(closedSchemaViolations(files)).toEqual([]);
  });

  it("still finds the allow-listed placeholder where it is listed", () => {
    for (const allowed of LOOSE_OBJECT_ALLOWED) {
      const file = filesUnder("packages/contracts/src", [".ts"]).find((candidate) => candidate.path === allowed.path);
      expect(file?.text.split("\n").map((line) => line.trim())).toContain(allowed.line);
    }
  });

  it("reports z.object( and an unlisted z.looseObject(", () => {
    const seeded = [
      {
        path: "packages/contracts/src/seed.ts",
        text: "export const A = z.object({ a: z.string() });\nexport const B = z.looseObject({});\n",
      },
    ];
    expect(closedSchemaViolations(seeded)).toHaveLength(2);
    expect(closedSchemaViolations([{ path: "packages/contracts/src/seed.ts", text: "// z.object({})\nz.strictObject({})" }])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 4. packages/domain does not touch chrome.*
// ---------------------------------------------------------------------------------------------

/** `packages/domain` is pure policy with no Chrome dependency. */
export function chromeApiViolations(files: readonly SourceFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    stripComments(file.text).split("\n").forEach((line, index) => {
      if (/\bchrome\.[a-z]/.test(line)) violations.push(`${file.path}:${index + 1}: ${line.trim()}`);
    });
  }
  return violations;
}

describe("packages/domain is Chrome-free", () => {
  it("has no chrome.* API access", () => {
    const files = filesUnder("packages/domain/src", [".ts"]).filter((file) => !isTestFile(file.path));
    expect(files.length).toBeGreaterThan(3);
    expect(chromeApiViolations(files)).toEqual([]);
  });

  it("reports chrome.tabs but not a comment about it", () => {
    const seeded = [
      { path: "packages/domain/src/seed.ts", text: "// chrome.tabs is not allowed\nconst t = chrome.tabs.query({});\n" },
    ];
    expect(chromeApiViolations(seeded)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Shipped source carries no test tooling
// ---------------------------------------------------------------------------------------------

const TEST_TOOLING = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?:vitest|@playwright\/test|playwright|@hallpass\/test-kit)(?:\/[^"']*)?["']/g;

export function testToolingViolations(files: readonly SourceFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (isTestFile(file.path)) continue;
    const text = stripComments(file.text);
    for (const match of text.matchAll(TEST_TOOLING)) {
      violations.push(`${file.path}:${lineOf(text, match.index)}: ${match[0].trim()}`);
    }
  }
  return violations;
}

describe("shipped source carries no test tooling", () => {
  it("imports no test runner, browser driver or test-kit", () => {
    const files = [
      "apps/extension/src",
      "packages/contracts/src",
      "packages/domain/src",
      "packages/agent-host/src",
    ].flatMap((dir) => filesUnder(dir, [".ts", ".tsx"]));
    expect(files.length).toBeGreaterThan(50);
    expect(testToolingViolations(files)).toEqual([]);
  });

  it("reports each tool and leaves test files alone", () => {
    const text = [
      'import { it } from "vitest";',
      'import { test } from "@playwright/test";',
      'import { chromium } from "playwright";',
      'import { x } from "@hallpass/test-kit";',
      'const y = await import("@hallpass/test-kit/dist/time-scale.js");',
    ].join("\n");
    expect(testToolingViolations([{ path: "apps/extension/src/seed.ts", text }])).toHaveLength(5);
    expect(testToolingViolations([{ path: "apps/extension/src/seed.test.ts", text }])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 6. Manifest V3
// ---------------------------------------------------------------------------------------------

describe("the built manifest is Manifest V3", () => {
  it("declares manifest_version 3", () => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, "apps/extension/dist/agent/manifest.json"), "utf8")) as {
      manifest_version?: number;
    };
    expect(manifest.manifest_version).toBe(3);
  });
});
