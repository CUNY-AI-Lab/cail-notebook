// The question checker, the passage draw, the manifest comparison and the report's groups
// (BUILD-PLAN-5 0B), on invented data.
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without types
import { checkQuestions, sharedRun } from "../scripts/eval/verify-questions.mjs";
// @ts-expect-error -- plain ESM script without types
import { drawPassages } from "../scripts/eval/sample-passages.mjs";
// @ts-expect-error -- plain ESM script without types
import { disagreements, titleMatch } from "../scripts/eval/verify-manifest.mjs";
// @ts-expect-error -- plain ESM script without types
import { interval, retrievalGroups } from "../scripts/eval/lib.mjs";
// @ts-expect-error -- plain ESM script without types
import { hitsFrom, scoreHits, signTest } from "../scripts/eval/retrieval-variants.mjs";

const TEXTS = {
  "a.pdf": "The harbour strike of 1910 began when the dockers refused the new wage scale offered by the shipping firms.",
  "b.pdf": "Crop rotation keeps the soil fertile, as the farmers of the valley learned after three failed harvests.",
};
const counts = { single: 1, multi: 0, followup: 0, unanswerable: 1 };

describe("verify-questions", () => {
  const good = [
    { id: "x-1", type: "single", q: "Why did the dock workers stop work?", keys: ["refused the new wage scale offered by the shipping firms"], sources: ["a.pdf"], names_source: false, names_section: false, lang: "en", pos: "end" },
    { id: "x-2", type: "unanswerable", q: "Who owned the shipping firms?", keys: [], sources: [], why_absent: "No owner is named.", names_source: false, names_section: false, lang: "en", pos: null },
  ];

  it("passes well-formed questions, and fails one without its tags", () => {
    expect(checkQuestions(good, TEXTS, { counts }).failures).toEqual([]);
    const { names_source: _, ...untagged } = good[0]!;
    expect(checkQuestions([untagged, good[1]], TEXTS, { counts }).failures.join(" ")).toMatch(/names_source/u);
  });

  it("fails a key that is not verbatim, too short, found in an unnamed source, or a lexical giveaway", () => {
    const bad = (over: Record<string, unknown>) => checkQuestions([{ ...good[0], ...over }, good[1]], TEXTS, { counts }).failures;
    expect(bad({ keys: ["refused the old wage scale offered"] })).not.toEqual([]);
    expect(bad({ keys: ["the new wage"] })).not.toEqual([]);
    expect(bad({ sources: ["b.pdf"] })).not.toEqual([]);
    expect(bad({ q: "Why was it that they refused the new wage scale offered?" })).not.toEqual([]);
    expect(bad({ sources: ["missing.pdf"] })).not.toEqual([]);
  });

  it("fails a follow-up without `after`, a repeated id and wrong type counts", () => {
    const followup = { ...good[0], type: "followup" };
    expect(checkQuestions([followup, good[1]], TEXTS, { counts: { ...counts, single: 0, followup: 1 } }).failures.join(" ")).toMatch(/after/u);
    expect(checkQuestions([good[0], { ...good[1], id: "x-1" }], TEXTS, { counts }).failures.join(" ")).toMatch(/repeats/u);
    expect(checkQuestions([good[0]], TEXTS, { counts }).failures).not.toEqual([]);
  });

  it("finds a shared run of five words", () => {
    expect(sharedRun("they refused the new wage scale today", "refused the new wage scale offered")).toBeGreaterThanOrEqual(5);
    expect(sharedRun("a different question entirely", "refused the new wage scale offered")).toBeLessThan(5);
  });
});

describe("sample-passages", () => {
  const sources = ["a", "b", "c"].map((f) => ({ file: f, passages: Array.from({ length: 9 }, (_, i) => ({ seq: i + 1, text: `${f} passage ${i + 1}` })) }));

  it("is reproducible for a seed, and takes every source before any repeats", () => {
    const one = drawPassages(sources, { seed: 5, notebook: "nb", count: 6 });
    expect(drawPassages(sources, { seed: 5, notebook: "nb", count: 6 })).toEqual(one);
    expect(new Set(one.slice(0, 3).map((d: { source: string }) => d.source)).size).toBe(3);
    expect(new Set(one.map((d: { source: string; seq: number }) => `${d.source}#${d.seq}`)).size).toBe(6);
    expect(drawPassages(sources, { seed: 6, notebook: "nb", count: 6 })).not.toEqual(one);
  });
});

describe("verify-manifest", () => {
  const want = { title: "Women and GIS", subtitle: "Geospatial Technologies and Feminist Geographies", authors: ["Sara McLafferty"], year: "2005" };

  it("matches a title with or without its subtitle, and agrees when Crossref agrees", () => {
    const record = { title: ["Women and GIS: Geospatial Technologies and Feminist Geographies"], author: [{ given: "Sara", family: "McLafferty" }], "published-print": { "date-parts": [[2005]] } };
    expect(titleMatch(want, record)).toBeGreaterThanOrEqual(0.8);
    expect(disagreements(want, record)).toEqual([]);
  });

  it("reports a year, an author and an organisation listed as author, and accepts any year in year_accept", () => {
    const record = { title: ["Women and GIS"], author: [{ given: "Sara", family: "McLafferty" }, { given: "Al", family: "Extra" }, { name: "A Publisher" }], issued: { "date-parts": [[2006]] } };
    const found = disagreements(want, record).join(" | ");
    expect(found).toMatch(/year/u);
    expect(found).toMatch(/extra at crossref \[extra\]/u);
    expect(found).toMatch(/organisation/u);
    expect(disagreements({ ...want, year_accept: ["2005", "2006"] }, { ...record, author: [{ given: "Sara", family: "McLafferty" }] })).toEqual([]);
  });
});

describe("report groups", () => {
  it("prints a Wilson interval and groups retrieval rows by type and tag", () => {
    expect(interval([9, 10])).toBe(" [59.6–98.2]");
    expect(interval([0, 0])).toBe("");
    const groups = retrievalGroups({
      dh: { rows: [{ type: "single", shown: true, names_source: true, v1: true }, { type: "multi", shown: false, names_source: false, v1: false }] },
    });
    expect(groups.all).toEqual([1, 2]);
    expect(groups["names a source"]).toEqual([1, 1]);
    expect(groups["v1 questions"]).toEqual([1, 1]);
    expect(groups["new questions"]).toEqual([0, 1]);
  });
});

describe("retrieval variants (BUILD-PLAN-5 phase 4)", () => {
  it("the sign test is one-sided and exact", () => {
    expect(signTest(0, 0)).toBe(1);
    expect(signTest(5, 0)).toBeCloseTo(1 / 32);
    expect(signTest(6, 1)).toBeCloseTo(8 / 128);
    expect(signTest(1, 6)).toBeGreaterThan(0.9);
  });

  it("takes hits as the route does: skips a passage within two of one taken, stops at k", () => {
    const row = (id: number, source_id: string, seq: number) => [id, { id, source_id, seq, text: `${source_id}${seq}` }] as const;
    const rows = new Map([row(1, "a", 5), row(2, "a", 6), row(3, "a", 8), row(4, "b", 6), row(5, "a", 2), row(6, "a", 3)]);
    expect(hitsFrom([1, 2, 3, 4, 6, 5, 99], rows, 12).map((h: { id: number }) => h.id)).toEqual([1, 3, 4, 5]);
    expect(hitsFrom([1, 2, 3, 4, 5], rows, 2).map((h: { id: number }) => h.id)).toEqual([1, 3]);
  });

  it("scores a key in the hit's own passage as centre, and in a neighbour as shown", () => {
    const bySeq = new Map([["a#4", { text: "before the strike" }], ["a#5", { text: "the dockers refused the wage scale" }], ["a#6", { text: "after which the firms gave way" }]]);
    const hit = { source_id: "a", seq: 5, text: "the dockers refused the wage scale" };
    expect(scoreHits([hit], ["refused the wage scale"], bySeq)).toEqual({ centre: true, shown: true });
    expect(scoreHits([hit], ["the firms gave way"], bySeq)).toEqual({ centre: false, shown: true });
    expect(scoreHits([hit], ["not there at all"], bySeq)).toEqual({ centre: false, shown: false });
  });
});
