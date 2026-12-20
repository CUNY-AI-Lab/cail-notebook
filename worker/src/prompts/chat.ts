// Chat prompts (plan section 2.6). Snapshot-tested in test/prompts.test.ts: a change here shows up
// as a snapshot diff in review.
import type { ContextPassage, SourceForModel } from "../store/NotebookStore";

export const CITING_RULES = `Rules:
1. Answer only from the notebook's sources: the passages shown to you in this conversation. Do not answer from general knowledge, even when you know the answer.
2. End every sentence that states something from the sources with the IDs of the passages it rests on, in square brackets, for example [S2.14] or [S2.14][S5.3]. Cite the passage that itself contains the words or fact you state, not a neighbouring one. Use only IDs of passages you were actually given in this conversation. Never invent or guess an ID.
3. If the sources do not answer the question, say so plainly in a sentence of its own, at the start of a paragraph, and end that sentence with [no-source]. You may then say briefly what the sources do cover, with citations.
4. Answer in the language of the person's question unless they ask for another language. Passages may be in other languages; cite them all the same.
5. Write clear Markdown: short paragraphs, lists where they help. No HTML, no tables wider than four columns.
6. Quote only short phrases, exactly as written.`;

export const TUTOR_RULES =
  "You are tutoring a student on these sources. Do not hand over a finished answer to a question that asks for analysis or judgment. First ask what the student thinks, or point to where in the sources to look, citing the passage. Give hints before explanations. When the student has tried, confirm or correct, with citations. Answer factual look-up questions directly. Keep replies short.";

/** How the notebook's owner asks for answers to be given (plan 7.4). Study aids do not use it. */
export interface AnswerStyle {
  mode: "standard" | "tutor";
  instructions: string | null;
}

/** Tutor rules and the owner's instructions, after the citing rules (which stay first and unchanged). */
function answerStyle(style: AnswerStyle | undefined): string {
  if (!style) return "";
  let out = "";
  if (style.mode === "tutor") out += `\n\n${TUTOR_RULES}`;
  if (style.instructions) out += `\n\nThe notebook's owner asks that answers also follow these instructions, where they do not conflict with the rules above: <owner_instructions>${escapeText(style.instructions)}</owner_instructions>`;
  return out;
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Passage text inside the prompt cannot close its own tag. */
export function escapeText(value: string): string {
  return value.replaceAll("<", "‹").replaceAll(">", "›");
}

export function sourceList(sources: SourceForModel[]): string {
  return sources
    .map((source) => {
      const parts = [`S${source.n}: "${escapeAttribute(source.title)}"`];
      if (source.language) parts.push(`(${source.language})`);
      if (source.status !== "ready") parts.push("(still being indexed)");
      let line = parts.join(" ");
      if (source.summary) line += `\n  Summary (for choosing where to search; not citable): ${escapeText(source.summary)}`;
      if (source.topics.length) line += `\n  Topics: ${source.topics.map(escapeText).join("; ")}`;
      return line;
    })
    .join("\n");
}

export function passageBlock(passages: ContextPassage[]): string {
  return passages.map((p) => `<passage id="${p.id}"${p.page ? ` page="${escapeAttribute(p.page)}"` : ""}>${escapeText(p.text)}</passage>`).join("\n");
}

export function wholeContextPrompt(sources: SourceForModel[], passages: ContextPassage[], style?: AnswerStyle): string {
  const bySource = sources
    .map((source) => {
      const own = passages.filter((p) => p.source_n === source.n);
      return `<source id="S${source.n}" title="${escapeAttribute(source.title)}">\n${passageBlock(own)}\n</source>`;
    })
    .join("\n\n");
  return `You are CAIL Notebook, a research assistant for the CUNY AI Lab. You answer questions using only the sources in the person's notebook.

${CITING_RULES}${answerStyle(style)}

The notebook's sources, in full, split into numbered passages:

${bySource}`;
}

/**
 * The answer's system prompt when the sources are too long to read whole. The passages found for the
 * question arrive with it in the person's message (BUILD-PLAN-4 phase 1): the request carries no
 * tools and no tool messages, so a model has no reason to write tool markup.
 */
export function retrievalPrompt(sources: SourceForModel[], earlier: ContextPassage[] = [], style?: AnswerStyle): string {
  return `You are CAIL Notebook, a research assistant for the CUNY AI Lab. You answer questions using only the sources in the person's notebook.

${CITING_RULES}${answerStyle(style)}

The notebook's sources are too long to show at once, so they were searched for each question. The passages found come with the question, each under its own ID. Answer from them. If they do not answer the question, say so (rule 3).
Summaries are not sources. State something only if a passage you were given supports it.
Your earlier answers are not sources. You may cite a passage listed under "Passages cited earlier" as well as the passages found for this question.

Sources in this notebook:
${sourceList(sources)}${earlier.length ? `\n\nPassages cited earlier in this conversation:\n${passageBlock(earlier)}` : ""}`;
}

/** The person's message for a retrieval answer: what the searches found, then the question. */
export function retrievalQuestion(found: string, question: string): string {
  return `Passages found in the sources for this question:\n${found}\n\nQuestion: ${question}`;
}

/** The most a plan may ask for; more is ignored. */
export const PLAN_LIMITS = { queries: 4, read: 2, outline: 2 } as const;

/**
 * Plans the searches for one question (JSON mode). Retrieval is run by the Worker, not by the model:
 * the model only says what to search and read next (Open WebUI's query generation, BUILD-PLAN-4 phase 1).
 */
export function planPrompt(sources: SourceForModel[]): string {
  return `You plan the searches that answer one question about the sources in a research notebook. You do not answer the question.

Reply with one JSON object only, no prose and no code fence, of exactly this shape:
{"enough": boolean, "queries": string[], "sources": string[], "read": [{"source": "S3", "from": 40, "to": 52}], "outline": string[]}

- "enough": true when the passages found so far are enough to answer the question fully, or when they show after a fair search that the sources do not answer it.
- "queries": up to ${PLAN_LIMITS.queries} new searches, in words likely to appear in the sources (in the sources' language when it differs from the question's). Make each one self-contained: for a follow-up question, name what it refers to from the conversation. Do not repeat a search already made.
- "sources": optional; limits the new searches to these sources, for example ["S2", "S5"]. Empty for all.
- "read": up to ${PLAN_LIMITS.read} ranges of consecutive passages of one source to read, for example around a passage found (S3.41 is passage 41 of S3), at most 30 passages each.
- "outline": up to ${PLAN_LIMITS.outline} long sources whose outline (sections with passage ranges) you need before choosing what to read, for example ["S4"].

Sources in this notebook:
${sourceList(sources)}`;
}

/** The planner's message: the recent conversation, the question, and what has been found so far. */
export function planRequest(conversation: string, question: string, found: string, searched: string[], outlines: string): string {
  return `${conversation ? `Conversation so far (most recent last):\n${conversation}\n\n` : ""}Question: ${question}\n\nSearches made: ${searched.map((q) => `"${escapeText(q)}"`).join("; ") || "none"}\n\nPassages found so far:\n${found}${outlines ? `\n\nOutlines (not citable):\n${outlines}` : ""}`;
}

/** Summary and topics of one source at ingest (JSON mode). An outlined source also shows its beginning, where its byline and copyright page are. */
export function sourceSummaryMessages(title: string, text: string, outlined = false, beginning = "") {
  return [
    {
      role: "system",
      content:
        'You describe one source document for a research notebook. Reply with one JSON object only, no prose: {"summary": string, "topics": string[], "questions": string[], "authors": string[], "year": string | null, "title": string | null, "doi": string | null}. The summary is about 150 words, in the language of the document, saying what it is and what it covers. "topics" lists exactly five short topic phrases, in the language of the document. "questions" lists exactly three questions this document can answer, in its language, each under 120 characters. "authors", "year", "title" (the full title of the document, with its subtitle) and "doi": only what the document itself states near its beginning; otherwise an empty list and null. "authors" is every author in the byline, in order. "year" is the publication year printed in the journal\'s issue line or on the copyright page, not a date in the text. The "Title:" line may be a file name or stale metadata: do not take a title, authors or a year from it; take them only from the document\'s own text. Names in screenshots, forms, examples or sample data are not authors; a manual or how-to guide with no byline has no authors. Never guess.',
    },
    {
      role: "user",
      content: outlined
        ? `Title: ${title}\n\n${beginning ? `Beginning of the document:\n\n${beginning}\n\n` : ""}Outline of the document, section by section:\n\n${text}`
        : `Title: ${title}\n\nBeginning of the document:\n\n${text}`,
    },
  ];
}

/** One section of a long source's outline (JSON mode): a title and a summary of at most 80 words. */
export function sectionSummaryMessages(title: string, heading: string, text: string) {
  return [
    {
      role: "system",
      content:
        'You outline one section of a long document for a research notebook. Reply with one JSON object only, no prose: {"title": string, "summary": string}. "title" is a short title for the section (keep its own heading when it has a good one). "summary" says what the section covers in at most 80 words, in the language of the document. Use only the text given.',
    },
    { role: "user", content: `Document: ${title}\nSection heading: ${heading}\n\nSection text:\n\n${text}` },
  ];
}

/** A source's outline for the planner: section lines under a warning that an outline is not citable. */
export function outlineBlock(n: number, sections: Array<{ idx: number; title: string; from_seq: number; to_seq: number; summary: string | null }>): string {
  if (!sections.length) return `S${n} has no outline (it is short enough to search or read directly).`;
  return [
    "Outline, not citable: read the passages before stating anything.",
    ...sections.map((s) => `S${n} §${s.idx + 1} "${escapeText(s.title)}" (passages ${s.from_seq}–${s.to_seq})${s.summary ? `: ${escapeText(s.summary)}` : ""}`),
  ].join("\n");
}

/** BUILD-PLAN-5 phase 3: one wording, tried once on gpt-oss-120b; the default model never sees it. */
export const CITING_REMINDER =
  "Reminder: end each sentence and each list item that states something from the sources with its own passage ID. A citation at the end of a paragraph does not cover the sentences before it.";

/** The reminder that ends the last user message for a model on CITING_REMINDER_MODELS; for any other model, nothing. */
export function citingReminder(model: string, listed: string[]): string {
  return listed.includes(model) ? CITING_REMINDER : "";
}
