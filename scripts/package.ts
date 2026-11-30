import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

/**
 * `npm run package` — the QA installation package (007, FR-094).
 *
 * One command turns a checkout into `release/hallpass-<version>.zip`: the agent build of
 * the extension, the host bundled into four self-contained files (plus koffi's win32-x64 file set and
 * the pinned adapter manifests for the broker, 019 T568), the two PowerShell scripts and
 * the README. The bundler is Vite's own JS API (already a dependency: it builds the extension), in
 * its server-side mode with nothing externalised except Node's built-ins (and koffi, whose native
 * binary cannot be bundled), which is what makes the host runnable from an extracted folder with no
 * install step beside it (US1.2).
 *
 * This file imports nothing from the repository itself: it runs under `--experimental-strip-types`,
 * which cannot resolve a sibling `.ts` through a `.js` specifier, and the contract test imports
 * `bundleHost` from here to prove the bundle's imports without producing the zip.
 */

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The host entries and the flat names they take inside `host/` (T201; the broker is 019 T568).
 * `broker.js` resolves `./mcp-server.js` and the pinned agent manifests from its own location.
 */
export const HOST_ENTRIES = [
  { entry: "packages/agent-host/src/mcp-server.ts", output: "mcp-server.js" },
  { entry: "packages/agent-host/src/native-host.ts", output: "native-host.js" },
  { entry: "packages/agent-host/src/install/cli.ts", output: "install.js" },
  { entry: "packages/agent-host/src/broker.ts", output: "broker.js" },
] as const;

/**
 * The one module the bundle does not pull in (019 R-313, R-327): koffi loads a native binary, which
 * cannot live inside a bundled file. `stageHostRuntime` puts it beside the bundles as
 * `host/node_modules/koffi`, where the broker's bare `import "koffi"` finds it.
 */
export const HOST_EXTERNAL_MODULES = ["koffi"] as const;

/**
 * Exactly what koffi 3.x needs to load on win32-x64, relative to `node_modules/` (measured: the
 * broker imports it as ESM, `src/koffi/src/static.js` requires the platform package, which is
 * `@koromix/koffi-win32-x64`). The other platforms' prebuilts, the CommonJS entries, the C++
 * sources, the docs and `index.d.ts` stay out of the zip.
 */
export const KOFFI_PACKAGE_FILES = [
  "koffi/LICENSE.txt",
  "koffi/package.json",
  "koffi/index.js",
  "koffi/src/koffi/index.js",
  "koffi/src/koffi/src/static.js",
  "@koromix/koffi-win32-x64/package.json",
  "@koromix/koffi-win32-x64/index.js",
  "@koromix/koffi-win32-x64/win32_x64/koffi.node",
] as const;

/**
 * SHA-256 of `@koromix/koffi-win32-x64/win32_x64/koffi.node` at the version the lockfile pins (3.3.7),
 * taken from the registry tarball the lockfile's integrity names (issue #38). The one file in the zip
 * that is neither built here nor readable, so it is the one that is compared before it is copied: a
 * `node_modules` that holds anything else is not packaged. Bumping koffi means re-measuring this.
 */
export const KOFFI_WIN32_X64_NODE_SHA256 = "38c7361513d2d26716b5da8d4e0b78bfe6500f51e0e87f7fefacc362f1e198cf";

const KOFFI_NODE_FILE = "@koromix/koffi-win32-x64/win32_x64/koffi.node";

export function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The pinned manifests the broker installs from on the owner's consent (R-314; 042 R-567: one folder per shipped agent that downloads). */
export const AGENT_MANIFEST_FILES = ["package.json", "package-lock.json"] as const;

/** What the zip's root holds, exactly (US1.1; the contract test pins it). */
// 028 (issue #1): install.sh / uninstall.sh beside the PowerShell pair, for macOS and Linux.
// Review 2026-11-05 L4: THIRD_PARTY_NOTICES.md rides along, since the bundles carry MIT/ISC code whose notices must accompany copies.
export const PACKAGE_ROOT_ENTRIES = ["extension/", "host/", "install.ps1", "uninstall.ps1", "install.sh", "uninstall.sh", "README.md", "THIRD_PARTY_NOTICES.md", "VERSION"] as const;

export const PACKAGE_NAME = "hallpass";

const extensionDistDir = resolve(repoRoot, "apps/extension/dist/agent");
const releaseDir = resolve(repoRoot, "release");
const stageDir = resolve(releaseDir, "stage");
const packageAssetsDir = resolve(repoRoot, "scripts/package");
const smokeTest = "packages/agent-host/tests/bundle-smoke.test.ts";

/**
 * Bundle the three host entries into `outDir`, self-contained.
 *
 * `ssr` selects Vite's node-targeted pipeline; `noExternal: true` pulls every dependency
 * (`@modelcontextprotocol/sdk`, `zod`, `@hallpass/contracts`) into the file; `external: [/^node:/]`
 * leaves the built-ins as the only imports. ES output with no source map and no minification, so a
 * tester's stack trace still names the function that failed.
 */
export async function bundleHost(outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  for (const { entry, output } of HOST_ENTRIES) {
    await build({
      configFile: false,
      root: repoRoot,
      logLevel: "warn",
      resolve: { conditions: ["node"] },
      build: {
        ssr: resolve(repoRoot, entry),
        target: "node24",
        outDir,
        emptyOutDir: false,
        minify: false,
        sourcemap: false,
        rolldownOptions: {
          external: [/^node:/, ...HOST_EXTERNAL_MODULES],
          output: { format: "es", entryFileNames: output, chunkFileNames: `${output.replace(/\.js$/, "")}-[hash].js` },
        },
      },
      ssr: { noExternal: true, target: "node" },
    });
    written.push(resolve(outDir, output));
  }
  return written;
}

/**
 * Copy the files the bundles cannot carry into `hostDir`: koffi's win32-x64 file set under
 * `node_modules/` and the adapter manifests under `agents/<agent>/`. Returns the staged paths,
 * relative to `hostDir`, with forward slashes. A missing source is an error: a package without
 * them would install and then fail at the first conversation.
 */
export function stageHostRuntime(
  hostDir: string,
  options: {
    /** Where the packages are read from; the checkout's `node_modules` unless a test says otherwise. */
    nodeModules?: string;
    /** Where the adapter manifests are read from; `packages/agent-host/agents` unless a test says otherwise. */
    agents?: string;
    /** The digest `koffi.node` must have; the pinned one unless a test says otherwise. */
    koffiNodeSha256?: string;
  } = {},
): string[] {
  const nodeModules = options.nodeModules ?? resolve(repoRoot, "node_modules");
  const agents = options.agents ?? resolve(repoRoot, "packages/agent-host/agents");
  const expectedDigest = options.koffiNodeSha256 ?? KOFFI_WIN32_X64_NODE_SHA256;
  const staged: string[] = [];
  const copy = (from: string, to: string, name: string): void => {
    if (!existsSync(from)) {
      throw new Error(`cannot package ${name}: ${from} does not exist (run npm ci)`);
    }
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    staged.push(name);
  };
  // The native binary is compared before anything is copied (#38): a zip is never half-staged
  // around a file that is not the one the lockfile named.
  const koffiNode = resolve(nodeModules, KOFFI_NODE_FILE);
  if (!existsSync(koffiNode)) {
    throw new Error(`cannot package node_modules/${KOFFI_NODE_FILE}: ${koffiNode} does not exist (run npm ci)`);
  }
  const digest = sha256Of(koffiNode);
  if (digest !== expectedDigest) {
    throw new Error(`cannot package koffi.node: its digest ${digest} is not the pinned ${expectedDigest}`);
  }
  for (const file of KOFFI_PACKAGE_FILES) {
    copy(resolve(nodeModules, file), resolve(hostDir, "node_modules", file), `node_modules/${file}`);
  }
  // 042 SC-271: one folder per shipped agent that downloads - the folder is the agent's own, so a new agent
  // needs no edit here.
  const manifestFolders = readdirSync(agents, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const agent of manifestFolders) {
    for (const file of AGENT_MANIFEST_FILES) {
      copy(resolve(agents, agent, file), resolve(hostDir, "agents", agent, file), `agents/${agent}/${file}`);
    }
  }
  return staged;
}

/** One line in `sha256sum` format - digest, two spaces, the zip's base name - for the file beside the zip (#38). */
export function checksumLine(zipPath: string): string {
  return `${sha256Of(zipPath)}  ${basename(zipPath)}\n`;
}

/** The Windows `tar.exe` (bsdtar) writes zip with `-a`; the Git Bash `tar` on PATH is GNU and cannot. */
function windowsTarPath(): string | undefined {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const candidate = join(systemRoot, "System32", "tar.exe");
  return existsSync(candidate) ? candidate : undefined;
}

export function zipDirectory(sourceDir: string, zipPath: string): void {
  rmSync(zipPath, { force: true });
  const tar = windowsTarPath();
  if (tar) {
    execFileSync(tar, ["-a", "-cf", zipPath, "-C", sourceDir, "."], { stdio: "inherit" });
    return;
  }
  execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `Compress-Archive -Path '${join(sourceDir, "*")}' -DestinationPath '${zipPath}' -Force`],
    { stdio: "inherit" },
  );
}

/** List a zip's entries the way the contract test does, through the same `tar.exe`. */
export function listZip(zipPath: string): string[] {
  const tar = windowsTarPath() ?? "tar";
  return execFileSync(tar, ["-tf", zipPath], { encoding: "utf8" })
    .split(/\r?\n/)
    .map((line) => line.replace(/^\.\//, ""))
    .filter((line) => line.length > 0 && line !== ".");
}

/**
 * One entry of a zip as text, through the same `tar.exe` `listZip` uses.
 *
 * `bsdtar` names the members of a zip written from `-C <dir> .` with a leading `./`, so the caller
 * can pass either spelling and get the file it meant.
 */
export function readZipEntry(zipPath: string, entry: string): string {
  const tar = windowsTarPath() ?? "tar";
  const member = entry.startsWith("./") ? entry : `./${entry}`;
  return execFileSync(tar, ["-xOf", zipPath, member], { encoding: "utf8" });
}

function readExtensionVersion(): string {
  const manifest = JSON.parse(readFileSync(resolve(extensionDistDir, "manifest.json"), "utf8")) as { version?: string };
  if (typeof manifest.version !== "string") {
    throw new Error(`${extensionDistDir}/manifest.json has no version`);
  }
  return manifest.version;
}

function step(title: string): void {
  process.stdout.write(`\n== ${title}\n`);
}

export async function buildPackage(): Promise<string> {
  step("build agent extension");
  // A command string, not args: `npm`/`npx` are `.cmd` shims on Windows, which need a shell, and
  // Node 24 warns when args meet `shell: true`. Nothing here comes from outside this file.
  execSync("npm run build:extension", { cwd: repoRoot, stdio: "inherit" });
  const version = readExtensionVersion();

  step(`stage ${PACKAGE_NAME}-${version}`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  cpSync(extensionDistDir, resolve(stageDir, "extension"), { recursive: true });
  for (const asset of ["install.ps1", "uninstall.ps1", "install.sh", "uninstall.sh", "README.md"]) {
    cpSync(resolve(packageAssetsDir, asset), resolve(stageDir, asset));
  }
  // L4: the notices for everything the bundles below contain, from the repository root.
  cpSync(resolve(repoRoot, "THIRD_PARTY_NOTICES.md"), resolve(stageDir, "THIRD_PARTY_NOTICES.md"));
  writeFileSync(resolve(stageDir, "VERSION"), `${version}\n`, "utf8");

  step("bundle host");
  const hostDir = resolve(stageDir, "host");
  const bundled = await bundleHost(hostDir);
  for (const file of bundled) {
    process.stdout.write(`  ${file} (${statSync(file).size} bytes)\n`);
  }
  for (const file of stageHostRuntime(hostDir)) {
    process.stdout.write(`  host/${file}\n`);
  }

  step("smoke-test the bundled mcp-server (T203)");
  execSync(`npx vitest run --project unit ${smokeTest}`, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, HALLPASS_HOST_BUNDLE: resolve(hostDir, "mcp-server.js") },
  });

  step("zip");
  const zipPath = resolve(releaseDir, `${PACKAGE_NAME}-${version}.zip`);
  zipDirectory(stageDir, zipPath);
  rmSync(stageDir, { recursive: true, force: true });
  process.stdout.write(`  ${zipPath} (${statSync(zipPath).size} bytes)\n`);
  // #38: the checksum beside the zip, in the format `sha256sum -c` and `Get-FileHash` readers expect.
  const sumPath = `${zipPath}.sha256`;
  writeFileSync(sumPath, checksumLine(zipPath), "utf8");
  process.stdout.write(`  ${sumPath}\n`);
  return zipPath;
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  await buildPackage();
}
