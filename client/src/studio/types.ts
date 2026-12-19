// Saved studio bodies (worker/src/artifacts/schemas.ts). In a saved artifact every `citations`
// array holds chip numbers into artifact.citations.

import type { MatrixBody } from "../../../shared/types";

export type Cites = number[];

export interface SummaryBody {
  title: string;
  overview: string;
  sections: Array<{ heading: string; points: Array<{ text: string; citations: Cites }> }>;
}

export interface StudyGuideBody {
  key_terms: Array<{ term: string; definition: string; citations: Cites }>;
  concepts: Array<{ heading: string; explanation: string; citations: Cites }>;
  review_questions: Array<{ question: string; answer: string; citations: Cites }>;
}

export interface FaqBody {
  items: Array<{ question: string; answer: string; citations: Cites }>;
}

export interface TimelineBody {
  events: Array<{ date_text: string; sort_key: string; event: string; citations: Cites }>;
}

export interface FlashcardsBody {
  cards: Array<{ front: string; back: string; citations: Cites }>;
}

export interface DiscussionBody {
  groups: Array<{ heading: string; questions: Array<{ question: string; draws_on: string; citations: Cites }> }>;
}

export interface QuizBody {
  questions: Array<{ question: string; choices: string[]; correct_index: number; explanation: string; citations: Cites }>;
}

const arr = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const cites = (value: unknown): Cites => arr<unknown>(value).filter((n): n is number => typeof n === "number" && Number.isInteger(n));

/** Defensive readers: a body that does not match its schema renders what it can. */
export const read = {
  matrix: (b: unknown): MatrixBody => {
    const o = (b ?? {}) as Record<string, unknown>;
    return {
      columns: arr<Record<string, unknown>>(o.columns).map((c) => ({ label: str(c.label), ask: str(c.ask) })),
      rows: arr<Record<string, unknown>>(o.rows).map((r) => ({
        source_id: str(r.source_id),
        source_n: typeof r.source_n === "number" ? r.source_n : 0,
        status: r.status === "failed" ? "failed" : "ok",
        cells: arr<Record<string, unknown>>(r.cells).map((c) => ({ text: str(c.text), citations: cites(c.citations) })),
      })),
      pending: arr<unknown>(o.pending).filter((p): p is string => typeof p === "string"),
    };
  },
  summary: (b: unknown): SummaryBody => {
    const o = (b ?? {}) as Record<string, unknown>;
    return {
      title: str(o.title),
      overview: str(o.overview),
      sections: arr<Record<string, unknown>>(o.sections).map((s) => ({ heading: str(s.heading), points: arr<Record<string, unknown>>(s.points).map((p) => ({ text: str(p.text), citations: cites(p.citations) })) })),
    };
  },
  study_guide: (b: unknown): StudyGuideBody => {
    const o = (b ?? {}) as Record<string, unknown>;
    return {
      key_terms: arr<Record<string, unknown>>(o.key_terms).map((t) => ({ term: str(t.term), definition: str(t.definition), citations: cites(t.citations) })),
      concepts: arr<Record<string, unknown>>(o.concepts).map((c) => ({ heading: str(c.heading), explanation: str(c.explanation), citations: cites(c.citations) })),
      review_questions: arr<Record<string, unknown>>(o.review_questions).map((q) => ({ question: str(q.question), answer: str(q.answer), citations: cites(q.citations) })),
    };
  },
  faq: (b: unknown): FaqBody => ({
    items: arr<Record<string, unknown>>(((b ?? {}) as Record<string, unknown>).items).map((i) => ({ question: str(i.question), answer: str(i.answer), citations: cites(i.citations) })),
  }),
  timeline: (b: unknown): TimelineBody => ({
    events: arr<Record<string, unknown>>(((b ?? {}) as Record<string, unknown>).events).map((e) => ({ date_text: str(e.date_text), sort_key: str(e.sort_key), event: str(e.event), citations: cites(e.citations) })),
  }),
  quiz: (b: unknown): QuizBody => ({
    questions: arr<Record<string, unknown>>(((b ?? {}) as Record<string, unknown>).questions).map((q) => ({
      question: str(q.question),
      choices: arr<unknown>(q.choices).map(str),
      correct_index: typeof q.correct_index === "number" ? q.correct_index : -1,
      explanation: str(q.explanation),
      citations: cites(q.citations),
    })),
  }),
  flashcards: (b: unknown): FlashcardsBody => ({
    cards: arr<Record<string, unknown>>(((b ?? {}) as Record<string, unknown>).cards).map((c) => ({ front: str(c.front), back: str(c.back), citations: cites(c.citations) })),
  }),
  discussion: (b: unknown): DiscussionBody => ({
    groups: arr<Record<string, unknown>>(((b ?? {}) as Record<string, unknown>).groups).map((g) => ({
      heading: str(g.heading),
      questions: arr<Record<string, unknown>>(g.questions).map((q) => ({ question: str(q.question), draws_on: str(q.draws_on), citations: cites(q.citations) })),
    })),
  }),
};

/** Timeline events in date order when every event has a sort key, else as written. */
export function orderedEvents(body: TimelineBody): TimelineBody["events"] {
  if (!body.events.every((e) => e.sort_key)) return body.events;
  return [...body.events].sort((a, b) => a.sort_key.localeCompare(b.sort_key, "en", { numeric: true }));
}
