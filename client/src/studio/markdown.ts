// "Copy as Markdown": a saved studio output as Markdown, chips written as passage IDs ("[S2.14]"),
// with a list of the cited passages at the end.
import { rowLabel, sourceRef } from "../lib/citeLabel";
import type { Artifact } from "../../../shared/types";
import { orderedEvents, read, type Cites } from "./types";

const LETTERS = ["A", "B", "C", "D"];

export interface MarkdownOptions {
  /** For printing: chips as their numbers ("[3]"), no title line, no list of passages (the page adds
   * one), and a quiz's answers in a key at the end. */
  print?: boolean;
}

export function artifactToMarkdown(artifact: Artifact, options: MarkdownOptions = {}): string {
  const byMarker = new Map(artifact.citations.map((c) => [c.marker, c]));
  const refs = (cites: Cites) => {
    if (options.print) return cites.length ? ` ${cites.map((n) => `[${n}]`).join("")}` : "";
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
        if (!options.print) lines.push("", `   Answer: ${LETTERS[q.correct_index] ?? "?"}. ${q.explanation}${refs(q.citations)}`);
      });
      if (options.print) {
        lines.push("", "## Answer key", "");
        body.questions.forEach((q, i) => lines.push(`${i + 1}. ${LETTERS[q.correct_index] ?? "?"}. ${q.explanation}${refs(q.citations)}`));
      }
      break;
    }
    case "flashcards": {
      const body = read.flashcards(artifact.body);
      lines.push(`# ${artifact.title}`, "");
      for (const card of body.cards) lines.push(`- **${card.front}**: ${card.back}${refs(card.citations)}`);
      break;
    }
    case "matrix": {
      const body = read.matrix(artifact.body);
      const cell = (text: string) => text.replace(/\|/gu, "\\|").replace(/\s*\n\s*/gu, " ");
      lines.push(`# ${artifact.title}`, "", `| Source | ${body.columns.map((c) => cell(c.label)).join(" | ")} |`, `|${" --- |".repeat(body.columns.length + 1)}`);
      for (const row of body.rows) {
        const cells = row.status === "failed" ? body.columns.map(() => "Could not read this source") : row.cells.map((c) => `${cell(c.text)}${refs(c.citations)}`);
        lines.push(`| ${cell(rowLabel(row.source_id, row.source_n))} | ${cells.join(" | ")} |`);
      }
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
  if (options.print) return `${lines.join("\n").replace(/^# .*\n/u, "").trim()}\n`;
  if (artifact.citations.length) {
    lines.push("", "---", "", "Sources cited:", "");
    for (const c of artifact.citations) lines.push(`- [${c.id}] ${sourceRef(c)}${c.page ? `, page ${c.page}` : ""}`);
  }
  return `${lines.join("\n").trim()}\n`;
}

/** What Read aloud says for a study aid: its text without chips; a quiz's questions and choices, not its answers. */
export function artifactToSpeech(artifact: Artifact): string {
  if (artifact.kind === "quiz") {
    return read
      .quiz(artifact.body)
      .questions.map((q, i) => [`Question ${i + 1}. ${q.question}`, ...q.choices.map((c, j) => `${LETTERS[j] ?? j + 1}. ${c}`)].join("\n"))
      .join("\n");
  }
  return speechText(artifactToMarkdown(artifact, { print: true }).replace(/ ?\[\d+\]/gu, ""));
}

/** Markdown as words to be spoken: no markup symbols, no passage IDs. */
export function speechText(markdown: string): string {
  return markdown
    .replace(/ ?\[S\d+\.\d+\]/gu, "")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/gu, "$1")
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gmu, "")
    .replace(/[*_`>]/gu, "")
    .replace(/\n{2,}/gu, "\n")
    .trim();
}
