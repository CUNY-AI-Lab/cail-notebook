// Pure pieces of the evaluation harness (no Node APIs), so tests in workerd can import them:
// text folding for key phrases, the answer's sentences, ratios and their intervals, and agreement.

export const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[‐‑–—]/gu, "-")
    .replace(/-\s+/gu, "-")
    .replace(/\s+/gu, " ");
export const words = (s) => norm(s).match(/[\p{L}\p{N}]+/gu) ?? [];
/** Letters and digits only, for matching a key phrase across line breaks, hyphens and punctuation. */
export const squash = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The answer's sentences, each with the chip numbers it carries. A chip at the start of a sentence
 * belongs to the one before; chips and [[nosource]] are removed from the text.
 */
export function sentencesOf(content) {
  const out = [];
  for (const paragraph of content.split(/\n+/u)) {
    const pieces = paragraph.split(/(?<=[.!?…])\s+(?=\S)/u);
    for (const piece of pieces) {
      const lead = /^((?:\s*\[\[cite:\d+\]\])+)/u.exec(piece);
      if (lead && out.length) {
        for (const m of lead[1].matchAll(/\[\[cite:(\d+)\]\]/gu)) out.at(-1).markers.push(Number(m[1]));
      }
      const rest = lead ? piece.slice(lead[0].length) : piece;
      const markers = [...rest.matchAll(/\[\[cite:(\d+)\]\]/gu)].map((m) => Number(m[1]));
      const text = rest.replace(/\[\[cite:\d+\]\]|\[\[nosource\]\]/gu, "").replace(/^[#>*\-\s]+/u, "").trim();
      if (text.length < 3) continue;
      out.push({ text, markers });
    }
  }
  return out;
}

/** Sums over a list with a getter; a ratio, or null when the denominator is 0. */
export const ratio = (num, den) => (den ? num / den : null);
export const pct = (r) => (r === null || r === undefined ? "n/a" : `${(r * 100).toFixed(1)}%`);

/**
 * Wilson score 95% interval for k successes in n, as [low, high]; null when n is 0. Reported beside
 * every gated rate; gates stay on the point estimate.
 */
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Cohen's kappa for paired labels (two raters); null when there are no pairs or chance agreement is 1. */
export function cohensKappa(pairs) {
  if (!pairs.length) return null;
  const labels = [...new Set(pairs.flat())];
  const n = pairs.length;
  const observed = pairs.filter(([a, b]) => a === b).length / n;
  let expected = 0;
  for (const label of labels) expected += (pairs.filter(([a]) => a === label).length / n) * (pairs.filter(([, b]) => b === label).length / n);
  return expected === 1 ? null : (observed - expected) / (1 - expected);
}

/** Deterministic pseudo-random numbers in [0, 1) from a seed (mulberry32). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seeded Fisher-Yates shuffle (a copy). */
export function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
