import { describe, expect, it } from "vitest";
import english from "./fixtures/text/english.txt?raw";
import spanish from "./fixtures/text/spanish.txt?raw";
import chinese from "./fixtures/text/chinese.txt?raw";
import { MAX_TOKENS, estimateTokens, normalise, pageAt, splitPassages, validPages, type PageRange, type Passage } from "../worker/src/passages";

function assertTiles(text: string, passages: Passage[]) {
  expect(passages.length).toBeGreaterThan(0);
  expect(passages[0]?.start).toBe(0);
  expect(passages[passages.length - 1]?.end).toBe(text.length);
  passages.forEach((p, i) => {
    expect(p.seq).toBe(i + 1);
    expect(p.end).toBeGreaterThan(p.start);
    if (i > 0) expect(p.start).toBe(passages[i - 1]?.end);
    expect(p.tokens).toBeLessThanOrEqual(MAX_TOKENS);
    expect(estimateTokens(text.slice(p.start, p.end))).toBeLessThanOrEqual(MAX_TOKENS);
  });
}

describe("estimateTokens", () => {
  it("counts four characters per token, two per CJK character, nothing for whitespace", () => {
    expect(estimateTokens("abcdefgh")).toBe(2);
    expect(estimateTokens("學而時習")).toBe(2);
    expect(estimateTokens(" \n\n ")).toBe(0);
  });
});

describe("normalise", () => {
  it("collapses whitespace, keeps at most one blank line and trims, moving page ranges with the text", () => {
    const raw = "  Page one  text.\r\n\r\n\r\n\r\nMore\t text. \n";
    const pages: PageRange[] = [[0, 22, "1"], [22, raw.length, "2"]];
    const { text, pages: moved } = normalise(raw, pages);
    expect(text).toBe("Page one text.\n\nMore text.");
    expect(moved[0]?.[0]).toBe(0);
    expect(moved[moved.length - 1]?.[1]).toBe(text.length);
    expect(moved[0]?.[1]).toBe(moved[1]?.[0]);
    expect(text.slice(moved[1]?.[0], moved[1]?.[1])).toContain("More");
  });

  it("drops control characters and is idempotent", () => {
    const once = normalise("a\u0000b\u200bc  d\n\n\n e").text;
    expect(once).toBe("abc d\n\ne");
    expect(normalise(once).text).toBe(once);
  });
});

describe("validPages", () => {
  it("accepts ascending ranges inside the text and rejects the rest", () => {
    expect(validPages([[0, 5, "1"], [5, 10, "2"]], 10)).toBe(true);
    expect(validPages([[0, 5, "1"], [4, 10, "2"]], 10)).toBe(false);
    expect(validPages([[0, 11, "1"]], 10)).toBe(false);
    expect(validPages([[0, 5, ""]], 10)).toBe(false);
    expect(validPages([[0, 5]], 10)).toBe(false);
    expect(validPages("nope", 10)).toBe(false);
  });
});

describe("splitPassages", () => {
  it("tiles English text with no passage over the maximum, carrying headings", () => {
    const { text } = normalise(english);
    const passages = splitPassages(text, [], "en");
    assertTiles(text, passages);
    expect(passages[0]?.heading).toBe("The Federalist No. 10");
    const causes = passages.find((p) => text.slice(p.start, p.end).includes("By a faction"));
    expect(causes?.heading).toBe("The causes of faction");
    // Sentences are not cut in the middle when they fit.
    for (const p of passages) expect(text.slice(p.start, p.end).trimEnd()).toMatch(/[.;:!?\p{L}]$/u);
  });

  it("tiles Spanish text, keeping ¿…? and ¡…! sentences whole", () => {
    const { text } = normalise(spanish);
    const passages = splitPassages(text, [], "es");
    assertTiles(text, passages);
    expect(passages.length).toBeGreaterThan(1);
    expect(passages.some((p) => text.slice(p.start, p.end).includes("¿Quieren que les diga más?"))).toBe(true);
  });

  it("tiles Chinese text with CJK token estimates", () => {
    const { text } = normalise(chinese);
    const passages = splitPassages(text, [], "zh");
    assertTiles(text, passages);
    expect(passages.length).toBeGreaterThan(1);
  });

  it("labels each passage with the page it starts on, from page-broken PDF text", () => {
    const pageTexts = [
      "Chapter One\n\nThe harbour was quiet in the early morning. Fishermen mended their nets. ".repeat(6),
      "By noon the market had filled with traders from the hills. They sold wool and cheese. ".repeat(6),
      "In the evening the lamps were lit along the quay. Children ran between the boats. ".repeat(6),
    ];
    let raw = "";
    const pages: PageRange[] = [];
    pageTexts.forEach((pageText, i) => {
      const start = raw.length;
      raw += pageText + "\n\n";
      pages.push([start, raw.length, String(i + 41)]);
    });
    const normalised = normalise(raw, pages);
    const passages = splitPassages(normalised.text, normalised.pages, "en");
    assertTiles(normalised.text, passages);
    for (const p of passages) {
      expect(p.page).toBe(pageAt(normalised.pages, p.start));
      const page = normalised.pages.find(([s, e]) => p.start >= s && p.start < e);
      expect(p.page).toBe(page?.[2]);
    }
    expect(new Set(passages.map((p) => p.page))).toEqual(new Set(["41", "42", "43"]));
    expect(passages.some((p) => normalised.text.slice(p.start, p.end).includes("traders") && p.page === "42")).toBe(true);
  });

  it("cuts a sentence that alone is over the maximum, at spaces", () => {
    const text = `${"word ".repeat(600)}end.`;
    const passages = splitPassages(text, [], "en");
    assertTiles(text, passages);
    expect(passages.length).toBeGreaterThanOrEqual(4);
    for (const p of passages.slice(0, -1)) expect(text[p.end - 1]).toBe(" ");
  });

  it("is deterministic", () => {
    const { text } = normalise(english);
    expect(splitPassages(text, [], "en")).toEqual(splitPassages(text, [], "en"));
  });

  it("returns nothing for empty text", () => {
    expect(splitPassages("")).toEqual([]);
  });
});
