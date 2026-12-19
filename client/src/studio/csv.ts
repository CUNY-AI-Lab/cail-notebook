// CSV exports of a study aid: flashcards (and a study guide's key terms) as front,back pairs, and a
// quiz in Brightspace's question-library format (plan section 6.1). RFC 4180 quoting, CRLF line
// ends, UTF-8 with no byte-order mark (one in front of the first NewQuestion may stop Brightspace
// recognising it).
import { rowLabel, sourceRef } from "../lib/citeLabel";
import type { Artifact } from "../../../shared/types";
import { read, type Cites } from "./types";

// Formula injection: model text (drawn from sources that may be any web page) must not run as a
// formula when the file is opened in a spreadsheet. A cell that starts with = + - @, a tab or a
// carriage return is a formula to Excel and Sheets.
const FORMULA_START = /^[=+\-@\t\r]/u;

/** For files meant for spreadsheets: a leading single quote makes such a cell plain text. */
export const spreadsheetSafe = (value: string) => (FORMULA_START.test(value) ? `'${value}` : value);

/**
 * For the Brightspace file: D2L would show a single quote in the question, so such a cell gets a
 * leading space instead (spreadsheets then read it as text; Brightspace trims it or shows a space).
 * Only text cells are passed through this; the row keywords and the numeric Points and Option score
 * cells are written as they are.
 */
export const brightspaceSafe = (value: string) => (FORMULA_START.test(value) ? ` ${value}` : value);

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

/** A table: the source, each cell's text, then the row's cited passage IDs. */
export function matrixCsv(artifact: Artifact): string {
  const body = read.matrix(artifact.body);
  const byMarker = new Map(artifact.citations.map((c) => [c.marker, c.id]));
  const lines = [["Source", ...body.columns.map((c) => c.label), "Cited passages"].map(spreadsheetSafe)];
  for (const row of body.rows) {
    const cells = row.status === "failed" ? body.columns.map(() => "Could not read this source") : row.cells.map((c) => plainText(c.text));
    const ids = [...new Set(row.cells.flatMap((c) => c.citations).map((n) => byMarker.get(n)).filter((id): id is string => Boolean(id)))];
    lines.push([rowLabel(row.source_id, row.source_n), ...cells, ids.join(" ")].map(spreadsheetSafe));
  }
  return rows(lines);
}

/** True when the study aid has front,back pairs to export. */
export const hasPairs = (artifact: Artifact) => artifact.kind === "flashcards" || (artifact.kind === "study_guide" && read.study_guide(artifact.body).key_terms.length > 0);

/** Flashcards, or a study guide's key terms: front then back, no header row. */
export function pairsCsv(artifact: Artifact): string {
  const pairs =
    artifact.kind === "flashcards"
      ? read.flashcards(artifact.body).cards.map((c) => [c.front, c.back])
      : read.study_guide(artifact.body).key_terms.map((t) => [t.term, t.definition]);
  return rows(pairs.map(([front = "", back = ""]) => [spreadsheetSafe(plainText(front)), spreadsheetSafe(plainText(back))]));
}

/** A quiz as Brightspace question-library rows: NewQuestion,MC … Feedback, per question. */
export function brightspaceCsv(artifact: Artifact): string {
  const byMarker = new Map(artifact.citations.map((c) => [c.marker, c]));
  const sources = (cites: Cites) =>
    cites
      .map((n) => byMarker.get(n))
      .filter((c) => c !== undefined)
      .map((c) => `${c.id} (${sourceRef(c)}${c.page ? `, page ${c.page}` : ""})`);
  const lines: string[][] = [];
  read.quiz(artifact.body).questions.forEach((q, i) => {
    const question = plainText(q.question);
    const cited = sources(q.citations);
    lines.push(
      ["NewQuestion", "MC"],
      ["Title", `Q${i + 1}: ${question.slice(0, 60)}`],
      ["QuestionText", brightspaceSafe(question)],
      ["Points", "1"],
      ...q.choices.map((choice, c) => ["Option", c === q.correct_index ? "100" : "0", brightspaceSafe(plainText(choice))]),
      ["Feedback", brightspaceSafe(`${plainText(q.explanation)}${cited.length ? ` Sources: ${cited.join("; ")}` : ""}`)],
    );
  });
  return rows(lines);
}
