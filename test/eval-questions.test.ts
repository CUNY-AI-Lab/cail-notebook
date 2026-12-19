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
