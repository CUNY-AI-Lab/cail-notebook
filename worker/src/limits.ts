import type { Env } from "./env";

/** Built-in limits (plan section 2.8). Each can be lowered or raised by the matching var. */
export const DEFAULT_LIMITS = {
  notebooks: 25,
  sources: 50,
  passages: 8000,
  storedBytes: 500 * 1024 * 1024,
  sourceChars: 1_500_000,
  jsonBytes: 6 * 1024 * 1024,
  ocrBytes: 4 * 1024 * 1024,
  retentionDays: 400,
  retentionWarnDays: 30,
  /** Questions: sources up to this many tokens are read whole (the floor; larger models get more). */
  wholeContextTokens: 60_000,
  /**
   * The most the whole-read limit rises to for a model with a large context window. Set from the
   * release harness (docs/eval/release-2026-12-19.md): read whole, notebooks of about 100,000 and
   * 140,000 tokens gave citations 3 to 5 points less often correct than notebooks under 60,000, and
   * retrieval did as well or better on the same questions at a fraction of the cost.
   */
  wholeContextCap: 60_000,
  studioWholeTokens: 150_000,
  pdfBytes: 50 * 1024 * 1024,
  docxBytes: 20 * 1024 * 1024,
} as const;

export type Limits = { -readonly [K in keyof typeof DEFAULT_LIMITS]: number };

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function limits(env: Env): Limits {
  const d = DEFAULT_LIMITS;
  return {
    notebooks: positive(env.MAX_NOTEBOOKS, d.notebooks),
    sources: positive(env.MAX_SOURCES, d.sources),
    passages: positive(env.MAX_PASSAGES, d.passages),
    storedBytes: positive(env.MAX_STORED_BYTES, d.storedBytes),
    sourceChars: positive(env.MAX_SOURCE_CHARS, d.sourceChars),
    jsonBytes: positive(env.MAX_JSON_BYTES, d.jsonBytes),
    ocrBytes: positive(env.MAX_OCR_BYTES, d.ocrBytes),
    retentionDays: positive(env.RETENTION_DAYS, d.retentionDays),
    retentionWarnDays: positive(env.RETENTION_WARN_DAYS, d.retentionWarnDays),
    wholeContextTokens: positive(env.WHOLE_CONTEXT_TOKENS, d.wholeContextTokens),
    wholeContextCap: positive(env.WHOLE_CONTEXT_CAP, d.wholeContextCap),
    studioWholeTokens: positive(env.STUDIO_WHOLE_TOKENS, d.studioWholeTokens),
    pdfBytes: d.pdfBytes,
    docxBytes: d.docxBytes,
  };
}

/**
 * How many tokens of sources a question may read whole with this model: half its context window,
 * never below the floor and never above the cap. The floor when the window is unknown.
 */
export function wholeContextLimit(l: Pick<Limits, "wholeContextTokens" | "wholeContextCap">, contextLength: number | null | undefined): number {
  if (!Number.isInteger(contextLength) || (contextLength ?? 0) <= 0) return l.wholeContextTokens;
  return Math.max(l.wholeContextTokens, Math.min(l.wholeContextCap, Math.floor((contextLength as number) * 0.5)));
}

/**
 * What a notebook owned by a Lab admin holds instead (REVIEW-3 B10): twice the sources and passages.
 * 16,000 passages of 1,024-dimension vectors is about 16 MB in the store's memory.
 */
export const ADMIN_LIMITS = { sources: 100, passages: 16_000 } as const;

const SUBJECT = /^cail-[0-9a-f]{32}$/u;

/** True when this CAIL subject is on the ADMIN_SUBJECTS list. */
export function isAdmin(env: Pick<Env, "ADMIN_SUBJECTS">, subject: string): boolean {
  return (env.ADMIN_SUBJECTS ?? "").split(/[\s,]+/u).some((s) => SUBJECT.test(s) && s === subject);
}

/** The limits of a notebook owned by `ownerSubject`: an admin's hold ADMIN_LIMITS, never less than the rest. */
export function limitsFor(env: Env, ownerSubject: string): Limits {
  const l = limits(env);
  if (!isAdmin(env, ownerSubject)) return l;
  return { ...l, sources: Math.max(l.sources, ADMIN_LIMITS.sources), passages: Math.max(l.passages, ADMIN_LIMITS.passages) };
}

export const DAY_MS = 24 * 60 * 60 * 1000;
