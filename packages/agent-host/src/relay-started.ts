import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The relay's first frame to the worker (`relay-started` in `agentLinkFrameSchema`). */
export type RelayStartedFrame = {
  type: "relay-started";
  relayPid: number;
  recordPath: string;
  /** Absent when `mcp-server.js` is not beside the relay (047 R-618). */
  mcpServerPath?: string;
};

export type RelayStartedOptions = {
  relayPid: number;
  recordPath: string;
  /** The URL of the module the relay runs from; `mcp-server.js` is looked for beside it. */
  moduleUrl: string;
  /** Whether a file exists; a parameter so a test does not depend on what the build left behind. */
  exists?: (path: string) => boolean;
};

/**
 * The `relay-started` frame, naming the MCP server the owner registers with an agent (047 FR-693,
 * R-618). `mcp-server.js` sits beside the relay in both layouts (`dist/` and the package's flat
 * `host/`, as `broker.ts` relies on); the field is left out when it is not there rather than naming
 * a file that cannot be run. The existing fields keep their meaning and order.
 */
export function relayStartedFrame(options: RelayStartedOptions): RelayStartedFrame {
  const exists = options.exists ?? existsSync;
  const mcpServerPath = fileURLToPath(new URL("./mcp-server.js", options.moduleUrl));
  return {
    type: "relay-started",
    relayPid: options.relayPid,
    recordPath: options.recordPath,
    ...(exists(mcpServerPath) ? { mcpServerPath } : {}),
  };
}
