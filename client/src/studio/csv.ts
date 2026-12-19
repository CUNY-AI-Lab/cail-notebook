// CSV exports of a study aid: flashcards (and a study guide's key terms) as front,back pairs, and a
// quiz in Brightspace's question-library format (plan section 6.1). RFC 4180 quoting, CRLF line
// ends, UTF-8 with no byte-order mark (one in front of the first NewQuestion may stop Brightspace
// recognising it).
import type { Artifact } from "../../../shared/types";
import { read, type Cites } from "./types";

const field = (value: string) => (/[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
const rows = (lines: string[][]) => `${lines.map((cells) => cells.map(field).join(",")).join("\r\n")}\r\n`;

/** Plain text from the little Markdown a model writes: emphasis, code, links and headings go. */
export function plainText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/gu, "$1")
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/(\*|_)(\S(?:.*?\S)?)\1/gu, "$2")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/^#{1,6}\s+/gmu, "")
    .trim();
}

/** True when the study aid has front,back pairs to export. */
export const hasPairs = (artifact: Artifact) => artifact.kind === "flashcards" || (artifact.kind === "study_guide" && read.study_guide(artifact.body).key_terms.length > 0);

/** Flashcards, or a study guide's key terms: front then back, no header row. */
export function pairsCsv(artifact: Artifact): string {
  const pairs =
    artifact.kind === "flashcards"
      ? read.flashcards(artifact.body).cards.map((c) => [c.front, c.back])
      : read.study_guide(artifact.body).key_terms.map((t) => [t.term, t.definition]);
  return rows(pairs.map(([front = "", back = ""]) => [plainText(front), plainText(back)]));
}

/** A quiz as Brightspace question-library rows: NewQuestion,MC … Feedback, per question. */
export function brightspaceCsv(artifact: Artifact): string {
  const byMarker = new Map(artifact.citations.map((c) => [c.marker, c]));
  const sources = (cites: Cites) =>
    cites
      .map((n) => byMarker.get(n))
      .filter((c) => c !== undefined)
      .map((c) => `${c.id} (S${c.source_n} ${c.source_title}${c.page ? `, page ${c.page}` : ""})`);
  const lines: string[][] = [];
  read.quiz(artifact.body).questions.forEach((q, i) => {
    const question = plainText(q.question);
    const cited = sources(q.citations);
    lines.push(
      ["NewQuestion", "MC"],
      ["Title", `Q${i + 1}: ${question.slice(0, 60)}`],
      ["QuestionText", question],
      ["Points", "1"],
      ...q.choices.map((choice, c) => ["Option", c === q.correct_index ? "100" : "0", plainText(choice)]),
      ["Feedback", `${plainText(q.explanation)}${cited.length ? ` Sources: ${cited.join("; ")}` : ""}`],
    );
  });
  return rows(lines);
}
