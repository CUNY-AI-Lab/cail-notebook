// The human check of the judge (BUILD-PLAN-5 phase 0A), pure part: the seeded sample, what the page
// may show of an item, and the agreement report. scripts/eval/agreement-page.mjs serves it.
//
// Part A: graded citations (the per-citation judge, `judgeSupport`): every "none" in the runs, then
// "partial" and "full" in equal numbers up to 50. Keyed citations were never judged and are left out.
// Part B: factual sentences that cite at least one passage (the per-sentence judge, `judgeAnswer`):
// 15 the judge found unsupported by their own citations (`own: false`) and 15 supported.
import { cohensKappa, ratio, seeded, sentencesOf, shuffled } from "./pure.mjs";

export const PART_A = 50;
export const PART_B_EACH = 15;

/** Every answer of a run file, with its set and model. */
function answersOf(run) {
  const out = [];
  for (const [model, chat] of Object.entries(run.chat ?? {}))
    for (const [set, answers] of Object.entries(chat.sets ?? {})) for (const answer of answers) out.push({ model, set, answer });
  return out;
}

/**
 * The sentences of a stored answer with their verdicts. Runs from this round keep each sentence's text;
 * older runs kept only the verdicts, so the text is recovered with `sentencesOf` and used only when the
 * stored answer is whole (under the 2,000-character cut) and the counts line up exactly.
 */
function sentencesWithText(answer) {
  const stored = answer.sentences ?? [];
  if (!stored.length) return [];
  if (stored.every((s) => typeof s.text === "string")) return stored;
  if ((answer.answer ?? "").length >= 2000) return [];
  const list = sentencesOf(answer.answer ?? "");
  if (list.length !== stored.length) return [];
  return stored.map((s, i) => ({ ...s, text: list[i].text, markers: s.markers ?? list[i].markers }));
}

/**
 * The seeded sample of both parts, from one or more run files (parsed JSON). `sentenceRuns` are runs
 * read for part B only (a run with high recall has few unsupported sentences to draw from).
 */
export function buildSample(runs, seed = 5, sentenceRuns = []) {
  const random = seeded(seed);
  const citations = [];
  const sentences = [];
  [...runs, ...sentenceRuns].forEach((run, r) => {
    for (const { model, set, answer } of answersOf(run)) {
      if (r < runs.length)
        for (const c of answer.citations ?? []) {
          if (c.keyed || !["full", "partial", "none"].includes(c.support)) continue;
          citations.push({ id: `A:${r}:${set}:${answer.id}:${c.marker}`, part: "A", run: r, model, set, question: answer.id, claim: c.claim ?? "", passages: [c.passage ?? ""], judge: c.support });
        }
      const passageOf = new Map((answer.citations ?? []).map((c) => [c.marker, c.passage ?? ""]));
      sentencesWithText(answer).forEach((s, i) => {
        if (!s.factual || !(s.markers ?? []).length) return;
        const markers = [...new Set(s.markers)];
        sentences.push({ id: `B:${r}:${set}:${answer.id}:${i}`, part: "B", run: r, model, set, question: answer.id, claim: s.text, passages: markers.map((m) => passageOf.get(m) ?? ""), judge: s.own ? "supported" : "not" });
      });
    }
  });
  const byJudge = (list, verdict) => shuffled(list.filter((x) => x.judge === verdict), random);
  const none = byJudge(citations, "none").slice(0, PART_A);
  const rest = PART_A - none.length;
  let partial = byJudge(citations, "partial");
  let full = byJudge(citations, "full");
  const wantPartial = Math.min(partial.length, Math.max(Math.ceil(rest / 2), rest - full.length));
  partial = partial.slice(0, wantPartial);
  full = full.slice(0, rest - partial.length);
  const partA = shuffled([...none, ...partial, ...full], random);
  const partB = shuffled([...byJudge(sentences, "not").slice(0, PART_B_EACH), ...byJudge(sentences, "supported").slice(0, PART_B_EACH)], random);
  return { seed, items: [...partA, ...partB], available: { citations: citations.length, none: citations.filter((c) => c.judge === "none").length, sentences: sentences.length } };
}

/** What the page may show of an item: never the judge's verdict. */
export function publicItem(item, index, total) {
  return { id: item.id, part: item.part, index, total, claim: item.claim, passages: item.passages };
}

const LABELS = { A: ["full", "partial", "none"], B: ["supported", "not"] };

/** Agreement between the judge and the person, per part. `answers` maps item ID to the person's label. */
export function agreementReport(items, answers) {
  const out = {};
  for (const part of ["A", "B"]) {
    const pairs = items.filter((x) => x.part === part && answers[x.id]).map((x) => [x.judge, answers[x.id]]);
    const labels = LABELS[part];
    const confusion = Object.fromEntries(labels.map((j) => [j, Object.fromEntries(labels.map((p) => [p, pairs.filter(([a, b]) => a === j && b === p).length]))]));
    const entry = { items: items.filter((x) => x.part === part).length, answered: pairs.length, agreement: ratio(pairs.filter(([a, b]) => a === b).length, pairs.length), kappa: cohensKappa(pairs), confusion };
    if (part === "A") {
      const binary = pairs.map(([a, b]) => [a !== "none", b !== "none"]);
      entry.supports_at_all = ratio(binary.filter(([a, b]) => a === b).length, binary.length);
      entry.kappa_supports_at_all = cohensKappa(binary.map(([a, b]) => [String(a), String(b)]));
      entry.gate = entry.supports_at_all !== null && entry.supports_at_all >= 0.9;
    } else entry.gate = entry.agreement !== null && entry.agreement >= 0.9;
    out[part] = entry;
  }
  return out;
}

/** The report as plain text, numbers only (no claims or passages: they quote copyrighted sources). */
export function reportText(report) {
  const pc = (v) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(1)}%`);
  const k = (v) => (v === null || v === undefined ? "n/a" : v.toFixed(3));
  const lines = [];
  const a = report.A;
  lines.push(`Part A, graded citations: ${a.answered}/${a.items} scored.`);
  lines.push(`  Three-way agreement ${pc(a.agreement)}, kappa ${k(a.kappa)}.`);
  lines.push(`  "Supports at all" agreement ${pc(a.supports_at_all)} (gate 90%: ${a.gate ? "pass" : "FAIL"}), kappa ${k(a.kappa_supports_at_all)}.`);
  lines.push("  Confusion (rows judge, columns person): full / partial / none");
  for (const [j, row] of Object.entries(a.confusion)) lines.push(`    ${j.padEnd(8)} ${Object.values(row).join(" / ")}`);
  const b = report.B;
  lines.push(`Part B, sentences: ${b.answered}/${b.items} scored.`);
  lines.push(`  Agreement ${pc(b.agreement)} (gate 90%: ${b.gate ? "pass" : "FAIL"}), kappa ${k(b.kappa)}.`);
  lines.push("  Confusion (rows judge, columns person): supported / not");
  for (const [j, row] of Object.entries(b.confusion)) lines.push(`    ${j.padEnd(9)} ${Object.values(row).join(" / ")}`);
  return `${lines.join("\n")}\n`;
}

/** The page. It holds no item and no verdict: it asks the local server for one item at a time. */
export function pageHtml() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Judge check</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
.claim{font-size:1.1rem;background:#f3f1ec;padding:.8rem 1rem;border-radius:6px}
.passage{white-space:pre-wrap;border-left:3px solid #8a8a8a;padding:.2rem .8rem;margin:.8rem 0;max-height:22rem;overflow:auto}
button{font-size:1rem;margin-right:.5rem;padding:.4rem .9rem}
.muted{color:#555}
pre{background:#f6f6f6;padding:1rem}
</style></head>
<body>
<h1>Judge check</h1>
<p class="muted" id="where"></p>
<div id="item"></div>
<p id="buttons"></p>
<p class="muted">Keys: 1, 2, 3 as on the buttons; u undoes the last answer. Answers are saved as you go; reopening resumes.</p>
<script>
const $ = (id) => document.getElementById(id);
let current = null;
function esc(s){return String(s).replace(/[&<>]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
async function load(){
  const r = await (await fetch("/api/next")).json();
  if (r.done) { current = null; $("where").textContent = "All items done."; $("buttons").innerHTML = ""; $("item").innerHTML = "<pre>" + esc(r.report) + "</pre>"; return; }
  current = r.item;
  const part = current.part === "A" ? "Part A: does this passage support the claim?" : "Part B: do the passages this sentence cites support it?";
  $("where").textContent = part + " Item " + (current.index + 1) + " of " + current.total + ".";
  $("item").innerHTML = '<p><b>' + (current.part === "A" ? "Claim" : "Sentence") + '</b></p><p class="claim">' + esc(current.claim) + '</p>' + current.passages.map((p, i) => '<p><b>Passage' + (current.passages.length > 1 ? " " + (i + 1) : "") + '</b></p><div class="passage">' + esc(p) + '</div>').join("");
  $("buttons").innerHTML = current.part === "A"
    ? '<button data-v="full">1 full</button><button data-v="partial">2 partial</button><button data-v="none">3 none</button>'
    : '<button data-v="supported">1 supported</button><button data-v="not">3 not supported</button>';
  for (const b of $("buttons").querySelectorAll("button")) b.onclick = () => answer(b.dataset.v);
}
async function answer(v){ if(!current) return; await fetch("/api/answer",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:current.id,value:v})}); load(); }
async function undo(){ await fetch("/api/undo",{method:"POST"}); load(); }
document.addEventListener("keydown",(e)=>{
  if(e.key==="u"){undo();return;}
  if(!current) return;
  const map = current.part === "A" ? {"1":"full","2":"partial","3":"none"} : {"1":"supported","3":"not"};
  if(map[e.key]) answer(map[e.key]);
});
load();
</script>
</body></html>
`;
}

/** The next unanswered item, or null when all are done. */
export function nextItem(state) {
  const index = state.items.findIndex((x) => !state.answers[x.id]);
  return index < 0 ? null : publicItem(state.items[index], index, state.items.length);
}

/** Records an answer (only a label the item's part allows) and keeps the order for undo. */
export function recordAnswer(state, id, value) {
  const item = state.items.find((x) => x.id === id);
  if (!item || !LABELS[item.part].includes(value)) return false;
  state.answers[id] = value;
  state.order = [...(state.order ?? []).filter((x) => x !== id), id];
  return true;
}

export function undoAnswer(state) {
  const last = (state.order ?? []).pop();
  if (last) delete state.answers[last];
  return Boolean(last);
}
