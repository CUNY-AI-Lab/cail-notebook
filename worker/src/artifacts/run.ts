// Makes one studio output: every source read on its own for candidate items with checked quotes
// (./evidence), then put together (./merge), validated on the server, citations kept only when they
// name passages of the sources. BUILD-PLAN-4 phase 3 replaced the single call over all sources.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Artifact, Citation, StudyKind } from "../../../shared/types";
import type { CitationTarget } from "../citations";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import type { CatalogRow } from "../gateway/client";
import { embed } from "../gateway/embeddings";
import { estimateTokens } from "../passages";
import { STUDIO_QUERIES } from "../prompts/studio";
import type { ContextPassage, SourceForModel, ThreadViewer } from "../store/NotebookStore";
import type { notebookStub } from "../store/address";
import { evidenceFor, evidenceKey, type Candidate, type Evidence } from "./evidence";
import { readModelJson } from "./json";
import { mergeEvidence } from "./merge";
import { leaves, SCHEMAS, TITLES } from "./schemas";

/** Passages searched for, by default, when a source is too long to read whole. */
export const STUDIO_SEARCH_TOKENS = 40_000;
/** The most of that budget the first pass gives each source. */
const SHARE_PER_SOURCE = 1_500;
/** An outlined source's share, when the budget allows: enough for a passage from many sections. */
export const OUTLINED_SHARE = 4_000;
/** Topics drawn from the sources' summaries and added to the kind's fixed searches. */
const TOPIC_QUERIES = 5;

export interface StudioInput {
  env: Env;
  stub: ReturnType<typeof notebookStub>;
  credential: CailCredential;
  kind: StudyKind;
  sourceIds?: string[];
  language: string | null;
  focus?: string | null;
  /** Who asked (a subject hash); salts the focus in the evidence key. */
  author?: string;
  /** Who asked, as the store keeps authors: evidence made for their focus is theirs and leaves with them. */
  viewer: ThreadViewer;
  model: CatalogRow;
  requestId: string;
  signal: AbortSignal;
  /** A source longer than this (or than EVIDENCE_WHOLE_TOKENS) is read by sections and searches, not whole. */
  wholeTokens: number;
  embeddingModel: string;
}

const invalid = (message = "The model returned an output this tool could not use. Try again.") => new AppError("invalid_model_response", message, 502, false);

/** Parses a JSON object from model text, with the repairs in ./json (fences, trailing commas…). */
export function parseModelJson(content: string): unknown {
  const value = readModelJson(content);
  if (value === undefined) throw invalid();
  return value;
}

/**
 * The fewest cited items an output of each kind may keep: below this, after uncited items are
 * dropped (or a cut-off reply is closed at its last complete item), it is refused.
 */
export const MIN_ITEMS: Record<StudyKind, number> = { summary: 1, study_guide: 3, faq: 2, timeline: 1, quiz: 2, flashcards: 3, discussion: 2 };

/**
 * Removes leaf items with no citation, then any group left with no items (a summary section, a
 * discussion theme). The root object stays. Returns how many leaf items went.
 */
export function pruneUncited(root: unknown): number {
  let dropped = 0;
  const prune = (node: unknown): boolean => {
    // true: keep this node
    if (Array.isArray(node)) {
      const kept = node.filter(prune);
      node.splice(0, node.length, ...kept);
      return true;
    }
    if (!node || typeof node !== "object") return true;
    const record = node as Record<string, unknown>;
    if (Array.isArray(record.citations)) {
      if (record.citations.length === 0) {
        dropped++;
        return false;
      }
      return true;
    }
    let hadItems = false;
    let hasItems = false;
    for (const value of Object.values(record)) {
      if (!Array.isArray(value) || !value.some((v) => v && typeof v === "object")) continue;
      hadItems = true;
      prune(value);
      if (value.length) hasItems = true;
    }
    return !hadItems || hasItems || node === root;
  };
  prune(root);
  return dropped;
}

/**
 * Replaces each leaf's passage IDs with chip numbers, dropping IDs not supplied, then drops the items
 * left with no citation. Refuses the output when fewer than `min` items remain.
 */
export function citeOutput(body: unknown, supplied: Map<string, CitationTarget>, min = 1): { body: unknown; citations: Citation[]; dropped: number; itemsDropped: number } {
  let dropped = 0;
  for (const item of leaves(body)) {
    const kept: string[] = [];
    for (const raw of item.citations) {
      const id = typeof raw === "string" ? raw.trim().replace(/^\[|\]$/gu, "").toUpperCase() : "";
      if (supplied.has(id)) kept.push(id);
      else dropped++;
    }
    item.citations = kept;
  }
  const itemsDropped = pruneUncited(body);
  // Numbered in reading order, after the uncited items are gone.
  const citations: Citation[] = [];
  const byId = new Map<string, number>();
  const items = leaves(body);
  for (const item of items) {
    const markers: number[] = [];
    for (const id of item.citations as string[]) {
      let marker = byId.get(id);
      if (marker === undefined) {
        marker = citations.length + 1;
        byId.set(id, marker);
        citations.push({ ...(supplied.get(id) as CitationTarget), marker });
      }
      if (!markers.includes(marker)) markers.push(marker);
    }
    item.citations = markers;
  }
  if (items.length < Math.max(1, min)) throw invalid("The model's output did not cite the sources well enough. Try again.");
  return { body, citations, dropped, itemsDropped };
}

/** Up to `max` distinct topics, one from each source in turn (by number), then the next from each. */
export function topicQueries(sources: SourceForModel[], max = TOPIC_QUERIES): string[] {
  const ordered = [...sources].sort((a, b) => a.n - b.n);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < max && ordered.some((s) => s.topics.length > i); i++) {
    for (const source of ordered) {
      const topic = source.topics[i]?.trim();
      if (!topic || seen.has(topic.toLowerCase())) continue;
      seen.add(topic.toLowerCase());
      out.push(topic);
      if (out.length >= max) break;
    }
  }
  return out;
}

const order = (id: string): [number, number] => {
  const m = /^S(\d+)\.(\d+)$/u.exec(id);
  return m ? [Number(m[1]), Number(m[2])] : [Number.MAX_SAFE_INTEGER, 0];
};

/**
 * Passages for a study aid over sources too long to read whole: first a share for every source
 * (so a forty-source notebook is not covered by the five that match best), then what is left of
 * the budget from searches across them all. Returned in source and passage order.
 */
export async function searchedPassages(input: StudioInput, sources: SourceForModel[], budget = STUDIO_SEARCH_TOKENS): Promise<ContextPassage[]> {
  const { stub, env, credential, signal, requestId } = input;
  const queries = [...STUDIO_QUERIES[input.kind], ...topicQueries(sources), ...(input.focus ? [input.focus] : [])];
  let vectors: Array<number[] | null> = queries.map(() => null);
  try {
    vectors = await embed(env, input.embeddingModel, queries, credential, signal, requestId);
  } catch (error) {
    const shape = errorShape(error);
    if (shape.status === 401 || shape.code === "quota_exceeded" || signal.aborted) throw error;
  }
  const seen = new Set<string>();
  const chosen: ContextPassage[] = [];
  let used = 0;
  // No one source takes more than three fair shares, so a long source cannot crowd out the rest.
  const cap = Math.max(3 * SHARE_PER_SOURCE, Math.floor((3 * budget) / sources.length));
  const perSource = new Map<number, number>();
  const take = (passage: ContextPassage): number => {
    const tokens = estimateTokens(passage.text);
    const held = perSource.get(passage.source_n) ?? 0;
    if (seen.has(passage.id) || used + tokens > budget || held + tokens > cap) return 0;
    seen.add(passage.id);
    chosen.push(passage);
    used += tokens;
    perSource.set(passage.source_n, held + tokens);
    return tokens;
  };
  // Pass 1: a share for every source. An outlined source is covered section by section: each
  // section's best passage for the queries, spread over the whole source when they do not all fit.
  const share = Math.min(SHARE_PER_SOURCE, Math.floor(budget / sources.length));
  const outlinedShare = Math.min(OUTLINED_SHARE, Math.max(share, Math.floor(budget / sources.length)));
  for (const source of [...sources].sort((a, b) => a.n - b.n)) {
    let held = 0;
    if (source.sections > 0) {
      const picks = await stub.sectionPicks(source.id, vectors);
      const spread = picks.map((p, i) => ({ p, key: (i * 0.6180339887) % 1 })).sort((a, b) => a.key - b.key).map(({ p }) => p);
      for (const { passage } of spread) {
        if (held >= outlinedShare) break;
        held += take(passage);
      }
      continue;
    }
    for (const [i, query] of queries.entries()) {
      if (held >= share) break;
      const { hits } = await stub.search({ query, vector: vectors[i] ?? null, sourceIds: [source.id], k: 4 });
      for (const passage of hits.flatMap((hit) => hit.passages)) {
        if (held >= share) break;
        held += take(passage);
      }
    }
  }
  // Pass 2: the rest of the budget from searches across every source.
  const all = sources.map((s) => s.id);
  for (let round = 0; round < 3; round++) {
    for (const [i, query] of queries.entries()) {
      if (budget - used < 50) break;
      const { hits } = await stub.search({ query, vector: vectors[i] ?? null, sourceIds: all, k: 12 + round * 6 });
      for (const passage of hits.flatMap((hit) => hit.passages)) take(passage);
    }
  }
  return chosen.sort((a, b) => {
    const [an, as] = order(a.id);
    const [bn, bs] = order(b.id);
    return an - bn || as - bs;
  });
}

/** Sources one study-aid request reads itself; with more unread, the page reads them first (POST …/evidence). */
export const INLINE_EVIDENCE = 8;
const INLINE_AT_ONCE = 4;

/**
 * Makes a study aid from every source's evidence (BUILD-PLAN-4 phase 3): each source read on its own,
 * stored evidence reused, then put together by mergeEvidence. With more than INLINE_EVIDENCE sources
 * unread it refuses (409 evidence_needed) rather than leave them out or run past a page's patience.
 * A source whose reply could not be used is listed as unused.
 */
export async function makeArtifact(input: StudioInput): Promise<Omit<Artifact, "id" | "created_at" | "mine" | "shared"> & { dropped: number }> {
  const { stub, kind, model } = input;
  const sources: SourceForModel[] = (await stub.sourcesForModel(input.sourceIds)).filter((s) => s.status === "ready").sort((x, y) => x.n - y.n);
  if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, first.", 409);
  const n = sources.length;
  const key = await evidenceKey(input, n);
  const stored = new Map<string, Evidence>();
  const failed = new Set<string>();
  for (const source of sources) {
    const body = await stub.evidence(source.id, key);
    if (!body) continue;
    const parsed = JSON.parse(body) as Evidence & { failed?: boolean };
    if (parsed.failed) failed.add(source.id);
    else stored.set(source.id, parsed);
  }
  // Sources never read must be read first (by the page, beyond a few). A source whose reply was
  // unusable is tried again here only when everything left fits in one inline round; otherwise it is
  // left out as unused, so a few bad sources cannot block a large notebook's study aid.
  const neverRead = sources.filter((s) => !stored.has(s.id) && !failed.has(s.id));
  if (neverRead.length > INLINE_EVIDENCE) throw new AppError("evidence_needed", `${neverRead.length} sources still need reading for this. Reload the page and try again.`, 409);
  const unread = neverRead.length + failed.size <= INLINE_EVIDENCE ? sources.filter((s) => !stored.has(s.id)) : neverRead;
  for (let at = 0; at < unread.length; at += INLINE_AT_ONCE) {
    input.signal.throwIfAborted();
    await Promise.all(
      unread.slice(at, at + INLINE_AT_ONCE).map(async (source) => {
        try {
          stored.set(source.id, (await evidenceFor(input, source, n)).evidence);
        } catch (error) {
          if (errorShape(error).code !== "invalid_model_response") throw error;
        }
      }),
    );
  }
  const bySource: Array<{ source_n: number; candidates: Candidate[] }> = [];
  const totals = { candidates: 0, dropped: 0, moved: 0 };
  for (const source of sources) {
    const evidence = stored.get(source.id);
    if (!evidence) continue;
    bySource.push({ source_n: source.n, candidates: evidence.candidates });
    totals.candidates += evidence.candidates.length;
    totals.dropped += evidence.dropped;
    totals.moved += evidence.moved;
  }
  const merged = await mergeEvidence(input, sources, bySource);
  const parsed = SCHEMAS[kind].safeParse(merged.value);
  if (!parsed.success) throw invalid();
  const ids = [...new Set(leaves(parsed.data).flatMap((l) => l.citations.map(String)))];
  const supplied = new Map<string, CitationTarget>();
  for (const target of await stub.resolvePassages(ids)) supplied.set(target.id, target);
  const { body, citations, dropped, itemsDropped } = citeOutput(parsed.data, supplied, MIN_ITEMS[kind]);
  const title = kind === "summary" ? (parsed.data as { title: string }).title : TITLES[kind];
  const sources_used = [...new Set(citations.map((c) => c.source_n))].sort((x, y) => x - y);
  const sources_unused = sources.map((s) => s.n).filter((x) => !sources_used.includes(x)).sort((x, y) => x - y);
  return { kind, title, body, citations, model: model.id, mode: "sources", dropped, items_dropped: itemsDropped, sources_used, sources_offered: n, sources_unused, focus: input.focus ?? null, evidence: totals };
}
