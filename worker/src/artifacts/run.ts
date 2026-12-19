// Makes one studio output (plan section 2.7): one buffered Gateway call in JSON mode, validated on
// the server, citations kept only when they name passages supplied for this output.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Artifact, ArtifactKind, Citation } from "../../../shared/types";
import type { CitationTarget } from "../citations";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls, type CatalogRow } from "../gateway/client";
import { embed } from "../gateway/embeddings";
import { estimateTokens } from "../passages";
import { passageBlock, sourceList } from "../prompts/chat";
import { STUDIO_QUERIES, studioSystemPrompt } from "../prompts/studio";
import type { ContextPassage, SourceForModel } from "../store/NotebookStore";
import type { notebookStub } from "../store/address";
import { leaves, SCHEMAS, TITLES } from "./schemas";

const OUTPUT_TOKENS = 6_000;
/** Passages supplied when the sources are too long to read whole. */
export const STUDIO_SEARCH_TOKENS = 40_000;
/** The most of that budget the first pass gives each source. */
const SHARE_PER_SOURCE = 1_500;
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
  kind: ArtifactKind;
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

/** Parses a JSON object from model text, tolerating one surrounding code fence. */
export function parseModelJson(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
    throw invalid();
  }
}

/**
 * Replaces each leaf's passage IDs with chip numbers, dropping IDs not supplied. Rejects the output
 * when more than a third of its items end up with no citation.
 */
export function citeOutput(body: unknown, supplied: Map<string, CitationTarget>): { body: unknown; citations: Citation[]; dropped: number } {
  const citations: Citation[] = [];
  const byId = new Map<string, number>();
  let dropped = 0;
  const items = leaves(body);
  let uncited = 0;
  for (const item of items) {
    const markers: number[] = [];
    for (const raw of item.citations) {
      const id = typeof raw === "string" ? raw.trim().replace(/^\[|\]$/gu, "").toUpperCase() : "";
      const target = supplied.get(id);
      if (!target) {
        dropped++;
        continue;
      }
      let marker = byId.get(id);
      if (marker === undefined) {
        marker = citations.length + 1;
        byId.set(id, marker);
        citations.push({ ...target, marker });
      }
      if (!markers.includes(marker)) markers.push(marker);
    }
    item.citations = markers;
    if (markers.length === 0) uncited++;
  }
  if (items.length === 0 || uncited * 3 > items.length) throw invalid("The model's output did not cite the sources well enough. Try again.");
  return { body, citations, dropped };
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
  // Pass 1: a share for every source.
  const share = Math.min(SHARE_PER_SOURCE, Math.floor(budget / sources.length));
  for (const source of [...sources].sort((a, b) => a.n - b.n)) {
    let held = 0;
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

export async function makeArtifact(input: StudioInput): Promise<Omit<Artifact, "id" | "created_at" | "mine" | "shared"> & { dropped: number }> {
  const { stub, env, credential, kind, signal, requestId, model } = input;
  const sources: SourceForModel[] = await stub.sourcesForModel(input.sourceIds);
  if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, first.", 409);
  const total = sources.reduce((sum, s) => sum + s.token_estimate, 0);
  let passages: ContextPassage[];
  let mode: Artifact["mode"];
  if (total <= input.wholeTokens && (sources.length <= BALANCED_FROM || total <= BALANCED_TOKENS / 2)) {
    mode = "whole";
    passages = await stub.allPassages(sources.map((s) => s.id));
  } else {
    mode = "summaries";
    passages = await searchedPassages(input, sources, total <= input.wholeTokens ? Math.min(BALANCED_TOKENS, input.wholeTokens) : STUDIO_SEARCH_TOKENS);
  }
  const supplied = new Map<string, CitationTarget>();
  for (const target of await stub.resolvePassages(passages.map((p) => p.id))) supplied.set(target.id, target);
  const user =
    mode === "whole"
      ? `Sources:\n${sourceList(sources)}\n\nPassages:\n${passageBlock(passages)}`
      : `Sources (too long to read whole; their summaries, then the most relevant passages):\n${sourceList(sources)}\n\nPassages:\n${passageBlock(passages)}`;
  const reply = await chatOnce(
    env,
    { model: model.id, temperature: 0.2, response_format: { type: "json_object" }, messages: [{ role: "system", content: studioSystemPrompt(kind, input.language, input.focus, sources.length) }, { role: "user", content: user }], ...modelControls(model, OUTPUT_TOKENS) },
    credential,
    signal,
    requestId,
  );
  if (reply.finish_reason === "length") throw new AppError("model_output_limit", "The model ran out of room before it finished. Try with fewer sources.", 502);
  const parsed = SCHEMAS[kind].safeParse(parseModelJson(reply.content));
  if (!parsed.success) throw invalid();
  const { body, citations, dropped } = citeOutput(parsed.data, supplied);
  const title = kind === "summary" ? (parsed.data as { title: string }).title : TITLES[kind];
  const sources_used = [...new Set(citations.map((c) => c.source_n))].sort((a, b) => a - b);
  const sources_unused = sources.map((s) => s.n).filter((n) => !sources_used.includes(n)).sort((a, b) => a - b);
  return { kind, title, body, citations, model: model.id, mode, dropped, sources_used, sources_offered: sources.length, sources_unused, focus: input.focus ?? null };
}
