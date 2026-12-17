import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { quantise } from "../worker/src/store/search";
import { MIGRATIONS } from "../worker/src/store/schema";
import frozenV1 from "./fixtures/schema-v1.json";

const LIMITS = { sources: 50, passages: 8000, sourceChars: 1_500_000 };
let counter = 0;
const store = () => env.NOTEBOOKS.get(env.NOTEBOOKS.idFromName(`test-subject:${crypto.randomUUID()}-${counter++}`));

/** A unit vector along one axis, as int8 bytes. */
function axis(i: number, dims = 1024): number[] {
  const v = new Array<number>(dims).fill(0);
  v[i] = 1;
  return v;
}
/** The error code a store call failed with (RPC carries the message). */
async function failure(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "resolved";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
const bytes = (v: number[]) => new Uint8Array(quantise(v).buffer);

async function embedAll(s: ReturnType<typeof store>, jobId: string, vectorFor: (text: string, i: number) => number[]) {
  for (;;) {
    const { job, passages } = await s.nextBatch(jobId);
    if (passages.length === 0) return job;
    await s.storeVectors(jobId, job.cursor, passages.map((p, i) => ({ id: p.id, vector: bytes(vectorFor(p.text, job.cursor + i)) })));
  }
}

const FARMING = "Crop rotation keeps soil fertile. Farmers alternate legumes and grains each season so that nitrogen returns to the fields.";
const HARBOUR = "The lighthouse keeper climbed the spiral stairs at dusk. He trimmed the wick and polished the great lens before nightfall.";

describe("NotebookStore schema", () => {
  it("is the frozen v1 schema when created fresh (migrations are append-only)", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    expect(await s.schemaVersion()).toBe(MIGRATIONS.length);
    expect(MIGRATIONS[0]).toEqual(frozenV1);
  });
});

describe("NotebookStore sources and jobs", () => {
  it("adds a source with tiled passages and an embedding job, and numbers sources without reuse", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: `${FARMING}\n\n${HARBOUR}`, pages: [] }, LIMITS);
    expect(a.n).toBe(1);
    expect(a.status).toBe("indexing");
    expect(a.job?.total).toBeGreaterThan(0);
    await s.deleteSource(a.id);
    const b = await s.addSource({ kind: "text", title: "B", origin: null, language: "en", text: HARBOUR, pages: [] }, LIMITS);
    expect(b.n).toBe(2);
  });

  it("enforces the source, passage and size limits", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, { ...LIMITS, sources: 1 });
    expect(await failure(s.addSource({ kind: "text", title: "B", origin: null, language: "en", text: FARMING, pages: [] }, { ...LIMITS, sources: 1 }))).toBe("too_many_sources");
    expect(await failure(s.addSource({ kind: "text", title: "C", origin: null, language: "en", text: FARMING, pages: [] }, { ...LIMITS, passages: 1 }))).toBe("too_many_passages");
    expect(await failure(s.addSource({ kind: "text", title: "D", origin: null, language: "en", text: "x".repeat(20), pages: [] }, { ...LIMITS, sourceChars: 10 }))).toBe("source_too_long");
    expect(await failure(s.addSource({ kind: "text", title: "E", origin: null, language: "en", text: " \n ", pages: [] }, LIMITS))).toBe("source_empty");
  });

  it("stores vectors idempotently: a replayed step does not double-write or move the cursor", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const text = Array.from({ length: 150 }, (_, i) => `Sentence number ${i} talks about a different topic entirely, with some more words to fill it out nicely.`).join(" ");
    const source = await s.addSource({ kind: "text", title: "Long", origin: null, language: "en", text, pages: [] }, LIMITS);
    const jobId = source.job?.id as string;
    const first = await s.nextBatch(jobId);
    expect(first.passages.length).toBeGreaterThan(0);
    const rows = first.passages.map((p, i) => ({ id: p.id, vector: bytes(axis(i % 1024)) }));
    const after = await s.storeVectors(jobId, 0, rows);
    expect(after.cursor).toBe(rows.length);
    const replay = await s.storeVectors(jobId, 0, rows);
    expect(replay.cursor).toBe(rows.length);
    const done = await embedAll(s, jobId, (_t, i) => axis(i % 1024));
    expect(done.state).toBe("summarising");
    expect(done.cursor).toBe(done.total);
    const ready = await s.finishJob(jobId, "A summary.", ["one", "two"]);
    expect(ready.status).toBe("ready");
    expect(ready.topics).toEqual(["one", "two"]);
    expect(ready.job).toBeNull();
  });
});

describe("NotebookStore search", () => {
  async function seeded() {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const farm = await s.addSource({ kind: "text", title: "Farming", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    const harbour = await s.addSource({ kind: "text", title: "Harbour", origin: null, language: "en", text: HARBOUR, pages: [] }, LIMITS);
    await embedAll(s, farm.job?.id as string, () => axis(1));
    await embedAll(s, harbour.job?.id as string, () => axis(2));
    return { s, farm, harbour };
  }

  it("ranks the exact-term (FTS) hit first", async () => {
    const { s } = await seeded();
    const { hits } = await s.search({ query: "legumes nitrogen", vector: axis(500) });
    expect(hits[0]?.source_title).toBe("Farming");
    expect(hits[0]?.id).toBe("S1.1");
  });

  it("returns each hit's neighbours as separate citable passages", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ${i === 6 ? "mentions the lighthouse keeper by name" : "talks about ordinary weather and crops"}. ${"Filler words follow here. ".repeat(40)}`);
    const long = await s.addSource({ kind: "text", title: "Long", origin: null, language: "en", text: paragraphs.join("\n\n"), pages: [] }, LIMITS);
    await embedAll(s, long.job?.id as string, () => axis(3));
    const { hits } = await s.search({ query: "lighthouse keeper", vector: null });
    const hit = hits[0]!;
    expect(hit.passages.map((p) => p.id)).toContain(hit.id);
    expect(hit.passages.length).toBeGreaterThan(1);
    expect(hit.passages.find((p) => p.id === hit.id)?.text).toContain("lighthouse keeper");
    expect(hit.passages.filter((p) => p.id !== hit.id).every((p) => !p.text.includes("lighthouse"))).toBe(true);
  });

  it("ranks the vector hit first for a paraphrase with no shared words", async () => {
    const { s } = await seeded();
    const { hits, vector_used } = await s.search({ query: "beacon tower attendant evening", vector: axis(2) });
    expect(vector_used).toBe(true);
    expect(hits[0]?.source_title).toBe("Harbour");
  });

  it("never returns an excluded source", async () => {
    const { s, farm } = await seeded();
    await s.updateSource(farm.id, { included: false });
    const { hits } = await s.search({ query: "legumes nitrogen crop", vector: axis(1) });
    expect(hits.every((h) => h.source_id !== farm.id)).toBe(true);
  });

  it("restricts to the requested sources", async () => {
    const { s, harbour } = await seeded();
    const { hits } = await s.search({ query: "legumes lighthouse", vector: null, sourceIds: [harbour.id] });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.source_id === harbour.id)).toBe(true);
  });

  it("treats FTS syntax in the query as plain words", async () => {
    const { s } = await seeded();
    for (const query of ['legumes" OR "x', "NEAR(legumes nitrogen)", "text:legumes", "* ^ ( ) -", "legumes AND NOT"]) {
      const result = await s.search({ query, vector: null });
      expect(Array.isArray(result.hits)).toBe(true);
    }
    const { hits } = await s.search({ query: 'legumes" OR "x', vector: null });
    expect(hits[0]?.source_title).toBe("Farming");
  });

  it("resolves passage IDs and drops unknown ones", async () => {
    const { s } = await seeded();
    const resolved = await s.resolvePassages(["S1.1", "S2.1", "S9.99", "nonsense"]);
    expect(resolved.map((r) => r.id)).toEqual(["S1.1", "S2.1"]);
  });
});

describe("NotebookStore deletion", () => {
  it("deleting a source removes its passages, FTS rows and vectors", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    await embedAll(s, a.job?.id as string, () => axis(1));
    await s.deleteSource(a.id);
    const counts = await s.rowCounts();
    expect(counts.sources).toBe(0);
    expect(counts.passages).toBe(0);
    expect(counts.source_text).toBe(0);
    expect(counts.jobs).toBe(0);
    expect((await s.search({ query: "legumes", vector: axis(1) })).hits).toEqual([]);
  });

  it("destroy() leaves no rows", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    await s.saveNote({ title: "n", body: "b" });
    await s.destroy();
    const counts = await s.rowCounts();
    expect(Object.values(counts).every((c) => c === 0)).toBe(true);
  });
});
