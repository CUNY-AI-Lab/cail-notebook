// "Copy as Markdown": a saved studio output as Markdown, chips written as passage IDs ("[S2.14]"),
// with a list of the cited passages at the end.
import type { Artifact } from "../../../shared/types";
import { orderedEvents, read, type Cites } from "./types";

const LETTERS = ["A", "B", "C", "D"];

export function artifactToMarkdown(artifact: Artifact): string {
  const byMarker = new Map(artifact.citations.map((c) => [c.marker, c]));
  const refs = (cites: Cites) => {
    const ids = cites.map((n) => byMarker.get(n)?.id).filter((id): id is string => Boolean(id));
    return ids.length ? ` ${ids.map((id) => `[${id}]`).join("")}` : "";
  };
  const lines: string[] = [];
  switch (artifact.kind) {
    case "summary": {
      const body = read.summary(artifact.body);
      lines.push(`# ${body.title || artifact.title}`, "", body.overview);
      for (const section of body.sections) {
        lines.push("", `## ${section.heading}`, "");
        for (const point of section.points) lines.push(`- ${point.text}${refs(point.citations)}`);
      }
      break;
    }
    case "study_guide": {
      const body = read.study_guide(artifact.body);
      lines.push(`# ${artifact.title}`);
      if (body.key_terms.length) {
        lines.push("", "## Key terms", "");
        for (const term of body.key_terms) lines.push(`- **${term.term}**: ${term.definition}${refs(term.citations)}`);
      }
      if (body.concepts.length) {
        lines.push("", "## Concepts");
        for (const concept of body.concepts) lines.push("", `### ${concept.heading}`, "", `${concept.explanation}${refs(concept.citations)}`);
      }
      if (body.review_questions.length) {
        lines.push("", "## Review questions", "");
        body.review_questions.forEach((q, i) => lines.push(`${i + 1}. ${q.question}`, `   - Answer: ${q.answer}${refs(q.citations)}`));
      }
      break;
    }
    case "faq": {
      const body = read.faq(artifact.body);
      lines.push(`# ${artifact.title}`);
      for (const item of body.items) lines.push("", `## ${item.question}`, "", `${item.answer}${refs(item.citations)}`);
      break;
    }
    case "timeline": {
      const body = read.timeline(artifact.body);
      lines.push(`# ${artifact.title}`, "");
      for (const event of orderedEvents(body)) lines.push(`- **${event.date_text}**: ${event.event}${refs(event.citations)}`);
      break;
    }
    case "quiz": {
      const body = read.quiz(artifact.body);
      lines.push(`# ${artifact.title}`);
      body.questions.forEach((q, i) => {
        lines.push("", `${i + 1}. ${q.question}`, "");
        q.choices.forEach((choice, c) => lines.push(`   ${LETTERS[c] ?? c + 1}. ${choice}`));
        lines.push("", `   Answer: ${LETTERS[q.correct_index] ?? "?"}. ${q.explanation}${refs(q.citations)}`);
      });
      break;
    }
    case "flashcards": {
      const body = read.flashcards(artifact.body);
      lines.push(`# ${artifact.title}`, "");
      for (const card of body.cards) lines.push(`- **${card.front}**: ${card.back}${refs(card.citations)}`);
      break;
    }
    case "discussion": {
      const body = read.discussion(artifact.body);
      lines.push(`# ${artifact.title}`);
      let n = 0;
      for (const group of body.groups) {
        lines.push("", `## ${group.heading}`, "");
        for (const q of group.questions) lines.push(`${++n}. ${q.question}`, `   - Draws on: ${q.draws_on}${refs(q.citations)}`);
      }
      break;
    }
  }
  if (artifact.citations.length) {
    lines.push("", "---", "", "Sources cited:", "");
    for (const c of artifact.citations) lines.push(`- [${c.id}] S${c.source_n} ${c.source_title}${c.page ? `, page ${c.page}` : ""}`);
  }
  return `${lines.join("\n").trim()}\n`;
}
