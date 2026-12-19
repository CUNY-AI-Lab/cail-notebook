import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { quantise } from "../worker/src/store/search";
import { MIGRATIONS } from "../worker/src/store/schema";
import { applyMigrations, EVIDENCE_BODY_MAX_BYTES, EVIDENCE_ROWS_PER_AUTHOR, EVIDENCE_ROWS_PER_SOURCE, type NotebookStore } from "../worker/src/store/NotebookStore";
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

describe("NotebookStore evidence: counted, capped and purged (BUILD-PLAN-5 phase 1)", () => {
  const owner = { author: "owner-hash", owner: true };
  const bob = { author: "bob-hash", owner: false };
  const key = (over: Partial<{ kind: string; model: string; prompt_version: number; focus_hash: string; language: string }> = {}) => ({ kind: "summary:5", model: "m", prompt_version: 3, focus_hash: "", language: "", ...over });

  it("v8 to v9 keeps unfocused rows with their size and deletes focused rows, which cannot be attributed", async () => {
    const s = store();
    const result = await runInDurableObject(s, (_: NotebookStore, state) => {
      rebuildAt(state, 8);
      const sql = state.storage.sql;
      sql.exec("INSERT INTO evidence (source_id, kind, model, prompt_version, focus_hash, language, body, created_at) VALUES ('src', 'summary:5', 'm', 3, '', '', ?, 111)", "évidence");
      sql.exec("INSERT INTO evidence (source_id, kind, model, prompt_version, focus_hash, language, body, created_at) VALUES ('src', 'summary:5', 'm', 3, 'abcdef0123456789', '', 'focused', 222)");
      applyMigrations(state.storage);
      return sql.exec("SELECT focus_hash, author, bytes, used_at, created_at FROM evidence").toArray();
    });
    expect(result).toEqual([{ focus_hash: "", author: null, bytes: new TextEncoder().encode("évidence").length, used_at: 111, created_at: 111 }]);
  });

  it("a row made for a member's focus is theirs; the owner's focus and unfocused rows have no author", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    expect(await s.putEvidence(a.id, key({ focus_hash: "f-bob" }), "{}", bob)).toBe(true);
    expect(await s.putEvidence(a.id, key({ focus_hash: "f-owner" }), "{}", owner)).toBe(true);
    expect(await s.putEvidence(a.id, key(), "{}", bob)).toBe(true);
    const rows = await runInDurableObject(s, (_: NotebookStore, state) => state.storage.sql.exec("SELECT focus_hash, author FROM evidence ORDER BY focus_hash").toArray());
    expect(rows).toEqual([{ focus_hash: "", author: null }, { focus_hash: "f-bob", author: "bob-hash" }, { focus_hash: "f-owner", author: null }]);
    // A source deleted meanwhile stores nothing.
    expect(await s.putEvidence("missing-source", key(), "{}", owner)).toBe(false);
  });

  it(`keeps at most ${EVIDENCE_ROWS_PER_SOURCE} rows a source: the least recently used goes, not the newest`, async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    const b = await s.addSource({ kind: "text", title: "B", origin: null, language: "en", text: HARBOUR, pages: [] }, LIMITS);
    for (let i = 1; i <= EVIDENCE_ROWS_PER_SOURCE; i++) await s.putEvidence(a.id, key({ model: `m${i}` }), `{"i":${i}}`, owner);
    await s.putEvidence(b.id, key({ model: "m1" }), "{}", owner);
    // Rows used long ago, in order; then row 1 is read again, so row 2 is now the least recently used.
    await runInDurableObject(s, (_: NotebookStore, state) => {
      for (let i = 1; i <= EVIDENCE_ROWS_PER_SOURCE; i++) state.storage.sql.exec("UPDATE evidence SET used_at = ? WHERE source_id = ? AND model = ?", 1000 + i, a.id, `m${i}`);
    });
    expect(await s.evidence(a.id, key({ model: "m1" }))).toBe('{"i":1}');
    await s.putEvidence(a.id, key({ model: "new" }), "{}", owner);
    const models = await runInDurableObject(s, (_: NotebookStore, state) => state.storage.sql.exec("SELECT model FROM evidence WHERE source_id = ?", a.id).toArray().map((r) => String(r.model)));
    expect(models).toHaveLength(EVIDENCE_ROWS_PER_SOURCE);
    expect(models).toContain("m1");
    expect(models).toContain("new");
    expect(models).not.toContain("m2");
    // The other source's row is untouched.
    expect(await s.evidence(b.id, key({ model: "m1" }))).toBe("{}");
  });

  it(`a member keeps at most ${EVIDENCE_ROWS_PER_AUTHOR} focused rows a source, and their asking evicts only their own rows`, async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    const carol = { author: "carol-hash", owner: false };
    // The shared rows fill the source's cap; Carol has one focused row.
    for (let i = 1; i <= EVIDENCE_ROWS_PER_SOURCE; i++) await s.putEvidence(a.id, key({ model: `s${i}` }), "{}", owner);
    await s.putEvidence(a.id, key({ focus_hash: "f-carol" }), "{}", carol);
    for (let i = 1; i <= EVIDENCE_ROWS_PER_AUTHOR + 20; i++) await s.putEvidence(a.id, key({ focus_hash: `f-bob-${i}` }), "{}", bob);
    const rows = await runInDurableObject(s, (_: NotebookStore, state) => state.storage.sql.exec("SELECT author, COUNT(*) AS n FROM evidence GROUP BY author ORDER BY author").toArray());
    expect(rows).toEqual([{ author: null, n: EVIDENCE_ROWS_PER_SOURCE }, { author: "bob-hash", n: EVIDENCE_ROWS_PER_AUTHOR }, { author: "carol-hash", n: 1 }]);
    // Bob's newest stay.
    expect(await s.evidenceCached([a.id], key({ focus_hash: `f-bob-${EVIDENCE_ROWS_PER_AUTHOR + 20}` }))).toEqual([a.id]);
    expect(await s.evidenceCached([a.id], key({ focus_hash: "f-bob-1" }))).toEqual([]);
  });

  it("a body over the bound is not stored at all, never cut", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    expect(await s.putEvidence(a.id, key(), "x".repeat(EVIDENCE_BODY_MAX_BYTES + 1), owner)).toBe(false);
    expect(await s.evidence(a.id, key())).toBeNull();
    expect(await s.putEvidence(a.id, key(), "x".repeat(EVIDENCE_BODY_MAX_BYTES), owner)).toBe(true);
  });

  it("trimming frees members' focused rows first, least recently used first, and shared rows only when allowed", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    await s.putEvidence(a.id, key({ model: "shared" }), "s".repeat(100), owner);
    await s.putEvidence(a.id, key({ focus_hash: "f-old" }), "o".repeat(40), bob);
    await s.putEvidence(a.id, key({ focus_hash: "f-new" }), "n".repeat(40), bob);
    await runInDurableObject(s, (_: NotebookStore, state) => {
      state.storage.sql.exec("UPDATE evidence SET used_at = 1 WHERE focus_hash = 'f-old'");
      state.storage.sql.exec("UPDATE evidence SET used_at = 2 WHERE focus_hash = 'f-new'");
    });
    expect(await s.trimEvidence(30, true)).toBe(40);
    expect(await s.evidence(a.id, key({ focus_hash: "f-old" }))).toBeNull();
    expect(await s.evidence(a.id, key({ focus_hash: "f-new" }))).not.toBeNull();
    expect(await s.trimEvidence(500, true)).toBe(40);
    expect(await s.evidence(a.id, key({ model: "shared" }))).not.toBeNull();
    expect(await s.trimEvidence(1, false)).toBe(100);
    expect((await s.stats()).stored_bytes).toBe(0);
  });

  it("a write at a newer prompt version removes that source's rows of older versions only", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    const b = await s.addSource({ kind: "text", title: "B", origin: null, language: "en", text: HARBOUR, pages: [] }, LIMITS);
    await s.putEvidence(a.id, key({ prompt_version: 3, kind: "faq:4" }), "{}", owner);
    await s.putEvidence(a.id, key({ prompt_version: 3, focus_hash: "f-bob" }), "{}", bob);
    await s.putEvidence(b.id, key({ prompt_version: 3 }), "{}", owner);
    await s.putEvidence(a.id, key({ prompt_version: 4 }), "{}", owner);
    expect(await s.evidenceCached([a.id], key({ prompt_version: 3, kind: "faq:4" }))).toEqual([]);
    expect(await s.evidenceCached([a.id], key({ prompt_version: 3, focus_hash: "f-bob" }))).toEqual([]);
    expect(await s.evidenceCached([a.id], key({ prompt_version: 4 }))).toEqual([a.id]);
    expect(await s.evidenceCached([b.id], key({ prompt_version: 3 }))).toEqual([b.id]);
  });

  it("stored bytes are the originals plus evidence, to the byte, and fall when the source goes", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    await s.setOriginal(a.id, "r2-key", 5000, "application/pdf");
    expect((await s.stats()).stored_bytes).toBe(5000);
    const body = JSON.stringify({ candidates: [{ text: "Fruchtfolge hält den Boden fruchtbar — ça marche" }] });
    await s.putEvidence(a.id, key(), body, owner);
    expect((await s.stats()).stored_bytes).toBe(5000 + new TextEncoder().encode(body).length);
    // Replacing the same key counts the new body only.
    await s.putEvidence(a.id, key(), "{}", owner);
    expect((await s.stats()).stored_bytes).toBe(5002);
    await s.deleteSource(a.id);
    expect((await s.stats()).stored_bytes).toBe(0);
  });

  it("a member's purge and the owner's 'Delete their private items' take members' focused rows; shared and owner rows stay", async () => {
    const s = store();
    await s.init("test-subject", "bge-m3");
    const a = await s.addSource({ kind: "text", title: "A", origin: null, language: "en", text: FARMING, pages: [] }, LIMITS);
    const carol = { author: "carol-hash", owner: false };
    await s.putEvidence(a.id, key(), "{}", bob);
    await s.putEvidence(a.id, key({ focus_hash: "f-bob" }), "{}", bob);
    await s.putEvidence(a.id, key({ focus_hash: "f-carol" }), "{}", carol);
    await s.putEvidence(a.id, key({ focus_hash: "f-owner" }), "{}", owner);
    expect((await s.deleteAuthored("bob-hash")).evidence).toBe(1);
    expect(await s.evidenceCached([a.id], key({ focus_hash: "f-carol" }))).toEqual([a.id]);
    expect((await s.deleteMemberPrivateItems()).evidence).toBe(1);
    const left = await runInDurableObject(s, (_: NotebookStore, state) => state.storage.sql.exec("SELECT focus_hash FROM evidence ORDER BY focus_hash").toArray().map((r) => r.focus_hash));
    expect(left).toEqual(["", "f-owner"]);
  });
});
