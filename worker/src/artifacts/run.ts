// Makes one studio output (plan section 2.7): one buffered Gateway call in JSON mode, validated on
// the server, citations kept only when they name passages supplied for this output.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Artifact, ArtifactKind, Citation } from "../../../shared/types";
import type { CitationTarget } from "../citations";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls, type CatalogRow } from "../gateway/client";
import { embed } from "../gateway/embeddings";
import { passageBlock, sourceList } from "../prompts/chat";
import { STUDIO_QUERIES, studioSystemPrompt } from "../prompts/studio";
import type { ContextPassage, SourceForModel } from "../store/NotebookStore";
import type { notebookStub } from "../store/address";
import { leaves, SCHEMAS, TITLES } from "./schemas";

const OUTPUT_TOKENS = 6_000;
const SEARCHED_PASSAGES = 60;

export interface StudioInput {
  env: Env;
  stub: ReturnType<typeof notebookStub>;
  credential: CailCredential;
  kind: ArtifactKind;
  sourceIds?: string[];
  language: string | null;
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

export async function makeArtifact(input: StudioInput): Promise<Omit<Artifact, "id" | "created_at" | "mine" | "shared"> & { dropped: number }> {
  const { stub, env, credential, kind, signal, requestId, model } = input;
  const sources: SourceForModel[] = await stub.sourcesForModel(input.sourceIds);
  if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, first.", 409);
  const total = sources.reduce((sum, s) => sum + s.token_estimate, 0);
  let passages: ContextPassage[];
  let mode: Artifact["mode"];
  if (total <= input.wholeTokens) {
    mode = "whole";
    passages = await stub.allPassages(sources.map((s) => s.id));
  } else {
    mode = "summaries";
    const queries = STUDIO_QUERIES[kind];
    let vectors: Array<number[] | null> = queries.map(() => null);
    try {
      vectors = await embed(env, input.embeddingModel, queries, credential, signal, requestId);
    } catch (error) {
      const shape = errorShape(error);
      if (shape.status === 401 || shape.code === "quota_exceeded" || signal.aborted) throw error;
    }
    const seen = new Set<string>();
    passages = [];
    for (let round = 0; round < 3 && passages.length < SEARCHED_PASSAGES; round++) {
      for (const [i, query] of queries.entries()) {
        const { hits } = await stub.search({ query, vector: vectors[i] ?? null, sourceIds: sources.map((s) => s.id), k: 12 + round * 6 });
        for (const passage of hits.flatMap((hit) => hit.passages)) {
          if (seen.has(passage.id) || passages.length >= SEARCHED_PASSAGES) continue;
          seen.add(passage.id);
          passages.push(passage);
        }
      }
    }
  }
  const supplied = new Map<string, CitationTarget>();
  for (const target of await stub.resolvePassages(passages.map((p) => p.id))) supplied.set(target.id, target);
  const user =
    mode === "whole"
      ? `Sources:\n${sourceList(sources)}\n\nPassages:\n${passageBlock(passages)}`
      : `Sources (too long to read whole; their summaries, then the most relevant passages):\n${sourceList(sources)}\n\nPassages:\n${passageBlock(passages)}`;
  const reply = await chatOnce(
    env,
    { model: model.id, temperature: 0.2, response_format: { type: "json_object" }, messages: [{ role: "system", content: studioSystemPrompt(kind, input.language) }, { role: "user", content: user }], ...modelControls(model, OUTPUT_TOKENS) },
    credential,
    signal,
    requestId,
  );
  if (reply.finish_reason === "length") throw new AppError("model_output_limit", "The model ran out of room before it finished. Try with fewer sources.", 502);
  const parsed = SCHEMAS[kind].safeParse(parseModelJson(reply.content));
  if (!parsed.success) throw invalid();
  const { body, citations, dropped } = citeOutput(parsed.data, supplied);
  const title = kind === "summary" ? (parsed.data as { title: string }).title : TITLES[kind];
  return { kind, title, body, citations, model: model.id, mode, dropped };
}
