import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

/**
 * Renders the extension icons from their SVG sources:
 * `node --experimental-strip-types apps/extension/scripts/render-icons.ts`. The PNGs are committed
 * and the build only copies them, so this runs when the logo changes and at no other time.
 *
 * 48 and 128 px are `docs/logo.svg` itself. 16 and 32 px are `icons/logo-small.svg`: the same tag
 * and check without the lanyard slot and with a thicker stroke, because the slot is under two
 * pixels tall at 16 px and the thin check turns to a blur.
 */
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = resolve(rootDir, "icons");

const SOURCES = [
  { size: 16, svg: resolve(iconsDir, "logo-small.svg") },
  { size: 32, svg: resolve(iconsDir, "logo-small.svg") },
  { size: 48, svg: resolve(rootDir, "../../docs/logo.svg") },
  { size: 128, svg: resolve(rootDir, "../../docs/logo.svg") },
] as const;

mkdirSync(iconsDir, { recursive: true });
const browser = await chromium.launch();
try {
  for (const { size, svg } of SOURCES) {
    // One pixel per CSS pixel, and a transparent page, so the tag is the only thing in the PNG.
    const context = await browser.newContext({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${readFileSync(svg, "utf8")}`,
    );
    const png = await page.screenshot({
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    writeFileSync(resolve(iconsDir, `icon-${size}.png`), png);
    await context.close();
  }
} finally {
  await browser.close();
}
