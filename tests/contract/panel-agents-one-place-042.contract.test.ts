import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { panelAgents } from "../../packages/contracts/src/panel-agents.js";

/**
 * 042 US5, FR-596, SC-271 (T1170) - adding a shipped agent is one entry: the one place that names an
 * offered agent is `packages/contracts/src/panel-agents.ts` (the entry) and the agent's own folder
 * `packages/agent-host/agents/<id>/` (its pinned manifest). No other shipped source holds the id of an
 * offered entry as a string literal - the panel, the settings page and the worker read the entry, so
 * a new entry needs no edit there.
 *
 * Only string literals count (single, double, back-tick, without substitutions): comments, the id as
 * a part of a longer text ("conversation.agent.<id>"), tests, specs and docs do not. The scan reads
 * the sources with the TypeScript scanner, so a comment or a longer string cannot hide or fake a hit.
 */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SKIP = new Set(["node_modules", "dist"]);

/** The shipped source folders; each is walked for `.ts` and `.tsx` files that are not tests. */
const SHIPPED = ["apps/extension/src", "apps/extension/scripts", "scripts"];
const packages = readdirSync(join(ROOT, "packages")).filter((name) => statSync(join(ROOT, "packages", name)).isDirectory());
for (const name of packages) SHIPPED.push(`packages/${name}/src`);

/**
 * Files that may still name an offered id as a literal, each with why. The first is the one place
 * itself. The rest are not the panel's or the settings page's reading of an entry: a host hook table
 * keyed by entry id (R-553), or a word that equals an id without being one (a setup step, a skill
 * folder, Hermes' own folder). Nothing else may.
 */
const ALLOWED: ReadonlyMap<string, string> = new Map([
  ["packages/contracts/src/panel-agents.ts", "the entries themselves"],
  ["packages/contracts/src/conversation.ts", "the skill folder location `claude-code` is Claude Code's own skills folder, not an agent id"],
  ["packages/agent-host/src/agent-skill.ts", "the skill folder location `claude-code` is Claude Code's own skills folder, named by where it lives"],
  ["packages/agent-host/src/broker/agent-launch-settings.ts", "Hermes' managed layer lives in Hermes' own agent folder, keyed by the hook table's entry id"],
  ["packages/agent-host/src/broker/agents.ts", "the host hook table is keyed by entry id (R-553), and the setup step named `hermes`"],
  ["packages/agent-host/src/broker/user-environment.ts", "Hermes' settings folder name, in the module that reads Hermes' home"],
  // 047: the settings page's Usher tab is addressed `#usher` (specs/047-product-retheme/contracts/settings-routes.md);
  // `usher` there is a section and tile name, and the agent of `#usher/<agent>` is still read from the entry.
  ["apps/extension/src/settings/routes.ts", "the settings section `usher` is the address `#usher` (047 settings-routes contract), not an entry read"],
  ["apps/extension/src/settings/overview-model.ts", "the Overview tile `usher` and the tab it opens are the settings section of that name (047)"],
  ["apps/extension/src/settings/SettingsView.tsx", "chooses the settings section `usher` to render (047), not an entry read"],
]);

function walk(folder: string, out: string[]): void {
  for (const name of readdirSync(folder)) {
    if (SKIP.has(name)) continue;
    const path = join(folder, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/u.test(name) && !/\.(test|spec)\.tsx?$/u.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
}

/** Every string literal of `source` that is exactly one of `ids`: the id and the line it is on. */
function literalsNaming(source: string, ids: readonly string[], fileName = "source.ts"): Array<{ id: string; line: number }> {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Array<{ id: string; line: number }> = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && ids.includes(node.text)) {
      found.push({ id: node.text, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const OFFERED = panelAgents().map((entry) => entry.id);

describe("T1170 the entry is the one place", () => {
  it("offers the one entry the panel ships (044)", () => {
    expect(OFFERED).toEqual(["usher"]);
  });

  it("finds an id used as a string literal, and not in a comment or a longer text", () => {
    const ids = ["claude-code", "hermes"];
    const source = [
      'const a = "hermes";',
      "const b = 'claude-code';",
      "const c = `hermes`;",
      '// "hermes" in a comment',
      "/* 'claude-code' */",
      'const d = "conversation.agent.hermes";',
      "const e = `agent ${a}`;",
    ].join("\n");

    expect(literalsNaming(source, ids)).toEqual([
      { id: "hermes", line: 1 },
      { id: "claude-code", line: 2 },
      { id: "hermes", line: 3 },
    ]);
  });

  it("no shipped source outside the entry names an offered agent id", () => {
    const files: string[] = [];
    for (const folder of SHIPPED) {
      try {
        walk(join(ROOT, folder), files);
      } catch {
        // A package without a `src` folder has nothing shipped to scan.
      }
    }
    expect(files.length).toBeGreaterThan(100);

    const offenders: string[] = [];
    for (const file of files) {
      const path = relative(ROOT, file).split(sep).join("/");
      if (ALLOWED.has(path)) continue;
      for (const hit of literalsNaming(readFileSync(file, "utf8"), OFFERED, file)) offenders.push(`${path}:${hit.line} names "${hit.id}"`);
    }

    expect(offenders, "read the id from the entry (apps/extension/src/agent-entries.ts) instead of naming it").toEqual([]);
  });
});
