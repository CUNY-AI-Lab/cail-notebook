// The reply format a JSON call asks for (BUILD-PLAN-4 phase 6). A model whose catalog row lists
// `structured-output` gets the reply's JSON Schema (`json_schema`); any other gets JSON mode
// (`json_object`). The schemas are deliberately plain (types, properties, required fields, no length
// or pattern limits) so every provider that offers structured output can follow them; the server
// still validates every reply with its own zod schema, and its repairs still apply.
import type { StudyKind } from "../../../shared/types";
import type { CatalogRow } from "./client";

type Schema = Record<string, unknown>;

const str: Schema = { type: "string" };
const strOrNull: Schema = { type: ["string", "null"] };
const int: Schema = { type: "integer" };
const bool: Schema = { type: "boolean" };
const list = (items: Schema): Schema => ({ type: "array", items });
const obj = (properties: Record<string, Schema>): Schema => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

/** The response_format for a JSON call: the schema when the model offers structured output, JSON mode otherwise. */
export function jsonFormat(model: Pick<CatalogRow, "capabilities"> | undefined, name: string, schema: Schema): Record<string, unknown> {
  if (model?.capabilities.includes("structured-output")) return { type: "json_schema", json_schema: { name, strict: false, schema } };
  return { type: "json_object" };
}

export const PLAN_SCHEMA = obj({ enough: bool, queries: list(str), sources: list(str), read: list(obj({ source: str, from: int, to: int })), outline: list(str) });

export const SOURCE_SUMMARY_SCHEMA = obj({ summary: str, topics: list(str), questions: list(str), authors: list(str), year: strOrNull, title: strOrNull, doi: strOrNull });

export const SECTION_SUMMARY_SCHEMA = obj({ title: str, summary: str });

export const MATRIX_ROW_SCHEMA = obj({ cells: list(obj({ text: str, citations: list(str) })) });

const cited = (fields: Record<string, Schema>) => obj({ ...fields, citations: list(str), quote: str });

/** One source's evidence for each kind (prompts/studio.ts EVIDENCE_SHAPES). */
export const EVIDENCE_SCHEMAS: Record<StudyKind, Schema> = {
  summary: obj({ points: list(cited({ text: str })) }),
  study_guide: obj({
    key_terms: list(cited({ term: str, definition: str })),
    concepts: list(cited({ heading: str, explanation: str })),
    review_questions: list(cited({ question: str, answer: str })),
  }),
  faq: obj({ items: list(cited({ question: str, answer: str })) }),
  timeline: obj({ events: list(cited({ date_text: str, sort_key: str, event: str })) }),
  quiz: obj({ questions: list(cited({ question: str, choices: list(str), correct_index: int, explanation: str })) }),
  flashcards: obj({ cards: list(cited({ front: str, back: str })) }),
  discussion: obj({ questions: list(cited({ question: str, draws_on: str })) }),
};

const keyed = (fields: Record<string, Schema>) => obj({ ...fields, keys: list(str) });

/** The reduce step's reply for each kind a model composes (prompts/studio.ts REDUCE_SHAPES). */
export const REDUCE_SCHEMAS = {
  summary: obj({ title: str, overview: str, sections: list(obj({ heading: str, points: list(keyed({ text: str })) })) }),
  faq: obj({ items: list(keyed({ question: str, answer: str })) }),
  discussion: obj({ groups: list(obj({ heading: str, questions: list(keyed({ question: str, draws_on: str })) })) }),
  study_guide: obj({ concepts: list(keyed({ heading: str, explanation: str })) }),
} as const;
