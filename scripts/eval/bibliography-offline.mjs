// The rule-based readers of worker/src/bibliography.ts over PDFs' first pages, offline and free
// (BUILD-PLAN-5 phase 2): per file, what each reader finds against the manifest, so changing a rule
// costs nothing. Not in CI; the PDFs are copyrighted and stay outside the repository.
//
//   node scripts/eval/bibliography-offline.mjs --dir <dir the manifest's paths start from>
//     --manifest <fixtures.json> [--ocr <ocr cache json>] [--only articles]
//
// Run it on the development fixtures. The held-out set is measured once, after code freeze, by
// scripts/eval/all.mjs; running this on it first would tune the rules to the test.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { bestYear, fileNameDetails, frontMatter, issueYear, jstorCover, metadataAuthors, stripChapterNumber } from "../../worker/src/bibliography.ts";
import { openPdfFile, pageTextFromItems } from "./pdf-node.mjs";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const fold = (t) => String(t ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const lastName = (a) => fold(String(a).split(/\s+/u).filter((w) => /\p{L}{2}/u.test(w)).at(-1) ?? a);

/** The first `n` pages' text (OCR text from the cache for a page that has one) and the PDF's Author field. */
async function firstPages(path, rel, n, ocr) {
  const doc = await openPdfFile(path);
  const pages = [];
  for (let i = 1; i <= Math.min(n, doc.numPages); i++) {
    const cached = ocr[`${rel}#${i}`];
    pages.push(cached ? cached.text : pageTextFromItems((await (await doc.getPage(i)).getTextContent()).items));
  }
  let author = null;
  try {
    const { info } = await doc.getMetadata();
    author = typeof info?.Author === "string" ? info.Author.replace(/\s+/gu, " ").trim() || null : null;
  } catch {}
  const count = doc.numPages;
  await doc.loadingTask.destroy();
  return { pages, author, count };
}

const dir = arg("--dir");
const manifest = JSON.parse(readFileSync(arg("--manifest"), "utf8")).files;
const ocrPath = arg("--ocr");
const ocr = ocrPath && existsSync(ocrPath) ? JSON.parse(readFileSync(ocrPath, "utf8")) : {};
const only = arg("--only");
let years = 0;
let yearsRight = 0;
let authorsFound = 0;
let authorsRight = 0;
for (const want of manifest) {
  if (only === "articles" && want.kind !== "article") continue;
  if (!want.file.endsWith(".pdf")) continue;
  const { pages, author, count } = await firstPages(join(dir, want.file), want.file, 12, ocr);
  const head = pages.slice(0, 2).join("\n").slice(0, 8_000);
  const front = count >= 40 ? pages.join("\n").slice(0, 24_000) : head;
  const cover = jstorCover(head);
  const book = frontMatter(front);
  const meta = metadataAuthors(author, front);
  const name = fileNameDetails(basename(want.file).replace(/\.pdf$/iu, ""));
  const year = bestYear({ issue: issueYear(head), jstor: cover?.year, copyright: book?.year, fileName: name?.year });
  const authors = cover?.authors.length ? cover.authors : meta?.length ? meta : (book?.authors ?? []);
  const accept = (want.year_accept ?? [want.year]).map((y) => String(y ?? ""));
  const yearOk = year ? accept.includes(year) : null;
  const authorsOk = authors.length ? (want.authors ?? []).every((a) => authors.some((g) => lastName(g) === lastName(a))) : null;
  if (year) years++;
  if (yearOk) yearsRight++;
  if (authors.length) authorsFound++;
  if (authorsOk) authorsRight++;
  const mark = (ok) => (ok === null ? " " : ok ? "✓" : "✗");
  console.log(
    `${want.file.slice(0, 48).padEnd(48)} ${want.kind.padEnd(8)} year ${String(want.year).padEnd(4)} got ${String(year).padEnd(4)} ${mark(yearOk)}  authors ${mark(authorsOk)} ${authors.length ? authors.slice(0, 3).join("; ").slice(0, 50) : "-"}${cover ? " [cover]" : ""}${book ? " [front]" : ""}${meta ? " [metadata]" : ""}${stripChapterNumber(want.title ?? "") !== (want.title ?? "") ? " [chapter number]" : ""}`,
  );
}
console.log(`\nyears found ${years}, right ${yearsRight}; authors found ${authorsFound}, right ${authorsRight} (Crossref not consulted).`);
