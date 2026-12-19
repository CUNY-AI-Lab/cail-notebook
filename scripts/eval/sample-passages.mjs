// Draws passages at random from a persisted local store, for writing new evaluation questions
// (BUILD-PLAN-5 0B.2): questions are written from drawn passages, not chosen ones, so they are not
// all from abstracts and introductions. Free: no model calls.
//
//   node scripts/eval/sample-passages.mjs --persist <dir> --notebook <name> --seed 5 --n <count>
//     [--reserve <count>] [--state <eval-state.json>] --out <worksheet.json>
//
// Stratified by source (every source is drawn once before any is drawn twice) and by position (each
// source's passages in thirds; a source's draws cycle through its thirds in a seeded order). The
// first --n draws are the primary ones; --reserve more follow, in order, for the writer to take when a
// draw is a reference list, a table of contents or boilerplate (each skip logged with its reason).
// The worksheet quotes the sources: write it outside the repository.
import { writeFileSync } from "node:fs";
import { seeded, shuffled } from "./pure.mjs";

/** A stable 32-bit hash of a string (FNV-1a), to give each notebook its own stream from one seed. */
export function hash32(text) {
  let h = 0x811c9dc5;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The draw itself, on [{ file, passages: [{ seq, ... }] }]: a list of { source, seq, third }. */
export function drawPassages(sources, { seed, notebook, count }) {
  const random = seeded((seed ^ hash32(notebook)) >>> 0);
  const order = shuffled(sources.filter((s) => s.passages.length), random);
  const thirds = new Map(order.map((s) => [s.file, shuffled([0, 1, 2], random)]));
  const taken = new Set();
  const draws = [];
  const total = order.reduce((n, s) => n + s.passages.length, 0);
  for (let round = 0; draws.length < Math.min(count, total); round++) {
    for (const source of order) {
      if (draws.length >= Math.min(count, total)) break;
      const n = source.passages.length;
      const free = (third) => source.passages.filter((p, i) => Math.floor((3 * i) / n) === third && !taken.has(`${source.file}#${p.seq}`));
      const preferred = thirds.get(source.file)[round % 3];
      let third = preferred;
      let pool = free(third);
      for (let k = 1; !pool.length && k < 3; k++) pool = free((third = (preferred + k) % 3));
      if (!pool.length) continue;
      const passage = pool[Math.floor(random() * pool.length)];
      taken.add(`${source.file}#${passage.seq}`);
      draws.push({ source: source.file, seq: passage.seq, third });
    }
  }
  return draws;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const persist = arg("--persist");
  const notebook = arg("--notebook");
  const out = arg("--out");
  if (!persist || !notebook || !out) throw new Error("--persist, --notebook and --out are required");
  const seed = Number(arg("--seed", "5"));
  const n = Number(arg("--n", "20"));
  const reserve = Number(arg("--reserve", String(Math.ceil(n / 2))));
  // node:sqlite is loaded only by the command, so drawPassages can be imported by tests.
  const { openNotebook, readState } = await import("./store-read.mjs");
  const state = readState(persist, arg("--state"));
  const store = openNotebook(persist, state, notebook);
  const bySource = new Map(store.sources.map((s) => [s.file, s]));
  const draws = drawPassages(store.sources, { seed, notebook, count: n + reserve }).map((d, i) => {
    const p = bySource.get(d.source).passages.find((x) => x.seq === d.seq);
    return { draw: i + 1, reserve: i >= n, source: d.source, seq: d.seq, third: ["beginning", "middle", "end"][d.third], page_label: p.page_label, heading: p.heading, text: p.text };
  });
  store.db.close();
  writeFileSync(out, JSON.stringify({ notebook, seed, n, reserve, sources: store.sources.map((s) => s.file), draws }, null, 1));
  process.stdout.write(`${notebook}: ${draws.length} draws (${n} primary, ${draws.length - n} reserve) from ${store.sources.length} sources -> ${out}\n`);
}
