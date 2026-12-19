import { describe, expect, it } from "vitest";
import type { PageItem } from "../ingest/pdf";
import { locate, normalise, passageBoxes } from "./pageMatch";

const item = (str: string, line: number, x = 10, hasEOL = true): PageItem => ({ str, hasEOL, box: [x, line * 20, x + str.length * 6, line * 20 + 14] });

describe("marking the cited passage on the page", () => {
  it("folds case, ligatures, soft hyphens and line-end hyphenation, and drops whitespace", () => {
    expect(normalise("The ﬁrst  Ex-\nample, re\u00ADpeated").norm).toBe("thefirstexample,repeated");
    expect(normalise("well-known").norm).toBe("well-known");
  });

  it("finds a passage hyphenated across lines, and maps it to one box per line", () => {
    const items = [item("Introduction", 0), item("The committee met each night and kept a careful re-", 1), item("cord of every vote that was taken by the members", 2), item("of the union during the long strike.", 3), item("Page 4", 5)];
    const passage = "The committee met each night and kept a careful record of every vote that was taken by the members of the union during the long strike.";
    const boxes = passageBoxes(passage, items);
    expect(boxes).toHaveLength(3);
    expect(boxes?.[0]?.[1]).toBe(20);
    expect(boxes?.[2]?.[1]).toBe(60);
  });

  it("finds a passage with a ligature in the page text", () => {
    expect(locate("The first fine office of the fleet", "Header\nThe ﬁrst ﬁne oﬃce of the ﬂeet\nFooter")).not.toBeNull();
  });

  it("two columns: the text runs down the left column first; lines across the gutter stay separate boxes", () => {
    const items = [
      item("Left column opens the argument about faction and", 1, 10),
      item("its causes, which are sown in the nature of man.", 2, 10),
      item("Right column text about something else entirely", 1, 400),
      item("and its own second line of other matter here.", 2, 400),
    ];
    const boxes = passageBoxes("Left column opens the argument about faction and its causes, which are sown in the nature of man. Right column text", items);
    expect(boxes).not.toBeNull();
    expect(boxes!.filter((b) => b[1] === 20)).toHaveLength(2);
    expect(boxes!.find((b) => b[0] === 10 && b[1] === 20)?.[2]).toBeLessThan(400);
  });

  it("draws nothing when the passage is not on the page, or only a little of it is", () => {
    expect(passageBoxes("A passage that is nowhere on this page at all, not a word of it.", [item("Something else", 0)])).toBeNull();
    // A scanned page: no text items.
    expect(passageBoxes("Any passage at all, long enough to look for on the page.", [])).toBeNull();
    // The head and tail match, but far apart: the span is not the passage.
    const far = "start of the passage here " + "x".repeat(400) + " end of the passage here";
    expect(locate("start of the passage here end of the passage here", far)).toBeNull();
  });
});
