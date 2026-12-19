// Ingest measures over the fixture PDFs (BUILD-PLAN-4 phases 5 and 7.4): page classes against the
// manifest's scanned and picture pages, headings found by type size against each PDF's own outline,
// and metadata titles. Reads PDFs the way the page does (scripts/eval/pdf-node.mjs) and classes them
// with the page's own code (client/src/ingest/pageMap.ts, loaded with Node's type stripping).
//
//   node scripts/eval/ingest.mjs <fixtures dir with fixtures.json> [--crossref] [--out <file.json>]
// Prints a summary; writes per-file detail with --out. No model calls. With --crossref it also runs
// the identify chain as the Worker does (DOI in the file name or first two pages, looked up in
// Crossref; else the metadata title) and scores title, authors and year against the manifest; that
// sends each DOI, and nothing else, to api.crossref.org. The summary step's stated title is not run
// here (it needs the model), so the title score is a lower bound for files without a DOI.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openPdfFile } from "./pdf-node.mjs";
import { doiFromName, doiInText, lookupDoi } from "../../worker/src/crossref.ts";
import { classifyPages, detectHeadings, imageCoverage, linesText, matchOutlineEntry, metadataTitle, needsCoverage, pageLines, usableOutline } from "../../client/src/ingest/pageMap.ts";

const args = process.argv.slice(2);
const dir = args[0];
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
if (!dir) {
  console.error("usage: node scripts/eval/ingest.mjs <fixtures dir> [--out file.json]");
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(dir, "fixtures.json"), "utf8"));
const root = manifest.root ?? join(dir, "..", "..", "stress");
const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
const fold = (t) => t.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

async function outlineOf(doc) {
  const top = await doc.getOutline().catch(() => null);
  if (!top?.length) return null;
  const entries = [];
  const walk = async (items, level) => {
    for (const item of items) {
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
}

const files = [];
for (const entry of manifest.files) {
  const doc = await openPdfFile(join(root, entry.file));
  const lines = [];
  const signals = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const pl = pageLines(content.items);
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
  const classes = classifyPages(signals);
  const outline = usableOutline(await outlineOf(doc));
  // Heading recall: the type-size method alone, against the outline's section entries; and how many
  // entries the outline method itself places on a line (what the page uses when there is an outline).
  let headings = null;
  if (outline.length >= 3) {
    const bySize = detectHeadings(lines);
    let hit = 0;
    for (const o of outline) {
      const want = fold(o.title);
      const found = [o.page, o.page + 1].some((p) => [...(bySize[p - 1]?.keys() ?? [])].some((i) => {
        const got = fold(lines[p - 1][i].text);
        return got.length >= 2 && (want.startsWith(got) || got.startsWith(want));
      }));
      if (found) hit++;
    }
    const marked = bySize.reduce((n, m) => n + m.size, 0);
    const placed = outline.filter((o) => matchOutlineEntry(lines, o)).length;
    headings = { outline: outline.length, found: hit, marked, placed };
  }
  const { info } = await doc.getMetadata().catch(() => ({ info: {} }));
  let identified = null;
  if (args.includes("--crossref")) {
    const name = entry.file.split("/").pop().replace(/\.pdf$/iu, "");
    const head = signals.slice(0, 2).map((s) => s.text).join("\n\n").slice(0, 8000);
    const doi = doiFromName(name) ?? doiInText(head);
    const work = doi ? await lookupDoi(doi, { mailto: process.env.CROSSREF_MAILTO }) : null;
    identified = work ? { from: "crossref", title: work.title, authors: work.authors, year: work.year, doi: work.doi } : metadataTitle(info?.Title) ? { from: "metadata", title: metadataTitle(info?.Title) } : { from: "file name", title: name };
  }
  const scanned = classes.flatMap((c, i) => (c === "scanned" || c === "broken" ? [i + 1] : []));
  // The rule before phase 5: fewer than 40 non-space characters.
  const before = signals.flatMap((s, i) => (s.text.replace(/\s+/gu, "").length < 40 ? [i + 1] : []));
  files.push({ file: entry.file, pages: doc.numPages, scanned, before, truth_scanned: entry.scanned_pages ?? [], pictures: entry.picture_pages ?? [], headings, meta_title: metadataTitle(info?.Title), raw_meta_title: info?.Title ?? null, identified, truth: { kind: entry.kind, title: entry.title, subtitle: entry.subtitle, authors: entry.authors, year: entry.year, doi: entry.doi, verified: entry.verified } });
  await doc.loadingTask.destroy();
}

let truthScanned = 0;
let caught = 0;
let falsePositive = 0;
let pictureCalled = 0;
let bodyPages = 0;
for (const f of files) {
  const truth = new Set(f.truth_scanned);
  const pictures = new Set(f.pictures);
  truthScanned += truth.size;
  caught += f.scanned.filter((p) => truth.has(p)).length;
  for (const p of f.scanned) if (!truth.has(p)) pictures.has(p) ? pictureCalled++ : falsePositive++;
  bodyPages += f.pages - truth.size;
}
const withOutline = files.filter((f) => f.headings);
const beforeRule = { caught: 0, text_pages: 0, picture_pages: 0 };
for (const f of files) {
  const truth = new Set(f.truth_scanned);
  const pictures = new Set(f.pictures);
  for (const p of f.before) truth.has(p) ? beforeRule.caught++ : pictures.has(p) ? beforeRule.picture_pages++ : beforeRule.text_pages++;
}
const sameTitle = (got, truth) => {
  const g = fold(got ?? "");
  const t = fold(truth.title ?? "");
  return Boolean(g && t) && (g === t || g.startsWith(t) || (t.startsWith(g) && g.length >= 12));
};
const family = (name) => fold(String(name).split(/\s+/u).pop() ?? "");
const sameAuthors = (got, truth) => Array.isArray(truth.authors) && truth.authors.length > 0 && Array.isArray(got) && got.length > 0 && truth.authors.every((a) => got.some((b) => family(a) === family(b)));
let titles = null;
if (args.includes("--crossref")) {
  const doiNamed = files.filter((f) => /^10\.\d{4,9}[@_]/u.test(f.file.split("/").pop()));
  const articles = files.filter((f) => f.truth.kind === "article");
  const score = (list, test) => list.filter(test).length;
  titles = {
    doi_named_files: doiNamed.length,
    doi_named_real_title: score(doiNamed, (f) => sameTitle(f.identified.title, f.truth)),
    articles: articles.length,
    articles_title: score(articles, (f) => sameTitle(f.identified.title, f.truth)),
    articles_title_authors_year: score(articles, (f) => sameTitle(f.identified.title, f.truth) && sameAuthors(f.identified.authors, f.truth) && String(f.identified.year ?? "") === String(f.truth.year ?? "")),
    by_crossref: score(files, (f) => f.identified.from === "crossref"),
    by_metadata: score(files, (f) => f.identified.from === "metadata"),
    all_files_title: score(files, (f) => sameTitle(f.identified.title, f.truth)),
  };
}
const summary = {
  files: files.length,
  pages: files.reduce((n, f) => n + f.pages, 0),
  scanned_truth: truthScanned,
  scanned_caught: caught,
  scan_recall: truthScanned ? caught / truthScanned : null,
  born_digital_pages: bodyPages,
  false_positive_text_pages: falsePositive,
  false_positive_picture_pages: pictureCalled,
  before_rule: beforeRule,
  heading_recall: withOutline.length ? withOutline.reduce((n, f) => n + f.headings.found, 0) / withOutline.reduce((n, f) => n + f.headings.outline, 0) : null,
  files_with_outline: withOutline.length,
  outline_entries_placed: withOutline.length ? withOutline.reduce((n, f) => n + f.headings.placed, 0) / withOutline.reduce((n, f) => n + f.headings.outline, 0) : null,
  metadata_titles_kept: files.filter((f) => f.meta_title).length,
  titles,
};
console.log(JSON.stringify(summary, null, 1));
if (titles) for (const f of files) if (!sameTitle(f.identified.title, f.truth)) console.log(`title miss: ${f.file.slice(0, 50)} | got (${f.identified.from}) ${String(f.identified.title).slice(0, 60)} | want ${String(f.truth.title).slice(0, 60)}`);
for (const f of files) if (f.scanned.length || f.headings) console.log(`${f.file.slice(0, 60).padEnd(60)} scanned ${JSON.stringify(f.scanned).slice(0, 60)}${f.headings ? ` headings by size ${f.headings.found}/${f.headings.outline} (marked ${f.headings.marked}), outline placed ${f.headings.placed}` : ""}`);
if (out) writeFileSync(out, JSON.stringify({ summary, files }, null, 1));
