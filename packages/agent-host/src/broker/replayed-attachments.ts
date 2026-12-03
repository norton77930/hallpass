import type { ConversationAttachmentSummary } from "@hallpass/contracts";
import { CONVERSATION_MAX_ATTACHMENTS } from "@hallpass/contracts";
import { redact } from "./redact.js";

/**
 * Issue #96 item 5 (extends 022 R-343, which does this for a picture): when a conversation is continued
 * the agent replays the owner's earlier message, and an attached page or file comes back as text. The
 * owner's bubble should show a chip naming it, not the page's whole text (up to 50 000 characters).
 *
 * These shapes are recognised, and nothing else:
 *  - the broker's own text blocks for an agent without page context (`promptBlocks`, 042 R-568):
 *    `Attached tab: <title> (<url>)` and `Attached file: <name>`, then a blank line, then the text;
 *  - the broker's one-line blocks (`promptBlocks`, 046 R-611, R-612): a file without text,
 *    `Attached file: <name> (<type>, <size>) - not readable here; ...file_upload by this name.` (or, over
 *    the per-call bound, `- not readable here, and over the <size> ... cannot be uploaded either.`), a file
 *    chip named by the name alone; and `Attached picture: <name>`, a picture chip carrying the name - the
 *    image block that follows it is that picture, so it adds no chip of its own (`ReplayedPictures`); an
 *    image block with no line before it is the unnamed picture chip, as 022 R-343 has it;
 *  - Usher's wrapper of a `resource` block (Usher 0.3.0, `attachedPage`): a line
 *    `<attached-page uri="<url>">`, the resource text (`<title>`, a blank line, the page text) and a line
 *    `</attached-page>` - the page text's own closing tag is escaped by Usher, so the first one ends it;
 *  - a replayed `resource` block itself (`resourceChip`).
 *
 * A marker counts only at the start of a line. Usher joins the blocks of one prompt with a newline into
 * one text, so its chunk is the typed words, then each attachment on lines of its own; the words before the
 * first marker (and between markers) stay as the owner's text. A mention in the middle of a sentence is no
 * marker. The text of a header-style block runs to the next `Attached file:` header (a header line and a
 * blank line, or the one-line header of a file without text) or the end of the chunk. A chip carries the
 * title or name, or the address when there is no title, and never the text.
 */

const TAB_HEADER = "Attached tab: ";
const FILE_HEADER = "Attached file: ";
const PICTURE_HEADER = "Attached picture: ";
/**
 * 046 R-611: how the one line of a file without text ends, after its `(<type>, <size>)` - either it
 * can be uploaded by its name, or (046 review N1) it is over what one `file_upload` call carries.
 */
const NOT_READABLE_TAIL =
  /\) - not readable here(?:; it can be put into a page's file input with file_upload by this name\.|, and over the \d+(?:\.\d)? [KM]B file_upload can put into a page in one call, so it cannot be uploaded either\.)$/u;
const PAGE_OPEN = '<attached-page uri="';
/** A summary's name bound (the contract's). */
const NAME_MAX = 255;
const PAGE_WRAPPER = /<attached-page uri="([^"\n]*)">\n([\s\S]*?)\n<\/attached-page>(?=\n|$)/y;

export type ReplayedOwnerText = { text: string; attachments: ConversationAttachmentSummary[] };

/** A name passes the broker's redactor first (an address may carry a token), then the cut: redaction can lengthen it. */
const chip = (kind: "tab" | "file" | "image", name: string): ConversationAttachmentSummary => ({ kind, name: redact(name).slice(0, NAME_MAX) });

/** The title a page's resource text opens with ("title", a blank line, the text); `undefined` when it has no such shape. */
function titleOf(resourceText: string): string | undefined {
  const end = resourceText.indexOf("\n\n");
  return end < 0 ? undefined : resourceText.slice(0, end).trim();
}

/** A replayed `resource` block with text: a tab chip named by its title, else by its address. */
export function resourceChip(resource: { uri: string; text: string }): ConversationAttachmentSummary {
  return chip("tab", titleOf(resource.text) || resource.uri || "page");
}

/** The line starting at `index`, without its newline, and where it ends. */
function lineAt(text: string, index: number): { line: string; end: number } {
  const lineEnd = text.indexOf("\n", index);
  const end = lineEnd < 0 ? text.length : lineEnd;
  return { line: text.slice(index, end), end };
}

/**
 * 046 R-611, R-612: a one-line block at line start `index` - a file without text (named by what comes
 * before its last ` (<type>, <size>)`) or a picture's name line - and where it ends.
 */
function oneLineAt(text: string, index: number): { chip: ConversationAttachmentSummary; end: number } | undefined {
  const { line, end } = lineAt(text, index);
  if (line.startsWith(PICTURE_HEADER)) {
    const name = line.slice(PICTURE_HEADER.length).trim();
    return name === "" ? undefined : { chip: chip("image", name), end };
  }
  if (!line.startsWith(FILE_HEADER)) return undefined;
  const tail = NOT_READABLE_TAIL.exec(line);
  if (tail === null || tail.index < FILE_HEADER.length) return undefined;
  const body = line.slice(FILE_HEADER.length, tail.index);
  const open = body.lastIndexOf(" (");
  if (open < 0) return undefined;
  return { chip: chip("file", body.slice(0, open).trim() || "file"), end };
}

/** Whether a file header is at `index`: a header line (`Attached file: <name>`) followed by a blank line, or a file without text. */
const isFileHeaderAt = (text: string, index: number): boolean => {
  if (!text.startsWith(FILE_HEADER, index)) return false;
  const lineEnd = text.indexOf("\n", index);
  return (lineEnd >= 0 && text.startsWith("\n\n", lineEnd)) || oneLineAt(text, index) !== undefined;
};

/** What starts at line start `index`, and where it ends (before the newline that joined it to the next block). */
function attachmentAt(text: string, index: number): { chip: ConversationAttachmentSummary; end: number } | undefined {
  const oneLine = oneLineAt(text, index);
  if (oneLine !== undefined) return oneLine;
  if (text.startsWith(PAGE_OPEN, index)) {
    PAGE_WRAPPER.lastIndex = index;
    const match = PAGE_WRAPPER.exec(text);
    if (match === null) return undefined;
    const uri = match[1] ?? "";
    return { chip: chip("tab", titleOf(match[2] ?? "") || uri || "page"), end: index + match[0].length };
  }
  const isTab = text.startsWith(TAB_HEADER, index);
  if (!isTab && !text.startsWith(FILE_HEADER, index)) return undefined;
  const lineEnd = text.indexOf("\n", index);
  // The header, a blank line, then the text (which may be empty).
  if (lineEnd < 0 || !text.startsWith("\n\n", lineEnd)) return undefined;
  const header = text.slice(index + (isTab ? TAB_HEADER : FILE_HEADER).length, lineEnd);
  let end = text.length;
  for (let next = text.indexOf("\n", lineEnd + 2); next >= 0; next = text.indexOf("\n", next + 1)) {
    if (isFileHeaderAt(text, next + 1)) {
      end = next;
      break;
    }
  }
  if (!isTab) return { chip: chip("file", header.trim() || "file"), end };
  // `Attached tab: <title> (<url>)`: the address is the last parenthesis.
  const open = header.lastIndexOf(" (");
  const named = open >= 0 && header.endsWith(")") ? { title: header.slice(0, open), url: header.slice(open + 2, -1) } : { title: header, url: "" };
  return { chip: chip("tab", named.title.trim() || named.url.trim() || "page"), end };
}

/**
 * 046 R-612: in a replay, each `Attached picture: <name>` line is followed by the image block it names.
 * The line already gave the picture's chip, so that image adds none; an image with no line waiting for it
 * is shown as before (022 R-343). Lines and images are matched in order; anything other than the owner's
 * replayed message (`reset`) ends the wait, so a line never claims an image of a later message.
 */
export class ReplayedPictures {
  private named = 0;

  /** The chips a replayed owner text carried: each picture chip now waits for its image. */
  noteChips(attachments: readonly ConversationAttachmentSummary[]): void {
    this.named += attachments.filter((attachment) => attachment.kind === "image").length;
  }

  /** A replayed image block: `true` when a line already showed it as a chip (show nothing more). */
  takeImage(): boolean {
    if (this.named === 0) return false;
    this.named -= 1;
    return true;
  }

  reset(): void {
    this.named = 0;
  }
}

/**
 * The owner's replayed text split into the words they typed and the attachments it carried, or
 * `undefined` when it carries none (it is shown as it came).
 */
export function splitReplayedOwnerText(text: string): ReplayedOwnerText | undefined {
  const attachments: ConversationAttachmentSummary[] = [];
  const typed: string[] = [];
  let kept = 0; // from here on the text is not yet taken
  let index = 0;
  while (index < text.length) {
    const found = attachmentAt(text, index);
    if (found === undefined) {
      const next = text.indexOf("\n", index);
      if (next < 0) break;
      index = next + 1;
      continue;
    }
    // The newline before an attachment joined it to the words (or to the attachment before).
    if (index > kept) typed.push(text.slice(kept, index - 1));
    attachments.push(found.chip);
    kept = found.end < text.length ? found.end + 1 : found.end;
    index = kept;
  }
  if (attachments.length === 0) return undefined;
  if (kept < text.length) typed.push(text.slice(kept));
  return { text: typed.join("\n"), attachments: attachments.slice(0, CONVERSATION_MAX_ATTACHMENTS) };
}
