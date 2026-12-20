// Bibliographic details a document prints about itself, read by rule (BUILD-PLAN-5 phase 2). Pure:
// no I/O. Each reader takes the text of a source's first pages and returns what it can be sure of, or
// null. The identify route and the summary step combine them with Crossref's record (crossref.ts).
//
// The rules follow what publisher furniture looks like, not any one corpus: an issue line ("Vol. 23,
// No. 2, 2008"), a JSTOR cover sheet, a book's copyright page and CIP block, a PDF's Author field
// (kept only when the page prints the same names), and Zotero's default file name. They are tested on
// invented strings (test/bibliography.test.ts), never on the evaluation fixtures.

const YEAR = "(1[6-9]\\d\\d|20\\d\\d)";
const MARKER = "(?:\\bvol(?:ume|\\.)?\\s*\\d+|\\bnos?\\.\\s*\\d+|\\bnumber\\s+\\d+|\\bissue\\s*\\d+|\\bpp?\\.\\s*\\d+)";
/** A year within 60 characters after a volume, number, issue or pages marker, on the same line. */
const AFTER_MARKER = new RegExp(`${MARKER}[^\\n]{0,60}?\\b${YEAR}\\b`, "iu");
/** A year within 40 characters before "Volume", "Vol." or "Issue" ("2015, volume 47"). */
const BEFORE_MARKER = new RegExp(`\\b${YEAR}\\b[^\\n]{0,40}?(?:\\bvol(?:ume|\\.)?\\s*\\d+|\\bissue\\s*\\d+)`, "iu");

/** The year in a journal's issue line in the first pages (`head` is at most the first two pages), or null. */
export function issueYear(head: string): string | null {
  const text = head.slice(0, 12_000);
  const after = AFTER_MARKER.exec(text);
  const before = BEFORE_MARKER.exec(text);
  const pick = [after, before].filter((m): m is RegExpExecArray => m !== null).sort((a, b) => a.index - b.index)[0];
  if (!pick) return null;
  return pick === after ? (after[1] ?? null) : (before?.[1] ?? null);
}

/** Splits "A, B and C" or "A and B" or "A; B" into names. */
function splitNames(value: string): string[] {
  return value
    .split(/\s*(?:;|,(?:\s*and\b)?|\band\b|&)\s*/u)
    .map((n) => n.replace(/\s+/gu, " ").trim().replace(/^by\s+/iu, ""))
    .filter((n) => /\p{L}{2}/u.test(n) && n.length <= 100);
}

/** A JSTOR cover sheet's authors, container and year, or null when the head is not one. */
export function jstorCover(head: string): { authors: string[]; container: string | null; year: string | null } | null {
  if (!/Stable URL:\s*https?:\/\/(?:www\.)?jstor\.org\/stable\//iu.test(head)) return null;
  const authorLine = /Author\(s\):\s*([^\n]+(?:\n(?!\s*(?:Source|Published by|Stable URL|Reviewed work)\b)[^\n]+)?)/iu.exec(head);
  const authors = authorLine ? splitNames((authorLine[1] ?? "").replace(/\n/gu, " ")) : [];
  const source = /Source:\s*([^\n]+(?:\n(?!\s*(?:Published by|Stable URL)\b)[^\n]+)?)/iu.exec(head);
  let container: string | null = null;
  let year: string | null = null;
  if (source) {
    const line = (source[1] ?? "").replace(/\n/gu, " ");
    container = line.split(/,\s*(?:Vol\.|No\.|Nos\.|\()/u)[0]?.trim() || null;
    const inParens = new RegExp(`\\(([^()]*\\b${YEAR})\\)[^()]*pp\\.`, "u").exec(line) ?? new RegExp(`\\(([^()]*\\b${YEAR})\\)`, "u").exec(line);
    year = inParens?.[2] ?? null;
  }
  return { authors, container, year };
}

/** A book's year and authors from its copyright page and CIP block, when the front pages are a book's. */
export function frontMatter(front: string): { year: string | null; authors: string[] } | null {
  if (!/\bISBN\b|Library of Congress Cataloging/iu.test(front)) return null;
  const copyright = new RegExp(`(?:©|Copyright\\s*©|Copyright\\s*\\(c\\))\\s*(?:by\\s+)?(?:[^\\n\\d]{0,60}?)?${YEAR}`, "iu").exec(front);
  const authors: string[] = [];
  for (const m of front.matchAll(/^\s*Names:\s*([^\n]+(?:\n(?!\s*(?:Title|Description|Identifiers|Subjects|Classification)\b)[^\n]+)*)/gmu)) {
    for (const part of (m[1] ?? "").replace(/\n/gu, " ").split(/\s*;\s*/u)) {
      const name = /^([^,]+),\s*([^,]+?)(?:,\s*\d{4}-?(?:\d{4})?)?(?:,\s*(?:author|editor|writer)[^,]*)?\.?$/iu.exec(part.trim());
      if (name && /author/iu.test(part)) authors.push(`${(name[2] ?? "").trim()} ${(name[1] ?? "").trim()}`);
    }
  }
  return { year: copyright?.[1] ?? null, authors };
}

const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The family name of a "Given Family" name (the last word with two letters or more). */
export function surname(name: string): string {
  const words = name.split(/\s+/u).filter((w) => /\p{L}{2}/u.test(w));
  return words.at(-1) ?? name;
}

/**
 * A PDF's Author field as names, kept only when every surname is printed in the first pages: that
 * drops "Administrator", typesetters and the like. "Family, Given; Family, Given" is turned round; a
 * comma list without semicolons is split on commas.
 */
export function metadataAuthors(value: string | null | undefined, head: string): string[] | null {
  const field = (value ?? "").replace(/[\u0000-\u001f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!field || field.length > 2_000) return null;
  let names: string[];
  if (field.includes(";")) {
    names = field.split(/\s*;\s*/u).map((n) => {
      const m = /^([^,]+),\s*(.+)$/u.exec(n);
      return m ? `${m[2]} ${m[1]}` : n;
    });
  } else names = splitNames(field);
  names = names.map((n) => n.replace(/\s+/gu, " ").trim()).filter((n) => /\p{L}{2}/u.test(n) && n.length <= 100);
  if (!names.length || names.length > 50) return null;
  const page = ` ${fold(head)} `;
  return names.every((n) => page.includes(` ${fold(surname(n))} `)) ? names : null;
}

/**
 * True when a title is printed in the document's first pages: every word of three or more letters
 * or digits is there (one may be missing from a title of five or more, for a word broken across a
 * line). Keeps out a PDF Title left over from a template ("Absence Management" on a receipt guide).
 */
export function printedTitle(title: string, head: string): boolean {
  const words = new Set(fold(head).split(" "));
  const wanted = fold(title).split(" ").filter((w) => w.length >= 3);
  if (!wanted.length) return false;
  const missing = wanted.filter((w) => !words.has(w)).length;
  return missing === 0 || (wanted.length >= 5 && missing === 1);
}

/**
 * The first heading the page marked ("# …") near the start of the document, as a title: what a
 * how-to guide or report prints as its title when it has no usable metadata. Null when there is none
 * in the first 2,000 characters or it does not look like a title.
 */
export function firstHeading(head: string): string | null {
  const line = /^#{1,3}\s+(.+)$/mu.exec(head.slice(0, 2_000))?.[1];
  const title = (line ?? "").replace(/\s+/gu, " ").trim();
  if (title.length < 6 || title.length > 300 || !/\p{L}{2}/u.test(title) || /^(?:\d+(?:\.\d+)*\.?\s+)?(?:abstract|contents|table of contents|introduction|preface|foreword|acknowledg\w*|references|bibliography|notes|chapter\s+\w+)$/iu.test(title)) return null;
  return title;
}

/**
 * The authors a model read from the document, kept only when each surname is printed in the
 * byline region: the first page, or the first two when the first is nearly empty (a cover). A
 * name in a screenshot or worked example further on ("Derek Jeter" in a form on page 2) is dropped.
 */
export function bylineAuthors(authors: string[], byline: string): string[] {
  const page = ` ${fold(byline)} `;
  return authors.filter((n) => page.includes(` ${fold(surname(n))} `));
}

/**
 * Surnames and year from a file name in Zotero's default form, "Author - YYYY - Title",
 * "A and B - YYYY - Title" or "A et al. - YYYY - Title". Used last, to fill only what is still empty.
 */
export function fileNameDetails(name: string): { surnames: string[]; year: string | null } | null {
  const m = new RegExp(`^\\s*(.+?)\\s+-\\s+${YEAR}\\s+-\\s+\\S`, "u").exec(name);
  if (!m) return null;
  const who = (m[1] ?? "").replace(/\s+et al\.?$/iu, "");
  const surnames = who
    .split(/\s+and\s+|\s*&\s*/u)
    .map((s) => s.trim())
    .filter((s) => /^\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+)?$/u.test(s));
  if (!surnames.length) return null;
  return { surnames, year: m[2] ?? null };
}

/** A title without a leading chapter number ("6. The Numbers…", "Chapter 3: …"); "1984" and "10 Print" are left alone. */
export function stripChapterNumber(title: string): string {
  return title.replace(/^(?:\d{1,2}\.\s+|(?:Chapter|CHAPTER|chapter)\s+\d+[.:]\s+)(?=\p{Lu})/u, "");
}

/**
 * The year to keep, first present in this order: Crossref's print date; the printed issue line; a JSTOR
 * cover; a copyright page; Crossref's other dates (online, issued); what the document states (the
 * summary model); the file name. The printed issue outranks Crossref's online date.
 */
export function bestYear(years: { crossrefPrint?: string | null; issue?: string | null; jstor?: string | null; copyright?: string | null; crossrefOther?: string | null; stated?: string | null; fileName?: string | null }): string | null {
  for (const y of [years.crossrefPrint, years.issue, years.jstor, years.copyright, years.crossrefOther, years.stated, years.fileName]) if (y && /^\d{4}$/u.test(y)) return y;
  return null;
}
