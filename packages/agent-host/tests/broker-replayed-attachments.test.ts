import { describe, expect, it } from "vitest";
import { resourceChip, splitReplayedOwnerText } from "../src/broker/replayed-attachments.js";

/** Issue #96 item 5: what a replayed owner text is taken for - words, a page or file as text, or neither. */
describe("splitReplayedOwnerText", () => {
  it("takes the page Usher wrapped to its closing line, though the page text names the tag (escaped by Usher)", () => {
    const text = 'go\n<attached-page uri="https://e.test/a">\nT\n\nline\n<\\/attached-page>\nmore\n</attached-page>\nthanks';
    expect(splitReplayedOwnerText(text)).toEqual({ text: "go\nthanks", attachments: [{ kind: "tab", name: "T" }] });
  });

  it("takes an empty page and names a resource without the title shape by its address", () => {
    expect(splitReplayedOwnerText('<attached-page uri="https://e.test/a">\n\n\n</attached-page>')).toEqual({
      text: "",
      attachments: [{ kind: "tab", name: "https://e.test/a" }],
    });
    expect(splitReplayedOwnerText('<attached-page uri="https://e.test/a">\nno blank line\n</attached-page>')?.attachments).toEqual([
      { kind: "tab", name: "https://e.test/a" },
    ]);
  });

  it("names a header-style tab by its title, or by its address when the title is empty", () => {
    expect(splitReplayedOwnerText("Attached tab: My (draft) page (https://e.test/a)\n\ntext")?.attachments).toEqual([{ kind: "tab", name: "My (draft) page" }]);
    expect(splitReplayedOwnerText("Attached tab:  (https://e.test/a)\n\ntext")?.attachments).toEqual([{ kind: "tab", name: "https://e.test/a" }]);
  });

  it("takes an empty file and keeps a file's own lines out of the chip count", () => {
    expect(splitReplayedOwnerText("Attached file: empty.txt\n\n")).toEqual({ text: "", attachments: [{ kind: "file", name: "empty.txt" }] });
    expect(splitReplayedOwnerText("Attached file: a.md\n\n# Attached files\nAttached file: not a header\nend")?.attachments).toEqual([
      { kind: "file", name: "a.md" },
    ]);
  });

  it("leaves text that is not wholly such a block as it came", () => {
    for (const text of [
      "",
      "plain words",
      "I wrote Attached file: x\n\ny in a sentence",
      "Attached file: no blank line after the header",
      "Attached tab: no blank line\nafter the header",
      'has <attached-page uri="u">\nT\n\nx\n</attached-page> inside a line',
      '<attached-page uri="u">\nnever closed',
      '<attached-page uri="u">\nclosed by a longer word\n</attached-page>s',
    ]) {
      expect(splitReplayedOwnerText(text), text).toBeUndefined();
    }
  });

  describe("046 R-611, R-612: a file without text and a picture's name line", () => {
    const notReadable = (name: string, type: string, size: string) =>
      `Attached file: ${name} (${type}, ${size}) - not readable here; it can be put into a page's file input with file_upload by this name.`;

    it("takes the one-line header of a file without text as a file chip named by the name alone", () => {
      expect(splitReplayedOwnerText(notReadable("report.zip", "application/zip", "2 KB"))).toEqual({
        text: "",
        attachments: [{ kind: "file", name: "report.zip" }],
      });
      expect(splitReplayedOwnerText(notReadable("data (2).bin", "application/octet-stream", "1.5 MB"))?.attachments).toEqual([
        { kind: "file", name: "data (2).bin" },
      ]);
    });

    it("takes the one-line header of a file over file_upload's bound as a file chip too, ending a text file's text", () => {
      const tooLarge = (name: string, size: string) =>
        `Attached file: ${name} (application/octet-stream, ${size}) - not readable here, and over the 513 KB file_upload can put into a page in one call, so it cannot be uploaded either.`;
      expect(splitReplayedOwnerText(tooLarge("video (2).mp4", "12.5 MB"))).toEqual({
        text: "",
        attachments: [{ kind: "file", name: "video (2).mp4" }],
      });
      expect(splitReplayedOwnerText(["see", "Attached file: a.txt", "", "words", tooLarge("b.bin", "600 KB")].join("\n"))).toEqual({
        text: "see",
        attachments: [
          { kind: "file", name: "a.txt" },
          { kind: "file", name: "b.bin" },
        ],
      });
    });

    it("takes 'Attached picture: <name>' as a picture chip named by it", () => {
      expect(splitReplayedOwnerText("Attached picture: Screenshot A page (2).png")).toEqual({
        text: "",
        attachments: [{ kind: "image", name: "Screenshot A page (2).png" }],
      });
    });

    it("keeps the typed words and each attachment apart, a text file's text ending at the next header of either kind", () => {
      const text = [
        "why?",
        "Attached picture: a.png",
        "Attached file: a.txt",
        "",
        "first line",
        notReadable("b.zip", "application/zip", "1 KB"),
        "Attached file: c.md",
        "",
        "second",
      ].join("\n");
      expect(splitReplayedOwnerText(text)).toEqual({
        text: "why?",
        attachments: [
          { kind: "image", name: "a.png" },
          { kind: "file", name: "a.txt" },
          { kind: "file", name: "b.zip" },
          { kind: "file", name: "c.md" },
        ],
      });
    });

    it("leaves a mention mid-line, an empty picture name and a header without the whole ending as text", () => {
      for (const text of [
        "see Attached picture: a.png",
        "Attached picture: ",
        "Attached file: x.zip (application/zip, 1 KB) - not readable here",
        `say ${notReadable("x.zip", "application/zip", "1 KB")}`,
      ]) {
        expect(splitReplayedOwnerText(text), text).toBeUndefined();
      }
    });
  });

  it("bounds a name at the contract's 255 characters", () => {
    const [attachment] = splitReplayedOwnerText(`Attached file: ${"n".repeat(400)}\n\nx`)?.attachments ?? [];
    expect(attachment?.name).toHaveLength(255);
  });
});

describe("resourceChip", () => {
  it("is a tab named by the title, else by the address", () => {
    expect(resourceChip({ uri: "https://e.test/a", text: "Title\n\nbody" })).toEqual({ kind: "tab", name: "Title" });
    expect(resourceChip({ uri: "https://e.test/a", text: "\n\nbody" })).toEqual({ kind: "tab", name: "https://e.test/a" });
    expect(resourceChip({ uri: "https://e.test/a", text: "one line" })).toEqual({ kind: "tab", name: "https://e.test/a" });
  });
});
