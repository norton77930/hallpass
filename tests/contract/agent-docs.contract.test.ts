import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AGENT_HOST_PERMISSIONS, AGENT_PROFILE_PERMISSIONS } from "../../apps/extension/src/build-config.js";

/**
 * Facts the agent-facing docs (CLAUDE.md, REVIEW.md, CONTRIBUTING.md) state, checked against the tree
 * so that a rename or a deleted file cannot leave them describing something that is gone.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const read = (path: string): string => readFileSync(join(repoRoot, path), "utf8");

// ---------------------------------------------------------------------------------------------
// Paths named in the docs exist
// ---------------------------------------------------------------------------------------------

const DOCS = ["CLAUDE.md", "REVIEW.md", "CONTRIBUTING.md"] as const;

const WALKED_DIRS = ["apps", "packages", "tests", "scripts", "docs", "specs", ".github"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", ".git", "worktrees"]);

/** Tokens that are real paths in the docs but are not in the tree (build outputs, private or generated files). */
const ABSENT_BY_DESIGN: ReadonlyArray<{ token: string; reason: string }> = [
  { token: "apps/extension/dist/agent", reason: "build output of `npm run build`" },
  { token: ".mcp.json", reason: "private; export-ignore keeps it out of the public snapshot" },
  { token: ".scratch/", reason: "private scratch space; export-ignore keeps it out of the public snapshot" },
  { token: "test-results/", reason: "written by each Playwright run" },
];

/** Every file and directory under the walked roots (forward slashes, relative to the repository root), plus the root's own files. */
function listTree(): string[] {
  const out: string[] = [];
  const visit = (relative: string): void => {
    for (const entry of readdirSync(join(repoRoot, relative), { withFileTypes: true })) {
      const next = posix.join(relative, entry.name);
      out.push(next);
      if (entry.isDirectory() && !SKIPPED_DIRS.has(entry.name)) visit(next);
    }
  };
  for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.isFile()) out.push(entry.name);
  }
  for (const dir of WALKED_DIRS) {
    if (existsSync(join(repoRoot, dir))) {
      out.push(dir);
      visit(dir);
    }
  }
  return out;
}

const KNOWN_EXTENSIONS = /\.(?:ts|tsx|mjs|json|md|yml|ps1|sh|txt)$/;

/** The path a backticked token names, or nothing when it is not shaped like a repository path. */
function pathCandidate(raw: string): string | undefined {
  if (/[\s<>*$%~"'(){}[\],;=|&?!]/.test(raw)) return undefined;
  if (raw.includes("://") || raw.startsWith("@") || raw.startsWith("-") || raw.startsWith("/")) return undefined;
  if (/^[A-Za-z]:/.test(raw)) return undefined;
  // `path:12`, `path::substring`, `path#anchor`
  const token = raw.replace(/(?:::.*|:\d+(?:-\d+)?|#.*)$/, "").replace(/^\.\//, "");
  if (token === "" || token === "." || token === "..") return undefined;
  // A bare extension (`.ts`) names a kind of file, not a file.
  if (/^\.[a-z]+$/.test(token) && KNOWN_EXTENSIONS.test(token)) return undefined;
  if (!/^[\w.@/-]+$/.test(token)) return undefined;
  return token.includes("/") || KNOWN_EXTENSIONS.test(token) ? token : undefined;
}

/**
 * One line per backticked path in `text` that is neither in the tree (as written, or as the tail of a
 * tracked path: REVIEW.md writes `agent-tools/gate.ts`) nor allow-listed.
 */
export function missingPathViolations(
  doc: string,
  text: string,
  tree: readonly string[],
  fileExists: (path: string) => boolean = (path) => existsSync(join(repoRoot, path)),
): string[] {
  const violations: string[] = [];
  text.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const token = pathCandidate(match[1] as string);
      if (token === undefined) continue;
      const bare = token.replace(/\/$/, "");
      if (ABSENT_BY_DESIGN.some((allowed) => allowed.token === token || allowed.token === bare)) continue;
      if (fileExists(bare)) continue;
      if (tree.some((entry) => entry === bare || entry.endsWith(`/${bare}`))) continue;
      violations.push(`${doc}:${index + 1}: \`${token}\` does not exist`);
    }
  });
  return violations;
}

describe("paths named in the agent docs exist", () => {
  const tree = listTree();

  it("names only files and directories that are in the tree", () => {
    expect(tree.length).toBeGreaterThan(100);
    const violations = DOCS.flatMap((doc) => missingPathViolations(doc, read(doc), tree));
    expect(violations).toEqual([]);
  });

  it("explains every allow-listed absence", () => {
    for (const allowed of ABSENT_BY_DESIGN) expect(allowed.reason.length).toBeGreaterThan(10);
  });

  it("reports a path that is not there, accepts short forms, and ignores non-paths", () => {
    const doc = [
      "The broker lives in `broker/does-not-exist.ts`.",
      "Short forms: `agent-tools/gate.ts`, `agent-runtime.ts`, and `apps/extension/src/service-worker/`.",
      "Not paths: `npm run build`, `https://example.com/a/b`, `release/hallpass-<version>.zip`, `~/.claude/x.md`, `%LOCALAPPDATA%\\hallpass\\bridge.json`, `chrome.tabs`.",
    ].join("\n");
    const seededTree = [
      "apps/extension/src/service-worker",
      "apps/extension/src/service-worker/agent-tools/gate.ts",
      "apps/extension/src/service-worker/agent-runtime.ts",
    ];
    expect(missingPathViolations("SEED.md", doc, seededTree, () => false)).toEqual([
      "SEED.md:1: `broker/does-not-exist.ts` does not exist",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// CI step order
// ---------------------------------------------------------------------------------------------

const CI_STEPS = [
  "npm ci",
  "npm run typecheck",
  "npm test",
  "npm run build:extension",
  "npm run test:contract",
  "npm run snapshot:check",
];

/** The `run:` commands of a workflow, in file order. */
export function workflowRunCommands(workflow: string): string[] {
  return [...workflow.matchAll(/^\s*-?\s*run: +(.+?)\s*$/gm)].map((match) => match[1] ?? "");
}

describe("CI runs its steps in the documented order", () => {
  it("runs ci, typecheck, test, build:extension, test:contract, snapshot:check", () => {
    expect(workflowRunCommands(read(".github/workflows/ci.yml"))).toEqual(CI_STEPS);
  });

  it("reads the run commands out of a seeded workflow in file order", () => {
    const seeded = ["jobs:", "  test:", "    steps:", "      - uses: actions/checkout@v7", "      - run: npm test", "      - run: npm ci"].join("\n");
    expect(workflowRunCommands(seeded)).toEqual(["npm test", "npm ci"]);
    expect(workflowRunCommands(seeded)).not.toEqual(CI_STEPS);
  });
});

// ---------------------------------------------------------------------------------------------
// vitest project membership
// ---------------------------------------------------------------------------------------------

/** The `name:` of each entry of the `projects` array, read from the config's text. */
export function vitestProjectNames(config: string): string[] {
  return [...config.matchAll(/^\s*name:\s*"([^"]+)"/gm)].map((match) => match[1] as string);
}

describe("vitest projects", () => {
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;

  it("defines unit, extension-ui and contract", () => {
    expect(vitestProjectNames(read("vitest.config.ts"))).toEqual(["contract", "unit", "extension-ui"]);
  });

  it("runs unit and extension-ui under `npm test` and contract under `npm run test:contract`", () => {
    expect(scripts["test"]).toContain("--project unit");
    expect(scripts["test"]).toContain("--project extension-ui");
    expect(scripts["test"]).not.toContain("--project contract");
    expect(scripts["test:contract"]).toContain("--project contract");
  });

  it("reads project names from a seeded config", () => {
    expect(vitestProjectNames('projects: [\n  { test: {\n    name: "unit",\n  } },\n]')).toEqual(["unit"]);
    expect(vitestProjectNames("projects: []")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Every declared permission is explained in docs/design-notes.md
// ---------------------------------------------------------------------------------------------

/** The text of the `## Permissions` section of a markdown document, up to the next `## ` heading. */
export function permissionsSection(markdown: string): string {
  const heading = /^## Permissions[ \t]*$/m.exec(markdown);
  if (heading === null) return "";
  const rest = markdown.slice(heading.index + heading[0].length);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** The declared permissions that the section does not name in backticks. */
export function unexplainedPermissions(section: string, declared: readonly string[]): string[] {
  return declared.filter((permission) => !section.includes(`\`${permission}\``));
}

describe("the design notes explain every permission the extension declares", () => {
  const declared = [...AGENT_PROFILE_PERMISSIONS, ...AGENT_HOST_PERMISSIONS];

  it("names each permission and host permission of the agent build in its Permissions section", () => {
    const section = permissionsSection(read("docs/design-notes.md"));
    expect(section.length).toBeGreaterThan(0);
    expect(unexplainedPermissions(section, declared)).toEqual([]);
  });

  it("reads only the Permissions section and reports what it leaves out", () => {
    const doc = ["## Earlier", "`storage` is named here only.", "## Permissions", "`tabs` (why).", "## Later", "`debugger`"].join("\n");
    expect(unexplainedPermissions(permissionsSection(doc), ["tabs", "storage", "debugger"])).toEqual(["storage", "debugger"]);
    expect(permissionsSection("# No such section")).toBe("");
  });
});
