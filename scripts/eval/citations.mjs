// Citation evaluation (plan task 1.22). Runs the real Worker locally (scripts/dev/dev-worker.ts under
// `wrangler dev`, fresh local storage) against the real Gateway through a local proxy that holds a
// personal key from CAIL_API_KEY in memory only. For three corpora it adds the sources through the
// API (the scanned book page by page through /api/ocr), asks 10 questions each in fresh threads,
// and checks every citation against the passage it points at.
//
//   CAIL_API_KEY=... node scripts/eval/citations.mjs --corpora <dir> [--out results.json] [--model id]
//
// Corpora (public domain; docs/eval/citations.md says how to make them): <dir>/en-federalist-10.txt,
// <dir>/es-nuestra-america.txt, <dir>/souls-scans/NNN.jpg with <dir>/souls-pages/NNN.txt originals.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGatewayProxy } from "../dev/gateway-proxy.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const corpora = arg("--corpora");
const outPath = arg("--out", "eval-results.json");
const only = arg("--only");
const judgeModel = arg("--judge", "glm-5.3");
// Re-running the OCR'd corpus need not re-read 216 pages: --ocr-cache keeps the OCR output between runs.
const ocrCache = arg("--ocr-cache");
if (!corpora) throw new Error("--corpora <dir> is required");
const key = process.env.CAIL_API_KEY?.trim();
if (!key) throw new Error("Set CAIL_API_KEY (a personal Gateway key) in the environment for this run.");
const questions = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf8"));

const gatewayCalls = [];
const proxy = await startGatewayProxy(key, { onCall: (c) => gatewayCalls.push(c) });
const persist = mkdtempSync(join(tmpdir(), "cail-notebook-eval-"));
// The pages are not under test: serve a stub so the run does not depend on a client build.
const assets = mkdtempSync(join(tmpdir(), "cail-notebook-eval-assets-"));
writeFileSync(join(assets, "index.html"), "<!doctype html><title>eval</title>");
const port = String(18787 + Math.floor(Math.random() * 1000));
const config = "scripts/dev/wrangler.dev.jsonc";
const migrated = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "cail-notebook-dev", "--local", "-c", config, "--persist-to", persist], { cwd: root, encoding: "utf8", env: { ...process.env, CAIL_API_KEY: "" } });
if (migrated.status !== 0) throw new Error("local migrations failed");
const dev = spawn("npx", ["wrangler", "dev", "-c", config, "--port", port, "--ip", "127.0.0.1", "--persist-to", persist, "--assets", assets, "--var", `GATEWAY_PROXY:${proxy.url}`, "--show-interactive-dev-session=false"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, CAIL_API_KEY: "" },
});
let devLog = "";
dev.stdout.on("data", (d) => (devLog += d));
dev.stderr.on("data", (d) => (devLog += d));
const base = `http://127.0.0.1:${port}/notebook/api`;

function cleanup() {
  dev.kill("SIGTERM");
  proxy.server.close();
  rmSync(persist, { recursive: true, force: true });
  rmSync(assets, { recursive: true, force: true });
}
process.on("exit", cleanup);

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers } });
  return response;
}
async function jsonOf(path, init) {
  const response = await api(path, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${path} -> ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

for (let i = 0; i < 120; i++) {
  try {
    if ((await fetch(`${base}/session`)).ok) break;
  } catch {
    // not up yet
  }
  if (i === 119) {
    process.stderr.write(devLog.slice(-3000));
    throw new Error("wrangler dev did not start");
  }
  await new Promise((r) => setTimeout(r, 1000));
}

const models = await jsonOf("/models");
const model = arg("--model", models.default);
const quotaBefore = await jsonOf("/quota");

async function addAndIndex(notebook, source) {
  const { source: created } = await jsonOf(`/notebooks/${notebook}/sources`, { method: "POST", body: JSON.stringify(source) });
  let job = created.job;
  while (job && job.state !== "done") {
    ({ job } = await jsonOf(`/notebooks/${notebook}/jobs/${job.id}/step`, { method: "POST" }));
  }
  return (await jsonOf(`/notebooks/${notebook}/sources/${created.id}`)).source;
}

const norm = (s) => s.toLowerCase().normalize("NFKC").replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/[‐‑–—]/gu, "-").replace(/-\s+/gu, "-").replace(/\s+/gu, " ");
const words = (s) => norm(s).match(/[\p{L}\p{N}]+/gu) ?? [];

async function ocrBook(dir, originals) {
  const files = readdirSync(join(corpora, dir)).filter((f) => f.endsWith(".jpg")).sort();
  const texts = new Array(files.length);
  let recallSum = 0;
  let truncated = 0;
  let next = 0;
  const started = Date.now();
  async function worker() {
    while (next < files.length) {
      const at = next++;
      const image = readFileSync(join(corpora, dir, files[at])).toString("base64");
      let result;
      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await api("/ocr", { method: "POST", body: JSON.stringify({ image, language_hint: "en" }) });
        if (response.ok) {
          result = await response.json();
          break;
        }
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
      if (!result) throw new Error(`OCR failed for page ${at + 1}`);
      texts[at] = result.text.trim();
      if (result.truncated) truncated++;
      const truth = new Set(words(readFileSync(join(corpora, originals, files[at].replace(".jpg", ".txt")), "utf8")));
      const got = new Set(words(result.text));
      recallSum += [...truth].filter((w) => got.has(w)).length / Math.max(1, truth.size);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  let text = "";
  const pages = [];
  texts.forEach((pageText, i) => {
    if (text) text += "\n\n";
    const start = text.length;
    text += pageText;
    pages.push([start, text.length, String(i + 1)]);
  });
  return { text, pages, stats: { pages: files.length, mean_word_recall: recallSum / files.length, truncated, seconds: Math.round((Date.now() - started) / 1000) } };
}

async function readSse(response) {
  const raw = await response.text();
  const events = raw.split("\n\n").filter(Boolean).map((block) => ({ event: /^event: (.*)$/mu.exec(block)?.[1], data: JSON.parse(/^data: (.*)$/mu.exec(block)?.[1] ?? "null") }));
  const content = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
  const citations = events.filter((e) => e.event === "citations").flatMap((e) => e.data.citations);
  return { content, citations, done: events.find((e) => e.event === "done")?.data, error: events.find((e) => e.event === "error")?.data };
}

const passageCache = new Map();
async function passageText(notebook, citation) {
  const cacheKey = `${citation.source_id}:${citation.seq}`;
  if (passageCache.has(cacheKey)) return passageCache.get(cacheKey);
  const window = await jsonOf(`/notebooks/${notebook}/sources/${citation.source_id}/text?around=${citation.seq}`);
  const p = window.passages.find((x) => x.seq === citation.seq);
  const text = p ? window.text.slice(p.start - window.offset, p.end - window.offset) : "";
  passageCache.set(cacheKey, text);
  return text;
}

/** The sentence around a chip, chips removed, for the judge. */
function claimFor(content, marker) {
  const at = content.indexOf(`[[cite:${marker}]]`);
  const before = content.slice(0, at);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n")) + 1;
  return content.slice(start, at).replace(/\[\[cite:\d+\]\]|\[\[nosource\]\]/gu, "").trim().slice(-600);
}

async function judge(claim, passage) {
  const response = await fetch(`${proxy.url}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cail-app": "notebook-eval" },
    body: JSON.stringify({
      model: judgeModel,
      temperature: 0,
      max_tokens: 4000,
      reasoning_effort: "low",
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: 'You check citations. Reply with JSON only: {"supported": true|false}. "supported" is true when the passage states or directly implies the claim (in any language).' },
        { role: "user", content: `Claim: ${claim}\n\nPassage: ${passage}` },
      ],
    }),
  });
  if (!response.ok) return null;
  try {
    const body = await response.json();
    return JSON.parse(body.choices[0].message.content.replace(/^```(?:json)?\s*|\s*```$/gu, "")).supported === true;
  } catch {
    return null;
  }
}

const results = { date: new Date().toISOString(), model, judge: judgeModel, corpora: {} };
for (const [name, corpus] of Object.entries(questions)) {
  if (only && only !== name) continue;
  const { notebook } = await jsonOf("/notebooks", { method: "POST", body: JSON.stringify({ title: corpus.title }) });
  const entry = { title: corpus.title, answers: [] };
  let source;
  if (corpus.file) {
    source = await addAndIndex(notebook.id, { kind: "text", title: corpus.title, text: readFileSync(join(corpora, corpus.file), "utf8"), language: corpus.language });
  } else {
    let book;
    try {
      book = ocrCache ? JSON.parse(readFileSync(ocrCache, "utf8")) : null;
    } catch {
      book = null;
    }
    if (!book) {
      book = await ocrBook(corpus.pages, corpus.originals);
      if (ocrCache) writeFileSync(ocrCache, JSON.stringify(book));
    } else {
      book.stats.cached = true;
    }
    entry.ocr = book.stats;
    source = await addAndIndex(notebook.id, { kind: "pdf", title: corpus.title, text: book.text, pages: book.pages, language: corpus.language });
  }
  entry.source = { status: source.status, token_estimate: source.token_estimate, summary: Boolean(source.summary), topics: source.topics.length };
  for (const { q, keys } of corpus.questions) {
    const { thread } = await jsonOf(`/notebooks/${notebook.id}/threads`, { method: "POST", body: "{}" });
    const started = Date.now();
    const answer = await readSse(await api(`/notebooks/${notebook.id}/threads/${thread.id}/messages`, { method: "POST", body: JSON.stringify({ content: q, model }) }));
    const seconds = (Date.now() - started) / 1000;
    const checked = [];
    for (const c of answer.citations) {
      const passage = await passageText(notebook.id, c);
      const keyed = keys.some((k) => norm(passage).includes(norm(k)));
      const supported = keyed ? true : await judge(claimFor(answer.content, c.marker), passage);
      checked.push({ id: c.id, page: c.page, keyed, supported });
    }
    entry.answers.push({
      q,
      seconds,
      error: answer.error?.error?.code ?? null,
      mode: answer.done?.mode ?? null,
      cited: answer.citations.length > 0,
      no_source: answer.content.includes("[[nosource]]"),
      dropped: answer.done?.dropped_citations ?? 0,
      uncited_paragraphs: answer.done?.uncited_count ?? 0,
      any_key_cited: checked.some((c) => c.keyed),
      citations: checked,
      answer: answer.content.slice(0, 1500),
    });
    process.stdout.write(`${name}: ${entry.answers.length}/10 ${answer.citations.length} citations${answer.error ? ` error ${answer.error.error.code}` : ""}\n`);
  }
  results.corpora[name] = entry;
}

const quotaAfter = await jsonOf("/quota");
const all = Object.values(results.corpora).flatMap((c) => c.answers);
const cites = all.flatMap((a) => a.citations);
results.summary = {
  answers: all.length,
  answers_with_valid_citation: all.filter((a) => a.cited).length,
  answers_citing_key_passage: all.filter((a) => a.any_key_cited).length,
  citations: cites.length,
  citations_containing_key: cites.filter((c) => c.keyed).length,
  citations_supported: cites.filter((c) => c.supported === true).length,
  citations_unjudged: cites.filter((c) => c.supported === null).length,
  dropped_ids: all.reduce((s, a) => s + a.dropped, 0),
  errors: all.filter((a) => a.error).length,
  gateway_calls: gatewayCalls.length,
  gateway_errors: gatewayCalls.filter((c) => c.status >= 400).length,
  // The Gateway's own estimate; it may lag the last calls by a little.
  spend_microdollars_estimated: quotaAfter.estimated_used - quotaBefore.estimated_used,
};
writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.summary, null, 2));
cleanup();
process.exit(0);
