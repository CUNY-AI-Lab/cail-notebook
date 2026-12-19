// Outlines of long sources: where a source's sections fall, from its passages' headings, or by
// spans of about 6,000 tokens when the headings do not give a usable outline.

/** A source longer than this gets an outline. */
export const OUTLINE_FROM_TOKENS = 20_000;
/** What one outlining step reads of a section, at most. */
export const SECTION_INPUT_TOKENS = 6_000;
const SPAN_TOKENS = 6_000;
const MAX_SECTION_TOKENS = 12_000;
export const MAX_SECTIONS = 60;

export interface PlannedSection {
  title: string;
  from_seq: number;
  to_seq: number;
  tokens: number;
}

/**
 * Sections from passages in order: a new section where the heading changes. Fewer than three, or any
 * over 12,000 tokens, and it is spans of about 6,000 tokens ("Part 1"…) instead. At most 60: the
 * smallest neighbouring pair is merged until it fits.
 */
export function planSections(passages: Array<{ seq: number; heading: string | null; tokens: number }>): PlannedSection[] {
  if (!passages.length) return [];
  let sections: PlannedSection[] = [];
  for (const p of passages) {
    const last = sections.at(-1);
    if (last && (p.heading ?? "") === last.title) {
      last.to_seq = p.seq;
      last.tokens += p.tokens;
    } else sections.push({ title: p.heading ?? "", from_seq: p.seq, to_seq: p.seq, tokens: p.tokens });
  }
  const usable = sections.length >= 3 && sections.every((s) => s.tokens <= MAX_SECTION_TOKENS);
  if (!usable) {
    sections = [];
    for (const p of passages) {
      const last = sections.at(-1);
      if (last && last.tokens < SPAN_TOKENS) {
        last.to_seq = p.seq;
        last.tokens += p.tokens;
      } else sections.push({ title: "", from_seq: p.seq, to_seq: p.seq, tokens: p.tokens });
    }
  }
  while (sections.length > MAX_SECTIONS) {
    let best = 0;
    for (let i = 1; i < sections.length - 1; i++) {
      if ((sections[i]?.tokens ?? 0) + (sections[i + 1]?.tokens ?? 0) < (sections[best]?.tokens ?? 0) + (sections[best + 1]?.tokens ?? 0)) best = i;
    }
    const a = sections[best] as PlannedSection;
    const b = sections[best + 1] as PlannedSection;
    sections.splice(best, 2, { title: a.title, from_seq: a.from_seq, to_seq: b.to_seq, tokens: a.tokens + b.tokens });
  }
  return sections.map((s, i) => ({ ...s, title: !usable ? `Part ${i + 1}` : s.title.trim() ? s.title.trim().slice(0, 200) : i === 0 ? "Beginning" : "Untitled section" }));
}
