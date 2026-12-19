// The release harness (BUILD-PLAN-4 phase 7). Runs the real Worker locally against the real Gateway
// (scripts/eval/lib.mjs) and measures, per model:
//   - ingest: the stress PDFs read as the page reads them (pageMap.ts), scanned pages through /api/ocr,
//     titles through identify and the summary step, scored against the fixture manifest;
//   - chat: the three public corpora (scripts/eval/questions.json) and the four stress notebooks'
//     question sets, with markup leaks, citation precision and recall, faithfulness and unanswerables;
//   - study aids: every kind on every stress notebook, `--runs` times, through the evidence routes.
//   - with --heldout (BUILD-PLAN-5 0B.3): the open-access set of scripts/eval/oa-set.json, its 16 chat
//     PDFs as the `oa` notebook (questions in --fixtures/questions-oa.json) and the rest as `heldout`,
//     every article scored against --heldout-manifest; the stress titles are scored under the v1
//     manifest (--fixtures/fixtures.json) and, with --fixtures-v2, under v2 as well.
//
//   CAIL_API_KEY=... npm run eval:all -- --corpora <public corpora dir> --stress <stress dir>
//     --fixtures <fixtures dir> --models <id,id> [--parts ingest,chat,studio] [--notebooks dh,kb]
//     [--runs 5] [--persist <dir>] [--state <file>] [--out <dir>] [--label name] [--var K=V]
//     [--heldout <dir with oa/ and extra/> --heldout-manifest <file>] [--fixtures-v2 <file>]
//     [--retrieval-debug]  (retrieval rows keep the query, keys and both pre-fusion lists)
//     [--sets dh,kb] [--only-v1]  (question sets to run; v1 questions alone)
//
// The stress material is copyrighted: it stays outside the repository, and so do the raw results
// (they quote it). Only the Markdown summary (numbers, no text) is meant for docs/eval/.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { addAndIndex, arg, chatMetrics, client, finishJob, judgeAnswer, judgeCall, judgeSupport, passageReader, pct, ratio, readSse, report, sentencesOf, squash, startStack, studioMetrics } from "./lib.mjs";
import { openPdfFile } from "./pdf-node.mjs";
import { buildPageMap, classifyPages, detectHeadings, imageCoverage, linesText, metadataTitle, needsCoverage, pageLines } from "../../client/src/ingest/pageMap.ts";
import { hasToolMarkup } from "../../worker/src/gateway/tool-markup.ts";

const corpora = arg("--corpora");
const stressDir = arg("--stress");
const fixturesDir = arg("--fixtures");
const models = (arg("--models", "") || "").split(",").filter(Boolean);
const retrievalDebug = process.argv.includes("--retrieval-debug");
const parts = new Set((arg("--parts", "ingest,chat,studio") || "").split(","));
const onlyNotebooks = arg("--notebooks") ? new Set(arg("--notebooks").split(",")) : null;
const runs = Number(arg("--runs", "5"));
const judgeModel = arg("--judge", "glm-5.3");
const outDir = arg("--out", "eval-out");
const label = arg("--label", new Date().toISOString().slice(0, 16).replace(/[:T]/gu, "-"));
const persist = arg("--persist");
const statePath = arg("--state", persist ? join(persist, "eval-state.json") : null);
const ocrCachePath = arg("--ocr-cache");
const itemSample = Number(arg("--item-sample", "4"));
const vars = Object.fromEntries(process.argv.flatMap((a, i) => (a === "--var" ? [process.argv[i + 1].split("=")] : [])));
if (!stressDir || !fixturesDir) throw new Error("--stress and --fixtures are required");
mkdirSync(outDir, { recursive: true });

const STRESS = ["dh", "punk", "kb", "analysis"].filter((n) => !onlyNotebooks || onlyNotebooks.has(n));
const heldoutDir = arg("--heldout");
const OA_SET = JSON.parse(readFileSync(new URL("./oa-set.json", import.meta.url), "utf8")).files;
const HELDOUT = heldoutDir ? ["oa", "heldout"].filter((n) => !onlyNotebooks || onlyNotebooks.has(n)) : [];
/** Notebooks with question sets beyond the public corpora: the stress four and, with --heldout, `oa`. */
const CHAT_NOTEBOOKS = [...STRESS, ...HELDOUT.filter((n) => n === "oa")];
const readManifest = (path) => (path && existsSync(path) ? new Map(JSON.parse(readFileSync(path, "utf8")).files.map((f) => [f.file, f])) : null);
const byFileV2 = readManifest(arg("--fixtures-v2"));
const heldoutManifest = readManifest(arg("--heldout-manifest"));
// Without --heldout-manifest the held-out files are ingested but not scored (the baseline ingest of
// `oa` at the old code, so the held-out result is measured once, on the new code, after freeze).
const KINDS = ["summary", "study_guide", "faq", "timeline", "quiz", "flashcards", "discussion"].filter((k) => !arg("--kinds") || arg("--kinds").split(",").includes(k));
const manifest = JSON.parse(readFileSync(join(fixturesDir, "fixtures.json"), "utf8"));
const byFile = new Map(manifest.files.map((f) => [f.file, f]));
const state = statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { notebooks: {} };
const saveState = () => statePath && writeFileSync(statePath, JSON.stringify(state, null, 2));
const ocrCache = ocrCachePath && existsSync(ocrCachePath) ? JSON.parse(readFileSync(ocrCachePath, "utf8")) : {};
const saveOcr = () => ocrCachePath && writeFileSync(ocrCachePath, JSON.stringify(ocrCache));

const stack = await startStack({ persist, vars });
const c = client(stack.base);
const passageText = passageReader(c);
// The Gateway's /quota can answer 503 for a while; a lost reading must not lose a part's results.
const quota = async () => {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return (await c.jsonOf("/quota")).estimated_used;
    } catch {
      await new Promise((r) => setTimeout(r, 10_000 * (attempt + 1)));
    }
  }
  return null;
};
const catalog = (await (await fetch(`${stack.proxy.url}/v1/catalog`)).json()).data;
const priceOf = new Map(catalog.map((m) => [m.id, m.pricing]));
const results = { label, date: new Date().toISOString(), models, judge: judgeModel, vars, ingest: null, chat: {}, studio: {}, cost: {} };
const log = (line) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);

/** Token cost of the proxied calls since `from`, by model, from each reply's usage (streams without usage are not counted). */
function usageCost(from) {
  const byModel = {};
  for (const call of stack.calls.slice(from)) {
    if (!call.model || !call.usage) continue;
    const p = priceOf.get(call.model);
    const entry = (byModel[call.model] ??= { calls: 0, input: 0, output: 0, usd: 0 });
    entry.calls++;
    entry.input += call.usage.prompt_tokens ?? 0;
    entry.output += call.usage.completion_tokens ?? 0;
    if (p) entry.usd += ((call.usage.prompt_tokens ?? 0) * p.input + (call.usage.completion_tokens ?? 0) * p.output) / 1e6;
  }
  return byModel;
}
async function measured(name, fn) {
  const before = await quota();
  const from = stack.calls.length;
  const started = Date.now();
  const value = await fn();
  await new Promise((r) => setTimeout(r, 15_000)); // the Gateway's estimate lags the last calls a little
  const after = await quota();
  results.cost[name] = { quota_before: before, quota_after: after, gateway_usd: before === null || after === null ? null : (after - before) / 1e6, by_model_from_usage: usageCost(from), minutes: Math.round((Date.now() - started) / 600) / 100, calls: stack.calls.length - from, errors: stack.calls.slice(from).filter((x) => x.status >= 400).length };
  log(`${name}: $${results.cost[name].gateway_usd?.toFixed(3) ?? "unknown"} (Gateway estimate), ${results.cost[name].calls} calls`);
  writeFileSync(join(outDir, `${label}.json`), JSON.stringify(results, null, 2));
  return value;
}

async function pool(items, size, fn) {
  const queue = items.map((item, i) => [item, i]);
  const out = new Array(items.length);
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) out[next[1]] = await fn(next[0], next[1]);
    }),
  );
  return out;
}

// ---------------------------------------------------------------- ingest

const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");

/** A PDF read as the page reads it: page texts with headings marked, labels, classes and metadata. */
async function readPdfNode(path) {
  const doc = await openPdfFile(path);
  const lines = [];
  const signals = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const pl = pageLines((await page.getTextContent()).items);
    const text = linesText(pl);
    let coverage = 0;
    if (needsCoverage(text)) {
      const ops = await page.getOperatorList();
      coverage = imageCoverage(ops.fnArray, ops.argsArray, lib.OPS, page.view);
    }
    lines.push(pl);
    signals.push({ text, coverage });
    page.cleanup();
  }
  let labels = null;
  try {
    labels = await doc.getPageLabels();
  } catch {
    labels = null;
  }
  const outline = await (async () => {
    const top = await doc.getOutline().catch(() => null);
    if (!top?.length) return null;
    const entries = [];
    const walk = async (items, level) => {
      for (const item of items) {
        if (entries.length >= 500) return;
        try {
          const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
          const ref = dest?.[0];
          const index = ref && typeof ref === "object" ? await doc.getPageIndex(ref) : typeof ref === "number" ? ref : null;
          if (index !== null && item.title) entries.push({ title: item.title, page: index + 1, level });
        } catch {}
        if (level < 3 && item.items?.length) await walk(item.items, level + 1);
      }
    };
    await walk(top, 1);
    return entries.length ? entries : null;
  })();
  const headings = detectHeadings(lines, outline);
  let meta = { title: null, author: null };
  try {
    const { info } = await doc.getMetadata();
    // As client/src/ingest/pdf.ts reads them: the title cleaned, the Author field as written.
    const author = typeof info?.Author === "string" ? info.Author.replace(/\s+/gu, " ").trim().slice(0, 2000) : "";
    meta = { title: metadataTitle(info?.Title), author: author && /\p{L}{2}/u.test(author) ? author : null };
  } catch {}
  const classes = classifyPages(signals);
  const texts = lines.map((page, i) => linesText(page, headings[i]));
  await doc.loadingTask.destroy();
  return { texts, labels, classes, meta };
}

/** A page as a JPEG for OCR (pdftoppm, a development tool only), long side 2000 px, under the OCR limit. */
function pageJpeg(path, page) {
  const dir = mkdtempSync(join(tmpdir(), "cail-eval-page-"));
  try {
    for (const [side, quality] of [[2000, 85], [1600, 75], [1200, 70]]) {
      execFileSync("pdftoppm", ["-jpeg", "-jpegopt", `quality=${quality}`, "-scale-to", String(side), "-f", String(page), "-l", String(page), "-singlefile", path, join(dir, "p")]);
      const b64 = readFileSync(join(dir, "p.jpg")).toString("base64");
      if (b64.length < 4 * 1024 * 1024) return b64;
    }
    throw new Error("page image too large");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fold = (t) => String(t ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const lastName = (a) => fold(String(a).split(/\s+/u).filter((w) => /\p{L}{2}/u.test(w)).at(-1) ?? a);

async function ingestPdf(notebook, rel, ocrStats, base = stressDir) {
  const path = join(base, rel);
  const read = await readPdfNode(path);
  const toRead = read.classes.flatMap((cls, i) => (cls === "scanned" || cls === "broken" ? [i + 1] : []));
  for (const page of toRead) {
    const key = `${rel}#${page}`;
    if (!ocrCache[key]) {
      const image = pageJpeg(path, page);
      let result = null;
      for (let attempt = 0; attempt < 3 && !result; attempt++) {
        const response = await c.api("/ocr", { method: "POST", body: JSON.stringify({ image }) });
        if (response.ok) result = await response.json();
        else await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      }
      if (!result) throw new Error(`OCR failed: ${rel} p${page}`);
      ocrCache[key] = { text: result.text, truncated: Boolean(result.truncated) };
      ocrStats.read++;
      saveOcr();
    } else ocrStats.cached++;
    read.texts[page - 1] = ocrCache[key].text;
  }
  const { text, pages } = buildPageMap(read.texts, read.labels);
  const title = basename(rel).replace(/\.pdf$/iu, "");
  const { created, finish } = await addAndIndex(c, notebook, { kind: "pdf", title, title_auto: true, text, pages });
  await c.post(`/notebooks/${notebook}/sources/${created.id}/identify`, { metadata_title: read.meta.title, metadata_author: read.meta.author ?? null }).catch(() => null);
  const source = await finish();
  return { source, scanned_pages: toRead.length };
}

async function ingest() {
  const ocrStats = { read: 0, cached: 0 };
  const titles = [];
  for (const name of STRESS) {
    if (state.notebooks[name]?.ready) continue;
    const { notebook } = await c.post("/notebooks", { title: `Stress ${name}` });
    const entry = (state.notebooks[name] = { id: notebook.id, sources: {}, ready: false });
    saveState();
    if (name === "kb") {
      const list = readFileSync(join(stressDir, "kb-list.txt"), "utf8").split("\n").filter(Boolean).slice(0, 50);
      await pool(list, 4, async (line) => {
        const file = basename(line.split("\t").at(-1));
        const text = readFileSync(join(stressDir, "kb", file), "utf8");
        const { created, finish } = await addAndIndex(c, notebook.id, { kind: "text", title: file.replace(/\.md$/u, ""), title_auto: true, text });
        const source = await finish();
        entry.sources[file] = { id: source.id, n: source.n, status: source.status };
        log(`ingest kb ${Object.keys(entry.sources).length}/50 ${source.status}`);
      });
    } else {
      const files = manifest.files.filter((f) => f.file.startsWith(`${name}/`));
      await pool(files, 3, async (f) => {
        const { source, scanned_pages } = await ingestPdf(notebook.id, f.file, ocrStats);
        entry.sources[basename(f.file)] = { id: source.id, n: source.n, status: source.status, scanned_pages, title: source.title, authors: source.authors, year: source.year, doi: source.doi ?? null };
        log(`ingest ${name} ${Object.keys(entry.sources).length}/${files.length} ${source.status}`);
      });
    }
    entry.ready = true;
    saveState();
  }
  // The held-out set, ingested once: `oa` (the chat PDFs) and `heldout` (the rest).
  for (const name of HELDOUT) {
    if (state.notebooks[name]?.ready) continue;
    const { notebook } = await c.post("/notebooks", { title: name === "oa" ? "Open access" : "Held-out ingest" });
    const entry = (state.notebooks[name] = { id: notebook.id, sources: {}, ready: false });
    saveState();
    const files = OA_SET.filter((f) => f.in_chat === (name === "oa"));
    await pool(files, 3, async (f) => {
      const { source, scanned_pages } = await ingestPdf(notebook.id, f.file, ocrStats, heldoutDir);
      entry.sources[basename(f.file)] = { id: source.id, n: source.n, status: source.status, scanned_pages, title: source.title, authors: source.authors, year: source.year, doi: source.doi ?? null };
      log(`ingest ${name} ${Object.keys(entry.sources).length}/${files.length} ${source.status}`);
    });
    entry.ready = true;
    saveState();
  }
  // Titles, authors and year against each manifest (PDFs only).
  const got = new Map();
  const sourceOf = async (name, s) => got.get(s.id) ?? got.set(s.id, (await c.jsonOf(`/notebooks/${state.notebooks[name].id}/sources/${s.id}`)).source).get(s.id);
  const score = async (names, manifest, prefix) => {
    const rows = [];
    for (const name of names) {
      for (const [file, s] of Object.entries(state.notebooks[name].sources)) {
        const want = manifest.get(prefix(name, file));
        if (want) rows.push(scoreTitle(prefix(name, file), file, want, await sourceOf(name, s)));
      }
    }
    return titleSummary(rows);
  };
  const pdfNotebooks = STRESS.filter((n) => n !== "kb");
  const stressPrefix = (name, file) => `${name}/${file}`;
  const heldoutPrefix = (name, file) => `${name === "oa" ? "oa" : "extra"}/${file}`;
  const notebooks = [...STRESS, ...HELDOUT];
  return {
    ocr: ocrStats,
    sources: Object.fromEntries(notebooks.map((n) => [n, Object.keys(state.notebooks[n].sources).length])),
    failed: notebooks.flatMap((n) => Object.entries(state.notebooks[n].sources).filter(([, s]) => s.status !== "ready").map(([f]) => `${n}/${f}`)),
    titles: await score(pdfNotebooks, byFile, stressPrefix),
    ...(byFileV2 ? { titles_v2: await score(pdfNotebooks, byFileV2, stressPrefix) } : {}),
    ...(HELDOUT.length && heldoutManifest ? { titles_heldout: await score(HELDOUT, heldoutManifest, heldoutPrefix) } : {}),
  };
}

/**
 * One source against its manifest entry. Authors pass when every listed surname is there (extra
 * names are let through, as in release 2026-12-19); `authors_exact` also asks for no extra name.
 * `year_accept` (manifest v2) lists every year a reader could rightly give.
 */
function scoreTitle(path, file, want, got) {
  const t = fold(got.title);
  const wt = fold(want.title);
  const title = Boolean(t && wt && (t === wt || t.startsWith(wt) || wt.startsWith(t)) && Math.min(t.length, wt.length) >= Math.min(20, wt.length));
  const wanted = (want.authors ?? []).map(lastName);
  const have = (got.authors ?? []).map(lastName);
  const authors = wanted.length ? wanted.every((a) => have.includes(a)) : !have.length;
  const authorsExact = authors && have.every((g) => wanted.includes(g)) && have.length === wanted.length;
  const years = (want.year_accept ?? [want.year]).map((y) => String(y ?? ""));
  const year = years.includes(String(got.year ?? ""));
  return { file: path, kind: want.kind, doi_named: /^10\.\d+@/u.test(file), title, authors, authors_exact: authorsExact, year, verified: want.verified ?? null };
}

function titleSummary(titles) {
  const articles = titles.filter((t) => t.kind === "article");
  return {
    all: titles.length,
    title_ok: titles.filter((t) => t.title).length,
    articles: articles.length,
    articles_title_ok: articles.filter((t) => t.title).length,
    articles_all_ok: articles.filter((t) => t.title && t.authors && t.year).length,
    articles_exact_authors: articles.filter((t) => t.authors_exact).length,
    doi_named: titles.filter((t) => t.doi_named).length,
    doi_named_ok: titles.filter((t) => t.doi_named && t.title).length,
    misses: titles.filter((t) => !(t.title && t.authors && t.year)).map((t) => `${t.file}: ${t.title ? "" : "title "}${t.authors ? "" : "authors "}${t.year ? "" : "year"}`.trim()),
  };
}

// ---------------------------------------------------------------- public corpora (baseline set)

async function ensurePublic() {
  if (!corpora) return;
  const questions = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf8"));
  for (const [name, corpus] of Object.entries(questions)) {
    if (state.notebooks[`public-${name}`]?.ready) continue;
    const { notebook } = await c.post("/notebooks", { title: corpus.title });
    let source;
    if (corpus.file) {
      const { finish } = await addAndIndex(c, notebook.id, { kind: "text", title: corpus.title, text: readFileSync(join(corpora, corpus.file), "utf8"), language: corpus.language });
      source = await finish();
    } else {
      const cachePath = join(corpora, "..", "ocr-cache.json");
      if (!existsSync(cachePath)) throw new Error("the scanned public corpus needs ocr-cache.json beside the corpora directory (made by eval:citations --ocr-cache)");
      const book = JSON.parse(readFileSync(cachePath, "utf8"));
      const { finish } = await addAndIndex(c, notebook.id, { kind: "pdf", title: corpus.title, text: book.text, pages: book.pages, language: corpus.language });
      source = await finish();
    }
    state.notebooks[`public-${name}`] = { id: notebook.id, ready: true, sources: { [corpus.title]: { id: source.id, n: source.n, status: source.status } } };
    saveState();
  }
}

const onlySets = arg("--sets") ? new Set(arg("--sets").split(",")) : null;

// --only-v1: release 2026-12-19's questions alone (the gpt-oss-120b pilot of BUILD-PLAN-5 phase 3).
const onlyV1 = process.argv.includes("--only-v1");

function questionSets() {
  return allQuestionSets()
    .filter((set) => !onlySets || onlySets.has(set.name))
    .map((set) => (onlyV1 ? { ...set, questions: set.questions.filter((q) => q.v1) } : set));
}

function allQuestionSets() {
  const sets = [];
  if (corpora) {
    const questions = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf8"));
    for (const [name, corpus] of Object.entries(questions))
      sets.push({ name: `public-${name}`, questions: corpus.questions.map((q, i) => ({ ...q, id: q.id ?? `${name}-${i + 1}`, type: q.type ?? "single" })) });
  }
  for (const name of CHAT_NOTEBOOKS) sets.push({ name, questions: JSON.parse(readFileSync(join(fixturesDir, `questions-${name}.json`), "utf8")).questions });
  return sets;
}

// ---------------------------------------------------------------- chat

/** What a result row keeps of its question for the per-type, per-tag and v1-subset tables. */
const tagsOf = (q) => ({ v1: Boolean(q.v1), names_source: Boolean(q.names_source), names_section: Boolean(q.names_section), lang: q.lang ?? null, pos: q.pos ?? null });

/** The sentence around a chip, chips removed, for the per-citation judge. */
function claimFor(content, marker) {
  const at = content.indexOf(`[[cite:${marker}]]`);
  const before = content.slice(0, at);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n")) + 1;
  return content.slice(start, at).replace(/\[\[cite:\d+\]\]|\[\[nosource\]\]/gu, "").trim().slice(-600);
}

async function ask(notebook, model, content, threadId) {
  const thread = threadId ?? (await c.post(`/notebooks/${notebook}/threads`, {})).thread.id;
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    const response = await c.api(`/notebooks/${notebook}/threads/${thread}/messages`, { method: "POST", body: JSON.stringify({ content, model }) });
    if (response.status === 429 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }
    const answer = response.ok ? await readSse(response) : { content: "", citations: [], done: null, error: { error: { code: `http_${response.status}` } } };
    return { ...answer, thread, seconds: (Date.now() - started) / 1000 };
  }
}

async function chatSet(set, model, judged) {
  const notebook = state.notebooks[set.name].id;
  return pool(set.questions, 3, async (question) => {
    let thread;
    if (question.type === "followup" && question.after) thread = (await ask(notebook, model, question.after)).thread;
    const answer = await ask(notebook, model, question.q, thread);
    const answerable = question.type !== "unanswerable";
    const checked = [];
    const passages = new Map();
    for (const citation of answer.citations) {
      const passage = await passageText(notebook, citation.source_id, citation.seq);
      passages.set(citation.marker, passage.slice(0, 2500));
      const keyed = (question.keys ?? []).some((k) => squash(passage).includes(squash(k)));
      const support = keyed ? null : judged ? await judgeSupport(stack.proxy.url, judgeModel, claimFor(answer.content, citation.marker), passage) : null;
      const supported = keyed ? true : support === null ? null : support !== "none";
      checked.push({ id: citation.id, marker: citation.marker, keyed, support, supported, claim: claimFor(answer.content, citation.marker).slice(0, 400), passage: passage.slice(0, 1200) });
    }
    const noSource = answer.content.includes("[[nosource]]");
    let sentences = null;
    if (judged && answerable && answer.citations.length) {
      const list = sentencesOf(answer.content);
      const verdicts = await judgeAnswer(stack.proxy.url, judgeModel, list, passages);
      sentences = verdicts ? list.map((x, i) => (verdicts[i] ? { ...verdicts[i], markers: x.markers } : null)).filter(Boolean) : null;
    }
    log(`chat ${set.name} ${question.id ?? ""} ${model}: ${answer.citations.length} cites${answer.error ? ` error ${answer.error?.error?.code}` : ""}`);
    return {
      id: question.id,
      type: question.type,
      ...tagsOf(question),
      answerable,
      seconds: answer.seconds,
      error: answer.error?.error?.code ?? null,
      mode: answer.done?.mode ?? null,
      markup: hasToolMarkup(answer.content),
      cited: answer.citations.length > 0,
      no_source: noSource,
      dropped: answer.done?.dropped_citations ?? 0,
      key_cited: checked.some((x) => x.keyed),
      has_keys: (question.keys ?? []).length > 0,
      citations: checked,
      sentences,
      answer: answer.content.slice(0, 2000),
    };
  });
}


// ---------------------------------------------------------------- retrieval (recall at 12)

/**
 * Key-passage recall of the hybrid search alone: the first search a chat turn makes (the question as
 * the query), through the local-only `/__eval/search` route of scripts/dev/dev-worker.ts. A question
 * counts when a key phrase is in a returned passage (`centre`) or in it or its neighbours, which the
 * model is also shown (`shown`).
 */
async function retrievalSet(set) {
  const notebook = state.notebooks[set.name].id;
  const origin = stack.base.replace(/\/notebook\/api$/u, "");
  const rows = await pool(set.questions.filter((q) => q.type !== "unanswerable" && (q.keys ?? []).length), 4, async (question) => {
    const response = await fetch(`${origin}/__eval/search?notebook=${notebook}&k=12&q=${encodeURIComponent(question.q)}${retrievalDebug ? "&debug=1" : ""}`);
    if (!response.ok) return { id: question.id, error: response.status };
    const { hits, vector_used, lists } = await response.json();
    const keys = question.keys.map(squash);
    const has = (text) => keys.some((k) => squash(text).includes(k));
    return {
      id: question.id,
      type: question.type,
      ...tagsOf(question),
      vector_used,
      centre: hits.some((h) => has(h.passages.find((p) => p.id === h.id)?.text ?? "")),
      shown: hits.some((h) => has(h.passages.map((p) => p.text).join(" "))),
      rank: hits.findIndex((h) => has(h.passages.map((p) => p.text).join(" "))) + 1 || null,
      // --retrieval-debug: what scripts/eval/retrieval-variants.mjs needs to rebuild this search offline.
      ...(retrievalDebug ? { query: question.q, keys: question.keys, lists, hit_ids: hits.map((h) => h.id) } : {}),
    };
  });
  return {
    questions: rows.length,
    errors: rows.filter((r) => r.error).length,
    vector_missing: rows.filter((r) => r.vector_used === false).length,
    recall_centre: ratio(rows.filter((r) => r.centre).length, rows.length),
    recall_shown: ratio(rows.filter((r) => r.shown).length, rows.length),
    rows,
  };
}

// ---------------------------------------------------------------- study aids

/** Leaf items of a study aid with their chip numbers. */
function leaves(body) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      if (Array.isArray(node.citations)) out.push(node);
      else Object.values(node).forEach(walk);
    }
  };
  walk(body);
  return out;
}
const itemText = (item) =>
  Object.entries(item)
    .filter(([k]) => k !== "citations")
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(" / ") : v}`)
    .join("\n");

const ITEM_SYSTEM = 'You check a study-aid item against the passages it cites. Reply with JSON only: {"supported": true|false}. "supported" is true when the passages state or directly imply what the item says (in any language); for a question with an answer, judge the answer.';
const QUIZ_SYSTEM = 'You check a multiple-choice question against the passages it cites. Reply with JSON only: {"answer_index": number|null}: the index (0-3) of the choice the passages support as correct, or null if they support none.';

async function studioOutput(name, model, kind, run) {
  const nb = state.notebooks[name];
  const request = { kind, model };
  const started = Date.now();
  const plan = await c.post(`/notebooks/${nb.id}/evidence/plan`, request);
  let readFailed = 0;
  await pool(plan.uncached, 4, async (sid) => {
    try {
      const r = await c.post(`/notebooks/${nb.id}/evidence`, { ...request, source_id: sid });
      if (r.failed) readFailed++;
    } catch {
      readFailed++;
    }
  });
  const response = await c.api(`/notebooks/${nb.id}/artifacts`, { method: "POST", body: JSON.stringify(request) });
  const seconds = (Date.now() - started) / 1000;
  if (response.status !== 201) {
    log(`studio ${name} ${kind} run ${run}: FAILED ${response.status}`);
    return { kind, run, failed: true, status: response.status, error: (await response.text()).slice(0, 300), seconds, uncached: plan.uncached.length, estimate_usd: plan.estimate_usd };
  }
  const { artifact } = await response.json();
  const items = leaves(artifact.body);
  const sourceOf = new Map(artifact.citations.map((x) => [x.marker, x.source_n]));
  const perSource = new Map();
  for (const item of items) for (const n of new Set(item.citations.map((m) => sourceOf.get(m)))) perSource.set(n, (perSource.get(n) ?? 0) + 1);
  // Resolve every citation to its passage text.
  const texts = new Map();
  for (const cite of artifact.citations) texts.set(cite.marker, await passageText(nb.id, cite.source_id, cite.seq));
  const resolved = [...texts.values()].filter((t) => t.trim().length > 0).length;
  // Which sources count as offered for a timeline: those the manifest says carry dates (all, for the notes).
  const nOf = new Map(Object.entries(nb.sources).map(([file, s]) => [s.n, file]));
  const offered = artifact.sources_offered ?? Object.keys(nb.sources).length;
  const datedOffered = kind === "timeline" && name !== "kb" ? [...nOf.entries()].filter(([, file]) => byFile.get(`${name}/${file}`)?.has_dates !== false).map(([n]) => n) : null;
  const used = artifact.sources_used ?? [];
  const out = {
    kind,
    run,
    failed: false,
    seconds,
    uncached: plan.uncached.length,
    estimate_usd: plan.estimate_usd,
    read_failed: readFailed,
    items: items.length,
    items_dropped: artifact.items_dropped ?? 0,
    sources_offered: offered,
    sources_used: used.length,
    coverage: datedOffered ? ratio(used.filter((n) => datedOffered.includes(n)).length, datedOffered.length) : ratio(used.length, offered),
    largest_share: items.length ? Math.max(...perSource.values()) / items.length : null,
    citations: artifact.citations.length,
    citations_resolved: resolved,
    evidence: artifact.evidence ?? null,
    judged: [],
  };
  // Item-level precision on the first run, a sample per output; quizzes are checked for the marked answer.
  if (run === 1) {
    const sample = items.filter((_, i) => i % Math.max(1, Math.floor(items.length / itemSample)) === 0).slice(0, itemSample);
    for (const item of sample) {
      const cited = item.citations.map((m) => `[${m}] ${(texts.get(m) ?? "").slice(0, 2000)}`).join("\n\n");
      const v = await judgeCall(stack.proxy.url, judgeModel, ITEM_SYSTEM, `Item:\n${itemText(item)}\n\nPassages:\n${cited}`, 2000);
      const entry = { supported: typeof v?.supported === "boolean" ? v.supported : null, item: itemText(item).slice(0, 600), passages: cited.slice(0, 2500) };
      if (kind === "quiz") {
        const q = await judgeCall(stack.proxy.url, judgeModel, QUIZ_SYSTEM, `Question: ${item.question}\nChoices:\n${(item.choices ?? []).map((ch, i) => `${i}. ${ch}`).join("\n")}\n\nPassages:\n${cited}`, 2000);
        entry.quiz_marked = item.correct_index;
        entry.quiz_supported = q && "answer_index" in q ? q.answer_index : undefined;
      }
      out.judged.push(entry);
    }
  }
  // Key points of a summary: how many of the sources' key phrases its cited passages contain.
  if (kind === "summary") {
    const points = JSON.parse(readFileSync(join(fixturesDir, `questions-${name}.json`), "utf8")).key_points ?? {};
    const all = Object.values(points).flat();
    const cited = [...texts.values()].map(squash).join(" ");
    out.key_points = { total: all.length, in_cited_passages: all.filter((p) => p.key && cited.includes(squash(p.key))).length };
  }
  log(`studio ${name} ${kind} run ${run}: ${items.length} items, ${used.length}/${offered} sources, ${Math.round(seconds)} s`);
  return out;
}


// ---------------------------------------------------------------- run

try {
  if (parts.has("ingest") || parts.has("chat") || parts.has("studio") || parts.has("retrieval")) {
    results.ingest = await measured("ingest", async () => {
      await ensurePublic();
      return ingest();
    });
    log(`ingest: ${JSON.stringify(results.ingest.titles)}`);
  }
  if (parts.has("retrieval")) {
    results.retrieval = await measured("retrieval", async () => Object.fromEntries(await Promise.all(questionSets().map(async (set) => [set.name, await retrievalSet(set)]))));
    log(`retrieval: ${JSON.stringify(Object.fromEntries(Object.entries(results.retrieval).map(([n, r]) => [n, [r.recall_centre, r.recall_shown]])))}`);
  }
  for (const model of models) {
    if (parts.has("chat")) {
      const judged = !arg("--no-judge");
      results.chat[model] = await measured(`chat ${model}`, async () => {
        const sets = {};
        for (const set of questionSets()) sets[set.name] = await chatSet(set, model, judged);
        const all = Object.values(sets).flat();
        const stress = STRESS.flatMap((n) => sets[n] ?? []);
        const v1 = all.filter((a) => a.v1);
        const pub = Object.entries(sets).filter(([n]) => n.startsWith("public-")).flatMap(([, a]) => a);
        return { sets, metrics: { all: chatMetrics(all), v1: chatMetrics(v1), stress: chatMetrics(stress), public: chatMetrics(pub), ...Object.fromEntries(Object.entries(sets).map(([n, a]) => [n, chatMetrics(a)])) } };
      });
      log(`chat ${model}: ${JSON.stringify(results.chat[model].metrics.all)}`);
    }
    if (parts.has("studio")) {
      results.studio[model] = await measured(`studio ${model}`, async () => {
        const by = {};
        for (const name of STRESS) {
          by[name] = [];
          for (let run = 1; run <= runs; run++) for (const kind of KINDS) by[name].push(await studioOutput(name, model, kind, run));
        }
        return { outputs: by, metrics: { all: studioMetrics(Object.values(by).flat()), ...Object.fromEntries(Object.entries(by).map(([n, o]) => [n, studioMetrics(o)])) } };
      });
      log(`studio ${model}: ${JSON.stringify(results.studio[model].metrics.all)}`);
    }
  }
} finally {
  writeFileSync(join(outDir, `${label}.json`), JSON.stringify(results, null, 2));
  writeFileSync(join(outDir, `${label}.md`), report(results));
  stack.stop();
}
process.exit(0);


