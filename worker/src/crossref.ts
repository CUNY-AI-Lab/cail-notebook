// Bibliographic details from a DOI, through Crossref's public REST API (BUILD-PLAN-4 phase 5). The
// Worker sends Crossref the DOI and nothing about the person. With CROSSREF_MAILTO set (an owner's
// decision; unset by default) the request carries that address and uses Crossref's polite pool.

/** What a source's title came from; a later step replaces the title only with a better one, never one the person typed. */
export const TITLE_FROM = { person: 0, fileName: 1, metadata: 2, document: 3, crossref: 4 } as const;
export type TitleFrom = (typeof TITLE_FROM)[keyof typeof TITLE_FROM];

export interface Work {
  doi: string;
  title: string;
  authors: string[];
  /** The first of the print, issued and online years (what a reference usually gives). */
  year: string | null;
  /** The print issue's year alone, or null when Crossref has no print date. */
  yearPrint: string | null;
  /** The issued or online year, when there is no print date to go by. */
  yearOther: string | null;
  container: string | null;
}

/** Authors one source may list (a long consortium paper lists dozens). */
export const MAX_AUTHORS = 50;

const DEADLINE_MS = 3_000;
const MAX_BYTES = 512 * 1024;
const DOI_IN_TEXT = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9<>[\]]+/iu;

/** A DOI with its trailing punctuation removed and lower-cased (DOIs are case-insensitive), or null. */
export function cleanDoi(value: string): string | null {
  const doi = value.slice(0, 300).trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/iu, "").replace(/[.,;:)\]>]+$/u, "");
  return /^10\.\d{4,9}\/\S+$/u.test(doi) && doi.length <= 200 ? doi.toLowerCase() : null;
}

/** A DOI in a file-name title ("10.1080@0740770X.2012.720826": the "/" became "@" or "_"), or null. */
export function doiFromName(name: string): string | null {
  const match = /^(10\.\d{4,9})[@_](\S+?)(\.pdf)?$/iu.exec(name.trim());
  return match ? cleanDoi(`${match[1]}/${match[2]}`) : null;
}

/** The first DOI in a stretch of text (a source's first two pages), or null. */
export function doiInText(text: string): string | null {
  const match = DOI_IN_TEXT.exec(text.replace(/\u00ad/gu, ""));
  return match ? cleanDoi(match[0]) : null;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…" };

/** Crossref titles carry HTML entities and JATS tags (<i>, <scp>, <sub>): plain text. */
export function plainTitle(value: string): string {
  return value
    .replace(/<[^>]{1,40}>/gu, "")
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/giu, (whole, code: string) => {
      if (code[0] === "#") {
        const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
      }
      return NAMED[code.toLowerCase()] ?? whole;
    })
    .replace(/\s+/gu, " ")
    .trim();
}

interface CrossrefMessage {
  DOI?: string;
  title?: string[];
  subtitle?: string[];
  author?: Array<{ given?: string; family?: string; name?: string }>;
  issued?: { "date-parts"?: number[][] };
  "published-print"?: { "date-parts"?: number[][] };
  "published-online"?: { "date-parts"?: number[][] };
  "container-title"?: string[];
}

/** A Crossref work record as a Work, or null when it has no title. */
export function readWork(message: CrossrefMessage, doi: string): Work | null {
  const main = plainTitle(message.title?.[0] ?? "");
  if (!main) return null;
  const sub = plainTitle(message.subtitle?.[0] ?? "");
  const title = (sub && !main.toLowerCase().includes(sub.toLowerCase()) ? `${main}${/[?!:.]$/u.test(main) ? "" : ":"} ${sub}` : main).slice(0, 300);
  // An organisation listed beside people (often the publisher, with `name` only) is not an author;
  // an organisation alone is.
  const people = message.author ?? [];
  const persons = people.some((a) => a.family) ? people.filter((a) => a.family) : people;
  const authors = persons
    .map((a) => plainTitle(a.family ? [a.given, a.family].filter(Boolean).join(" ") : (a.name ?? "")))
    .filter(Boolean)
    .slice(0, MAX_AUTHORS);
  const yearOf = (d: { "date-parts"?: number[][] } | undefined) => {
    const y = d?.["date-parts"]?.[0]?.[0];
    return typeof y === "number" && y > 1000 && y < 3000 ? String(y) : null;
  };
  // The printed issue's year first: it is the year a reference gives (online-first is often a year earlier).
  const yearPrint = yearOf(message["published-print"]);
  const yearOther = yearOf(message.issued) ?? yearOf(message["published-online"]);
  const container = plainTitle(message["container-title"]?.[0] ?? "") || null;
  return { doi: cleanDoi(message.DOI ?? doi) ?? doi, title, authors, year: yearPrint ?? yearOther, yearPrint, yearOther, container };
}

/**
 * Looks a DOI up in Crossref within three seconds. A DOI Crossref does not know (404), a slow or
 * failed request, or a reply over 512 KB gives null: identifying a source is a nicety, never an error.
 */
export async function lookupDoi(doi: string, options: { mailto?: string; signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<Work | null> {
  const mailto = options.mailto?.trim();
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ""}`;
  const signals = [AbortSignal.timeout(DEADLINE_MS), ...(options.signal ? [options.signal] : [])];
  try {
    const response = await (options.fetcher ?? fetch)(url, {
      headers: { accept: "application/json", "user-agent": `CAIL-Notebook/1.0 (https://github.com/CUNY-AI-Lab/cail-notebook${mailto ? `; mailto:${mailto}` : ""})` },
      signal: AbortSignal.any(signals),
      // Only api.crossref.org answers: a redirect elsewhere is a failure, not followed.
      redirect: "manual",
    });
    if (!response.ok || !response.body) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    const body = JSON.parse(new TextDecoder().decode(bytes)) as { status?: string; message?: CrossrefMessage };
    return body.status === "ok" && body.message ? readWork(body.message, doi) : null;
  } catch {
    if (options.signal?.aborted) throw options.signal.reason;
    return null;
  }
}
