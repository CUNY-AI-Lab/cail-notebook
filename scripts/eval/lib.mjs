// Shared pieces of the evaluation harness (BUILD-PLAN-4 phase 7): the real Worker under `wrangler
// dev` behind the local Gateway proxy (which holds a personal key from CAIL_API_KEY in memory only),
// the API helpers, the answer stream reader, and the judge. Nothing here writes the key anywhere.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGatewayProxy } from "../dev/gateway-proxy.mjs";
import { norm, pct, ratio, sentencesOf, squash, wilson, words } from "./pure.mjs";

export { norm, pct, ratio, sentencesOf, squash, wilson, words };

export const root = fileURLToPath(new URL("../..", import.meta.url));

export function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
}

/**
 * Starts the proxy and the Worker. `persist` keeps local storage between runs (so sources are
 * indexed once); `vars` are extra Worker variables (WHOLE_CONTEXT_CAP…).
 */
export async function startStack({ persist, vars = {} } = {}) {
  const key = process.env.CAIL_API_KEY?.trim();
  if (!key) throw new Error("Set CAIL_API_KEY (a personal Gateway key) in the environment for this run.");
  const calls = [];
  const proxy = await startGatewayProxy(key, { onCall: (c) => calls.push(c) });
  const fresh = !persist;
  const dir = persist ?? mkdtempSync(join(tmpdir(), "cail-notebook-eval-"));
  mkdirSync(dir, { recursive: true });
  const assets = mkdtempSync(join(tmpdir(), "cail-notebook-eval-assets-"));
  writeFileSync(join(assets, "index.html"), "<!doctype html><title>eval</title>");
  const port = String(18787 + Math.floor(Math.random() * 1000));
  const config = "scripts/dev/wrangler.dev.jsonc";
  const env = { ...process.env, CAIL_API_KEY: "" };
  const migrated = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cail-notebook-dev", "--local", "-c", config, "--persist-to", dir], { cwd: root, encoding: "utf8", env });
  if (migrated.status !== 0) throw new Error("local migrations failed");
  const varArgs = Object.entries({ GATEWAY_PROXY: proxy.url, MAX_NOTEBOOKS: "500", ...vars }).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const dev = spawn("npx", ["wrangler", "dev", "-c", config, "--port", port, "--ip", "127.0.0.1", "--persist-to", dir, "--assets", assets, ...varArgs, "--show-interactive-dev-session=false"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], env });
  let log = "";
  dev.stdout.on("data", (d) => (log = (log + d).slice(-20000)));
  dev.stderr.on("data", (d) => (log = (log + d).slice(-20000)));
  const base = `http://127.0.0.1:${port}/notebook/api`;
  const stop = () => {
    dev.kill("SIGTERM");
    proxy.server.close();
    if (fresh) rmSync(dir, { recursive: true, force: true });
    rmSync(assets, { recursive: true, force: true });
  };
  process.on("exit", stop);
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/session`)).ok) break;
    } catch {
      // not up yet
    }
    if (i === 119) {
      process.stderr.write(log.slice(-3000));
      throw new Error("wrangler dev did not start");
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { base, proxy, calls, stop, log: () => log };
}

export function client(base) {
  const api = (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers } });
  const jsonOf = async (path, init) => {
    const response = await api(path, init);
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(`${init?.method ?? "GET"} ${path} -> ${response.status} ${text.slice(0, 300)}`);
      error.status = response.status;
      error.body = text;
      throw error;
    }
    return JSON.parse(text);
  };
  const post = (path, body) => jsonOf(path, { method: "POST", body: JSON.stringify(body ?? {}) });
  return { api, jsonOf, post };
}

/** Adds a source and runs its indexing job to the end. */
export async function addAndIndex(c, notebook, source) {
  const { source: created } = await c.post(`/notebooks/${notebook}/sources`, source);
  return { created, finish: () => finishJob(c, notebook, created) };
}

export async function finishJob(c, notebook, created) {
  let job = created.job;
  let steps = 0;
  while (job && job.state !== "done") {
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        res = await c.post(`/notebooks/${notebook}/jobs/${job.id}/step`);
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      }
    }
    job = res.job;
    if (++steps > 2000) throw new Error("indexing never finished");
  }
  return (await c.jsonOf(`/notebooks/${notebook}/sources/${created.id}`)).source;
}

export async function readSse(response) {
  const raw = await response.text();
  const events = raw
    .split("\n\n")
    .filter(Boolean)
    .map((block) => ({ event: /^event: (.*)$/mu.exec(block)?.[1], data: JSON.parse(/^data: (.*)$/mu.exec(block)?.[1] ?? "null") }));
  const content = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
  const citations = events.filter((e) => e.event === "citations").flatMap((e) => e.data.citations);
  return { content, citations, done: events.find((e) => e.event === "done")?.data, error: events.find((e) => e.event === "error")?.data };
}

/** A passage's text from the reader window (cached by source and sequence). */
export function passageReader(c) {
  const cache = new Map();
  return async (notebook, sourceId, seq) => {
    const key = `${notebook}:${sourceId}:${seq}`;
    if (cache.has(key)) return cache.get(key);
    let text = "";
    try {
      const window = await c.jsonOf(`/notebooks/${notebook}/sources/${sourceId}/text?around=${seq}`);
      const p = window.passages.find((x) => x.seq === seq);
      text = p ? window.text.slice(p.start - window.offset, p.end - window.offset) : "";
    } catch {
      text = "";
    }
    cache.set(key, text);
    return text;
  };
}

/** One JSON judge call at temperature 0; null when the judge gave nothing usable. */
export async function judgeCall(proxyUrl, model, system, user, maxTokens = 3000) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${proxyUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-cail-app": "notebook-eval" },
      body: JSON.stringify({ model, temperature: 0, max_tokens: maxTokens, reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false }, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    }).catch(() => null);
    if (!response) continue;
    if (response.status === 429 || response.status >= 500) {
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    if (!response.ok) return null;
    try {
      const body = await response.json();
      const text = String(body.choices[0].message.content ?? "")
        .replace(/<think>[\s\S]*?<\/think>/gu, "")
        .replace(/^\s*```(?:json)?\s*|\s*```\s*$/gu, "");
      return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export const SUPPORT_SYSTEM = `You check one citation. A claim from an answer cites a passage; the claim may cite other passages too, for other parts of it. Reply with JSON only: {"support": "full" | "partial" | "none"}.
- "full": the passage states or directly implies the whole claim (in any language).
- "partial": the passage states or directly implies some specific part of the claim (a fact, figure, quotation or argument in it), but not all of it.
- "none": the passage supports no part of the claim.`;

/**
 * How far one cited passage supports its claim: "full", "partial", "none", or null. A citation is
 * counted precise when its support is full or partial, the ALCE sense: a citation that carries part
 * of a sentence cited to several passages is needed, not wrong. Strict precision counts full only.
 */
export async function judgeSupport(proxyUrl, model, claim, passage) {
  const v = await judgeCall(proxyUrl, model, SUPPORT_SYSTEM, `Claim: ${claim}\n\nPassage: ${passage}`, 2000);
  return ["full", "partial", "none"].includes(v?.support) ? v.support : null;
}

const ANSWER_SYSTEM = `You check an answer written from cited passages. For each numbered sentence decide:
- "factual": true if it states something about the sources' content (not a greeting, heading, transition, or a statement that the sources do not say something).
- "own": true if the passages cited by that sentence (its markers) state or directly imply it. False when it cites none.
- "any": true if any of the passages given state or directly imply it.
Reply with JSON only: {"sentences": [{"n": number, "factual": boolean, "own": boolean, "any": boolean}]}.`;

/** Per-sentence verdicts for one answer, or null. `passages` maps chip number to passage text. */
export async function judgeAnswer(proxyUrl, model, sentences, passages) {
  if (!sentences.length) return [];
  const list = sentences.map((s, i) => `${i + 1}. ${s.text}${s.markers.length ? ` [cites ${[...new Set(s.markers)].join(", ")}]` : " [cites none]"}`).join("\n");
  const cited = [...passages.entries()].map(([marker, text]) => `[${marker}] ${text}`).join("\n\n");
  const v = await judgeCall(proxyUrl, model, ANSWER_SYSTEM, `Passages:\n${cited || "(none)"}\n\nSentences:\n${list}`, 6000);
  if (!Array.isArray(v?.sentences)) return null;
  return sentences.map((_, i) => {
    const row = v.sentences.find((r) => Number(r?.n) === i + 1);
    return row ? { factual: row.factual === true, own: row.own === true, any: row.any === true } : null;
  });
}

/**
 * Citation precision in the ALCE sense, where the run kept which sentence each chip belongs to: a
 * citation counts when its passage supports the whole claim, or a part of it in a sentence whose cited
 * passages together support it (the citation is then needed). Null for runs without that record.
 */
function alcePrecision(answers) {
  let precise = 0;
  let judged = 0;
  for (const a of answers) {
    if (!a.sentences || a.citations.some((c) => c.marker === undefined)) continue;
    for (const c of a.citations) {
      if (c.supported === null) continue;
      judged++;
      if (c.keyed || c.support === "full") precise++;
      else if (c.support === "partial" && a.sentences.some((s) => s.own && s.markers?.includes(c.marker))) precise++;
    }
  }
  return judged ? precise / judged : null;
}

export function chatMetrics(answers) {
  const answerable = answers.filter((a) => a.answerable);
  const unanswerable = answers.filter((a) => !a.answerable);
  const cites = answers.flatMap((a) => a.citations);
  const sentences = answerable.flatMap((a) => a.sentences ?? []).filter((s) => s.factual);
  return {
    answers: answers.length,
    markup_leaks: answers.filter((a) => a.markup).length,
    answered_and_cited: ratio(answerable.filter((a) => a.cited && !a.error).length, answerable.length),
    key_passage_recall: ratio(answerable.filter((a) => a.has_keys && a.key_cited).length, answerable.filter((a) => a.has_keys).length),
    citation_precision: ratio(cites.filter((x) => x.supported === true).length, cites.filter((x) => x.supported !== null).length),
    citation_precision_strict: ratio(cites.filter((x) => x.keyed || x.support === "full").length, cites.filter((x) => x.supported !== null).length),
    citation_precision_alce: alcePrecision(answers),
    citations: cites.length,
    citations_unjudged: cites.filter((x) => x.supported === null).length,
    citation_recall: ratio(sentences.filter((s) => s.own).length, sentences.length),
    faithfulness: ratio(sentences.filter((s) => s.any).length, sentences.length),
    factual_sentences: sentences.length,
    answers_unjudged_for_recall: answerable.filter((a) => a.cited && a.sentences === null).length,
    unanswerable_handled: ratio(unanswerable.filter((a) => a.no_source).length, unanswerable.length),
    unanswerable_uncited: ratio(unanswerable.filter((a) => !a.cited).length, unanswerable.length),
    wrong_no_source: ratio(answerable.filter((a) => a.no_source && !a.cited).length, answerable.length),
    invented_ids: answers.reduce((s, a) => s + a.dropped, 0),
    turn_failures: answers.filter((a) => a.error).length,
    whole_answers: answers.filter((a) => a.mode === "whole").length,
    mean_seconds: answers.reduce((s, a) => s + a.seconds, 0) / Math.max(1, answers.length),
    // Numerators and denominators of the gated rates, for their Wilson intervals.
    counts: {
      answered_and_cited: [answerable.filter((a) => a.cited && !a.error).length, answerable.length],
      key_passage_recall: [answerable.filter((a) => a.has_keys && a.key_cited).length, answerable.filter((a) => a.has_keys).length],
      citation_precision: [cites.filter((x) => x.supported === true).length, cites.filter((x) => x.supported !== null).length],
      citation_recall: [sentences.filter((s) => s.own).length, sentences.length],
      faithfulness: [sentences.filter((s) => s.any).length, sentences.length],
      unanswerable_handled: [unanswerable.filter((a) => a.no_source).length, unanswerable.length],
      wrong_no_source: [answerable.filter((a) => a.no_source && !a.cited).length, answerable.length],
    },
  };
}

/** "[a–b]", the Wilson 95% interval of k out of n, in percent; "" when n is 0. */
export function interval(pair) {
  const w = pair ? wilson(pair[0], pair[1]) : null;
  return w ? ` [${(w[0] * 100).toFixed(1)}–${(w[1] * 100).toFixed(1)}]` : "";
}

/** The groups of the per-type and per-tag tables: name and test of a result row. */
export const GROUPS = [
  ["single", (a) => a.type === "single"],
  ["multi", (a) => a.type === "multi"],
  ["follow-up", (a) => a.type === "followup"],
  ["unanswerable", (a) => a.type === "unanswerable"],
  ["names a source", (a) => a.names_source],
  ["names a section", (a) => a.names_section],
  ["names neither", (a) => a.type !== "unanswerable" && !a.names_source && !a.names_section],
  ["Spanish", (a) => a.lang === "es"],
  ["first third", (a) => a.pos === "beginning"],
  ["middle third", (a) => a.pos === "middle"],
  ["last third", (a) => a.pos === "end"],
  ["v1 questions", (a) => a.v1],
  ["new questions", (a) => !a.v1],
];

/** Key-passage recall of the first search, by group: [shown in a returned passage or its neighbours, questions]. */
export function retrievalGroups(retrieval) {
  const rows = Object.values(retrieval).flatMap((r) => r.rows ?? []);
  const out = { all: [rows.filter((r) => r.shown).length, rows.length] };
  for (const [name, test] of GROUPS) {
    const some = rows.filter(test);
    if (some.length) out[name] = [some.filter((r) => r.shown).length, some.length];
  }
  return out;
}

export function studioMetrics(outputs) {
  const ok = outputs.filter((o) => !o.failed);
  const judged = ok.flatMap((o) => o.judged);
  const quiz = judged.filter((j) => j.quiz_marked !== undefined && j.quiz_supported !== undefined);
  const ev = ok.filter((o) => o.run === 1 && o.evidence);
  const cand = ev.reduce((s, o) => s + o.evidence.candidates, 0);
  const drop = ev.reduce((s, o) => s + o.evidence.dropped, 0);
  return {
    outputs: outputs.length,
    failures: outputs.length - ok.length,
    coverage_min: ok.length ? Math.min(...ok.map((o) => o.coverage ?? 1)) : null,
    coverage_mean: ok.length ? ok.reduce((s, o) => s + (o.coverage ?? 1), 0) / ok.length : null,
    largest_share_max: ok.length ? Math.max(...ok.map((o) => o.largest_share ?? 0)) : null,
    citations_resolved: ratio(ok.reduce((s, o) => s + o.citations_resolved, 0), ok.reduce((s, o) => s + o.citations, 0)),
    verified_quote_share_of_candidates: ratio(cand, cand + drop),
    items_with_verified_quote: ok.length ? 1 : null,
    item_precision: ratio(judged.filter((j) => j.supported === true).length, judged.filter((j) => j.supported !== null).length),
    items_judged: judged.length,
    quiz_marked_answer_supported: ratio(quiz.filter((j) => j.quiz_supported === j.quiz_marked).length, quiz.length),
    quiz_judged: quiz.length,
  };
}

// The Markdown summary: numbers only, no source text.
export function report(r) {
  const gate = (value, test, text) => (value === null || value === undefined ? `n/a` : `${text(value)} ${test(value) ? "pass" : "FAIL"}`);
  const lines = [`# Evaluation run ${r.label}`, "", `Date ${r.date}. Judge \`${r.judge}\`. Variables: ${JSON.stringify(r.vars)}.`, ""];
  if (r.ingest) {
    const t = r.ingest.titles;
    lines.push("## Ingest", "", `Sources: ${JSON.stringify(r.ingest.sources)}; failed: ${r.ingest.failed.length}. OCR pages read: ${r.ingest.ocr.read} (cached ${r.ingest.ocr.cached}).`, "");
    const titleLine = (name, t, need) =>
      `${name}: titles right ${t.title_ok}/${t.all}. Articles: title ${t.articles_title_ok}/${t.articles}, title+authors+year ${t.articles_all_ok}/${t.articles}${interval([t.articles_all_ok, t.articles])} (gate ${need}: ${gate(t.articles_all_ok, (v) => (need === "90%" ? v / Math.max(1, t.articles) >= 0.9 : v >= Number(need.split("/")[0])), (v) => `${v}/${t.articles}`)}); exact author set ${t.articles_exact_authors ?? "n/a"}/${t.articles} (not gated). DOI-named files: ${t.doi_named_ok}/${t.doi_named}.`;
    lines.push(titleLine("Stress PDFs, manifest v1", t, "90%"), "");
    if (r.ingest.titles_v2) lines.push(titleLine("Stress PDFs, manifest v2", r.ingest.titles_v2, "90%"), "");
    if (r.ingest.titles_heldout) lines.push(titleLine("Held-out set", r.ingest.titles_heldout, "36/40"), "");
  }
  if (r.retrieval) {
    lines.push("## Retrieval: key passage in the top 12", "", "| Set | Questions | In a returned passage | In it or its neighbours | Vector search missing |", "|---|---|---|---|---|");
    for (const [set, x] of Object.entries(r.retrieval)) lines.push(`| ${set} | ${x.questions} | ${pct(x.recall_centre)} | ${pct(x.recall_shown)} | ${x.vector_missing} |`);
    lines.push("", "| Group | In it or its neighbours |", "|---|---|");
    for (const [name, pair] of Object.entries(retrievalGroups(r.retrieval))) lines.push(`| ${name} | ${pair[0]}/${pair[1]} = ${pct(ratio(pair[0], pair[1]))}${interval(pair)} |`);
    lines.push("");
  }
  for (const [model, chat] of Object.entries(r.chat)) {
    const m = chat.metrics.all;
    lines.push(`## Chat, \`${model}\``, "", "| Gate | Value |", "|---|---|");
    const n = m.counts ?? {};
    const answered = m.answers - m.turn_failures;
    // A model that passes every chat gate of this run gets the machine-readable line that
    // scripts/verify-release.mjs looks for before CHAT_MODELS_VERIFIED may list it.
    let failed = false;
    const g = (value, test, text) => {
      if (value === null || value === undefined || !test(value)) failed = true;
      return gate(value, test, text);
    };
    lines.push(`| Answered turns (≥200) | ${g(answered, (v) => v >= 200, (v) => `${v} of ${m.answers}`)} |`);
    lines.push(`| Markup leaks (0) | ${g(m.markup_leaks, (v) => v === 0, String)} |`);
    lines.push(`| Answered and cited (≥95%) | ${g(m.answered_and_cited, (v) => v >= 0.95, pct)}${interval(n.answered_and_cited)} |`);
    lines.push(`| Key-passage recall (≥90%) | ${g(m.key_passage_recall, (v) => v >= 0.9, pct)}${interval(n.key_passage_recall)} |`);
    lines.push(`| Citation precision (≥90%), full or partial support | ${g(m.citation_precision, (v) => v >= 0.9, pct)}${interval(n.citation_precision)} of ${m.citations}; full support only: ${pct(m.citation_precision_strict)}; ALCE (full, or partial in a supported sentence): ${pct(m.citation_precision_alce)} |`);
    lines.push(`| Citation recall (≥90%) | ${g(m.citation_recall, (v) => v >= 0.9, pct)}${interval(n.citation_recall)} of ${m.factual_sentences} sentences |`);
    lines.push(`| Faithfulness (≥0.92) | ${g(m.faithfulness, (v) => v >= 0.92, (v) => v.toFixed(3))}${interval(n.faithfulness)} |`);
    lines.push(`| Unanswerable with [no-source] (≥90%) | ${g(m.unanswerable_handled, (v) => v >= 0.9, pct)}${interval(n.unanswerable_handled)} (uncited: ${pct(m.unanswerable_uncited)}) |`);
    lines.push(`| Wrong [no-source] on answerable (≤5%) | ${g(m.wrong_no_source, (v) => v <= 0.05, pct)}${interval(n.wrong_no_source)} |`);
    lines.push(`| Invented IDs reaching the page (0) | ${g(m.invented_ids, (v) => v === 0, String)} |`);
    lines.push(`| Turn failures (≤1 in 200) | ${g(m.turn_failures, (v) => v / Math.max(1, m.answers) <= 0.005, (v) => `${v}/${m.answers}`)} |`);
    if (!failed) lines.push("", `<!-- verified-models: ${model}@${new Date().toISOString().slice(0, 10)} -->`);
    lines.push("", "| Set | Answers | Cited | Key recall | Precision | Recall | Faithful | Unanswerable | Whole |", "|---|---|---|---|---|---|---|---|---|");
    for (const [set, s] of Object.entries(chat.metrics)) if (!["all"].includes(set)) lines.push(`| ${set === "v1" ? "v1 subset (release 2026-12-19's questions)" : set} | ${s.answers} | ${pct(s.answered_and_cited)} | ${pct(s.key_passage_recall)} | ${pct(s.citation_precision)} | ${pct(s.citation_recall)} | ${pct(s.faithfulness)} | ${pct(s.unanswerable_handled)} | ${s.whole_answers} |`);
    if (chat.sets) {
      const rows = Object.values(chat.sets).flat();
      lines.push("", "| Group | Answers | Cited | Key recall | Precision | Recall | Faithful | Unanswerable |", "|---|---|---|---|---|---|---|---|");
      for (const [name, test] of GROUPS) {
        const some = rows.filter(test);
        if (!some.length) continue;
        const s = chatMetrics(some);
        lines.push(`| ${name} | ${s.answers} | ${pct(s.answered_and_cited)} | ${pct(s.key_passage_recall)} | ${pct(s.citation_precision)} | ${pct(s.citation_recall)} | ${pct(s.faithfulness)} | ${pct(s.unanswerable_handled)} |`);
      }
    }
    lines.push("");
  }
  for (const [model, studio] of Object.entries(r.studio)) {
    const m = studio.metrics.all;
    lines.push(`## Study aids, \`${model}\``, "", "| Gate | Value |", "|---|---|");
    lines.push(`| Failures (0 of ${m.outputs}) | ${gate(m.failures, (v) => v === 0, String)} |`);
    lines.push(`| Citations resolve (100%) | ${gate(m.citations_resolved, (v) => v >= 1, pct)} |`);
    lines.push(`| Items resting on a verified quote (≥95%) | ${gate(m.items_with_verified_quote, (v) => v >= 0.95, pct)}; candidates whose quote verified: ${pct(m.verified_quote_share_of_candidates)} |`);
    lines.push(`| Item precision by judge (≥90%) | ${gate(m.item_precision, (v) => v >= 0.9, pct)} of ${m.items_judged} |`);
    lines.push(`| Quiz: marked answer supported | ${pct(m.quiz_marked_answer_supported)} of ${m.quiz_judged} |`);
    lines.push("", "| Notebook | Outputs | Failures | Coverage min | Coverage mean | Largest share | Resolved | Precision |", "|---|---|---|---|---|---|---|---|");
    for (const [set, s] of Object.entries(studio.metrics)) if (set !== "all") lines.push(`| ${set} | ${s.outputs} | ${s.failures} | ${pct(s.coverage_min)} | ${pct(s.coverage_mean)} | ${pct(s.largest_share_max)} | ${pct(s.citations_resolved)} | ${pct(s.item_precision)} |`);
    lines.push("");
  }
  lines.push("## Cost", "", "| Part | Gateway estimate | Minutes | Calls | Errors |", "|---|---|---|---|---|");
  for (const [part, x] of Object.entries(r.cost)) lines.push(`| ${part} | ${x.gateway_usd === null ? "unknown" : `$${x.gateway_usd.toFixed(3)}`} | ${x.minutes} | ${x.calls} | ${x.errors} |`);
  return `${lines.join("\n")}\n`;
}
