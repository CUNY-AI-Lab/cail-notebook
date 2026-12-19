import { describe, expect, it } from "vitest";
import { addSource, api, call, chatBodies, createNotebook, json, makeEnv } from "./helpers";
import { citeOutput, parseModelJson, pruneUncited, topicQueries } from "../worker/src/artifacts/run";
import { candidatesPerSource, evidenceCost, fold, quoteIn, readCandidates } from "../worker/src/artifacts/evidence";
import { compareSortKeys, expandKeys, roundRobin, totalFor } from "../worker/src/artifacts/merge";
import { closedPrefixes } from "../worker/src/artifacts/json";
import { estimateTokens } from "../worker/src/passages";

const TEXT = `The Constitution was signed on September 17, 1787.\n\nThe Federalist No. 10 appeared on November 22, 1787.\n\nThe Bill of Rights was ratified on December 15, 1791.`;

/** The passages a model call was given: IDs and text. */
const supplied = (body: any) => [...String(body.messages[1].content).matchAll(/<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/gu)].map((m) => ({ id: m[1]!, text: m[2]! }));
const isDescribe = (body: any) => String(body.messages[0].content).startsWith("You describe one source");
const isEvidence = (body: any) => String(body.messages[0].content).startsWith("You gather material from one source");
const isFaq = (body: any) => String(body.messages[0].content).includes("questions a student would ask");
const isReduce = (body: any) => String(body.messages[0].content).startsWith("You turn candidate items");
/** The first words of a passage, as a model quotes them. */
const quoteOf = (text: string, words = 8) => text.split(/\s+/u).slice(0, words).join(" ");
const keysOf = (body: any) => [...String(body.messages[1].content).matchAll(/^(K\d+) \[S(\d+)\]/gmu)].map((m) => ({ key: m[1]!, source: Number(m[2]) }));

type Item = Record<string, unknown>;
/** A fake Gateway: describes sources, answers evidence calls with `evidence`, and reduce calls with `reduce`. */
async function studioEnv(evidence: (body: any, passages: Array<{ id: string; text: string }>) => unknown, reduce?: (body: any) => unknown, overrides: Record<string, string> = {}) {
  return makeEnv(overrides as any, {
    chat: (body) => {
      if (isDescribe(body)) return { content: JSON.stringify({ summary: "A source.", topics: ["harbour", "strike"] }) };
      if (isEvidence(body)) {
        const value = evidence(body, supplied(body));
        return { content: typeof value === "string" ? value : JSON.stringify(value) };
      }
      if (isReduce(body) && reduce) {
        const value = reduce(body);
        return { content: typeof value === "string" ? value : JSON.stringify(value) };
      }
      return { content: "{}" };
    },
  });
}

/** `count` candidates under `part`, one per passage given (going round again if there are fewer), each quoting its passage. */
const perPassage = (part: string, make: (p: { id: string; text: string }, i: number) => Item, count = 3) => (_: any, passages: Array<{ id: string; text: string }>) => ({
  [part]: Array.from({ length: count }, (_, i) => passages[i % passages.length]!).map((p, i) => ({ ...make(p, i), citations: [p.id], quote: quoteOf(p.text) })),
});

const counts = async (env: any) => {
  const bodies = await chatBodies(env);
  return { evidence: bodies.filter(isEvidence).length, reduce: bodies.filter(isReduce).length };
};

const make = (env: any, id: string, body: Item) => call(api(`/notebooks/${id}/artifacts`), { method: "POST", body, env });

describe("studio", () => {
  it("makes a timeline from each source's evidence in JSON mode, in date order, and saves it", async () => {
    const env = await studioEnv((_, passages) => ({
      events: [
        { date_text: "1791", sort_key: "1791", event: "Bill of Rights", citations: [passages[0]!.id], quote: "The Bill of Rights was ratified on December 15" },
        { date_text: "September 17, 1787", sort_key: "1787-09-17", event: "Constitution signed", citations: [passages[0]!.id, "S9.9"], quote: "The Constitution was signed on September 17, 1787." },
      ],
    }));
    const id = await createNotebook(env);
    await addSource(env, id, TEXT, { title: "Dates" });
    const res = await make(env, id, { kind: "timeline" });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact).toMatchObject({ kind: "timeline", title: "Timeline", mode: "sources", evidence: { candidates: 2, dropped: 0, moved: 0 } });
    expect(artifact.body.events.map((e: any) => e.event)).toEqual(["Constitution signed", "Bill of Rights"]);
    expect(artifact.body.events[0].citations).toEqual([1]);
    expect(artifact.citations[0]).toMatchObject({ marker: 1, id: "S1.1" });
    const call1 = (await chatBodies(env)).find(isEvidence);
    expect(call1.response_format).toEqual({ type: "json_object" });
    expect(await counts(env)).toEqual({ evidence: 1, reduce: 0 });
    const listed = await json(await call(api(`/notebooks/${id}/artifacts`), { env }));
    expect(listed.artifacts).toHaveLength(1);
    expect(listed.artifacts[0].evidence).toEqual({ candidates: 2, dropped: 0, moved: 0 });
    expect((await call(api(`/notebooks/${id}/artifacts/${artifact.id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("refuses a reply it cannot use with 502 invalid_model_response, and does not keep it", async () => {
    let reply: unknown = "not json at all";
    const env = await studioEnv(() => reply);
    const id = await createNotebook(env);
    await addSource(env, id, TEXT, { title: "Dates" });
    const r1 = await make(env, id, { kind: "faq" });
    expect(r1.status).toBe(502);
    expect((await json(r1)).error.code).toBe("invalid_model_response");
    expect(r1.headers.get("x-should-retry")).toBe("false");
    // Nothing was stored: the next try asks again, and a good reply now makes the FAQ.
    reply = { items: [{ question: "Q1", answer: "A1", citations: ["S1.1"], quote: "The Constitution was signed on September 17" }, { question: "Q2", answer: "A2", citations: ["S1.1"], quote: "The Federalist No. 10 appeared on November 22" }] };
    const r2 = await make(env, id, { kind: "faq" });
    expect(r2.status).toBe(201);
    expect(await counts(env)).toEqual({ evidence: 2, reduce: 1 });
  });

  it("re-cites a candidate whose quote is in a neighbouring passage, and drops one whose quote is nowhere", async () => {
    const paragraph = (i: number) => [0, 1, 2, 3, 4].map((j) => `In paragraph ${i}, line ${j}, the dockers of pier ${i} ${["met", "struck", "marched", "voted", "sang"][j]} in the spring of ${1900 + i * 5 + j}.`).join(" ");
    const env = await studioEnv((_, passages) => {
      const [first, second, third] = passages;
      return {
        cards: [
          // The quote is in the second passage, but the model cited the first.
          { front: "Pier 1?", back: "Struck.", citations: [first!.id], quote: quoteOf(second!.text, 10) },
          // The quote is in no passage of the source.
          { front: "Invented?", back: "Yes.", citations: [first!.id], quote: "the harbour master resigned in disgrace that winter" },
          { front: "Pier 0?", back: "Met.", citations: [first!.id], quote: quoteOf(first!.text, 10) },
          { front: "Pier 2?", back: "Marched.", citations: [third!.id], quote: quoteOf(third!.text, 10) },
          // No quote at all.
          { front: "Unquoted?", back: "Yes.", citations: [third!.id] },
        ],
      };
    });
    const id = await createNotebook(env);
    await addSource(env, id, Array.from({ length: 6 }, (_, i) => paragraph(i)).join("\n\n"), { title: "Piers" });
    const res = await make(env, id, { kind: "flashcards" });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.evidence).toEqual({ candidates: 3, dropped: 2, moved: 1 });
    expect(artifact.body.cards.map((c: any) => c.front)).toEqual(["Pier 1?", "Pier 0?", "Pier 2?"]);
    const ids = (markers: number[]) => markers.map((m) => artifact.citations.find((c: any) => c.marker === m).id);
    expect(ids(artifact.body.cards[0].citations)[0]).toBe("S1.2");
    expect(ids(artifact.body.cards[1].citations)).toEqual(["S1.1"]);
  });

  it("over fifty sources, flashcards take one evidence call per source and no reduce call, cover every source, and reuse the evidence", async () => {
    const env = await studioEnv((body, passages) => {
      const n = passages[0]!.id.slice(1).split(".")[0];
      return { cards: [0, 1].map((i) => ({ front: `Source ${n} card ${i}`, back: "Back", citations: [passages[0]!.id], quote: quoteOf(passages[0]!.text) })) };
    });
    const id = await createNotebook(env);
    for (let n = 1; n <= 50; n++) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday to talk about wages.`, { title: `Letter ${n}` });
    // Asked for at once, fifty unread sources are refused: the page reads them first.
    const early = await make(env, id, { kind: "flashcards" });
    expect(early.status).toBe(409);
    expect((await json(early)).error.code).toBe("evidence_needed");
    const plan = await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "flashcards" }, env }));
    expect(plan.sources).toBe(50);
    expect(plan.uncached).toHaveLength(50);
    expect(plan.estimate_usd).toBeGreaterThan(0);
    for (const sid of plan.uncached) {
      const read = await json(await call(api(`/notebooks/${id}/evidence`), { method: "POST", body: { kind: "flashcards", source_id: sid }, env }));
      expect(read).toMatchObject({ source_id: sid, cached: false, failed: false, candidates: 2 });
    }
    expect(await counts(env)).toEqual({ evidence: 50, reduce: 0 });
    const res = await make(env, id, { kind: "flashcards" });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.body.cards).toHaveLength(totalFor("flashcards", 50));
    expect(artifact.sources_used).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(artifact.sources_unused).toEqual([]);
    // A second set reads nothing again.
    expect((await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "flashcards" }, env }))).uncached).toEqual([]);
    expect((await make(env, id, { kind: "flashcards" })).status).toBe(201);
    expect(await counts(env)).toEqual({ evidence: 50, reduce: 0 });
  }, 240_000);

  it("a source whose evidence reply is unusable counts as read, so twelve bad sources do not block the study aid", async () => {
    const env = await studioEnv((body, passages) => {
      const n = Number(passages[0]!.id.slice(1).split(".")[0]);
      if (n <= 12) return "not json at all";
      return { cards: [0, 1, 2, 3, 4, 5].map((i) => ({ front: `Source ${n} card ${i}`, back: "Back", citations: [passages[0]!.id], quote: quoteOf(passages[0]!.text) })) };
    });
    const id = await createNotebook(env);
    for (let n = 1; n <= 14; n++) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday to talk about wages.`, { title: `Letter ${n}` });
    const plan = await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "flashcards" }, env }));
    for (const sid of plan.uncached) await (await call(api(`/notebooks/${id}/evidence`), { method: "POST", body: { kind: "flashcards", source_id: sid }, env })).text();
    expect((await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "flashcards" }, env }))).uncached).toEqual([]);
    const res = await make(env, id, { kind: "flashcards" });
    expect(res.status).toBe(201);
    expect((await json(res)).artifact.sources_used).toEqual([13, 14]);
  }, 120_000);

  it("a reduce reply citing an unknown key loses that citation and nothing else; a source it leaves out is added", async () => {
    let reduceReply: (body: any) => unknown = () => ({});
    const env = await studioEnv(
      perPassage("items", (p) => ({ question: `About ${p.id}?`, answer: "An answer." }), 1),
      (body) => reduceReply(body),
    );
    const id = await createNotebook(env);
    for (const n of [1, 2, 3]) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday.`, { title: `Letter ${n}` });
    reduceReply = (body) => {
      const keys = keysOf(body);
      expect(String(body.messages[1].content)).toContain(`Valid keys: K1 to K${keys.length}.`);
      return { items: keys.map((k, i) => ({ question: `Merged ${k.source}?`, answer: "Merged.", keys: i === 0 ? [k.key, "K99", "S1.1"] : [k.key] })) };
    };
    const res = await make(env, id, { kind: "faq" });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.items_dropped ?? 0).toBe(0);
    expect(artifact.body.items.map((i: any) => i.question)).toEqual(["Merged 1?", "Merged 2?", "Merged 3?"]);
    expect(artifact.body.items[0].citations).toHaveLength(1);
    expect(artifact.sources_used).toEqual([1, 2, 3]);

    // The reduce leaves source 3 out: its own candidate is added.
    reduceReply = (body) => ({ items: keysOf(body).filter((k) => k.source !== 3).map((k) => ({ question: `Merged ${k.source}?`, answer: "Merged.", keys: [k.key] })) });
    const again = await json(await make(env, id, { kind: "faq", focus: "pier three" }));
    expect(again.artifact.sources_used).toEqual([1, 2, 3]);
    expect(again.artifact.body.items.at(-1).question).toMatch(/^About S3\./u);
  });

  // Release harness (docs/eval/release-2026-12-19.md): on a 50-source notebook the FAQ failed every
  // time (the reduce reply plus one item for each source it left out passed the 80-item limit), and
  // discussion questions reached only 30 of 50 sources (the top-up stopped at 20).
  it("over fifty sources, the top-up keeps within the limits and reaches every source", async () => {
    const env = await studioEnv(
      (body, passages) => perPassage(isFaq(body) ? "items" : "questions", (p) => ({ question: `About ${p.id}?`, answer: "An answer.", draws_on: "The letter." }), 2)(body, passages),
      (body) => {
        const keys = keysOf(body);
        const few = keys.filter((k) => k.source <= 5);
        if (String(body.messages[0].content).includes("discussion")) return { groups: [{ heading: "Wages", questions: few.slice(0, 10).map((k) => ({ question: `Q ${k.key}?`, draws_on: "Letters.", keys: [k.key] })) }] };
        return { items: Array.from({ length: 80 }, (_, i) => ({ question: `Q${i}?`, answer: "A.", keys: [few[i % few.length]!.key] })) };
      },
    );
    const id = await createNotebook(env);
    for (let n = 1; n <= 50; n++) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday to talk about wages.`, { title: `Letter ${n}` });
    for (const kind of ["faq", "discussion"]) {
      const plan = await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind }, env }));
      for (const sid of plan.uncached) await call(api(`/notebooks/${id}/evidence`), { method: "POST", body: { kind, source_id: sid }, env });
      const res = await make(env, id, { kind });
      expect(res.status).toBe(201);
      const { artifact } = await json(res);
      expect(artifact.sources_used).toHaveLength(50);
      if (kind === "faq") expect(artifact.body.items.length).toBeLessThanOrEqual(80);
      else {
        expect(artifact.body.groups.length).toBeLessThanOrEqual(20);
        expect(artifact.body.groups.every((g: any) => g.questions.length <= 20)).toBe(true);
      }
    }
  }, 240_000);

  it("a reduce reply it cannot use falls back to the candidates themselves", async () => {
    const env = await studioEnv((body, passages) => perPassage(isFaq(body) ? "items" : "questions", (p) => ({ question: `About ${p.id}?`, answer: "An answer.", draws_on: "The letter." }), 1)(body, passages), () => "garbage");
    const id = await createNotebook(env);
    for (const n of [1, 2]) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday.`, { title: `Letter ${n}` });
    const faq = await json(await make(env, id, { kind: "faq" }));
    expect(faq.artifact.body.items).toHaveLength(2);
    const discussion = await json(await make(env, id, { kind: "discussion" }));
    expect(discussion.artifact).toMatchObject({ kind: "discussion", title: "Discussion questions", sources_used: [1, 2] });
  });

  it("rejects an unknown kind, naming every kind", async () => {
    const env = await studioEnv(() => "{}");
    const id = await createNotebook(env);
    const res = await make(env, id, { kind: "podcast" });
    expect(res.status).toBe(400);
    expect((await json(res)).error.message).toContain("flashcards, discussion questions or a table");
    expect((await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "matrix" }, env })).status).toBe(400);
  });

  it("a focus reaches the evidence prompt escaped, is refused over 300 characters, keys the stored evidence, and is kept with the study aid", async () => {
    const env = await studioEnv((body, passages) => {
      // The third source gives nothing (front matter, say).
      if (passages[0]!.id.startsWith("S3.")) return { items: [] };
      return { items: passages.slice(0, 2).map((p, i) => ({ question: `Q${p.id}${i}`, answer: "A", citations: [p.id], quote: quoteOf(p.text, 6) })) };
    }, (body) => ({ items: keysOf(body).map((k) => ({ question: `Merged ${k.key}`, answer: "A", keys: [k.key] })) }));
    const id = await createNotebook(env);
    await addSource(env, id, TEXT, { title: "Dates" });
    await addSource(env, id, "The Federalist was written by Hamilton, Madison and Jay.", { title: "Authors" });
    await addSource(env, id, "A third source nobody cites.", { title: "Unused" });
    expect((await make(env, id, { kind: "faq", focus: "x".repeat(301) })).status).toBe(400);
    const res = await make(env, id, { kind: "faq", focus: "  week 5 <b>readings</b> " });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    const system = String((await chatBodies(env)).find(isEvidence).messages[0].content);
    expect(system).toContain("<focus>week 5 ‹b›readings‹/b›</focus>");
    expect(system.indexOf("<focus>")).toBeLessThan(system.indexOf("Rules:"));
    expect(artifact).toMatchObject({ sources_used: [1, 2], sources_offered: 3, sources_unused: [3], focus: "week 5 <b>readings</b>" });
    const listed = (await json(await call(api(`/notebooks/${id}/artifacts`), { env }))).artifacts[0];
    expect(listed).toMatchObject({ sources_used: [1, 2], sources_offered: 3, focus: "week 5 <b>readings</b>" });
    expect(listed.body._meta).toBeUndefined();
    expect((await counts(env)).evidence).toBe(3);
    // The same focus reuses the evidence (an empty reply is kept too); another focus reads again.
    const plan = (focus: string) => call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "faq", focus }, env }).then(json);
    expect((await plan("week 5 <B>readings</b>")).uncached).toEqual([]);
    expect((await plan("week 6")).uncached).toHaveLength(3);
  });

  it("deleting a source deletes its evidence", async () => {
    const env = await studioEnv(perPassage("cards", (p, i) => ({ front: `F ${p.id} ${i}`, back: "B" }), 3));
    const id = await createNotebook(env);
    const kept = await addSource(env, id, TEXT, { title: "Dates" });
    const gone = await addSource(env, id, "The Federalist was written by Hamilton, Madison and Jay.", { title: "Authors" });
    expect((await make(env, id, { kind: "flashcards" })).status).toBe(201);
    expect((await call(api(`/notebooks/${id}/sources/${gone.id}`), { method: "DELETE", env })).status).toBe(204);
    const again = await addSource(env, id, "The Federalist was written by Hamilton, Madison and Jay.", { title: "Authors again" });
    const plan = await json(await call(api(`/notebooks/${id}/evidence/plan`), { method: "POST", body: { kind: "flashcards" }, env }));
    expect(plan.uncached).toEqual([again.id]);
    expect(plan.uncached).not.toContain(kept.id);
    // Reading a source that is not ticked is refused.
    expect((await call(api(`/notebooks/${id}/evidence`), { method: "POST", body: { kind: "flashcards", source_id: gone.id }, env })).status).toBe(400);
  });

  it("refuses flashcards whose quotes are in no source", async () => {
    const env = await studioEnv((_, passages) => ({ cards: [1, 2, 3].map((i) => ({ front: `F${i}`, back: "B", citations: [passages[0]!.id], quote: "words that appear in none of the passages at all" })) }));
    const id = await createNotebook(env);
    await addSource(env, id, TEXT, { title: "Dates" });
    const res = await make(env, id, { kind: "flashcards" });
    expect(res.status).toBe(502);
  });

  it("a source too long to read whole gives its evidence call its best passages, within the budget", async () => {
    const env = await studioEnv(perPassage("cards", (p, i) => ({ front: `F ${p.id} ${i}`, back: "B" }), 4), undefined, { STUDIO_WHOLE_TOKENS: "50" });
    const id = await createNotebook(env);
    const paragraph = (i: number) => `Section ${i} of the harbour commission report on wages, piers and the strike of 1910. `.repeat(6);
    await addSource(env, id, Array.from({ length: 400 }, (_, i) => paragraph(i)).join("\n\n"), { title: "Report" });
    expect((await make(env, id, { kind: "flashcards" })).status).toBe(201);
    const body = (await chatBodies(env)).find(isEvidence);
    const passages = supplied(body);
    expect(passages.length).toBeGreaterThan(3);
    expect(passages.every((p) => p.id.startsWith("S1."))).toBe(true);
    expect(passages.reduce((sum, p) => sum + estimateTokens(p.text), 0)).toBeLessThanOrEqual(24_000);
  }, 120_000);
});

describe("studio pieces", () => {
  it("parses fenced and repaired JSON, and numbers citations once", () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson('<think>plan</think>\n{"a": [1, 2,], }')).toEqual({ a: [1, 2] });
    expect(() => parseModelJson("no json")).toThrow();
    const target = { id: "S1.1", source_id: "s", source_n: 1, source_title: "t", page: null, seq: 1 };
    const { citations } = citeOutput({ items: [{ citations: ["s1.1"] }, { citations: ["[S1.1]"] }] }, new Map([["S1.1", target]]));
    expect(citations).toHaveLength(1);
  });

  it("prunes empty groups with their uncited items, never the root", () => {
    const body = { title: "T", overview: "O", sections: [{ heading: "A", points: [{ text: "x", citations: [] }] }, { heading: "B", points: [{ text: "y", citations: [1] }, { text: "z", citations: [] }] }] };
    expect(pruneUncited(body)).toBe(2);
    expect(body.sections).toEqual([{ heading: "B", points: [{ text: "y", citations: [1] }] }]);
  });

  it("checks quotes by their letters, across hyphenated line ends and ellipses", () => {
    const passage = "The dockers of pier 4 met on a Tuesday;\nwages were cut in the spring, and the strike be-\ngan in May.";
    expect(quoteIn("the dockers of Pier 4 met on a Tuesday", passage)).toBe(true);
    expect(quoteIn("wages were cut in the spring, and the strike began in May", passage)).toBe(true);
    expect(quoteIn("The dockers of pier 4 met … the strike began in May", passage)).toBe(true);
    expect(quoteIn("the dockers of pier 5 met", passage)).toBe(false);
    expect(quoteIn("pier", passage)).toBe(false);
    expect(fold("Ça\u00adva — «bien»")).toBe("çava bien");
  });

  it("reads each candidate on its own, and a cut-off reply up to its last whole item", () => {
    const value = { cards: [{ front: "F1", back: "B1", citations: ["S1.1"], quote: "q" }, { front: "", back: "B2" }, "junk", { front: "F3", back: "B3" }] };
    expect(readCandidates("flashcards", value).map((c) => c.fields.front)).toEqual(["F1", "F3"]);
    const cut = '{"cards": [{"front": "F1", "back": "B1", "citations": ["S1.1"], "quote": "q"}, {"front": "F2", "ba';
    const prefix = [...closedPrefixes(cut)].find((p) => readCandidates("flashcards", p).length);
    expect(readCandidates("flashcards", prefix)).toHaveLength(1);
  });

  it("chooses round-robin across sources, dedupes, sorts dates and expands keys", () => {
    const c = (front: string) => ({ part: "cards", fields: { front }, citations: [`S1.1`], quote: "" });
    const picked = roundRobin([{ source_n: 1, candidates: [c("a"), c("b"), c("c")] }, { source_n: 2, candidates: [c("A"), c("d")] }], "cards", 4, (x) => String(x.fields.front).toLowerCase());
    expect(picked.map((p) => p.fields.front)).toEqual(["a", "b", "d", "c"]);
    expect(["1850", "-0044", "1787-11-22", "undated"].sort(compareSortKeys)).toEqual(["-0044", "1787-11-22", "1850", "undated"]);
    const keys = new Map([["K1", { part: "items", fields: {}, citations: ["S1.2", "S1.3"], quote: "", source_n: 1 }]]);
    expect(expandKeys({ items: [{ q: "x", keys: ["k1", "K7"] }] }, keys)).toEqual({ items: [{ q: "x", citations: ["S1.2", "S1.3"] }] });
  });

  it("scales the totals and the ask per source with the number of sources", () => {
    expect(totalFor("flashcards", 3)).toBe(30);
    expect(totalFor("flashcards", 50)).toBe(50);
    expect(totalFor("flashcards", 200)).toBe(60);
    expect(totalFor("quiz", 40)).toBe(40);
    expect(candidatesPerSource("flashcards", 1)).toBe(30);
    expect(candidatesPerSource("flashcards", 4)).toBe(15);
    expect(candidatesPerSource("flashcards", 50)).toBe(6);
    expect(evidenceCost([{ token_estimate: 10_000 }], { pricing: { currency: "USD", unit: "million_tokens", input: 1, output: 2 } })).toBeCloseTo((10_900 + 2 * 1_500) / 1_000_000, 6);
  });

  it("draws topics from the sources in turn", () => {
    const src = (n: number, topics: string[]) => ({ id: `s${n}`, n, title: "", language: null, summary: null, topics, token_estimate: 1, status: "ready", sections: 0 });
    expect(topicQueries([src(2, ["b1", "b2"]), src(1, ["a1", "A1", "a2"])], 3)).toEqual(["a1", "b1", "b2"]);
  });
});
