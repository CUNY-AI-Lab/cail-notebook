// Studio output schemas (plan section 2.7). Every leaf item carries `citations`: the model writes
// passage IDs; validation keeps only IDs supplied for this output and turns them into chip numbers.
import { z } from "zod";
import type { ArtifactKind } from "../../../shared/types";

const text = (max: number) => z.string().trim().min(1).max(max);
const cites = z.array(z.string().max(40)).max(20).default([]);

export const SCHEMAS = {
  summary: z.object({
    title: text(200),
    overview: text(4000),
    sections: z.array(z.object({ heading: text(200), points: z.array(z.object({ text: text(2000), citations: cites })).min(1).max(20) })).min(1).max(20),
  }),
  study_guide: z.object({
    key_terms: z.array(z.object({ term: text(200), definition: text(2000), citations: cites })).max(40),
    concepts: z.array(z.object({ heading: text(200), explanation: text(4000), citations: cites })).max(20),
    review_questions: z.array(z.object({ question: text(1000), answer: text(3000), citations: cites })).max(30),
  }),
  faq: z.object({ items: z.array(z.object({ question: text(1000), answer: text(4000), citations: cites })).min(1).max(30) }),
  timeline: z.object({ events: z.array(z.object({ date_text: text(200), sort_key: z.string().max(40).default(""), event: text(2000), citations: cites })).min(1).max(80) }),
  quiz: z.object({
    questions: z
      .array(z.object({ question: text(1000), choices: z.array(text(500)).length(4), correct_index: z.number().int().min(0).max(3), explanation: text(2000), citations: cites }))
      .min(1)
      .max(30),
  }),
  flashcards: z.object({ cards: z.array(z.object({ front: text(300), back: text(1000), citations: cites })).min(1).max(60) }),
  discussion: z.object({
    groups: z
      .array(z.object({ heading: text(200), questions: z.array(z.object({ question: text(1000), draws_on: text(2000), citations: cites })).min(1).max(10) }))
      .min(1)
      .max(12),
  }),
} as const satisfies Record<ArtifactKind, z.ZodType>;

export const TITLES: Record<ArtifactKind, string> = {
  summary: "Summary",
  study_guide: "Study guide",
  faq: "FAQ",
  timeline: "Timeline",
  quiz: "Quiz",
  flashcards: "Flashcards",
  discussion: "Discussion questions",
};

/** The leaf items of an output: every object that carries a `citations` array. */
export function leaves(value: unknown): Array<{ citations: unknown[] }> {
  const out: Array<{ citations: unknown[] }> = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.citations)) out.push(record as { citations: unknown[] });
      for (const [key, child] of Object.entries(record)) if (key !== "citations") walk(child);
    }
  };
  walk(value);
  return out;
}
