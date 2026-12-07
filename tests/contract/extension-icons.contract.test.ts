import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createManifest, resolveBuildConfig } from "../../apps/extension/src/build-config.js";

const distDir = resolve("apps/extension/dist/agent");

/** Chrome shows the 16 px icon in the toolbar and favicon slots, 32 px on HiDPI, 48 px on the extensions page, 128 px in the store. */
const SIZES = [16, 32, 48, 128] as const;
const ACTION_SIZES = [16, 32] as const;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height come from the IHDR chunk, which always follows the 8-byte signature. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${path} is not a PNG`).toBe(true);
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("extension icons", () => {
  it("declares icons and action.default_icon, and each declared file is built at its pixel size", () => {
    const manifest = createManifest(resolveBuildConfig("agent"));
    expect(Object.keys(manifest.icons ?? {}).sort()).toEqual(SIZES.map(String).sort());
    expect(Object.keys(manifest.action.default_icon ?? {}).sort()).toEqual(ACTION_SIZES.map(String).sort());
    // The existing action fields stay.
    expect(manifest.action.default_title).toBe("__MSG_extActionTitle__");

    const declared = [
      ...Object.entries(manifest.icons ?? {}),
      ...Object.entries(manifest.action.default_icon ?? {}),
    ];
    for (const [size, path] of declared) {
      const file = resolve(distDir, path);
      expect(existsSync(file), `${path} is declared but not in dist/agent`).toBe(true);
      expect(pngSize(file), path).toEqual({ width: Number(size), height: Number(size) });
    }

    // The built manifest carries the same declaration.
    const built = JSON.parse(readFileSync(resolve(distDir, "manifest.json"), "utf8")) as {
      icons?: unknown;
      action?: { default_icon?: unknown };
    };
    expect(built.icons).toEqual(manifest.icons);
    expect(built.action?.default_icon).toEqual(manifest.action.default_icon);
  });
});
