import { describe, expect, it } from "vitest";
import { normalise, splitPassages, validPages } from "../../../worker/src/passages";
import { buildPageMap, classifyPage, classifyPages, cleanLabel, detectHeadings, documentPictures, imageBoxes, imageCoverage, linesText, metadataTitle, pageLines, pageTextFromItems, unreadPictures, type Box, type CoverageOps, type TextLine } from "./pageMap";
import { ocrPages, pageList, readTexts, scanPrompt, type PdfRead } from "./ingest";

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

  it("classes pages: blank, scanned, broken and text", () => {
    // A blank page, a page with one small figure, a 12-character half-title.
    expect(classifyPage("", 0)).toBe("blank");
    expect(classifyPage("Figure 3", 0.2)).toBe("blank");
    expect(classifyPage("Introduction", 0)).toBe("blank");
    // A full-page image with no text, and one with a database's footer line.
    expect(classifyPage("", 1)).toBe("scanned");
    expect(classifyPage("from the SAGE Social Science Collections. All Rights Reserved.", 1)).toBe("scanned");
    // A page of replacement characters.
    expect(classifyPage("\uFFFD".repeat(300), 0)).toBe("broken");
    expect(classifyPage(`${"\uE001\uE002 ".repeat(60)}`, 0)).toBe("broken");
    // A contents page of dot leaders, and a page of text over a background image.
    expect(classifyPage("Contents\nIntroduction . . . . . . . . . . 1\nChapter One . . . . . . . . . . 17\nChapter Two . . . . . . . . . 45", 0)).toBe("text");
    expect(classifyPage("x ".repeat(160), 1)).toBe("text");
  });

  it("a lone image page in a document of text is a cover or figure, not a scan; runs of scans stay scans", () => {
    const text = { text: "word ".repeat(100), coverage: 0 };
    const image = { text: "", coverage: 1 };
    expect(classifyPages([image, ...Array(9).fill(text)])).toEqual(["blank", ...Array(9).fill("text")]);
    expect(classifyPages([...Array(8).fill(text), image, image])).toEqual([...Array(8).fill("text"), "scanned", "scanned"]);
    expect(classifyPages([image])).toEqual(["scanned"]);
    expect(classifyPages([text, image, image, image])).toEqual(["text", "scanned", "scanned", "scanned"]);
  });

  it("measures image coverage from an operator list", () => {
    const ops: CoverageOps = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83, paintImageXObjectRepeat: 88 };
    const letter = [0, 0, 612, 792];
    // A full-page scan drawn inside save/restore.
    expect(imageCoverage([10, 12, 85, 11], [null, [612, 0, 0, 792, 0, 0], ["img"], null], ops, letter)).toBeCloseTo(1);
    // A quarter-page figure inside a form XObject scaled by one half.
    expect(imageCoverage([10, 74, 12, 85, 75, 11], [null, [[0.5, 0, 0, 0.5, 0, 0], null], [612, 0, 0, 792, 0, 0], ["img"], null, null], ops, letter)).toBeCloseTo(0.25);
    // Restore undoes the scale before a second, small image.
    expect(imageCoverage([10, 12, 85, 11, 85], [null, [306, 0, 0, 396, 0, 0], ["a"], null, ["b"]], ops, letter)).toBeCloseTo(0.25 + 1 / (612 * 792));
    expect(imageCoverage([], [], ops, [0, 0, 0, 0])).toBe(0);
  });

  it("marks headings by type size, skipping running heads and wrapped second lines", () => {
    const body = (t: string): TextLine => ({ text: t, eol: true, height: 10 });
    const page = (n: number): TextLine[] => [
      { text: "JOURNAL OF THINGS", eol: true, height: 14 },
      ...(n === 0 ? [{ text: "Archival Silence and", eol: true, height: 18 }, { text: "Its Data", eol: true, height: 18 }] : []),
      ...(n === 1 ? [{ text: "Method", eol: true, height: 13 }] : []),
      ...Array.from({ length: 20 }, (_, i) => body(`A sentence of body text number ${i} that runs on.`)),
    ];
    const pages = [page(0), page(1), page(2)];
    const found = detectHeadings(pages);
    expect([...(found[0] as Map<number, number>).entries()]).toEqual([[1, 1]]);
    expect([...(found[1] as Map<number, number>).entries()]).toEqual([[1, 2]]);
    expect((found[2] as Map<number, number>).size).toBe(0);
    expect(linesText(pages[0] as TextLine[], found[0]).split("\n").slice(0, 3)).toEqual(["JOURNAL OF THINGS", "# Archival Silence and", "Its Data"]);
  });

  it("marks headings from the PDF's outline when it has one", () => {
    const pages: TextLine[][] = [1, 2, 3].map((n) => [
      { text: `${n}. Part number ${n}`, eol: true, height: 10 },
      { text: "Body text of the page, set at the same size as the heading.", eol: true, height: 10 },
    ]);
    const found = detectHeadings(pages, [1, 2, 3].map((n) => ({ title: `${n}. Part number ${n}`, page: n, level: n === 1 ? 1 : 2 })));
    expect(found.map((m) => [...m.entries()])).toEqual([[[0, 1]], [[0, 2]], [[0, 2]]]);
  });

  it("builds lines from text items without NUL characters", () => {
    const lines = pageLines([{ str: "Hel\u0000lo", height: 12 }, { str: " world", hasEOL: true, height: 10 }, { str: "Next" }]);
    expect(lines).toEqual([{ text: "Hello world", eol: true, height: 12 }, { text: "Next", eol: false, height: 0 }]);
    expect(linesText(lines)).toBe(pageTextFromItems([{ str: "Hello world", hasEOL: true }, { str: "Next" }]));
  });

  it("keeps only real metadata titles", () => {
    expect(metadataTitle("The Image of Absence: Archival Silence, Data Visualization, and James Hemings")).toContain("Archival Silence");
    for (const junk of ["Microsoft Word - draft3.docx", "untitled", "10.1080@0740770X.2012.720826", "07_Chapter7.indd", "", "pii:S0304", "ms123-4", "Lit&Ling 17/3 267-287 Final"]) expect(metadataTitle(junk), junk).toBeNull();
  });

  it("names the pages to read and what it costs", () => {
    expect(pageList([1])).toBe("1");
    expect(pageList([2, 3, 4, 9])).toBe("2–4 and 9");
    expect(pageList([1, 3, 5, 7, 9, 11, 13])).toBe("1, 3, 5, 7, 9, 11 and others");
    expect(scanPrompt({ scanned: [1], classes: ["scanned"], pictures: [] })).toBe("Page 1 looks scanned. Read it with a vision model? This uses your allowance: less than $0.01.");
    expect(scanPrompt({ scanned: Array.from({ length: 34 }, (_, i) => i + 1), classes: Array(34).fill("scanned"), pictures: [] })).toBe("Pages 1–34 look scanned. Read them with a vision model? This uses your allowance: about $0.11.");
    expect(scanPrompt({ scanned: [4], classes: ["text", "text", "text", "broken"], pictures: [] })).toMatch(/^Page 4 has text that cannot be read\./u);
  });

  it("reads pdf.js text items with line ends", () => {
    expect(pageTextFromItems([{ str: "Hello", hasEOL: false }, { str: " ", hasEOL: false }, { str: "world", hasEOL: true }, { str: "Next", hasEOL: false }])).toBe("Hello world\nNext");
  });
});

describe("pictures on text pages", () => {
  const ops: CoverageOps = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75, paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 83, paintImageXObjectRepeat: 88 };
  const letter = [0, 0, 612, 792];
  const shot: Box = [72, 200, 472, 500];
  const line = (x: number, y: number, str = "A line of the page's own text, forty characters.") => ({ str, transform: [12, 0, 0, 12, x, y], width: 300 });

  it("finds where images are drawn, through nested matrices", () => {
    expect(imageBoxes([10, 12, 85, 11], [null, [400, 0, 0, 300, 72, 200], ["img"], null], ops)).toEqual([shot]);
    // Inside a form scaled by one half and moved; then upside down.
    expect(imageBoxes([74, 12, 85, 75], [[[0.5, 0, 0, 0.5, 10, 20], null], [400, 0, 0, 300, 72, 200], ["img"], null], ops)).toEqual([[46, 120, 246, 270]]);
    expect(imageBoxes([12, 85], [[400, 0, 0, -300, 72, 500], ["img"]], ops)).toEqual([shot]);
  });

  it("keeps a screenshot beside text; leaves out small images and any the page's text lies over", () => {
    expect(unreadPictures([shot], [line(72, 700), line(72, 150)], letter)).toEqual([shot]);
    expect(unreadPictures([[500, 700, 560, 760]], [line(72, 600)], letter)).toEqual([]);
    // A scan with a text layer, or a slide's background.
    expect(unreadPictures([[0, 0, 612, 792]], [line(72, 700), line(72, 650)], letter)).toEqual([]);
  });

  it("joins an image cut into strips", () => {
    const strips = Array.from({ length: 10 }, (_, i): Box => [72, 200 + i * 30, 472, 230 + i * 30]);
    expect(unreadPictures([...strips.slice(5), ...strips.slice(0, 5)], [line(72, 700)], letter)).toEqual([shot]);
  });

  it("leaves out a picture in the same place on most pages", () => {
    const head: Box = [0, 690, 612, 792];
    expect(documentPictures([[head], [head, shot], [head], []])).toEqual([{ page: 2, box: shot }]);
    expect(documentPictures([[shot], [shot]])).toHaveLength(2);
  });

  it("asks about pictures, alone or with scanned pages", () => {
    const text = Array(5).fill("text");
    expect(scanPrompt({ scanned: [], classes: text, pictures: [{ page: 2, box: shot }] })).toBe("Page 2 has a picture that may hold text, such as a screenshot. Read it with a vision model? This uses your allowance: less than $0.01.");
    expect(scanPrompt({ scanned: [1], classes: ["scanned", ...text], pictures: [{ page: 3, box: shot }, { page: 3, box: shot }, { page: 4, box: shot }] })).toBe("Page 1 looks scanned. Pages 3–4 have pictures that may hold text, such as screenshots. Read them with a vision model? This uses your allowance: about $0.02.");
  });

  it("reads the picture alone, adds its words after the page's own, and adds nothing for one without words", async () => {
    const other: Box = [0, 0, 300, 300];
    const read: PdfRead = { doc: {} as PdfRead["doc"], texts: ["Own one.", "", "Own three."], labels: null, scanned: [2], classes: ["text", "scanned", "text"], pictures: [{ page: 1, box: shot }, { page: 3, box: other }], meta: { title: null, author: null } };
    const drawn: unknown[] = [];
    await ocrPages(read, undefined, () => undefined, new AbortController().signal, {
      image: async (_doc, page, box) => (drawn.push([page, box]), `${page}`),
      ocr: async (image) => ({ text: image === "3" ? " " : `Words ${image}.`, truncated: false, model: "m" }),
    });
    expect(drawn).toEqual(expect.arrayContaining([[1, shot], [2, undefined], [3, other]]));
    expect(readTexts(read)).toEqual(["Own one.\n\n[Text in a picture on this page]\nWords 1.", "Words 2.", "Own three."]);
  });
});
