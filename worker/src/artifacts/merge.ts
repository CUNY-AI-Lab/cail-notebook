// The reduce step of a study aid (BUILD-PLAN-4 phase 3): every source's checked candidates become one
// output. Flashcards, quiz questions, timeline events, key terms and review questions are chosen in
// code, round-robin across sources so each is represented; a summary, FAQ, discussion questions and
// a study guide's concepts are composed by one model call over keyed candidates ("K12"), whose keys
// the code turns back into the candidates' checked citations. A source with candidates that the
// composed output leaves out gets one of its own items added.
import type { StudyKind } from "../../../shared/types";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls } from "../gateway/client";
import { jsonFormat, REDUCE_SCHEMAS } from "../gateway/formats";
import { escapeText } from "../prompts/chat";
import { reducePrompt, type ReducedKind } from "../prompts/studio";
import type { SourceForModel } from "../store/NotebookStore";
import type { Candidate } from "./evidence";
import { closedPrefixes, readModelJson } from "./json";
import type { StudioInput } from "./run";
import { SCHEMAS } from "./schemas";

/** How many items each kind ends with, by number of sources: enough for every source to appear, within the kind's limits. */
export function totalFor(kind: StudyKind | "key_terms" | "review_questions" | "concepts", sourceCount: number): number {
  const n = sourceCount;
  switch (kind) {
    case "flashcards":
      return Math.min(60, Math.max(30, n));
    case "quiz":
      return Math.min(50, Math.max(10, n));
    case "timeline":
      return 80;
    case "faq":
      return Math.min(50, Math.max(12, n));
    case "discussion":
      return Math.min(50, Math.max(10, n));
    case "key_terms":
      return Math.min(60, Math.max(20, n));
    case "review_questions":
      return Math.min(30, Math.max(8, Math.ceil(n / 2)));
    case "concepts":
      return 8;
    default:
      return Math.min(60, Math.max(18, n));
  }
}

export interface Sourced extends Candidate {
  source_n: number;
}

const fold = (value: unknown) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Up to `total` candidates of one part, taken a round at a time across sources in source order (each
 * source's first, then each source's second…), skipping one that repeats an item already taken.
 */
export function roundRobin(bySource: Array<{ source_n: number; candidates: Candidate[] }>, part: string, total: number, sameAs: (c: Candidate) => string): Sourced[] {
  const queues = bySource.map(({ source_n, candidates }) => ({ source_n, list: candidates.filter((c) => c.part === part) }));
  const out: Sourced[] = [];
  const seen = new Set<string>();
  for (let round = 0; out.length < total && queues.some((q) => q.list.length > round); round++) {
    for (const q of queues) {
      const c = q.list[round];
      if (!c) continue;
      const key = sameAs(c);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push({ ...c, source_n: q.source_n });
      if (out.length >= total) break;
    }
  }
  return out;
}

/** "-0044" < "1787-11-22" < "1850": a timeline's sort keys, by their year first. */
export function compareSortKeys(a: string, b: string): number {
  const year = (k: string) => {
    const m = /^(-?\d{1,5})/u.exec(k.trim());
    return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
  };
  return year(a) - year(b) || a.localeCompare(b);
}

const item = (c: Sourced): Record<string, unknown> & { citations: string[] } => ({ ...c.fields, citations: c.citations });

/** Builds the output of a kind chosen in code (flashcards, quiz, timeline). */
function codeOutput(kind: "flashcards" | "quiz" | "timeline", bySource: Array<{ source_n: number; candidates: Candidate[] }>, n: number): unknown {
  if (kind === "flashcards") return { cards: roundRobin(bySource, "cards", totalFor(kind, n), (c) => fold(c.fields.front)).map(item) };
  if (kind === "quiz") return { questions: roundRobin(bySource, "questions", totalFor(kind, n), (c) => fold(c.fields.question)).map(item) };
  const events = roundRobin(bySource, "events", totalFor(kind, n), (c) => `${fold(c.fields.date_text)} ${fold(c.fields.event)}`).map(item);
  return { events: events.sort((a, b) => compareSortKeys(String(a.sort_key || a.date_text), String(b.sort_key || b.date_text))) };
}

/** The candidates offered to the reduce call, keyed K1…, balanced across sources and within a budget. */
export function keyedCandidates(bySource: Array<{ source_n: number; candidates: Candidate[] }>, parts: string[], budgetChars = 120_000): { lines: string[]; keys: Map<string, Sourced> } {
  const keys = new Map<string, Sourced>();
  const lines: string[] = [];
  let used = 0;
  const queues = bySource.map(({ source_n, candidates }) => ({ source_n, list: candidates.filter((c) => parts.includes(c.part)) }));
  for (let round = 0; queues.some((q) => q.list.length > round); round++) {
    for (const q of queues) {
      const c = q.list[round];
      if (!c) continue;
      const key = `K${keys.size + 1}`;
      const line = `${key} [S${q.source_n}] ${Object.entries(c.fields)
        .map(([name, value]) => `${name}: ${escapeText(Array.isArray(value) ? value.join(" / ") : String(value))}`)
        .join(" | ")}`;
      if (used + line.length > budgetChars) return { lines, keys };
      used += line.length;
      keys.set(key, { ...c, source_n: q.source_n });
      lines.push(line);
    }
  }
  return { lines, keys };
}

/** Replaces every `keys` list in a reduce reply with the candidates' citations; unknown keys are dropped, and nothing else. */
export function expandKeys(value: unknown, keys: Map<string, Sourced>): unknown {
  if (Array.isArray(value)) return value.map((v) => expandKeys(v, keys));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
    if (name === "keys") {
      const list = Array.isArray(child) ? child : [];
      const citations = [...new Set(list.flatMap((k) => keys.get(String(k).trim().replace(/^\[|\]$/gu, "").toUpperCase())?.citations ?? []))].slice(0, 6);
      out.citations = citations;
    } else out[name] = expandKeys(child, keys);
  }
  if ("keys" in out) delete out.keys;
  return out;
}

const sourceOf = (id: string) => Number(/^S(\d+)\./u.exec(id)?.[1]);

/** Source numbers an output cites. */
function citedSources(value: unknown): Set<number> {
  const found = new Set<number>();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      for (const [name, child] of Object.entries(node as Record<string, unknown>)) {
        if (name === "citations" && Array.isArray(child)) for (const id of child) found.add(sourceOf(String(id)));
        else walk(child);
      }
    }
  };
  walk(value);
  return found;
}

/** Adds, for every source with candidates that the composed output leaves out, its first candidate. */
/** The schema limits a top-up must keep within: items in a flat list, or groups and items per group. */
const TOP_UP_LIMITS = { faq: { items: 80 }, discussion: { groups: 20, perGroup: 20 }, summary: { groups: 30, perGroup: 20 } } as const;

/**
 * Removes items, last first, whose sources are all cited by another item, until `need` more fit
 * under `max`. Returns how many now fit.
 */
function makeRoom(items: Array<Record<string, unknown>>, need: number, max: number): number {
  for (let i = items.length - 1; i >= 0 && items.length + need > max; i--) {
    const own = citedSources(items[i]);
    const others = citedSources(items.filter((_, j) => j !== i));
    if ([...own].every((n) => others.has(n))) items.splice(i, 1);
  }
  return Math.max(0, Math.min(need, max - items.length));
}

/**
 * Adds a candidate of each source the reduce reply left out, within the kind's schema limits. On a
 * notebook of fifty sources a reply can fill the FAQ's 80 items from a few sources; items of sources
 * cited elsewhere then make way. Release harness, docs/eval/release-2026-12-19.md.
 */
function topUp(kind: ReducedKind, value: Record<string, unknown>, bySource: Array<{ source_n: number; candidates: Candidate[] }>, parts: string[]): number {
  const cited = citedSources(value);
  const missing = bySource.filter((s) => !cited.has(s.source_n)).map((s) => ({ s, c: s.candidates.find((c) => parts.includes(c.part)) })).filter((x): x is { s: (typeof bySource)[number]; c: Candidate } => Boolean(x.c));
  if (!missing.length) return 0;
  if (kind === "faq") {
    const items = (value.items as Array<Record<string, unknown>>) ?? (value.items = []);
    const fit = makeRoom(items, missing.length, TOP_UP_LIMITS.faq.items);
    for (const { c } of missing.slice(0, fit)) items.push({ question: c.fields.question, answer: c.fields.answer, citations: c.citations });
    return fit;
  }
  if (kind !== "discussion" && kind !== "summary") return 0;
  const { groups: maxGroups, perGroup } = TOP_UP_LIMITS[kind];
  const key = kind === "discussion" ? "groups" : "sections";
  const groups = (value[key] as Array<Record<string, unknown>>) ?? (value[key] = []);
  const heading = kind === "discussion" ? "More from the sources" : "Also in the sources";
  const item = ({ c }: (typeof missing)[number]) => (kind === "discussion" ? { question: c.fields.question, draws_on: c.fields.draws_on, citations: c.citations } : { text: c.fields.text, citations: c.citations });
  const list = kind === "discussion" ? "questions" : "points";
  // Make room by dropping whole groups of the reply only if every source they cite is cited elsewhere.
  const needGroups = Math.ceil(missing.length / perGroup);
  makeRoom(groups, needGroups, maxGroups);
  const fit = Math.min(missing.length, Math.max(0, maxGroups - groups.length) * perGroup);
  for (let at = 0; at < fit; at += perGroup) groups.push({ heading: at ? `${heading} (continued)` : heading, [list]: missing.slice(at, Math.min(fit, at + perGroup)).map(item) });
  return fit;
}

/** What a reduce call composed, keys expanded, as the kind's schema reads it (closed at its last whole item if cut off). */
function readReduced(kind: ReducedKind, content: string, keys: Map<string, Sourced>): Record<string, unknown> | null {
  const accept = (raw: unknown): Record<string, unknown> | null => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const expanded = expandKeys(raw, keys) as Record<string, unknown>;
    if (kind === "study_guide") return Array.isArray(expanded.concepts) ? expanded : null;
    return SCHEMAS[kind].safeParse(expanded).success ? (SCHEMAS[kind].parse(expanded) as Record<string, unknown>) : null;
  };
  const whole = accept(readModelJson(content));
  if (whole) return whole;
  for (const prefix of closedPrefixes(content)) {
    const value = accept(prefix);
    if (value) return value;
  }
  return null;
}

/** A composed output made in code when the reduce call gives nothing usable. */
function fallback(kind: ReducedKind, bySource: Array<{ source_n: number; candidates: Candidate[] }>, sources: SourceForModel[], n: number): Record<string, unknown> {
  if (kind === "faq") return { items: roundRobin(bySource, "items", totalFor("faq", n), (c) => fold(c.fields.question)).map(item) };
  if (kind === "discussion") {
    const questions = roundRobin(bySource, "questions", totalFor("discussion", n), (c) => fold(c.fields.question)).map(item);
    const groups: Array<Record<string, unknown>> = [];
    for (let at = 0; at < questions.length; at += 10) groups.push({ heading: at ? "Questions (continued)" : "Questions", questions: questions.slice(at, at + 10) });
    return { groups };
  }
  if (kind === "study_guide") return { concepts: roundRobin(bySource, "concepts", totalFor("concepts", n), (c) => fold(c.fields.heading)).map(item) };
  const points = roundRobin(bySource, "points", totalFor("summary", n), (c) => fold(c.fields.text)).map(item);
  const sections = bySource
    .map(({ source_n }) => ({ source: sources.find((s) => s.n === source_n), points: points.filter((p) => p.citations.some((id) => sourceOf(id) === source_n)) }))
    .filter((s) => s.points.length && s.source)
    .slice(0, 20)
    .map((s) => ({ heading: (s.source as SourceForModel).title.slice(0, 200), points: s.points.slice(0, 20) }));
  return { title: "Summary of the sources", overview: `Key points from ${n === 1 ? "the source" : `${n} sources`}, one section per source.`, sections };
}

/** One reduce call for a composed kind; garbage gives the code-made fallback, other errors pass through. */
async function composed(input: StudioInput, kind: ReducedKind, bySource: Array<{ source_n: number; candidates: Candidate[] }>, sources: SourceForModel[], parts: string[]): Promise<{ value: Record<string, unknown>; reduced: boolean; added: number }> {
  const n = sources.length;
  const { lines, keys } = keyedCandidates(bySource, parts);
  if (!lines.length) return { value: fallback(kind, bySource, sources, n), reduced: false, added: 0 };
  const count = kind === "study_guide" ? totalFor("concepts", n) : totalFor(kind, n);
  const sourceLines = sources.map((s) => `S${s.n}: ${escapeText(s.title)}`).join("\n");
  const user = `Sources:\n${sourceLines}\n\nCandidates (key, source, fields):\n${lines.join("\n")}\n\nValid keys: K1 to K${keys.size}.`;
  let value: Record<string, unknown> | null = null;
  try {
    const reply = await chatOnce(
      input.env,
      { model: input.model.id, temperature: 0.2, response_format: jsonFormat(input.model, `reduce_${kind}`, REDUCE_SCHEMAS[kind]), messages: [{ role: "system", content: reducePrompt(kind, count, n, input.language, input.focus) }, { role: "user", content: user }], ...modelControls(input.model, 8_000) },
      input.credential,
      input.signal,
      input.requestId,
    );
    value = readReduced(kind, reply.content, keys);
  } catch (error) {
    if (errorShape(error).code !== "invalid_model_response") throw error;
  }
  if (!value) return { value: fallback(kind, bySource, sources, n), reduced: false, added: 0 };
  return { value, reduced: true, added: topUp(kind, value, bySource, parts) };
}

/**
 * The whole output from every source's candidates, citations as passage IDs (the caller numbers them).
 * `reduced` says whether a model composed it.
 */
export async function mergeEvidence(input: StudioInput, sources: SourceForModel[], bySource: Array<{ source_n: number; candidates: Candidate[] }>): Promise<{ value: unknown; reduced: boolean; added: number }> {
  const kind = input.kind;
  const n = sources.length;
  if (!bySource.some((s) => s.candidates.length)) throw new AppError("invalid_model_response", "The sources gave nothing this study aid could use. Try again, or choose another model.", 502, false);
  if (kind === "flashcards" || kind === "quiz" || kind === "timeline") return { value: codeOutput(kind, bySource, n), reduced: false, added: 0 };
  if (kind === "study_guide") {
    const concepts = await composed(input, "study_guide", bySource, sources, ["concepts"]);
    return {
      value: {
        key_terms: roundRobin(bySource, "key_terms", totalFor("key_terms", n), (c) => fold(c.fields.term)).map(item),
        concepts: (concepts.value.concepts as unknown[]) ?? [],
        review_questions: roundRobin(bySource, "review_questions", totalFor("review_questions", n), (c) => fold(c.fields.question)).map(item),
      },
      reduced: concepts.reduced,
      added: 0,
    };
  }
  const parts = kind === "summary" ? ["points"] : kind === "faq" ? ["items"] : ["questions"];
  return composed(input, kind, bySource, sources, parts);
}
