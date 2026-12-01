import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_DESCRIPTIONS, defaultAgentPorts, installPointerPath, isAdapterInstalled } from "../src/broker/agents.js";
import { INSTALL_CANCELLED_DETAIL, installAgent, type InstallEstimate } from "../src/broker/install.js";
import { readBrokerTestOverrides, testInstallRun } from "../src/broker/test-mode.js";
import { REPO_ROOT, makeTempDir, removeDir } from "./conversation-harness.js";

/**
 * 024 T791 follow-up - the broker's test seams for the settings page's live gates (quickstart L2-L5,
 * L14), honoured only under `HALLPASS_TEST_MODE=1` as the 019 ones are (`test-mode.ts`):
 *
 * - `HALLPASS_BROKER_TEST_INSTALL`, a JSON argv run in place of `npm ci`, in the install tree, with the
 *   install's own bound and cancel - `tests/harness/fake-acp-agent-install.ts --lockfile` grows the
 *   tree from its lockfile slowly, so progress, cancel and an interrupted download can be watched.
 *
 * 044: `HALLPASS_BROKER_TEST_MACHINE` (a fake machine of installed agent programs, their versions,
 * Hermes' component and Git Bash) went with the agents it described; it is no longer read.
 *
 * Nothing here is imported by the broker from the tests: the fakes are programs named by argv.
 */

const INSTALL_SCRIPT = join(REPO_ROOT, "tests", "harness", "fake-acp-agent-install.ts");
const AGENT_ARGV = JSON.stringify(["node", "fake-acp-agent.js"]);

let dir: string;
let data: string;
let manifests: string;
beforeEach(async () => {
  dir = await makeTempDir("hallpass-seams-024-");
  data = join(dir, "data");
  manifests = join(dir, "manifests");
});
afterEach(async () => {
  await removeDir(dir);
});

describe("readBrokerTestOverrides: the 024 seams", () => {
  const INSTALL = JSON.stringify(["node", "--experimental-strip-types", "fake-acp-agent-install.ts", "--lockfile"]);

  it("honours none without HALLPASS_TEST_MODE=1", () => {
    for (const mode of [undefined, "", "0", "true"]) {
      const overrides = readBrokerTestOverrides({
        ...(mode === undefined ? {} : { HALLPASS_TEST_MODE: mode }),
        HALLPASS_BROKER_TEST_AGENT: AGENT_ARGV,
        HALLPASS_BROKER_TEST_INSTALL: INSTALL,
      });
      expect(overrides).toEqual({ codes: [] });
    }
  });

  it("reads the install argv in test mode", () => {
    const overrides = readBrokerTestOverrides({
      HALLPASS_TEST_MODE: "1",
      HALLPASS_BROKER_TEST_AGENT: AGENT_ARGV,
      HALLPASS_BROKER_TEST_INSTALL: INSTALL,
    });
    expect(overrides.install).toEqual({ command: "node", args: ["--experimental-strip-types", "fake-acp-agent-install.ts", "--lockfile"] });
    expect(overrides.codes).toEqual(["broker.test-agent", "broker.test-install"]);
  });

  it("044: the machine seam is no longer read", () => {
    const overrides = readBrokerTestOverrides({
      HALLPASS_TEST_MODE: "1",
      HALLPASS_BROKER_TEST_AGENT: AGENT_ARGV,
      HALLPASS_BROKER_TEST_MACHINE: "C:\\gate\\machine.json",
    });
    expect(overrides).not.toHaveProperty("machineFile");
    expect(overrides.codes).toEqual(["broker.test-agent"]);
  });

  it("refuses an install argv that is not one", () => {
    for (const raw of ["not json", "[]", "[1]", '{"command":"x"}']) {
      expect(readBrokerTestOverrides({ HALLPASS_TEST_MODE: "1", HALLPASS_BROKER_TEST_AGENT: AGENT_ARGV, HALLPASS_BROKER_TEST_INSTALL: raw }).codes).toEqual([
        "broker.test-agent",
        "broker.test-install-invalid",
      ]);
    }
  });

  it("ignores the install argv without the test agent", () => {
    const overrides = readBrokerTestOverrides({ HALLPASS_TEST_MODE: "1", HALLPASS_BROKER_TEST_INSTALL: INSTALL });
    expect(overrides).toEqual({ codes: ["broker.test-install-without-agent"] });
  });
});

describe("the test install (HALLPASS_BROKER_TEST_INSTALL) in place of npm ci", () => {
  const USHER = AGENT_DESCRIPTIONS.usher;
  const DEPENDENCIES = 11;

  async function writeManifests(): Promise<void> {
    if (USHER.kind !== "fetched") throw new Error("Usher is fetched");
    const packages: Record<string, Record<string, unknown>> = {
      "": { name: "hallpass-agent-usher", dependencies: { [USHER.package]: USHER.version } },
      [`node_modules/${USHER.package}`]: { version: USHER.version },
    };
    for (let index = 1; index <= DEPENDENCIES; index += 1) packages[`node_modules/dep-${index}`] = { version: "1.0.0" };
    await mkdir(join(manifests, "usher"), { recursive: true });
    await writeFile(join(manifests, "usher", "package.json"), JSON.stringify(packages[""]), "utf8");
    await writeFile(join(manifests, "usher", "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }), "utf8");
  }

  const fakeInstall = (seconds: string) =>
    testInstallRun({ command: process.execPath, args: ["--experimental-strip-types", "--no-warnings", INSTALL_SCRIPT, "--lockfile", seconds] });

  it.runIf(process.platform === "win32")(
    "grows the tree from the lockfile over time; the install verifies it and names it as installed",
    async () => {
      await writeManifests();
      const estimates: InstallEstimate[] = [];
      const result = await installAgent(
        "usher",
        { dataDir: data, manifestsDir: manifests, nodePath: process.execPath, run: fakeInstall("2"), estimateIntervalMs: 200 },
        undefined,
        { onEstimate: (estimate) => estimates.push(estimate) },
      );
      expect(result).toMatchObject({ ok: true });
      expect(JSON.parse(await readFile(installPointerPath(data, "usher"), "utf8"))).toMatchObject({ folder: expect.stringMatching(/^\.install-/u) });
      const percents = estimates.map((estimate) => estimate.percent).filter((percent): percent is number => percent !== null);
      expect(percents.length, "no estimate between the first folder and the end").toBeGreaterThan(1);
      expect(Math.min(...percents)).toBeLessThan(Math.max(...percents));
      const ports = { ...defaultAgentPorts(), dataDir: data };
      expect(await isAdapterInstalled("usher", ports)).toBe(true);
    },
    20_000,
  );

  it.runIf(process.platform === "win32")(
    "cancel ends the fake's process and removes its folder, as with npm",
    async () => {
      await writeManifests();
      const abort = new AbortController();
      const result = await installAgent(
        "usher",
        { dataDir: data, manifestsDir: manifests, nodePath: process.execPath, run: fakeInstall("30"), estimateIntervalMs: 200 },
        undefined,
        {
          signal: abort.signal,
          onEstimate: (estimate) => {
            if ((estimate.percent ?? 0) > 0) abort.abort();
          },
        },
      );
      expect(result).toEqual({ ok: false, error: { code: "install-failed", detail: INSTALL_CANCELLED_DETAIL } });
      const left = (await readdir(join(data, "agents", "usher"))).filter((name) => name.startsWith(".install-"));
      expect(left).toEqual([]);
      expect(existsSync(installPointerPath(data, "usher"))).toBe(false);
    },
    20_000,
  );

  it("runs its own argv in the install tree, whatever npm command it replaces, with the install's bound and signal", async () => {
    const seen: unknown[] = [];
    const run = testInstallRun({ command: "node", args: ["fake.ts", "--lockfile"] }, async (file, args, options) => {
      seen.push({ file, args, options });
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    });
    const signal = new AbortController().signal;
    await run("C:\\node\\npm.cmd", ["ci", "--ignore-scripts"], { cwd: "C:\\tree", timeoutMs: 600_000, signal });
    expect(seen).toEqual([{ file: "node", args: ["fake.ts", "--lockfile"], options: { cwd: "C:\\tree", timeoutMs: 600_000, signal } }]);
  });
});

it("keeps every seam module free of imports from the tests (the bundle carries no test tooling)", async () => {
  for (const file of ["test-mode.ts"]) {
    const source = await readFile(resolve(REPO_ROOT, "packages", "agent-host", "src", "broker", file), "utf8");
    expect(source, file).not.toMatch(/from\s+["'][^"']*(tests|harness|test-kit)[^"']*["']/u);
  }
});
