import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { agentLinkFrameSchema } from "@hallpass/contracts";
import { relayStartedFrame } from "../src/relay-started.js";

/**
 * 047 T1341 - the `relay-started` frame names the `mcp-server.js` beside the relay, only when that
 * file is there (R-618, contracts/relay-started-mcp-path.md). The existence check is a parameter so
 * the test does not depend on what the build left on this machine.
 */

const BASE = { relayPid: 4242, recordPath: "C:\\data\\hallpass\\browsers" };
/** A module URL that is absolute on every platform. */
const MODULE = pathToFileURL(join(tmpdir(), "hallpass-host", "native-host.js")).href;

describe("047 the relay-started frame", () => {
  it("carries the path of mcp-server.js beside the module when that file exists", () => {
    const probed: string[] = [];
    const frame = relayStartedFrame({
      ...BASE,
      moduleUrl: MODULE,
      exists: (path) => {
        probed.push(path);
        return true;
      },
    });
    expect(probed).toHaveLength(1);
    expect(frame).toEqual({ ...BASE, type: "relay-started", mcpServerPath: probed[0] });
    expect(probed[0]).toMatch(/mcp-server\.js$/u);
    expect(agentLinkFrameSchema.safeParse(frame).success).toBe(true);
  });

  it("omits the field when the file is not there", () => {
    const frame = relayStartedFrame({
      ...BASE,
      moduleUrl: MODULE,
      exists: () => false,
    });
    expect(frame).toEqual({ ...BASE, type: "relay-started" });
    expect("mcpServerPath" in frame).toBe(false);
    expect(agentLinkFrameSchema.safeParse(frame).success).toBe(true);
  });

  it("keeps the existing fields in their order, the new one last", () => {
    const frame = relayStartedFrame({ ...BASE, moduleUrl: MODULE, exists: () => true });
    expect(Object.keys(frame)).toEqual(["type", "relayPid", "recordPath", "mcpServerPath"]);
  });
});
