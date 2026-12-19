import { describe, expect, it } from "vitest";
import { encodeUnderLimit, fitWithin, MAX_OCR_BASE64 } from "../ingest/image";
import { fileType, isLegacyPpt } from "../ingest/ingest";
import { MAX_ADDRESSES, parseAddresses, progressSummary } from "./addresses";

describe("several web addresses", () => {
  it("one per line: blank lines skipped, repeats dropped, others reported, at most ten", () => {
    expect(parseAddresses("https://a.example/1\n\n  https://b.example/2 \nhttps://a.example/1\nnot a link")).toEqual({ urls: ["https://a.example/1", "https://b.example/2"], invalid: ["not a link"], tooMany: false });
    const many = Array.from({ length: 12 }, (_, i) => `https://x.example/${i}`).join("\n");
    const parsed = parseAddresses(many);
    expect(parsed.tooMany).toBe(true);
    expect(parsed.urls).toHaveLength(MAX_ADDRESSES);
  });
});

describe("a big drop's summary", () => {
  it("shows only when more than three things are in progress, counting ready sources against all", () => {
    const s = (status: string) => ({ status });
    expect(progressSummary([s("ready"), s("indexing")], 2)).toBeNull();
    expect(progressSummary([s("ready"), s("ready"), s("indexing"), s("failed")], 3)).toBe("2 of 6 ready");
  });
});

describe("images and slides", () => {
  it("knows the new kinds and refuses legacy .ppt", () => {
    expect(fileType({ name: "deck.pptx", type: "" })).toBe("pptx");
    for (const name of ["a.jpg", "b.JPEG", "c.png", "d.webp"]) expect(fileType({ name, type: "" })).toBe("image");
    expect(isLegacyPpt({ name: "old.ppt", type: "" })).toBe(true);
    expect(fileType({ name: "old.ppt", type: "" })).toBeNull();
  });

  it("scales the long side to at most 2,000 px, never enlarging", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500 });
    expect(fitWithin(1000, 3000, 2000)).toEqual({ width: 667, height: 2000 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("tries smaller encodings until the image fits the OCR limit", async () => {
    const tried: Array<[number, number]> = [];
    const sizes = [MAX_OCR_BASE64 * 2, MAX_OCR_BASE64 + 1, MAX_OCR_BASE64 - 10];
    const result = await encodeUnderLimit(
      async (side, quality) => {
        tried.push([side, quality]);
        return new Blob([String(tried.length)]);
      },
      async () => "x".repeat(sizes[tried.length - 1] ?? 1),
    );
    expect(tried).toHaveLength(3);
    expect(result.base64.length).toBeLessThanOrEqual(MAX_OCR_BASE64);
    await expect(encodeUnderLimit(async () => new Blob(["x"]), async () => "x".repeat(MAX_OCR_BASE64 + 1))).rejects.toThrow(/too large/u);
  });
});
