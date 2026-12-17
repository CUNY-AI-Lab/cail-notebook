// Web page sources (plan section 2.4, "URL fetch rules"). The Worker fetches a public page, keeps
// only its main text, and never stores HTML. A PDF is handed back to the page, which reads it with
// pdf.js like an upload.
//
// Two layers keep the fetch on the public web. The Worker runs with the `global_fetch_strictly_public`
// compatibility flag, so its global fetch reaches public addresses only, whatever a name resolves to.
// On top, checkUrl refuses private-looking names and the lab's own hosts (tools.ailab.gc.cuny.edu
// would otherwise reach Doorway as a member), and every redirect hop is checked again before it is
// requested.
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { AppError } from "./errors";

export const MAX_FETCH_BYTES = 5 * 1024 * 1024;
const DEADLINE_MS = 15_000;
const MAX_REDIRECTS = 3;
const USER_AGENT = "CAIL-Notebook";
const BLOCKED_SUFFIXES = [".internal", ".local", ".localhost", ".lan", ".home", ".corp", ".ailab.gc.cuny.edu", ".workers.dev", ".arpa"];
const BLOCKED_HOSTS = new Set(["localhost", "ailab.gc.cuny.edu", "metadata.google.internal"]);

const refused = (message = "That address cannot be read. Use a public web page (http or https).") => new AppError("url_refused", message, 400);

/** Throws unless the URL is a public http(s) address on a default port with a DNS name. */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw refused("That is not a web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw refused();
  if (url.username || url.password) throw refused();
  if (url.port !== "") throw refused();
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (!host || host.startsWith("[") || /^[\d.]+$/u.test(host) || /^0x/iu.test(host) || host.includes(":")) throw refused();
  if (!host.includes(".")) throw refused();
  if (BLOCKED_HOSTS.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) throw refused();
  url.hash = "";
  return url;
}

export type Fetched = { kind: "html"; title: string; text: string; url: string; language: string | null } | { kind: "text"; title: string; text: string; url: string; language: null } | { kind: "pdf"; body: ArrayBuffer; url: string };

async function readCapped(response: Response): Promise<ArrayBuffer> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_FETCH_BYTES) {
    await response.body?.cancel();
    throw new AppError("url_too_large", "That page is larger than 5 MB.", 413);
  }
  const reader = response.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FETCH_BYTES) {
      await reader.cancel();
      throw new AppError("url_too_large", "That page is larger than 5 MB.", 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out.buffer;
}

const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "LI", "BLOCKQUOTE", "PRE", "TR", "TABLE", "UL", "OL", "FIGURE", "FIGCAPTION", "BR", "HR", "DD", "DT", "HEADER", "FOOTER", "ASIDE"]);
const HEADING = /^H([1-6])$/u;

interface DomNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
}

/** Text of an HTML fragment with block structure kept: paragraphs apart, headings as "# ". */
export function htmlToText(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const parts: string[] = [];
  const walk = (node: DomNode) => {
    if (node.nodeType === 3) {
      parts.push((node.textContent ?? "").replace(/\s+/gu, " "));
      return;
    }
    if (node.nodeType !== 1) return;
    const name = node.nodeName.toUpperCase();
    if (name === "SCRIPT" || name === "STYLE" || name === "NOSCRIPT" || name === "TEMPLATE" || name === "SVG") return;
    const heading = HEADING.exec(name);
    if (heading) {
      parts.push(`\n\n${"#".repeat(Number(heading[1]))} ${(node.textContent ?? "").replace(/\s+/gu, " ").trim()}\n\n`);
      return;
    }
    const block = BLOCK.has(name);
    if (block) parts.push("\n\n");
    if (name === "LI") parts.push("- ");
    for (const child of Array.from(node.childNodes)) walk(child);
    if (block) parts.push("\n\n");
  };
  walk(document.body as unknown as DomNode);
  return parts
    .join("")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function extractArticle(html: string, url: string): { title: string; text: string; language: string | null } {
  const { document } = parseHTML(html);
  const language = (document.documentElement?.getAttribute("lang") || "").slice(0, 16) || null;
  const fallbackTitle = (document.querySelector("title")?.textContent || "").replace(/\s+/gu, " ").trim();
  let title = fallbackTitle;
  let text = "";
  try {
    const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], { charThreshold: 200 }).parse();
    if (article?.content) {
      text = htmlToText(article.content);
      title = (article.title || fallbackTitle).replace(/\s+/gu, " ").trim();
    }
  } catch {
    text = "";
  }
  if (!text) {
    const body = parseHTML(html).document.body as unknown as { innerHTML?: string } | null;
    text = htmlToText(body?.innerHTML ?? "");
  }
  return { title: (title || new URL(url).hostname).slice(0, 300), text, language };
}

/** Fetches a page with manual redirects (each target re-checked), a deadline and a size cap. */
export async function fetchSource(raw: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<Fetched> {
  let url = checkUrl(raw);
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  for (let hop = 0; ; hop++) {
    let response: Response;
    try {
      response = await fetchImpl(url.href, { redirect: "manual", signal: combined, headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9" } });
    } catch (error) {
      if (deadline.aborted) throw new AppError("url_timeout", "That page took too long to answer.", 504);
      if (signal?.aborted) throw error;
      throw new AppError("url_unreachable", "That page could not be reached.", 502);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || hop >= MAX_REDIRECTS) throw new AppError("url_unreachable", "That page redirects too many times.", 502);
      url = checkUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError("url_unreachable", `That page answered with an error (${response.status}).`, 502);
    }
    const type = (response.headers.get("content-type") || "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (type === "application/pdf") return { kind: "pdf", body: await readCapped(response), url: url.href };
    if (type !== "text/html" && type !== "application/xhtml+xml" && type !== "text/plain") {
      await response.body?.cancel();
      throw new AppError("url_unsupported", "That address is not a web page, plain text or PDF.", 415);
    }
    const body = new TextDecoder().decode(await readCapped(response));
    if (type === "text/plain") return { kind: "text", title: url.pathname.split("/").pop() || url.hostname, text: body, url: url.href, language: null };
    const article = extractArticle(body, url.href);
    if (!article.text.trim()) throw new AppError("url_empty", "No readable text was found on that page.", 422);
    return { kind: "html", ...article, url: url.href };
  }
}
