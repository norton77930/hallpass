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
