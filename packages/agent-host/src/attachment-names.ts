/**
 * 022 R-339, moved here by 046 R-607 so the broker's attachment store and the upload store share one
 * name rule without one importing the other: the name an attachment is saved under, and the ` (n)`
 * a taken name gets. Pure; no file system.
 */

/** R-339: the most characters a saved name has, ` (n)` included. */
export const ATTACHMENT_NAME_MAX_CHARS = 120;
/** R-339: ` (2)` ... ` (999)`; past that the send is refused rather than a name overwritten. */
export const MAX_NAME_NUMBER = 999;
/** An extension longer than this is not kept apart when a long name is shortened. */
const EXTENSION_MAX_CHARS = 20;

/** What Windows refuses in a file name: `<>:"/\|?*` and control characters. */
const REFUSED_CHARACTERS = /[<>:"/\\|?*\u0000-\u001f\u007f]/gu;
/** Device names, whatever follows the first dot; `COM¹` and kin are devices too. */
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/iu;
const TRAILING_DOTS_AND_SPACES = /[. ]+$/u;

const codePoints = (text: string) => Array.from(text);

/** `stem` and `.ext` of a name; a leading dot is part of the stem, a long "extension" is not one. */
function splitExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, extension: "" };
  const extension = name.slice(dot);
  if (codePoints(extension).length > EXTENSION_MAX_CHARS) return { stem: name, extension: "" };
  return { stem: name.slice(0, dot), extension };
}

/** `stem` + `suffix` + `extension` within the name bound, the stem giving way. */
function fit(stem: string, suffix: string, extension: string): string {
  const room = ATTACHMENT_NAME_MAX_CHARS - codePoints(suffix).length - codePoints(extension).length;
  const cut = codePoints(stem).slice(0, Math.max(room, 1)).join("").replace(TRAILING_DOTS_AND_SPACES, "");
  return `${cut === "" ? "attachment" : cut}${suffix}${extension}`;
}

/**
 * R-339: the name a file is saved under. The last path segment of what the panel gave, refused
 * characters replaced with `_`, trailing dots and spaces trimmed, a device name prefixed with `_`,
 * at most 120 characters (the extension kept); nothing left becomes `attachment`.
 */
export function sanitizeAttachmentName(raw: string): string {
  const last = raw.split(/[\\/]/u).at(-1) ?? "";
  const name = last.replace(REFUSED_CHARACTERS, "_").replace(TRAILING_DOTS_AND_SPACES, "");
  if (name === "") return "attachment";
  const device = DEVICE_NAME.test((name.split(".")[0] ?? "").trimEnd());
  const { stem, extension } = splitExtension(device ? `_${name}` : name);
  return fit(stem, "", extension);
}

/** `data (2).csv` for `data.csv`, within the name bound. */
export function numberedName(name: string, n: number): string {
  const { stem, extension } = splitExtension(name);
  return fit(stem, ` (${n})`, extension);
}
