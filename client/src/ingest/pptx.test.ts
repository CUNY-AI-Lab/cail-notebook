import { describe, expect, it } from "vitest";
import { buildPageMap } from "./pageMap";
import { buildPptx } from "./pptxFixture";
import { readPptx } from "./pptx";

describe("PowerPoint", () => {
  it("reads slides in presentation order, with speaker notes under Notes:, one page per slide", async () => {
    const bytes = await buildPptx();
    const slides = await readPptx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(slides).toEqual([
      { number: 1, text: "The river rose in 1903.\nLevees failed.\n\nNotes:\nMention the 1904 report." },
      { number: 2, text: "Recovery took a decade." },
    ]);
    const { pages } = buildPageMap(slides.map((s) => s.text), slides.map((s) => String(s.number)));
    expect(pages.map((p) => p[2])).toEqual(["1", "2"]);
  });

  it("refuses a file that is not a slide deck", async () => {
    await expect(readPptx(new TextEncoder().encode("not a zip").buffer as ArrayBuffer)).rejects.toThrow(/could not be read/u);
  });
});
