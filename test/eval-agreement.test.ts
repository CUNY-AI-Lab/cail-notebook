import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ESM script without types
import { agreementReport, buildSample, nextItem, pageHtml, publicItem, recordAnswer, reportText, undoAnswer } from "../scripts/eval/agreement.mjs";
// @ts-expect-error -- plain ESM script without types
import { cohensKappa, wilson } from "../scripts/eval/pure.mjs";

type Item = { id: string; part: "A" | "B"; judge: string; claim: string; passages: string[] };

/** An invented run: `n` answers, each with citations of every grade and three cited sentences. */
function run(n: number, label: string) {
  const answers = Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    answer: `First claim ${label}${i} [[cite:1]]. Second claim ${label}${i} [[cite:2]]. Third claim ${label}${i} [[cite:3]].`,
    citations: [
      { marker: 1, keyed: false, support: "full", claim: `full ${label}${i}`, passage: `pf ${label}${i}` },
      { marker: 2, keyed: false, support: "partial", claim: `partial ${label}${i}`, passage: `pp ${label}${i}` },
      { marker: 3, keyed: i % 9 === 0, support: i % 9 === 0 ? null : i % 4 === 0 ? "none" : "full", claim: `x ${label}${i}`, passage: `px ${label}${i}` },
      { marker: 4, keyed: true, support: null, claim: "keyed", passage: "keyed passage" },
    ],
    sentences: [
      { factual: true, own: true, any: true, markers: [1] },
      { factual: true, own: i % 2 === 0, any: true, markers: [2] },
      { factual: true, own: false, any: false, markers: [3] },
    ],
  }));
  return { chat: { "model-x": { sets: { s: answers } } } };
}

describe("judge check sample", () => {
  const runs = [run(40, "a"), run(40, "b")];

  it("is deterministic for a seed and different for another", () => {
    const a = buildSample(runs, 5).items.map((x: Item) => x.id);
    expect(buildSample(runs, 5).items.map((x: Item) => x.id)).toEqual(a);
    expect(buildSample(runs, 6).items.map((x: Item) => x.id)).not.toEqual(a);
  });

  it("takes every 'none', fills part A to 50 with partial and full, and leaves keyed citations out", () => {
    const sample = buildSample(runs, 5);
    const partA = sample.items.filter((x: Item) => x.part === "A");
    const nones = runs.flatMap((r) => r.chat["model-x"].sets.s.flatMap((a) => a.citations.filter((c) => !c.keyed && c.support === "none"))).length;
    expect(nones).toBeGreaterThan(0);
    expect(partA).toHaveLength(50);
    expect(partA.filter((x: Item) => x.judge === "none")).toHaveLength(nones);
    const partial = partA.filter((x: Item) => x.judge === "partial").length;
    const full = partA.filter((x: Item) => x.judge === "full").length;
    expect(partial + full).toBe(50 - nones);
    expect(Math.abs(partial - full)).toBeLessThanOrEqual(1);
    expect(partA.some((x: Item) => x.claim === "keyed")).toBe(false);
  });

  it("takes 15 supported and 15 unsupported sentences, with the text and the passages they cite", () => {
    const partB = buildSample(runs, 5).items.filter((x: Item) => x.part === "B");
    expect(partB.filter((x: Item) => x.judge === "not")).toHaveLength(15);
    expect(partB.filter((x: Item) => x.judge === "supported")).toHaveLength(15);
    for (const item of partB) {
      expect(item.claim).toMatch(/claim/);
      expect(item.passages.length).toBeGreaterThan(0);
    }
  });

  it("reads runs given for part B for sentences only", () => {
    const sample = buildSample([run(40, "a")], 5, [run(40, "b")]);
    const partA = sample.items.filter((x: Item) => x.part === "A");
    expect(partA.every((x: Item) => !x.claim.includes(" b"))).toBe(true);
    expect(sample.available.sentences).toBe(2 * buildSample([run(40, "a")], 5).available.sentences);
  });

  it("never shows the judge's verdict on the page or in an item", () => {
    const sample = buildSample(runs, 5);
    const html = pageHtml();
    expect(html).not.toMatch(/judge"|supports_at_all|verdict/u);
    for (const item of sample.items) expect(html).not.toContain(item.claim);
    const state = { items: sample.items, answers: {} as Record<string, string>, order: [] as string[] };
    const item = nextItem(state);
    expect(Object.keys(item).sort()).toEqual(["claim", "id", "index", "part", "passages", "total"]);
    expect(JSON.stringify(publicItem(sample.items[0], 0, 1))).not.toContain(`"judge"`);
  });

  it("records, rejects a label the part does not allow, undoes, and is done after the last item", () => {
    const sample = buildSample(runs, 5);
    const state = { items: sample.items.slice(0, 3), answers: {} as Record<string, string>, order: [] as string[] };
    const first = nextItem(state);
    expect(recordAnswer(state, first.id, first.part === "A" ? "supported" : "partial")).toBe(false);
    expect(recordAnswer(state, first.id, first.part === "A" ? "full" : "supported")).toBe(true);
    expect(nextItem(state).id).not.toBe(first.id);
    expect(undoAnswer(state)).toBe(true);
    expect(nextItem(state).id).toBe(first.id);
    for (const x of state.items) recordAnswer(state, x.id, x.part === "A" ? "none" : "not");
    expect(nextItem(state)).toBeNull();
  });
});

describe("judge check report", () => {
  const items = [
    ...["full", "full", "partial", "partial", "none", "none", "full", "partial", "none", "full"].map((judge, i) => ({ id: `a${i}`, part: "A", judge })),
    ...["supported", "supported", "not", "not"].map((judge, i) => ({ id: `b${i}`, part: "B", judge })),
  ];
  // Person: agrees on 6 of 10 three-way; on "supports at all" disagrees only on a5 (none -> partial) and a6 (full -> none).
  const answers = { a0: "full", a1: "partial", a2: "partial", a3: "full", a4: "none", a5: "partial", a6: "none", a7: "partial", a8: "none", a9: "full", b0: "supported", b1: "not", b2: "not", b3: "not" };

  it("computes agreement, 'supports at all', kappa and the confusion table", () => {
    const r = agreementReport(items, answers);
    expect(r.A.answered).toBe(10);
    expect(r.A.agreement).toBeCloseTo(0.6, 10);
    expect(r.A.supports_at_all).toBeCloseTo(0.8, 10);
    expect(r.A.gate).toBe(false);
    expect(r.A.confusion.full).toEqual({ full: 2, partial: 1, none: 1 });
    expect(r.A.confusion.partial).toEqual({ full: 1, partial: 2, none: 0 });
    expect(r.A.confusion.none).toEqual({ full: 0, partial: 1, none: 2 });
    expect(r.B.agreement).toBeCloseTo(0.75, 10);
    expect(r.B.confusion).toEqual({ supported: { supported: 1, not: 1 }, not: { supported: 0, not: 2 } });
    // Kappa for B: po 0.75; pe = 0.5*0.25 + 0.5*0.75 = 0.5; kappa 0.5.
    expect(r.B.kappa).toBeCloseTo(0.5, 10);
    expect(reportText(r)).toContain("FAIL");
  });

  it("kappa and Wilson intervals on known values", () => {
    expect(cohensKappa([["a", "a"], ["b", "b"]])).toBe(1);
    expect(cohensKappa([])).toBeNull();
    const [low, high] = wilson(95, 100);
    expect(low).toBeCloseTo(0.8882, 3);
    expect(high).toBeCloseTo(0.9785, 3);
    expect(wilson(0, 0)).toBeNull();
  });
});
