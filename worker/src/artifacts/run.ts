// Makes one studio output (plan section 2.7): one buffered Gateway call in JSON mode, validated on
// the server, citations kept only when they name passages supplied for this output.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Artifact, Citation, StudyKind } from "../../../shared/types";
import type { CitationTarget } from "../citations";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls, type CatalogRow } from "../gateway/client";
import { embed } from "../gateway/embeddings";
import { estimateTokens } from "../passages";
import { escapeText, passageBlock, sourceList } from "../prompts/chat";
import { STUDIO_QUERIES, studioSystemPrompt } from "../prompts/studio";
import type { ContextPassage, SourceForModel } from "../store/NotebookStore";
import type { notebookStub } from "../store/address";
import { readModelJson, closedPrefixes } from "./json";
import { leaves, SCHEMAS, TITLES } from "./schemas";

const OUTPUT_TOKENS = 6_000;
/** Passages supplied when the sources are too long to read whole. */
export const STUDIO_SEARCH_TOKENS = 40_000;
/** The most of that budget the first pass gives each source. */
const SHARE_PER_SOURCE = 1_500;
/** An outlined source's share, when the budget allows: enough for a passage from many sections. */
export const OUTLINED_SHARE = 4_000;
/**
 * Above this many sources, a study aid gets the balanced plan (a share for every source, then the
 * best of the rest) even when everything would fit: given every passage of forty sources, models
 * drew on a handful. The plan's budget is BALANCED_TOKENS.
 */
export const BALANCED_FROM = 12;
export const BALANCED_TOKENS = 60_000;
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
  model: CatalogRow;
  requestId: string;
  signal: AbortSignal;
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
async function searchedPassages(input: StudioInput, sources: SourceForModel[], budget = STUDIO_SEARCH_TOKENS): Promise<ContextPassage[]> {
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

/** The outlines of outlined sources, for the prompt: section titles and summaries, marked not citable. */
async function outlinesBlock(stub: StudioInput["stub"], sources: SourceForModel[]): Promise<string> {
  const parts: string[] = [];
  for (const source of sources) {
    if (!source.sections) continue;
    const outline = await stub.sections(source.id);
    parts.push(outline.map((s) => `S${source.n} §${s.idx + 1} ${escapeText(s.title)} (passages ${s.from_seq}–${s.to_seq})${s.summary ? `: ${escapeText(s.summary)}` : ""}`).join("\n"));
  }
  return parts.length ? `\n\nOutlines (not citable):\n${parts.join("\n")}` : "";
}

export async function makeArtifact(input: StudioInput): Promise<Omit<Artifact, "id" | "created_at" | "mine" | "shared"> & { dropped: number }> {
  const sources: SourceForModel[] = await input.stub.sourcesForModel(input.sourceIds);
  if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, first.", 409);
  const total = sources.reduce((sum, s) => sum + s.token_estimate, 0);
  const whole = total <= input.wholeTokens && (sources.length <= BALANCED_FROM || total <= BALANCED_TOKENS / 2);
  if (!whole) return attempt(input, sources, "summaries", total);
  try {
    return await attempt(input, sources, "whole", total);
  } catch (error) {
    // Given every passage at once, a model can lose track of passage IDs (December 2026: a quiz over
    // nine papers, about 140k tokens, was refused three times). Try once more with the balanced plan.
    if (!(error instanceof AppError) || error.code !== "invalid_model_response") throw error;
    return attempt(input, sources, "summaries", total);
  }
}

async function attempt(input: StudioInput, sources: SourceForModel[], mode: Artifact["mode"], total: number): Promise<Omit<Artifact, "id" | "created_at" | "mine" | "shared"> & { dropped: number }> {
  const { stub, env, credential, kind, signal, requestId, model } = input;
  const passages: ContextPassage[] =
    mode === "whole"
      ? await stub.allPassages(sources.map((s) => s.id))
      : await searchedPassages(input, sources, total <= input.wholeTokens ? Math.min(BALANCED_TOKENS, input.wholeTokens) : STUDIO_SEARCH_TOKENS);
  const supplied = new Map<string, CitationTarget>();
  for (const target of await stub.resolvePassages(passages.map((p) => p.id))) supplied.set(target.id, target);
  const user =
    mode === "whole"
      ? `Sources:\n${sourceList(sources)}\n\nPassages:\n${passageBlock(passages)}`
      : `Sources (too long to read whole; their summaries, then the most relevant passages):\n${sourceList(sources)}${await outlinesBlock(stub, sources)}\n\nPassages:\n${passageBlock(passages)}`;
  const reply = await chatOnce(
    env,
    { model: model.id, temperature: 0.2, response_format: { type: "json_object" }, messages: [{ role: "system", content: studioSystemPrompt(kind, input.language, input.focus, sources.length) }, { role: "user", content: user }], ...modelControls(model, OUTPUT_TOKENS) },
    credential,
    signal,
    requestId,
  );
  const { value, cut } = readOutput(kind, reply.content, reply.finish_reason === "length");
  let cited: ReturnType<typeof citeOutput>;
  try {
    cited = citeOutput(value, supplied, MIN_ITEMS[kind]);
  } catch (error) {
    if (cut) throw outputLimit();
    throw error;
  }
  const { body, citations, dropped, itemsDropped } = cited;
  const title = kind === "summary" ? (value as { title: string }).title : TITLES[kind];
  const sources_used = [...new Set(citations.map((c) => c.source_n))].sort((a, b) => a - b);
  const sources_unused = sources.map((s) => s.n).filter((n) => !sources_used.includes(n)).sort((a, b) => a - b);
  return { kind, title, body, citations, model: model.id, mode, dropped, items_dropped: itemsDropped, sources_used, sources_offered: sources.length, sources_unused, focus: input.focus ?? null };
}

const outputLimit = () => new AppError("model_output_limit", "The model ran out of room before it finished. Try with fewer sources.", 502);

/**
 * The output as the kind's schema accepts it. A reply cut off by the output limit, or one that
 * cannot be read whole, is closed at its last complete item instead (`cut`); the caller then
 * checks that enough items survive.
 */
export function readOutput(kind: StudyKind, content: string, cutOff: boolean): { value: unknown; cut: boolean } {
  if (!cutOff) {
    const whole = SCHEMAS[kind].safeParse(readModelJson(content));
    if (whole.success) return { value: whole.data, cut: false };
  }
  for (const prefix of closedPrefixes(content)) {
    const parsed = SCHEMAS[kind].safeParse(prefix);
    if (parsed.success) return { value: parsed.data, cut: true };
  }
  throw cutOff ? outputLimit() : invalid();
}
