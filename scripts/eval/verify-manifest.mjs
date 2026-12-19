// Checks a fixture manifest against Crossref and prints the disagreements (BUILD-PLAN-5 0B.3). It never
// edits the manifest: a person reads each disagreement against the PDF and decides.
//
//   node scripts/eval/verify-manifest.mjs --fixtures <dir with fixtures.json> [--manifest <file>] [--out <file>]
//
// Each entry is looked up by its DOI (and by `doi_registered`, when manifest v2 gives one); an entry
// without a DOI, or whose DOI Crossref does not know, is looked up by title and first author, and a
// match is kept only when its title is close (token overlap ≥ 0.8) and an author surname agrees. Only
// the title and an author's surname are sent. Crossref is free and asks clients to stay below about
// one request a second, so the script waits between requests.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
};

export const fold = (t) => String(t ?? "").replace(/<[^>]{1,40}>/gu, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (t) => new Set(fold(t).split(" ").filter(Boolean));
/** Token overlap (Jaccard) of two titles after folding. */
export function overlap(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  let both = 0;
  for (const x of A) if (B.has(x)) both++;
  return both / (A.size + B.size - both || 1);
}
export const surname = (name) => fold(name).split(" ").filter((w) => w.length > 1).at(-1) ?? fold(name);
/** The closer of a manifest title (with and without its subtitle) to a Crossref title (with and without its subtitle). */
export function titleMatch(want, record) {
  const ours = [want.title, [want.title, want.subtitle].filter(Boolean).join(" ")];
  const theirs = [record.title?.[0] ?? "", [record.title?.[0], record.subtitle?.[0]].filter(Boolean).join(" ")];
  return Math.max(...ours.flatMap((a) => theirs.map((b) => overlap(a, b))));
}
const yearOf = (d) => d?.["date-parts"]?.[0]?.[0] ?? null;

/** What a manifest entry and a Crossref record disagree on, as short strings (empty when they agree). */
export function disagreements(want, record) {
  const out = [];
  const title = [record.title?.[0], record.subtitle?.[0]].filter(Boolean).join(": ");
  if (titleMatch(want, record) < 0.8) out.push(`title: crossref "${title.slice(0, 90)}"`);
  const people = (record.author ?? []).filter((a) => a.family);
  const theirs = people.map((a) => surname(a.family));
  const ours = (want.authors ?? []).map(surname);
  const missing = ours.filter((a) => !theirs.includes(a));
  const extra = theirs.filter((a) => !ours.includes(a));
  if (missing.length || extra.length) out.push(`authors: missing at crossref [${missing.join(", ")}], extra at crossref [${extra.join(", ")}]`);
  const organisations = (record.author ?? []).filter((a) => !a.family && a.name).map((a) => a.name);
  if (organisations.length) out.push(`organisation listed as author: ${organisations.join("; ")}`);
  const years = { print: yearOf(record["published-print"]), issued: yearOf(record.issued), online: yearOf(record["published-online"]) };
  const accept = (want.year_accept ?? [want.year]).map((y) => (y === null || y === undefined ? null : String(y)));
  const best = years.print ?? years.issued;
  if (best !== null && !accept.includes(String(best))) out.push(`year: manifest ${accept.join("/")}, crossref print ${years.print} issued ${years.issued} online ${years.online}`);
  return out;
}

async function crossref(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`https://api.crossref.org/${path}`, { headers: { accept: "application/json", "user-agent": "cail-notebook-eval/1.0" } });
    await new Promise((r) => setTimeout(r, 1100));
    if (response.status === 404) return null;
    if (response.ok) return (await response.json()).message;
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  return undefined;
}

async function main() {
  const dir = arg("--fixtures");
  const path = arg("--manifest", dir ? join(dir, "fixtures.json") : undefined);
  if (!path) throw new Error("--fixtures <dir> or --manifest <file> is required");
  const files = JSON.parse(readFileSync(path, "utf8")).files;
  const rows = [];
  for (const want of files) {
    let record = null;
    let how = "none";
    for (const doi of [want.doi_registered, want.doi].filter(Boolean)) {
      record = await crossref(`works/${encodeURIComponent(doi)}`);
      if (record) {
        how = doi === want.doi ? "doi" : "doi_registered";
        break;
      }
      if (record === null) rows.push({ file: want.file, note: `DOI ${doi} is not registered with Crossref (404)` });
    }
    if (!record && want.title) {
      const query = [want.title, ...(want.authors ?? []).slice(0, 1).map(surname)].join(" ");
      const found = await crossref(`works?query.bibliographic=${encodeURIComponent(query)}&rows=3`);
      const match = (found?.items ?? []).find((it) => titleMatch(want, it) >= 0.8 && (!(want.authors ?? []).length || (it.author ?? []).some((a) => (want.authors ?? []).map(surname).includes(surname(a.family ?? a.name ?? "")))));
      if (match) {
        record = match;
        how = "title";
      }
    }
    if (!record) {
      rows.push({ file: want.file, kind: want.kind, how, note: "no Crossref record found" });
      continue;
    }
    const found = disagreements(want, record);
    rows.push({ file: want.file, kind: want.kind, how, doi: record.DOI, disagreements: found });
  }
  for (const row of rows) {
    if (row.note) console.log(`${row.file}: ${row.note}`);
    else if (row.disagreements.length) console.log(`${row.file} (${row.kind}, by ${row.how} ${row.doi}):\n  ${row.disagreements.join("\n  ")}`);
  }
  const looked = rows.filter((r) => r.disagreements);
  console.log(`\n${looked.length} entries found at Crossref, ${looked.filter((r) => r.disagreements.length).length} with disagreements; ${rows.filter((r) => r.note).length} notes.`);
  const out = arg("--out");
  if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
