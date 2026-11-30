import { joinUnder } from "./data-path.js";

/**
 * Launch-time settings (021 R-347, R-349, R-350; 042 R-556, R-558): what Hallpass sets when it starts
 * an agent whose limits cannot be set over ACP alone - Hermes' tool set is
 * fixed when the agent starts. The builders here are pure (data folder in, environment and files
 * out); `writeLaunchFiles` is the only part that touches the disk. Which agent gets which is the
 * host hook table's (`agents.ts`, `launchSettings`).
 *
 * - Hermes (R-558): one Hallpass-owned managed settings layer,
 *   `<data>\agents\hermes\managed\browser-only\config.yaml`, named by `HERMES_MANAGED_DIR`. It has
 *   administrator-override meaning in Hermes, so it holds over the owner's own settings without
 *   writing them. It gives Hermes' ACP platform the `no_mcp` toolset alone: none of Hermes' own
 *   tools, and MCP servers only as the session hands them (M2: all 22 direct and bridged probes
 *   refused, the browser tool ran, also over a wide owner config).
 *
 * Hallpass sets no key, endpoint or model for any agent: each reads its own configuration.
 */

export const HERMES_MANAGED_ENV = "HERMES_MANAGED_DIR";

/** R-558: the one managed layer's folder name; the 021 `strict` / `agent-review` layers are gone. */
export const HERMES_MANAGED_LAYER = "browser-only";

/** Hermes' own mode in the panel's one launch shape (R-556), set after each session opening. */
export const HERMES_AGENT_MODE = "default";


export type LaunchFile = { path: string; text: string };

export type LaunchSettings = {
  /** Added to the environment the agent starts with. */
  env: Record<string, string>;
  /** Files written before the launch, each replaced whole with fixed content. */
  files: LaunchFile[];
};

export const NO_LAUNCH_SETTINGS: LaunchSettings = Object.freeze({ env: {}, files: [] }) as LaunchSettings;

/** `<data>\agents\hermes\managed\browser-only`: the folder `HERMES_MANAGED_DIR` names. */
export function hermesManagedDirectory(dataDir: string): string {
  return joinUnder(dataDir, "agents", "hermes", "managed", HERMES_MANAGED_LAYER);
}

/** R-558: the managed layer's fixed content - the measured M2 layer, nothing else. */
export const HERMES_MANAGED_CONFIG = 'platform_toolsets:\n  acp: ["no_mcp"]\n';

export function hermesLaunchSettings(dataDir: string): LaunchSettings {
  const directory = hermesManagedDirectory(dataDir);
  return {
    env: { [HERMES_MANAGED_ENV]: directory },
    files: [{ path: joinUnder(directory, "config.yaml"), text: HERMES_MANAGED_CONFIG }],
  };
}


export type LaunchFilePorts = {
  readText(path: string): Promise<string>;
  /** Replace the file whole, creating its folder. */
  writeText(path: string, text: string): Promise<void>;
};

/**
 * Write each file whose content is not already the fixed one; leave a right one alone, since another
 * broker's agent may be reading it right now. A failed write that still leaves the right content
 * (another broker won the same write) is no failure; any other failure stops the launch.
 */
export async function writeLaunchFiles(files: readonly LaunchFile[], fs: LaunchFilePorts): Promise<void> {
  for (const file of files) {
    const current = () => fs.readText(file.path).catch(() => undefined);
    if ((await current()) === file.text) continue;
    try {
      await fs.writeText(file.path, file.text);
    } catch (error) {
      if ((await current()) !== file.text) throw error;
    }
  }
}
