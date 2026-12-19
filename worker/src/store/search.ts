// Pure retrieval helpers (plan section 2.5): int8 quantisation, dot-product scan, FTS query
// building and reciprocal-rank fusion. No storage here.

export const DIMENSIONS = 1024;
export const RRF_K = 60;

/** L2-normalises a float vector, then quantises it to int8 (×127). */
export function quantise(vector: ArrayLike<number>): Int8Array {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += (vector[i] as number) ** 2;
  norm = Math.sqrt(norm) || 1;
  const out = new Int8Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(((vector[i] as number) / norm) * 127)));
  return out;
}

/** L2-normalised float copy (the query side of the scan stays in float). */
export function normalised(vector: ArrayLike<number>): Float32Array {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += (vector[i] as number) ** 2;
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = (vector[i] as number) / norm;
  return out;
}

/**
 * Scores every row of `matrix` (rows of `dims` int8 values) against `query`, skipping rows whose
 * `allowed(row)` is false, and returns the best `limit` row indexes, best first.
 */
export function topRows(matrix: Int8Array, dims: number, query: Float32Array, allowed: (row: number) => boolean, limit: number): Array<{ row: number; score: number }> {
  const rows = Math.floor(matrix.length / dims);
  const best: Array<{ row: number; score: number }> = [];
  for (let row = 0; row < rows; row++) {
    if (!allowed(row)) continue;
    let score = 0;
    const base = row * dims;
    for (let i = 0; i < dims; i++) score += (matrix[base + i] as number) * (query[i] as number);
    if (best.length < limit) {
      best.push({ row, score });
      if (best.length === limit) best.sort((a, b) => b.score - a.score);
    } else if (score > (best[limit - 1] as { score: number }).score) {
      best[limit - 1] = { row, score };
      best.sort((a, b) => b.score - a.score);
    }
  }
  return best.sort((a, b) => b.score - a.score);
}

/** The words of a query as FTS terms: lower case, apostrophes dropped, each once. */
export function queryTerms(text: string, maxTerms = 32): string[] {
  const words = text.normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’]*/gu) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of words) {
    const term = word.toLowerCase().replace(/['’]/gu, "");
    if (!term || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length >= maxTerms) break;
  }
  return terms;
}

/** A word as the keyword index compares it: lower case, without diacritics (FTS5 remove_diacritics). */
export function foldTerm(term: string): string {
  return term.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * An FTS5 MATCH expression from free text: each word becomes a quoted string term, joined by OR (or
 * AND), so nothing a person types can act as FTS syntax. Null when the text has no words.
 */
export function ftsQuery(text: string, maxTerms = 32, joiner: "OR" | "AND" = "OR"): string | null {
  const terms = queryTerms(text, maxTerms);
  return terms.length ? terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(` ${joiner} `) : null;
}

/** Reciprocal-rank fusion of ranked ID lists. Returns IDs best first. */
export function fuse(lists: number[][], k = RRF_K): number[] {
  const scores = new Map<number, number>();
  for (const list of lists) list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id]) => id);
}
