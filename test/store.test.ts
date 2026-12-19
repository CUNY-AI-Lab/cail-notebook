import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { quantise } from "../worker/src/store/search";
import { MIGRATIONS } from "../worker/src/store/schema";
import { applyMigrations, type NotebookStore } from "../worker/src/store/NotebookStore";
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

/** The schema as SQLite records it, comparable between two databases. */
function schemaOf(sql: SqlStorage): string[] {
  return sql
    .exec("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name")
    .toArray()
    .map((row) => `${row.type} ${row.name}: ${String(row.sql ?? "").replace(/\s+/gu, " ")}`);
}

/** Empties a store's database, then builds it up to `version` only. */
function rebuildAt(state: DurableObjectState, version: number): void {
  const sql = state.storage.sql;
  for (const row of sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'passages_fts_%'").toArray()) {
    sql.exec(`DROP TABLE IF EXISTS "${String(row.name)}"`);
  }
  applyMigrations(state.storage, version);
}

describe("NotebookStore upgrades", () => {
  it("a database migrated from v1 has the same schema as a fresh one", async () => {
    const fresh = store();
    await fresh.init("test-subject", "bge-m3");
    const freshSchema = await runInDurableObject(fresh, (_: NotebookStore, state) => schemaOf(state.storage.sql));
    const old = store();
    const migrated = await runInDurableObject(old, (_: NotebookStore, state) => {
      rebuildAt(state, 1);
      applyMigrations(state.storage);
      return schemaOf(state.storage.sql);
    });
    expect(migrated).toEqual(freshSchema);
    expect(freshSchema.some((line) => line.includes("shared INTEGER NOT NULL DEFAULT 0"))).toBe(true);
  });

  it("v3 to v4: the owner's notes and study aids stay visible to everyone, members' become their own", async () => {
    const s = store();
    const result = await runInDurableObject(s, (_: NotebookStore, state) => {
      rebuildAt(state, 3);
      const sql = state.storage.sql;
      sql.exec("INSERT INTO notes (id, title, body, updated_at, author) VALUES ('n-owner', 'o', 'Owner note', 1, NULL), ('n-bob', 'b', 'Bob note', 2, 'bob-hash')");
      sql.exec("INSERT INTO artifacts (id, kind, title, body, model, created_at, author) VALUES ('a-owner', 'summary', 'S', '{}', NULL, 1, NULL), ('a-bob', 'faq', 'F', '{}', NULL, 2, 'bob-hash')");
      const before = { notes: sql.exec("SELECT COUNT(*) AS c FROM notes").one().c, artifacts: sql.exec("SELECT COUNT(*) AS c FROM artifacts").one().c };
      applyMigrations(state.storage);
      return {
        before,
        version: Number(sql.exec("SELECT value FROM meta WHERE key = 'schema_version'").one().value),
        notes: sql.exec("SELECT id, author, shared, body FROM notes ORDER BY id").toArray(),
        artifacts: sql.exec("SELECT id, author, shared FROM artifacts ORDER BY id").toArray(),
      };
    });
    expect(result.version).toBe(MIGRATIONS.length);
    // Nothing moved or deleted.
    expect(result.before).toEqual({ notes: 2, artifacts: 2 });
    expect(result.notes).toEqual([
      { id: "n-bob", author: "bob-hash", shared: 0, body: "Bob note" },
      { id: "n-owner", author: null, shared: 1, body: "Owner note" },
    ]);
    expect(result.artifacts).toEqual([
      { id: "a-bob", author: "bob-hash", shared: 0 },
      { id: "a-owner", author: null, shared: 1 },
    ]);
    // Through the store: the owner sees only her own; Bob sees both, his own marked mine.
    const owner = { author: "owner-hash", owner: true };
    const bob = { author: "bob-hash", owner: false };
    const carol = { author: "carol-hash", owner: false };
    expect((await s.listNotes(owner)).map((n) => [n.id, n.mine, n.shared])).toEqual([["n-owner", true, true]]);
    expect((await s.listNotes(bob)).map((n) => [n.id, n.mine, n.shared])).toEqual([["n-bob", true, false], ["n-owner", false, true]]);
    expect((await s.listNotes(carol)).map((n) => n.id)).toEqual(["n-owner"]);
    // (Artifact bodies are `unknown`, which the RPC types cannot carry; read the IDs only.)
    const ids = async (viewer: typeof owner) => ((await s.listArtifacts(viewer)) as unknown as Array<{ id: string }>).map((a) => a.id);
    expect(await ids(owner)).toEqual(["a-owner"]);
    expect(await ids(bob)).toEqual(["a-bob", "a-owner"]);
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

  // BUILD-PLAN-4 phase 4: a passage is indexed with its source's title and its section heading.
  describe("context in the index", () => {
    const filler = (word: string) => Array.from({ length: 3 }, (_, i) => `${word} paragraph ${i}. ${"Plain sentences about ordinary days and weather. ".repeat(18)}`).join("\n\n");
    const SAME = `The keeper copied the same ledger entry every evening. ${"Nothing else of note happened in the record. ".repeat(14)}`;
    const TWO_SECTIONS = `# Crop rotation\n\n${filler("Fields")}\n\n${SAME}\n\n# Harbour lights\n\n${filler("Boats")}\n\n${SAME}`;

    it("ranks the passage under the heading a query names above the identical passage under another heading", async () => {
      const s = store();
      await s.init("test-subject", "bge-m3");
      const source = await s.addSource({ kind: "text", title: "Almanac", origin: null, language: "en", text: TWO_SECTIONS, pages: [] }, LIMITS);
      // A stand-in embedding that, like a real one, reflects the heading the passage was embedded with.
      await embedAll(s, source.job?.id as string, (text) => (text.includes("\nHarbour lights\n") ? axis(1) : axis(2)));
      const { hits } = await s.search({ query: "harbour lights ledger entry", vector: axis(1) });
      // The first hit on the shared paragraph is the copy under the heading the query names.
      const firstSame = (list: typeof hits) => list.find((h) => h.passages.find((p) => p.id === h.id)!.text.includes("ledger entry"))!;
      expect(firstSame(hits).heading).toBe("Harbour lights");
      // Keyword search alone does the same.
      const other = await s.search({ query: "crop rotation ledger entry", vector: null });
      expect(firstSame(other.hits).heading).toBe("Crop rotation");
      expect(other.hits[0]!.heading).toBe("Crop rotation");
    });

    it("embeds each passage with its source title and heading in front", async () => {
      const s = store();
      await s.init("test-subject", "bge-m3");
      const source = await s.addSource({ kind: "text", title: "Almanac", origin: null, language: "en", text: TWO_SECTIONS, pages: [] }, LIMITS);
      const texts: string[] = [];
      await embedAll(s, source.job?.id as string, (text) => (texts.push(text), axis(1)));
      expect(texts.every((t) => t.startsWith("Almanac\n"))).toBe(true);
      expect(texts.some((t) => t.startsWith("Almanac\nHarbour lights\n\n") && t.includes("ledger entry"))).toBe(true);
    });

    it("finds only words in the passage text, not words of the title or heading", async () => {
      const s = store();
      await s.init("test-subject", "bge-m3");
      await s.addSource({ kind: "text", title: "Almanac", origin: null, language: "en", text: TWO_SECTIONS, pages: [] }, LIMITS);
      expect((await s.find({ query: "almanac" })).total).toBe(0);
      const harbour = await s.find({ query: "harbour" });
      expect(harbour.total).toBe(1);
      // No passage has both words in its text (the heading is only in the section's first one), so
      // the find falls back to passages with either word, each of which really has one.
      const both = await s.find({ query: "harbour ledger" });
      expect(both.matched).toBe("any");
      expect(both.total).toBe(3);
      expect(both.hits.every((h) => /harbour|ledger/iu.test(h.snippet))).toBe(true);
    });

    it("refresh re-embeds a source indexed before titles and headings were, then summarises it again", async () => {
      const s = store();
      await s.init("test-subject", "bge-m3");
      const source = await s.addSource({ kind: "text", title: "Almanac", origin: null, language: "en", text: TWO_SECTIONS, pages: [] }, LIMITS);
      const jobId = source.job?.id as string;
      await embedAll(s, jobId, () => axis(1));
      await s.finishJob(jobId, "A summary.", []);
      // As if indexed by an earlier version.
      await runInDurableObject(s, (_: NotebookStore, state) => state.storage.sql.exec("UPDATE sources SET index_version = 1"));
      const refreshing = await s.resummarise(source.id);
      expect(refreshing.status).toBe("ready");
      expect(refreshing.job?.state).toBe("embedding");
      // The old vectors stay searchable meanwhile.
      expect((await s.search({ query: "zzzz", vector: axis(1) })).hits.length).toBeGreaterThan(0);
      const texts: string[] = [];
      const after = await embedAll(s, refreshing.job?.id as string, (text) => (texts.push(text), axis(2)));
      expect(after.state).toBe("summarising");
      expect(texts.length).toBe(after.total);
      expect(texts.every((t) => t.startsWith("Almanac\n"))).toBe(true);
      const version = await runInDurableObject(s, (_: NotebookStore, state) => Number(state.storage.sql.exec("SELECT index_version AS v FROM sources").one().v));
      expect(version).toBe(2);
      // A source already current goes straight to the summary.
      const done = await s.finishJob(refreshing.job?.id as string, "Again.", []);
      expect((await s.resummarise(done.id)).job?.state).toBe("summarising");
    });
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
    await s.saveNote({ title: "n", body: "b" }, { author: "owner-hash", owner: true });
    await s.destroy();
    const counts = await s.rowCounts();
    expect(Object.values(counts).every((c) => c === 0)).toBe(true);
  });
});
