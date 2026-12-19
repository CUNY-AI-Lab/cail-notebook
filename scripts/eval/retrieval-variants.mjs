// BUILD-PLAN-5 phase 4: title-and-heading keyword variants, measured offline and free.
//
//   node scripts/eval/retrieval-variants.mjs --persist <dir> --results <retrieval json> [--out <json>]
//
// <retrieval json> is an eval:all run with `--parts retrieval --retrieval-debug` on the same store:
// each row keeps the query, its keys, the stored vector list and the route's keyword list and hits.
// For each notebook the script rebuilds the keyword index in memory (node:sqlite FTS5, the store's
// tokenizer), ranks each query under each variant, fuses with the stored vector list using `fuse`
// from worker/src/store/search.ts, and applies the route's adjacent-passage rule. It first rebuilds
// the baseline and must reproduce the route's hits on every question, or it reports nothing else.
//
//   K1  title and heading in front of the passage text (keyword row only; embeddings untouched)
//   K2  heading in front
//   K3  separate title and heading columns at BM25 weight 0.3, 0.5 or 1 (text at 1)
//
// Adopt rule (fixed before the run): shown recall not below baseline on any corpus; more questions
// gained than lost, one-sided sign test p < 0.05 on the changed ones; centre recall not lower overall.
// Never open a store while `wrangler dev` is writing to it.
import { readFileSync, writeFileSync } from "node:fs";
import { fuse } from "../../worker/src/store/search.ts";
import { ftsQuery } from "../../worker/src/store/search.ts";
import { squash } from "./pure.mjs";

export const VARIANTS = ["baseline", "K1", "K2", "K3@0.3", "K3@0.5", "K3@1"];
const K = 12;
const LIST = 40;

/** One-sided sign test: P(X ≥ gains) for X ~ Binomial(gains + losses, 1/2). */
export function signTest(gains, losses) {
  const n = gains + losses;
  if (n === 0) return 1;
  let p = 0;
  let c = 1;
  for (let x = 0; x <= n; x++) {
    if (x >= gains) p += c;
    c = (c * (n - x)) / (x + 1);
  }
  return p / 2 ** n;
}

/** The route's hits from ranked passage row IDs: up to `k`, skipping a passage next to one taken. */
export function hitsFrom(rankedIds, rows, k = K) {
  const hits = [];
  const taken = new Map();
  for (const id of rankedIds) {
    if (hits.length >= k) break;
    const row = rows.get(id);
    if (!row) continue;
    const spans = taken.get(row.source_id) ?? [];
    if (spans.some((span) => row.seq >= span.from - 1 && row.seq <= span.to + 1)) continue;
    spans.push({ from: row.seq - 1, to: row.seq + 1 });
    taken.set(row.source_id, spans);
    hits.push(row);
  }
  return hits;
}

/** Whether a key is in a hit's own passage (`centre`) or in it and its neighbours (`shown`). */
export function scoreHits(hits, keys, bySeq) {
  const folded = keys.map(squash);
  const has = (text) => folded.some((k) => squash(text).includes(k));
  const around = (h) => [h.seq - 1, h.seq, h.seq + 1].map((s) => bySeq.get(`${h.source_id}#${s}`)?.text ?? "").filter(Boolean).join(" ");
  return { centre: hits.some((h) => has(h.text)), shown: hits.some((h) => has(around(h))) };
}

/** An in-memory keyword index of one notebook under a variant. */
function keywordIndex(DatabaseSync, passages, titles, variant) {
  const db = new DatabaseSync(":memory:");
  const tokenize = "tokenize='unicode61 remove_diacritics 2'";
  const columns = variant.startsWith("K3") ? "title, heading, text" : "text";
  db.exec(`CREATE VIRTUAL TABLE f USING fts5(${columns}, content='', contentless_delete=1, ${tokenize})`);
  const insert = variant.startsWith("K3") ? db.prepare("INSERT INTO f (rowid, title, heading, text) VALUES (?, ?, ?, ?)") : db.prepare("INSERT INTO f (rowid, text) VALUES (?, ?)");
  db.exec("BEGIN");
  for (const p of passages) {
    // Indexed untrimmed, as addSource does (text.slice(start, end)).
    const title = titles.get(p.source_id) ?? "";
    const heading = p.heading ?? "";
    if (variant.startsWith("K3")) insert.run(p.id, title, heading, p.raw);
    else if (variant === "K1") insert.run(p.id, `${title}\n${heading}\n${p.raw}`);
    else if (variant === "K2") insert.run(p.id, `${heading}\n${p.raw}`);
    else insert.run(p.id, p.raw);
  }
  db.exec("COMMIT");
  const weight = variant.startsWith("K3") ? Number(variant.split("@")[1]) : null;
  const order = weight === null ? "rank" : `bm25(f, ${weight}, ${weight}, 1)`;
  // The allowed sources are applied after ranking (a rowid IN (...) constraint makes FTS5 evaluate
  // the match once per row): the order of the rows kept is the same.
  const query = db.prepare(`SELECT rowid AS id FROM f WHERE f MATCH ? ORDER BY ${order}`);
  return (text, allowed) => {
    const match = ftsQuery(text);
    return match ? query.all(match).map((r) => Number(r.id)).filter((id) => allowed.has(id)).slice(0, LIST) : [];
  };
}

/** Reads one notebook's passages from its Durable Object file: the rows the route would use. */
function readNotebook(db) {
  const sources = db.prepare("SELECT id, n, title, included, status FROM sources").all();
  const text = new Map(sources.map((s) => [s.id, db.prepare("SELECT text FROM source_text WHERE source_id = ? ORDER BY chunk").all(s.id).map((r) => String(r.text)).join("")]));
  const passages = db
    .prepare("SELECT id, source_id, seq, start_char, end_char, heading FROM passages ORDER BY id")
    .all()
    .map((p) => ({ id: Number(p.id), source_id: p.source_id, seq: Number(p.seq), heading: p.heading, n: sources.find((s) => s.id === p.source_id)?.n, raw: text.get(p.source_id).slice(p.start_char, p.end_char), text: text.get(p.source_id).slice(p.start_char, p.end_char).trim() }));
  const allowed = new Set(sources.filter((s) => Number(s.included) === 1 && s.status !== "failed").map((s) => s.id));
  return { passages, titles: new Map(sources.map((s) => [s.id, String(s.title)])), allowed };
}

async function main() {
  const { DatabaseSync } = await import("node:sqlite");
  const { openNotebook, readState } = await import("./store-read.mjs");
  const arg = (name) => (process.argv.indexOf(name) > 0 ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const persist = arg("--persist");
  const results = JSON.parse(readFileSync(arg("--results"), "utf8"));
  const state = readState(persist, arg("--state"));
  const out = { reproduced: true, mismatches: [], corpora: {}, variants: {} };
  const perQuestion = Object.fromEntries(VARIANTS.map((v) => [v, {}]));
  for (const [set, x] of Object.entries(results.retrieval)) {
    const name = set.startsWith("public-") ? set : set;
    const { db } = openNotebook(persist, state, name);
    const nb = readNotebook(db);
    db.close();
    const rows = new Map(nb.passages.map((p) => [p.id, p]));
    const bySeq = new Map(nb.passages.map((p) => [`${p.source_id}#${p.seq}`, p]));
    const allowedIds = new Set(nb.passages.filter((p) => nb.allowed.has(p.source_id)).map((p) => p.id));
    for (const variant of VARIANTS) {
      const rank = keywordIndex(DatabaseSync, nb.passages, nb.titles, variant);
      for (const q of x.rows) {
        if (!q.lists) throw new Error(`${set}/${q.id}: no lists; run eval:all with --retrieval-debug`);
        const keyword = rank(q.query, allowedIds);
        if (variant === "baseline" && JSON.stringify(keyword) !== JSON.stringify(q.lists.keyword)) out.mismatches.push(`${set}/${q.id}: keyword list`);
        const lists = [...(q.lists.vector.length ? [q.lists.vector] : []), ...(keyword.length ? [keyword] : [])];
        const hits = hitsFrom(fuse(lists), rows);
        if (variant === "baseline") {
          const ids = hits.map((h) => `S${h.n}.${h.seq}`);
          if (JSON.stringify(ids) !== JSON.stringify(q.hit_ids)) out.mismatches.push(`${set}/${q.id}: hits`);
        }
        perQuestion[variant][`${set}/${q.id}`] = { set, ...scoreHits(hits, q.keys, bySeq), route_shown: q.shown };
      }
    }
  }
  out.reproduced = out.mismatches.length === 0;
  const base = perQuestion.baseline;
  out.baseline_matches_route_scoring = Object.values(base).every((r) => r.shown === r.route_shown);
  for (const variant of VARIANTS) {
    const v = perQuestion[variant];
    const sets = {};
    for (const [key, r] of Object.entries(v)) {
      sets[r.set] ??= { questions: 0, shown: 0, centre: 0 };
      sets[r.set].questions++;
      sets[r.set].shown += r.shown;
      sets[r.set].centre += r.centre;
    }
    const gained = Object.keys(v).filter((key) => v[key].shown && !base[key].shown);
    const lost = Object.keys(v).filter((key) => !v[key].shown && base[key].shown);
    const total = (field) => Object.values(v).filter((r) => r[field]).length;
    const notBelow = Object.entries(sets).every(([set, s]) => s.shown >= Object.values(base).filter((r) => r.set === set && r.shown).length);
    const p = signTest(gained.length, lost.length);
    out.variants[variant] = {
      shown: total("shown"),
      centre: total("centre"),
      questions: Object.keys(v).length,
      sets,
      gained: gained.length,
      lost: lost.length,
      sign_p: p,
      adopt: variant !== "baseline" && notBelow && gained.length > lost.length && p < 0.05 && total("centre") >= Object.values(base).filter((r) => r.centre).length,
      not_below_on_every_corpus: notBelow,
    };
  }
  if (!out.reproduced) for (const variant of VARIANTS.slice(1)) out.variants[variant] = { withheld: "the baseline was not reproduced" };
  const text = JSON.stringify(out, null, 2);
  if (arg("--out")) writeFileSync(arg("--out"), text);
  console.log(text);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
