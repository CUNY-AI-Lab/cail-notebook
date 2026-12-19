// Checks an evaluation question set against the stored sources, by script and for free (BUILD-PLAN-5
// 0B.2 step 5). Fails when: an ID repeats; the type counts differ from the plan's table; a follow-up
// has no `after`; an answerable question's key is not verbatim in a named source (letters and digits
// only, as the harness matches); and, for questions added after release 2026-12-19 (not `v1`): a key is
// under 20 folded characters, outside 5-12 words, or also occurs in a source not named; a question
// shares a run of five or more words with one of its keys; an unanswerable one has keys or no
// `why_absent`; a tag is missing; a named source is not in the notebook. The v1 questions are kept
// unchanged, so their departures from the newer rules are listed as notes, not failures.
//
//   node scripts/eval/verify-questions.mjs --persist <dir> --set <name> --file <questions.json>
//     [--state <eval-state.json>] [--counts single=15,multi=7,followup=6,unanswerable=6]
//
// For the public sets, --file is scripts/eval/questions.json and --set is public-en, public-es or
// public-ocr; their questions name no sources, since each notebook holds one.
import { readFileSync } from "node:fs";
import { squash, words } from "./pure.mjs";

export const TYPE_COUNTS = {
  public: { single: 12, multi: 0, followup: 2, unanswerable: 2 },
  notebook: { single: 15, multi: 7, followup: 6, unanswerable: 6 },
};
const TYPES = ["single", "multi", "followup", "unanswerable"];
const TAGS = ["names_source", "names_section", "lang", "pos"];

/** The questions of a set, with IDs as the harness gives them. */
export function questionsOf(file, set) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (set.startsWith("public-")) {
    const corpus = data[set.slice("public-".length)];
    if (!corpus) throw new Error(`${set} is not in ${file}`);
    return corpus.questions.map((q, i) => ({ id: q.id ?? `${set.slice(7)}-${i + 1}`, type: q.type ?? "single", ...q }));
  }
  return data.questions;
}

/** Longest run of consecutive words the two texts share. */
export function sharedRun(a, b) {
  const x = words(a);
  const y = words(b);
  let best = 0;
  const prev = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let diag = 0;
    for (let j = 1; j <= y.length; j++) {
      const keep = prev[j];
      prev[j] = x[i - 1] === y[j - 1] ? diag + 1 : 0;
      if (prev[j] > best) best = prev[j];
      diag = keep;
    }
  }
  return best;
}

/**
 * The checks on a parsed question list against { file: text } of the notebook's sources. Returns
 * { failures: [...], notes: [...], counts }.
 */
export function checkQuestions(questions, texts, { counts, single: singleSource = false } = {}) {
  const failures = [];
  const notes = [];
  const fail = (q, why) => failures.push(`${q?.id ?? "?"}: ${why}`);
  const folded = Object.fromEntries(Object.entries(texts).map(([f, t]) => [f, squash(t)]));
  const files = Object.keys(texts);
  const seen = new Set();
  const byType = Object.fromEntries(TYPES.map((t) => [t, 0]));
  for (const q of questions) {
    if (!q.id) fail(q, "no id");
    else if (seen.has(q.id)) fail(q, "id repeats");
    seen.add(q.id);
    if (!TYPES.includes(q.type)) {
      fail(q, `unknown type ${q.type}`);
      continue;
    }
    byType[q.type]++;
    const fresh = !q.v1;
    const flag = (why) => (fresh ? fail(q, why) : notes.push(`${q.id} (v1): ${why}`));
    if (typeof q.q !== "string" || q.q.trim().length < 8) fail(q, "no question text");
    if (q.type === "followup" && !(typeof q.after === "string" && q.after.trim())) fail(q, "follow-up without `after`");
    if (fresh) for (const tag of TAGS) if (!(tag in q)) fail(q, `tag ${tag} missing`);
    const named = singleSource ? files : (q.sources ?? []);
    for (const s of named) if (!files.includes(s)) fail(q, `source not in the notebook: ${s}`);
    const keys = q.keys ?? [];
    if (q.type === "unanswerable") {
      if (keys.length) fail(q, "an unanswerable question has keys");
      if (!q.why_absent) flag("unanswerable without why_absent");
      continue;
    }
    if (!keys.length) fail(q, "no keys");
    if (keys.length > 3) flag(`${keys.length} keys (1 to 3)`);
    if (!singleSource && !named.length) fail(q, "no sources named");
    if (q.type === "multi" && !singleSource && named.length < 2) fail(q, "multi-source question names fewer than two sources");
    for (const key of keys) {
      const k = squash(key);
      const inNamed = named.filter((s) => folded[s]?.includes(k));
      if (!inNamed.length) fail(q, `key not verbatim in a named source: "${key}"`);
      if (k.length < 20) flag(`key under 20 folded characters: "${key}"`);
      const n = words(key).length;
      if (n < 5 || n > 12) flag(`key of ${n} words (5 to 12): "${key}"`);
      const elsewhere = files.filter((s) => !named.includes(s) && folded[s].includes(k));
      if (elsewhere.length) flag(`key also in a source not named (${elsewhere.length}): "${key}"`);
      const run = sharedRun(q.q, key);
      if (run >= 5) flag(`question shares ${run} words in a row with a key`);
    }
    if (q.type === "multi" && !singleSource) {
      const covered = named.filter((s) => keys.some((key) => folded[s]?.includes(squash(key))));
      if (covered.length < 2) fail(q, "multi-source question's keys come from fewer than two sources");
    }
  }
  if (counts) for (const t of TYPES) if (byType[t] !== counts[t]) failures.push(`type counts: ${t} ${byType[t]}, want ${counts[t]}`);
  return { failures, notes, counts: byType };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const persist = arg("--persist");
  const set = arg("--set");
  const file = arg("--file");
  if (!persist || !set || !file) throw new Error("--persist, --set and --file are required");
  const counts = arg("--counts")
    ? Object.fromEntries(arg("--counts").split(",").map((x) => [x.split("=")[0], Number(x.split("=")[1])]))
    : set.startsWith("public-")
      ? TYPE_COUNTS.public
      : TYPE_COUNTS.notebook;
  // node:sqlite is loaded only by the command, so the checks above can be imported by tests.
  const { openNotebook, readState } = await import("./store-read.mjs");
  const store = openNotebook(persist, readState(persist, arg("--state")), set);
  const texts = Object.fromEntries(store.sources.map((s) => [s.file, s.text]));
  store.db.close();
  const questions = questionsOf(file, set);
  const result = checkQuestions(questions, texts, { counts, single: set.startsWith("public-") });
  for (const note of result.notes) process.stdout.write(`note  ${note}\n`);
  for (const failure of result.failures) process.stdout.write(`FAIL  ${failure}\n`);
  process.stdout.write(`${set}: ${questions.length} questions ${JSON.stringify(result.counts)}; ${result.failures.length} failures, ${result.notes.length} notes on v1 questions\n`);
  process.exit(result.failures.length ? 1 : 0);
}
