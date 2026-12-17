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
  retentionDays: 180,
  retentionWarnDays: 30,
  wholeContextTokens: 60_000,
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
    studioWholeTokens: positive(env.STUDIO_WHOLE_TOKENS, d.studioWholeTokens),
    pdfBytes: d.pdfBytes,
    docxBytes: d.docxBytes,
  };
}

export const DAY_MS = 24 * 60 * 60 * 1000;
