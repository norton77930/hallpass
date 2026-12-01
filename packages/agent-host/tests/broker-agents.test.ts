import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { dirname, resolve, win32 } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_DESCRIPTIONS,
  adapterDirectory,
  adapterLaunchSpec,
  agentAvailability,
  classifyStartFailure,
  isAdapterInstalled,
  packagePin,
  type AgentPorts,
  type ExecResult,
} from "../src/broker/agents.js";

/**
 * 019/T530, T531, T534 - the panel agent's pinned package, saying what is missing, launching it, and
 * telling "it did not start" from "it is a different version" when it fails to start (R-314, R-315,
 * R-322). 044: Usher is the one panel agent; the discovery of an owner-installed CLI, its `--version`
 * and Hermes' Git Bash went with Claude Code and Hermes, which are retired.
 *
 * Every lookup goes through injected ports (exec, file system), so what these tests find depends on
 * the table below and not on what the developer's machine has installed.
 */

const DATA = "C:\\data\\hallpass";
const NODE = "C:\\node\\node.exe";
const USHER = packagePin("usher")!;
const SIGNED_IN = JSON.stringify({ providers: [{ name: "anthropic", usable: true }] });

type Machine = {
  /** Files that exist: path -> content. */
  files?: Record<string, string>;
  /** What Usher's `status --json` prints (signed in when not given). */
  status?: string;
};

function ports(machine: Machine = {}): AgentPorts & { calls: string[] } {
  const files: Record<string, string> = { ...machine.files };
  const calls: string[] = [];
  return {
    calls,
    dataDir: DATA,
    nodePath: NODE,
    fs: {
      readText: async (path) => {
        if (!(path in files)) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
        return files[path]!;
      },
    },
    exec: async (file, args): Promise<ExecResult> => {
      calls.push([file, ...args].join(" "));
      if (args[1] === "status") return { code: 0, stdout: machine.status ?? SIGNED_IN, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    },
  };
}

/** Usher's package.json in the 0.15.0 layout (`agents\usher\<version>`, no pointer). */
const usherManifest = (extra: Record<string, unknown> = {}) => ({
  [win32.join(adapterDirectory(DATA, "usher"), "node_modules", ...USHER.package.split("/"), "package.json")]: JSON.stringify({
    name: USHER.package,
    version: USHER.version,
    ...extra,
  }),
});

describe("pinned versions (R-314, R-315)", () => {
  it("names the package and version Usher was tested with", () => {
    expect(AGENT_DESCRIPTIONS.usher).toMatchObject({ kind: "fetched", package: "@norton77930/usher", version: "0.3.0", tested: "0.3.0" });
  });

  it("keeps Usher's pin in step with its manifest and lockfile: one package, no install script (#96)", async () => {
    const { readFileSync } = await import("node:fs");
    const here = dirname(fileURLToPath(import.meta.url));
    const folder = resolve(here, "..", "agents", "usher");
    const manifest = JSON.parse(readFileSync(resolve(folder, "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual({ [USHER.package]: USHER.version });
    const lock = JSON.parse(readFileSync(resolve(folder, "package-lock.json"), "utf8"));
    const installed = `node_modules/${USHER.package}`;
    // The sign-in hint runs it through npx without --ignore-scripts: that is safe only while the
    // pinned package has no dependencies and no install script.
    expect(Object.keys(lock.packages).sort()).toEqual(["", installed]);
    expect(lock.packages[installed]).toMatchObject({ version: USHER.version });
    expect(lock.packages[installed].hasInstallScript).toBeUndefined();
    expect(lock.packages[installed].dependencies).toBeUndefined();
  });

  it("044: ships no manifest for a retired agent", async () => {
    const { readdirSync } = await import("node:fs");
    const here = dirname(fileURLToPath(import.meta.url));
    expect(readdirSync(resolve(here, "..", "agents"))).toEqual(["usher"]);
  });

  it("lays the package out under agents\\<agent>\\<version>", () => {
    expect(adapterDirectory(DATA, "usher")).toBe(win32.join(DATA, "agents", "usher", USHER.version));
  });
});

describe("agentAvailability (T530, T531)", () => {
  it("needs the download when Usher's package is not there", async () => {
    expect(await agentAvailability("usher", ports())).toMatchObject({ availability: { agent: "usher", availability: "needs-install" } });
  });

  it("is ready when the pinned package is there and Usher has a usable provider", async () => {
    expect(await agentAvailability("usher", ports({ files: usherManifest({ bin: { usher: "dist/cli.js" } }) }))).toMatchObject({
      availability: { agent: "usher", availability: "ready", version: USHER.version },
    });
  });

  it("does not count a package folder of another version as downloaded", async () => {
    const p = ports({ files: usherManifest({ version: "0.0.1" }) });
    expect((await agentAvailability("usher", p)).availability.availability).toBe("needs-install");
  });

  it("044: a retired agent is missing, and nothing is looked up for it", async () => {
    for (const agent of ["claude-code", "hermes"] as const) {
      const p = ports();
      expect(await agentAvailability(agent, p)).toEqual({ availability: { agent, availability: "missing" } });
      expect(p.calls).toEqual([]);
    }
  });
});

describe("agent descriptions (021 T640, R-345, R-351, R-355; 044)", () => {
  it("offers Usher alone; every other agent is retired", () => {
    const offered = Object.values(AGENT_DESCRIPTIONS).filter((description) => !description.retired);
    expect(offered.map((description) => description.id)).toEqual(["usher"]);
    expect(AGENT_DESCRIPTIONS["claude-code"].retired).toBe(true);
    expect(AGENT_DESCRIPTIONS.hermes.retired).toBe(true);
  });

  it("042 R-556: Usher has no agent mode to set, and continues a session with session/load", () => {
    expect(AGENT_DESCRIPTIONS.usher.agentMode).toBeUndefined();
    expect(AGENT_DESCRIPTIONS.usher.continueWith).toBe("session/load");
  });

  it("044: no shipped entry carries a host hook", () => {
    for (const description of Object.values(AGENT_DESCRIPTIONS)) {
      expect(description.checksBrowserTools, description.id).toBe(false);
      expect(description.agentMode, description.id).toBeUndefined();
    }
  });
});

describe("adapterLaunchSpec (T531, R-315, R-322)", () => {
  it("starts Usher's bin entry under the broker's node, with no environment of its own", async () => {
    const p = ports({ files: usherManifest({ bin: { usher: "dist/cli.js" } }) });
    const spec = await adapterLaunchSpec("usher", p);
    expect(spec).toEqual({
      command: NODE,
      args: [win32.join(adapterDirectory(DATA, "usher"), "node_modules", ...USHER.package.split("/"), "dist", "cli.js")],
      env: {},
    });
  });

  it("021 R-362: starts from the tree the install pointer names, not from a <version> folder beside it", async () => {
    const tree = win32.join(DATA, "agents", "usher", ".install-4321-abc123");
    const p = ports({
      files: {
        // A 0.15.0 folder of another version is beside it and must not be what starts.
        ...usherManifest({ version: "0.0.1", bin: "dist/old.js" }),
        [win32.join(DATA, "agents", "usher", `${USHER.version}.installed.json`)]: JSON.stringify({ folder: ".install-4321-abc123" }),
        [win32.join(tree, "node_modules", ...USHER.package.split("/"), "package.json")]: JSON.stringify({
          name: USHER.package,
          version: USHER.version,
          bin: { usher: "dist/cli.js" },
        }),
      },
    });
    expect(await isAdapterInstalled("usher", p)).toBe(true);
    const spec = await adapterLaunchSpec("usher", p);
    expect(spec.args).toEqual([win32.join(tree, "node_modules", ...USHER.package.split("/"), "dist", "cli.js")]);
  });

  it("021 R-362: a pointer that names anything but an .install-* folder is not followed", async () => {
    const p = ports({
      files: {
        [win32.join(DATA, "agents", "usher", `${USHER.version}.installed.json`)]: JSON.stringify({ folder: "..\\..\\elsewhere" }),
        [win32.join(DATA, "elsewhere", "node_modules", ...USHER.package.split("/"), "package.json")]: JSON.stringify({
          name: USHER.package,
          version: USHER.version,
          bin: "x.js",
        }),
      },
    });
    expect(await isAdapterInstalled("usher", p)).toBe(false);
  });

  it.each([
    ["an absolute path", (tree: string) => JSON.stringify({ folder: tree })],
    ["a separator", (tree: string) => JSON.stringify({ folder: `.\\${win32.basename(tree)}` })],
    ["a forward slash", (tree: string) => JSON.stringify({ folder: `./${win32.basename(tree)}` })],
    ["'..'", (tree: string) => JSON.stringify({ folder: `..\\usher\\${win32.basename(tree)}` })],
    ["junk", () => "not json {"],
    ["null", () => "null"],
    ["an array", (tree: string) => JSON.stringify([win32.basename(tree)])],
    ["a bare string", (tree: string) => JSON.stringify(win32.basename(tree))],
    ["a non-string folder", () => JSON.stringify({ folder: 42 })],
  ])("021 R-362: a pointer holding %s is not followed", async (_, content) => {
    const tree = win32.join(DATA, "agents", "usher", ".install-4321-abc123");
    const p = ports({
      files: {
        [win32.join(DATA, "agents", "usher", `${USHER.version}.installed.json`)]: content(tree),
        [win32.join(tree, "node_modules", ...USHER.package.split("/"), "package.json")]: JSON.stringify({
          name: USHER.package,
          version: USHER.version,
          bin: "dist/cli.js",
        }),
      },
    });
    expect(await isAdapterInstalled("usher", p)).toBe(false);
    await expect(adapterLaunchSpec("usher", p)).rejects.toThrow(/not installed/);
  });

  it("021 R-362 (L3): a pointer the file system will not let it read is not passed over for the 0.15.0 folder beside it", async () => {
    const pointer = win32.join(DATA, "agents", "usher", `${USHER.version}.installed.json`);
    // A complete 0.15.0 install is beside the pointer, which a real-time file scanner holds open.
    const p = ports({ files: { ...usherManifest({ bin: "dist/cli.js" }), [pointer]: "{}" } });
    const read = p.fs.readText;
    p.fs.readText = async (path) => {
      if (path === pointer) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return read(path);
    };
    expect(await isAdapterInstalled("usher", p)).toBe(false);
    await expect(adapterLaunchSpec("usher", p)).rejects.toThrow(/EBUSY/);
  });

  it("refuses a manifest with no bin, or one that points outside the package folder", async () => {
    await expect(adapterLaunchSpec("usher", ports({ files: usherManifest() }))).rejects.toThrow(/bin/);
    await expect(adapterLaunchSpec("usher", ports({ files: usherManifest({ bin: "..\\..\\..\\evil.js" }) }))).rejects.toThrow(/outside/);
  });

  it("044: refuses to build a launch for a retired agent", async () => {
    for (const agent of ["claude-code", "hermes"] as const) {
      await expect(adapterLaunchSpec(agent, ports())).rejects.toThrow();
    }
  });
});

describe("classifyStartFailure (T534, R-315)", () => {
  const versions = { agent: "usher", tested: "0.3.0", found: "9.0.0" } as const;

  it("calls a failure of another version a version problem and says tested versus found", () => {
    const error = classifyStartFailure("session/new", new Error("session failed: protocol changed"), versions);
    expect(error.code).toBe("agent-version");
    expect(error.detail).toContain("Usher");
    expect(error.detail).toContain("0.3.0");
    expect(error.detail).toContain("9.0.0");
    expect(error.detail).toContain("session failed: protocol changed");
  });

  it("calls it agent-missing when no version was found", () => {
    const error = classifyStartFailure("initialize", new Error("boom"), { agent: "usher", tested: "0.3.0" });
    expect(error.code).toBe("agent-missing");
    expect(error.detail).toContain("Usher");
  });

  it("reads message and data out of the error an ACP agent returns", () => {
    const error = classifyStartFailure("initialize", { code: -32603, message: "Internal error", data: { details: "bad flag" } }, versions);
    expect(error.detail).toContain("Internal error");
    expect(error.detail).toContain("bad flag");
  });

  it("redacts the agent's text and stays within 600 characters", () => {
    const error = classifyStartFailure(
      "initialize",
      new Error(`cannot reach https://bob:hunter2@proxy.example/ with token=abc123 ${"x".repeat(2000)}`),
      versions,
    );
    expect(error.detail).not.toMatch(/hunter2|abc123/);
    expect(error.detail.length).toBeLessThanOrEqual(600);
    expect(error.detail).toContain("0.3.0");
  });

  it("copes with a thrown string or nothing at all", () => {
    expect(classifyStartFailure("initialize", "plain string", versions).detail).toContain("plain string");
    expect(classifyStartFailure("initialize", undefined, versions).detail.length).toBeGreaterThan(0);
  });
});

describe("classifyStartFailure against the fake agent (T534)", () => {
  const AGENT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "harness", "fake-acp-agent.ts");
  const children: ChildProcess[] = [];

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    }
  });

  function connect(env: Record<string, string>) {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", AGENT], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    children.push(child);
    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
    );
    return new acp.ClientSideConnection(() => ({ requestPermission: async () => ({ outcome: { outcome: "cancelled" } }), sessionUpdate: async () => {} }), stream);
  }

  const versions = { agent: "usher", tested: "0.3.0", found: "0.30.0" } as const;

  it("a failure at initialize becomes agent-version with the agent's own words", async () => {
    const connection = connect({ FAKE_ACP_FAIL_AT: "initialize", FAKE_ACP_FAIL_MESSAGE: "unsupported config at C:\\x password=hunter2" });
    const failure = await connection
      .initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
      .then(() => undefined, (error: unknown) => error);
    expect(failure).toBeDefined();
    const error = classifyStartFailure("initialize", failure, versions);
    expect(error.code).toBe("agent-version");
    expect(error.detail).toMatch(/0\.3\.0.*0\.30\.0/);
    expect(error.detail).toContain("unsupported config");
    expect(error.detail).not.toContain("hunter2");
  }, 30_000);

  it("a failure at session/new becomes agent-version, and agent-missing without a found version", async () => {
    const connection = connect({ FAKE_ACP_FAIL_AT: "new" });
    await connection.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
    const failure = await connection
      .newSession({ cwd: process.cwd(), mcpServers: [] })
      .then(() => undefined, (error: unknown) => error);
    expect(failure).toBeDefined();
    expect(classifyStartFailure("session/new", failure, versions).code).toBe("agent-version");
    expect(classifyStartFailure("session/new", failure, { agent: "usher", tested: "0.3.0" }).code).toBe("agent-missing");
  }, 30_000);
});
