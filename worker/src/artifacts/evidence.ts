// The map step of a study aid (BUILD-PLAN-4 phase 3, after PaperQA2's per-document evidence and
// Kotaemon's quote anchors): one JSON call per source gives candidate items, each with the passages it
// rests on and a short verbatim quote. The code checks every quote against the passage cited, moves
// the citation to the passage that holds it when the model cited a neighbour, and drops the rest.
// Evidence is stored per source, so a second study aid of the same kind reads nothing again.
import { z } from "zod";
import type { StudyKind } from "../../../shared/types";
import { AppError, errorShape } from "../errors";
import { chatOnce, modelControls } from "../gateway/client";
import { EVIDENCE_SCHEMAS, jsonFormat } from "../gateway/formats";
import { escapeText, passageBlock } from "../prompts/chat";
import { EVIDENCE_VERSION, evidencePrompt } from "../prompts/studio";
import type { ContextPassage, EvidenceKey, SourceForModel } from "../store/NotebookStore";
import { EVIDENCE_MAX_OUTPUT_TOKENS as OUTPUT_TOKENS } from "./evidence-limits";
import { closedPrefixes, readModelJson } from "./json";
import { searchedPassages, type StudioInput } from "./run";

/** A source under this many tokens is read whole for its evidence; a longer one by its sections and searches. */
export const EVIDENCE_WHOLE_TOKENS = 60_000;
/** What an over-long source's evidence reads. */
const PICK_TOKENS = 24_000;
const MAX_CITATIONS = 3;

const text = (max: number) => z.string().trim().min(1).max(max);
const base = { citations: z.array(z.string().max(40)).max(20).default([]), quote: z.string().max(600).default("") };

/** The parts of each kind's evidence and the fields of a candidate in each. */
export const PARTS = {
  summary: { points: z.object({ text: text(2000), ...base }) },
  study_guide: {
    key_terms: z.object({ term: text(200), definition: text(2000), ...base }),
    concepts: z.object({ heading: text(200), explanation: text(4000), ...base }),
    review_questions: z.object({ question: text(1000), answer: text(3000), ...base }),
  },
  faq: { items: z.object({ question: text(1000), answer: text(4000), ...base }) },
  timeline: { events: z.object({ date_text: text(200), sort_key: z.string().max(40).default(""), event: text(2000), ...base }) },
  quiz: { questions: z.object({ question: text(1000), choices: z.array(text(500)).length(4), correct_index: z.number().int().min(0).max(3), explanation: text(2000), ...base }) },
  flashcards: { cards: z.object({ front: text(300), back: text(1000), ...base }) },
  discussion: { questions: z.object({ question: text(1000), draws_on: text(2000), ...base }) },
} as const satisfies Record<StudyKind, Record<string, z.ZodType>>;

/** One candidate item from one source: its part ("cards", "key_terms"…), its fields, its checked citations and quote. */
export interface Candidate {
  part: string;
  fields: Record<string, unknown>;
  /** Passage IDs, the one holding the quote first. */
  citations: string[];
  quote: string;
}

/** A source's evidence as stored. */
export interface Evidence {
  candidates: Candidate[];
  /** Candidates the model gave whose quote was found nowhere in the source. */
  dropped: number;
  /** Candidates whose citation was moved to the passage that holds the quote. */
  moved: number;
}

/** The usual size of each kind when made from one source; many sources each give a smaller share. */
const BASE: Record<StudyKind, number> = { summary: 18, study_guide: 20, faq: 15, timeline: 40, quiz: 12, flashcards: 30, discussion: 12 };
const SMALL: Record<StudyKind, number> = { summary: 5, study_guide: 6, faq: 4, timeline: 10, quiz: 4, flashcards: 6, discussion: 4 };

/** How many candidates to ask one source for, in three tiers so evidence is reused across notebooks of similar size. */
export function candidatesPerSource(kind: StudyKind, sourceCount: number): number {
  if (sourceCount <= 1) return BASE[kind];
  if (sourceCount <= 5) return Math.ceil(BASE[kind] / 2);
  return SMALL[kind];
}

/** SHA-256 of the focus, hex, first 16 characters; "" for none. */
export async function focusHash(focus: string | null | undefined, author = ""): Promise<string> {
  const value = (focus ?? "").replace(/\s+/gu, " ").trim().toLowerCase();
  if (!value) return "";
  // Salted with who asked: whether evidence is cached must not let one member confirm a guess at
  // another member's private focus.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${author}\n${value}`)));
  return [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function evidenceKey(input: Pick<StudioInput, "kind" | "model" | "focus" | "language" | "author">, sourceCount: number): Promise<EvidenceKey> {
  return { kind: `${input.kind}:${candidatesPerSource(input.kind, sourceCount)}`, model: input.model.id, prompt_version: EVIDENCE_VERSION, focus_hash: await focusHash(input.focus, input.author ?? ""), language: input.language ?? "" };
}

/** Text folded for comparing a quote with a passage: letters and digits only, lower case, single spaces. */
export function fold(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\u00ad/gu, "")
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, "$1$2")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Whether a quote is in a text: whole, or every part of it between ellipses (parts of four words or more). */
export function quoteIn(quote: string, textOf: string): boolean {
  const q = fold(quote);
  if (q.split(" ").length < 3) return false;
  const t = fold(textOf);
  if (t.includes(q)) return true;
  const parts = quote.split(/\.{3}|…/u).map(fold).filter((p) => p.split(" ").length >= 4);
  return parts.length > 1 && parts.every((p) => t.includes(p));
}

const PASSAGE = /^S(\d+)\.(\d+)$/u;
const cleanId = (raw: string) => raw.trim().replace(/^\[|\]$/gu, "").toUpperCase();

/** The candidates a reply holds, each part read item by item (a bad item does not spoil the rest). */
export function readCandidates(kind: StudyKind, value: unknown): Array<Omit<Candidate, "citations"> & { cited: string[] }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const out: Array<Omit<Candidate, "citations"> & { cited: string[] }> = [];
  for (const [part, schema] of Object.entries(PARTS[kind]) as Array<[string, z.ZodType]>) {
    const list = (value as Record<string, unknown>)[part];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) continue;
      const { citations, quote, ...fields } = parsed.data as Record<string, unknown> & { citations: string[]; quote: string };
      out.push({ part, fields, cited: citations.map(cleanId), quote: quote.trim() });
    }
  }
  return out;
}

/** A reply's JSON: whole, or closed at its last complete item when cut off or broken. */
function replyValue(kind: StudyKind, content: string): unknown {
  const whole = readModelJson(content);
  if (whole !== undefined && readCandidates(kind, whole).length) return whole;
  for (const prefix of closedPrefixes(content)) if (readCandidates(kind, prefix).length) return prefix;
  return whole;
}

/**
 * Checks each candidate's quote: in a passage it cites (or that passage run on into the next), else
 * in a nearby passage (two either side), else anywhere in the source by keyword search. The
 * citation moves to the passage that holds the quote; a candidate whose quote is nowhere is dropped.
 */
export async function verifyCandidates(
  stub: StudioInput["stub"],
  source: SourceForModel,
  raw: Array<Omit<Candidate, "citations"> & { cited: string[] }>,
  given: Map<string, ContextPassage>,
): Promise<Evidence> {
  const known = new Map(given);
  const passage = async (seq: number): Promise<ContextPassage | undefined> => {
    const id = `S${source.n}.${seq}`;
    if (!known.has(id)) for (const p of await stub.passagesOf(source.id, [seq])) known.set(p.id, p);
    return known.get(id);
  };
  const holds = async (id: string, quote: string): Promise<boolean> => {
    const m = PASSAGE.exec(id);
    if (!m || Number(m[1]) !== source.n) return false;
    const here = await passage(Number(m[2]));
    if (!here) return false;
    if (quoteIn(quote, here.text)) return true;
    // A quote that runs on into the next passage belongs here; one wholly in the next belongs there.
    const next = await passage(Number(m[2]) + 1);
    return Boolean(next && !quoteIn(quote, next.text) && quoteIn(quote, `${here.text} ${next.text}`));
  };
  const candidates: Candidate[] = [];
  let dropped = 0;
  let moved = 0;
  for (const item of raw) {
    const cited = [...new Set(item.cited)].filter((id) => PASSAGE.exec(id) && Number(PASSAGE.exec(id)?.[1]) === source.n);
    let home: string | null = null;
    if (item.quote) {
      for (const id of cited) {
        if (await holds(id, item.quote)) {
          home = id;
          break;
        }
      }
      if (!home) {
        // Nearby: the model cited the passage before or after the one that holds the quote.
        const seqs = cited.map((id) => Number(PASSAGE.exec(id)?.[2]));
        for (const seq of [...new Set(seqs.flatMap((s) => [s - 1, s + 1, s - 2, s + 2]))].filter((s) => s >= 1)) {
          if (await holds(`S${source.n}.${seq}`, item.quote)) {
            home = `S${source.n}.${seq}`;
            break;
          }
        }
      }
      if (!home) {
        // Anywhere in the source, by its words.
        const words = fold(item.quote).split(" ").slice(0, 12).join(" ");
        const { hits } = await stub.search({ query: words, vector: null, sourceIds: [source.id], k: 5 });
        for (const hit of hits.flatMap((h) => h.passages)) {
          known.set(hit.id, hit);
          if (quoteIn(item.quote, hit.text) || (await holds(hit.id, item.quote))) {
            home = hit.id;
            break;
          }
        }
      }
    }
    if (!home) {
      dropped++;
      continue;
    }
    if (!cited.includes(home)) moved++;
    candidates.push({ part: item.part, fields: item.fields, quote: item.quote, citations: [home, ...cited.filter((id) => id !== home && known.has(id))].slice(0, MAX_CITATIONS) });
  }
  return { candidates, dropped, moved };
}

/** The passages one source's evidence reads: all of it when short enough, else its sections' best passages and searches. */
const readsWhole = (input: Pick<StudioInput, "wholeTokens">, source: Pick<SourceForModel, "token_estimate">) => source.token_estimate <= Math.min(EVIDENCE_WHOLE_TOKENS, input.wholeTokens);

async function evidencePassages(input: StudioInput, source: SourceForModel): Promise<ContextPassage[]> {
  if (readsWhole(input, source)) return input.stub.allPassages([source.id]);
  return searchedPassages(input, [source], PICK_TOKENS);
}

/**
 * Makes one source's evidence: one JSON call, then quote checks. A reply that holds no usable
 * candidate gives invalid_model_response (not stored, so the next try asks again); sign-in, quota
 * and cancel errors pass through.
 */
export async function sourceEvidence(input: StudioInput, source: SourceForModel, sourceCount: number): Promise<Evidence> {
  const { stub, env, credential, signal, requestId, model, kind } = input;
  const passages = await evidencePassages(input, source);
  if (!passages.length) return { candidates: [], dropped: 0, moved: 0 };
  let outline = "";
  if (!readsWhole(input, source) && source.sections > 0) {
    const sections = await stub.sections(source.id);
    outline = `\n\nOutline (not citable):\n${sections.map((s) => `§${s.idx + 1} ${escapeText(s.title)} (passages ${s.from_seq}–${s.to_seq})${s.summary ? `: ${escapeText(s.summary)}` : ""}`).join("\n")}`;
  }
  const user = `Source: S${source.n} ${escapeText(source.title)}${outline}\n\nPassages:\n${passageBlock(passages)}`;
  const reply = await chatOnce(
    env,
    { model: model.id, temperature: 0.2, response_format: jsonFormat(model, `evidence_${kind}`, EVIDENCE_SCHEMAS[kind]), messages: [{ role: "system", content: evidencePrompt(kind, candidatesPerSource(kind, sourceCount), input.language, input.focus) }, { role: "user", content: user }], ...modelControls(model, OUTPUT_TOKENS) },
    credential,
    signal,
    requestId,
  );
  const value = replyValue(kind, reply.content);
  const raw = readCandidates(kind, value);
  // An object with empty lists is an honest "nothing here" (front matter, an undated source); anything else unusable is an error.
  const honestEmpty = value && typeof value === "object" && !Array.isArray(value) && Object.keys(PARTS[kind]).some((part) => Array.isArray((value as Record<string, unknown>)[part]));
  if (!raw.length && !honestEmpty) throw new AppError("invalid_model_response", "The model returned material this tool could not use.", 502, false);
  return verifyCandidates(stub, source, raw, new Map(passages.map((p) => [p.id, p])));
}

/** A source's evidence: stored, or made now and stored. */
export async function evidenceFor(input: StudioInput, source: SourceForModel, sourceCount: number): Promise<{ evidence: Evidence; cached: boolean }> {
  const key = await evidenceKey(input, sourceCount);
  const stored = await input.stub.evidence(source.id, key);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as Evidence & { failed?: boolean };
      // A source that failed before is read again when asked for directly.
      if (!parsed.failed) return { evidence: parsed, cached: true };
    } catch {
      // Unreadable: make it again.
    }
  }
  let evidence: Evidence;
  try {
    evidence = await sourceEvidence(input, source, sourceCount);
  } catch (error) {
    // A reply the model got wrong is kept as "read, nothing usable", so a large notebook is not
    // asked to read that source again on every try and the study aid can still be made without it.
    if (errorShape(error).code === "invalid_model_response") await input.stub.putEvidence(source.id, key, JSON.stringify({ candidates: [], dropped: 0, moved: 0, failed: true }), input.viewer);
    throw error;
  }
  await input.stub.putEvidence(source.id, key, JSON.stringify(evidence), input.viewer);
  return { evidence, cached: false };
}

/**
 * Used for an estimate when the catalog row carries no price: DeepSeek V4.1 Flash's, per million
 * tokens. cail-client's catalog snapshot keeps no prices today, so this is what the page shows; a
 * dearer model's real cost can be several times higher (see docs/eval/release-2026-12-19.md).
 */
const FALLBACK_PRICE = { input: 0.3, output: 1.2 };
/** What one evidence call writes, on average, in tokens (measured in the phase 7 harness; see docs/eval). */
const EVIDENCE_OUTPUT_TOKENS = 1_500;
const PROMPT_TOKENS = 900;

/** The catalog's price for a model, per million tokens, when it gives one in US dollars. */
export function priceOf(model: object): { input: number; output: number } {
  const pricing = (model as { pricing?: { currency?: string; unit?: string; input?: unknown; output?: unknown } }).pricing;
  if (pricing && pricing.currency === "USD" && pricing.unit === "million_tokens" && typeof pricing.input === "number" && typeof pricing.output === "number") return { input: pricing.input, output: pricing.output };
  return FALLBACK_PRICE;
}

/** About what reading these sources for evidence costs, in US dollars. */
export function evidenceCost(sources: Array<Pick<SourceForModel, "token_estimate">>, model: object): number {
  const price = priceOf(model);
  const input = sources.reduce((sum, s) => sum + Math.min(s.token_estimate, s.token_estimate <= EVIDENCE_WHOLE_TOKENS ? s.token_estimate : PICK_TOKENS) + PROMPT_TOKENS, 0);
  const output = sources.length * EVIDENCE_OUTPUT_TOKENS;
  return (input * price.input + output * price.output) / 1_000_000;
}
