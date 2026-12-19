// A table across sources (plan section 11): the person names columns; each source becomes a cited
// row, made by one JSON-mode call. The page asks for one row at a time, like indexing.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import { z } from "zod";
import { MATRIX_LIMITS, NOT_STATED, type MatrixBody } from "../../../shared/types";
import type { CitationTarget } from "../citations";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls, type CatalogRow } from "../gateway/client";
import { jsonFormat, MATRIX_ROW_SCHEMA } from "../gateway/formats";
import { embed } from "../gateway/embeddings";
import { escapeText, passageBlock } from "../prompts/chat";
import { matrixRowPrompt } from "../prompts/studio";
import type { ContextPassage } from "../store/NotebookStore";
import type { notebookStub } from "../store/address";
import { parseModelJson } from "./run";

/** A source under this many tokens is read whole for its row. */
export const MATRIX_WHOLE_TOKENS = 60_000;
/** Otherwise, for each column, its best passages in that source. */
const HITS_PER_COLUMN = 6;
const OUTPUT_TOKENS = 3_000;

export type MatrixColumn = MatrixBody["columns"][number];

/** The person's columns: 1 to 6, each a label (at most 60 characters) and what to look for (at most 200). */
export function matrixColumns(value: unknown): MatrixColumn[] {
  const bad = () => new AppError("invalid_request", `Give the table 1 to ${MATRIX_LIMITS.columns} columns, each with a label of at most ${MATRIX_LIMITS.label} characters and at most ${MATRIX_LIMITS.ask} characters on what to look for.`, 400);
  if (!Array.isArray(value) || value.length < 1 || value.length > MATRIX_LIMITS.columns) throw bad();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object") throw bad();
    const { label, ask } = raw as Record<string, unknown>;
    if (typeof label !== "string" || (ask !== undefined && typeof ask !== "string")) throw bad();
    const clean = { label: label.replace(/\s+/gu, " ").trim(), ask: (ask ?? "").replace(/\s+/gu, " ").trim() };
    if (!clean.label || clean.label.length > MATRIX_LIMITS.label || clean.ask.length > MATRIX_LIMITS.ask) throw bad();
    return clean;
  });
}

const rowSchema = z.object({ cells: z.array(z.object({ text: z.string().trim().max(2000), citations: z.array(z.string().max(40)).max(20).default([]) })).min(1) });

/** A row's cells with the passages they cite, before the store numbers them. */
export interface RowCells {
  cells: Array<{ text: string; targets: CitationTarget[] }>;
}

/** Keeps only supplied passage IDs; a cell that says something with no valid citation says "Not stated". */
export function citeCells(cells: Array<{ text: string; citations: string[] }>, columns: number, supplied: Map<string, CitationTarget>): RowCells {
  if (cells.length < columns) throw new AppError("invalid_model_response", "The model returned too few cells.", 502, false);
  return {
    cells: cells.slice(0, columns).map((cell) => {
      const text = cell.text.trim();
      const targets: CitationTarget[] = [];
      for (const raw of cell.citations) {
        const target = supplied.get(raw.trim().replace(/^\[|\]$/gu, "").toUpperCase());
        if (target && !targets.some((t) => t.id === target.id)) targets.push(target);
      }
      if (!text || text === NOT_STATED || targets.length === 0) return { text: NOT_STATED, targets: [] };
      return { text, targets };
    }),
  };
}

export interface RowInput {
  env: Env;
  stub: ReturnType<typeof notebookStub>;
  credential: CailCredential;
  sourceId: string;
  columns: MatrixColumn[];
  language: string | null;
  model: CatalogRow;
  requestId: string;
  signal: AbortSignal;
  embeddingModel: string;
}

/** The passages one row reads: all of a shorter source; else, per column, its best passages there. */
async function rowPassages(input: RowInput, tokens: number): Promise<ContextPassage[]> {
  const { stub, sourceId } = input;
  if (tokens <= MATRIX_WHOLE_TOKENS) return stub.allPassages([sourceId]);
  const queries = input.columns.map((c) => `${c.label} ${c.ask}`.trim());
  let vectors: Array<number[] | null> = queries.map(() => null);
  try {
    vectors = await embed(input.env, input.embeddingModel, queries, input.credential, input.signal, input.requestId);
  } catch (error) {
    const shape = errorShape(error);
    if (shape.status === 401 || shape.code === "quota_exceeded" || input.signal.aborted) throw error;
  }
  const seen = new Set<string>();
  const out: ContextPassage[] = [];
  for (const [i, query] of queries.entries()) {
    const { hits } = await stub.search({ query, vector: vectors[i] ?? null, sourceIds: [sourceId], k: HITS_PER_COLUMN });
    for (const passage of hits.flatMap((h) => h.passages).slice(0, HITS_PER_COLUMN)) {
      if (seen.has(passage.id)) continue;
      seen.add(passage.id);
      out.push(passage);
    }
  }
  return out.sort((a, b) => Number(a.id.split(".")[1]) - Number(b.id.split(".")[1]));
}

/** Makes one row. Throws an AppError the route turns into a failed row (model output) or an error (anything else). */
export async function matrixRow(input: RowInput): Promise<RowCells> {
  const [source] = await input.stub.sourcesForModel([input.sourceId]);
  if (!source || source.status !== "ready") throw new AppError("source_not_ready", "This source is not ready yet.", 409);
  const passages = await rowPassages(input, source.token_estimate);
  const supplied = new Map<string, CitationTarget>();
  for (const target of await input.stub.resolvePassages(passages.map((p) => p.id))) supplied.set(target.id, target);
  let outline = "";
  if (source.token_estimate > MATRIX_WHOLE_TOKENS && source.sections > 0) {
    const sections = await input.stub.sections(source.id);
    outline = `\n\nOutline (not citable):\n${sections.map((s) => `§${s.idx + 1} ${escapeText(s.title)}${s.summary ? `: ${escapeText(s.summary)}` : ""}`).join("\n")}`;
  }
  const user = `Source: S${source.n} ${escapeText(source.title)}${outline}\n\nPassages:\n${passageBlock(passages)}`;
  const reply = await chatOnce(
    input.env,
    { model: input.model.id, temperature: 0.2, response_format: jsonFormat(input.model, "table_row", MATRIX_ROW_SCHEMA), messages: [{ role: "system", content: matrixRowPrompt(input.columns, input.language) }, { role: "user", content: user }], ...modelControls(input.model, OUTPUT_TOKENS) },
    input.credential,
    input.signal,
    input.requestId,
  );
  if (reply.finish_reason === "length") throw new AppError("invalid_model_response", "The model ran out of room.", 502, false);
  const parsed = rowSchema.safeParse(parseModelJson(reply.content));
  if (!parsed.success) throw new AppError("invalid_model_response", "The model returned a row this tool could not use.", 502, false);
  return citeCells(parsed.data.cells, input.columns.length, supplied);
}
