import { describe, expect, it } from "vitest";
import { normalise, splitPassages, validPages } from "../../../worker/src/passages";
import { buildPageMap, cleanLabel, isScanned, pageTextFromItems } from "./pageMap";

describe("PDF page map", () => {
  it("joins pages with a blank line and maps each page to its own text", () => {
    const { text, pages } = buildPageMap(["First page.", "  Second page.\n", "Third."], null);
    expect(text).toBe("First page.\n\nSecond page.\n\nThird.");
    expect(pages).toEqual([[0, 11, "1"], [13, 25, "2"], [27, 33, "3"]]);
    for (const [start, end] of pages) expect(text.slice(start, end)).not.toMatch(/^\s|\s$/u);
    expect(validPages(pages, text.length)).toBe(true);
  });

  it("uses the PDF's page labels and cleans ones the Worker would refuse", () => {
    const { pages } = buildPageMap(["a", "b", "c", "d"], ["i", "ii", "", "x".repeat(60)]);
    expect(pages.map((p) => p[2])).toEqual(["i", "ii", "3", "x".repeat(40)]);
    expect(cleanLabel("A\u0001B", 0)).toBe("A B");
  });

  it("keeps empty (unread scanned) pages as empty ranges, still valid", () => {
    const { text, pages } = buildPageMap(["", "Body text", "", "", "More"], null);
    expect(text).toBe("Body text\n\nMore");
    expect(pages).toEqual([[0, 0, "1"], [0, 9, "2"], [9, 9, "3"], [9, 9, "4"], [11, 15, "5"]]);
    expect(validPages(pages, text.length)).toBe(true);
  });

  it("produces a map the Worker accepts for a mixed document, and passages carry page labels", () => {
    const body = (n: number) => `Chapter text on page ${n}. `.repeat(30);
    const { text, pages } = buildPageMap([body(1), "", body(3)], ["1", "2", "3"]);
    expect(validPages(pages, text.length)).toBe(true);
    const normalised = normalise(text, pages);
    expect(validPages(normalised.pages, normalised.text.length)).toBe(true);
    const passages = splitPassages(normalised.text, normalised.pages);
    expect(passages[0]?.page).toBe("1");
    expect(passages[passages.length - 1]?.page).toBe("3");
  });

  it("detects scanned pages by their non-space characters", () => {
    expect(isScanned("  12 \n ")).toBe(true);
    expect(isScanned("x".repeat(39))).toBe(true);
    expect(isScanned("x ".repeat(40))).toBe(false);
  });

  it("reads pdf.js text items with line ends", () => {
    expect(pageTextFromItems([{ str: "Hello", hasEOL: false }, { str: " ", hasEOL: false }, { str: "world", hasEOL: true }, { str: "Next", hasEOL: false }])).toBe("Hello world\nNext");
  });
});
