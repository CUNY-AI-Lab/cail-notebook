// Chat prompts (plan section 2.6). Snapshot-tested in test/prompts.test.ts: a change here shows up
// as a snapshot diff in review.
import type { ContextPassage, SourceForModel } from "../store/NotebookStore";

export const CITING_RULES = `Rules:
1. Answer only from the notebook's sources: the passages shown to you here or returned by your tools. Do not answer from general knowledge, even when you know the answer.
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

export function retrievalPrompt(sources: SourceForModel[], earlier: ContextPassage[] = [], style?: AnswerStyle): string {
  return `You are CAIL Notebook, a research assistant for the CUNY AI Lab. You answer questions using only the sources in the person's notebook.

${CITING_RULES}${answerStyle(style)}

The notebook's sources are too long to show at once. Use the tools before answering:
- search: finds passages relevant to a query. Search more than once with different wording, and in the sources' own language when it differs from the question's.
- read_passages: reads consecutive passages of one source, to see what surrounds a hit.
- list_sources: the sources with their summaries and topics.
- outline: the sections of a long source with short summaries and passage ranges, to see where to read. Not citable.
When you have what you need, answer with citations. If several searches find nothing relevant, say the sources do not answer the question.
Summaries are not sources. State something only if a passage you were given supports it.
Search again for every new question, including follow-ups: your earlier answers are not sources. You may cite a passage listed under "Passages cited earlier" without searching for it again.

Sources in this notebook:
${sourceList(sources)}${earlier.length ? `\n\nPassages cited earlier in this conversation:\n${passageBlock(earlier)}` : ""}`;
}

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "search",
      description: "Search the notebook's sources for passages relevant to a query. Returns passages with their IDs.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to look for, in words likely to appear in the sources." },
          source_ids: { type: "array", items: { type: "string" }, description: "Optional: only these sources, e.g. [\"S2\", \"S5\"]." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_passages",
      description: "Read up to 30 consecutive passages of one source, e.g. to see the context of a search hit.",
      parameters: {
        type: "object",
        properties: {
          source_id: { type: "string", description: "The source, e.g. \"S3\"." },
          from_seq: { type: "integer", description: "First passage number (the part after the dot in S3.41)." },
          to_seq: { type: "integer", description: "Last passage number." },
        },
        required: ["source_id", "from_seq", "to_seq"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_sources",
      description: "List the notebook's sources with their summaries and topics.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "outline",
      description: "The outline of one long source: its sections, each with a short summary and its passage range. Not citable; read the passages before stating anything.",
      parameters: {
        type: "object",
        properties: { source_id: { type: "string", description: "The source, e.g. \"S3\"." } },
        required: ["source_id"],
      },
    },
  },
] as const;

/** Summary and topics of one source at ingest (JSON mode). */
export function sourceSummaryMessages(title: string, text: string, outlined = false) {
  return [
    {
      role: "system",
      content:
        'You describe one source document for a research notebook. Reply with one JSON object only, no prose: {"summary": string, "topics": string[], "questions": string[], "authors": string[], "year": string | null}. The summary is about 150 words, in the language of the document, saying what it is and what it covers. "topics" lists exactly five short topic phrases, in the language of the document. "questions" lists exactly three questions this document can answer, in its language, each under 120 characters. "authors" and "year": only what the document itself states near its beginning; otherwise an empty list and null. Never guess.',
    },
    { role: "user", content: outlined ? `Title: ${title}\n\nOutline of the document, section by section:\n\n${text}` : `Title: ${title}\n\nBeginning of the document:\n\n${text}` },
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

/** The `outline` tool's reply: section lines under a warning that an outline is not citable. */
export function outlineBlock(n: number, sections: Array<{ idx: number; title: string; from_seq: number; to_seq: number; summary: string | null }>): string {
  if (!sections.length) return `S${n} has no outline (it is short enough to search or read directly).`;
  return [
    "Outline, not citable: read the passages before stating anything.",
    ...sections.map((s) => `S${n} §${s.idx + 1} "${escapeText(s.title)}" (passages ${s.from_seq}–${s.to_seq})${s.summary ? `: ${escapeText(s.summary)}` : ""}`),
  ].join("\n");
}
