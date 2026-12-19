import { describe, expect, it } from "vitest";
import type { Artifact, Citation } from "../../../shared/types";
import { brightspaceCsv, brightspaceSafe, matrixCsv, pairsCsv, plainText, spreadsheetSafe } from "./csv";
import { artifactToMarkdown } from "./markdown";
import { rememberSources } from "../lib/citeLabel";
import { fileSlug } from "../lib/download";

const cite: Citation = { marker: 1, id: "S2.14", source_id: "s", source_n: 2, source_title: "Federalist 10", page: "12", seq: 14 };
const artifact = (kind: Artifact["kind"], body: unknown): Artifact => ({ id: "a", kind, title: "T", body, citations: [cite], model: "m", mode: "whole", created_at: 0, mine: true, shared: true });

describe("CSV", () => {
  it("writes flashcards as front,back with RFC 4180 quoting", () => {
    const csv = pairsCsv(artifact("flashcards", { cards: [{ front: "Faction, defined", back: 'He said "a number of citizens"\nunited', citations: [1] }, { front: "Città", back: "**Città** è bella", citations: [] }] }));
    expect(csv).toBe('"Faction, defined","He said ""a number of citizens""\nunited"\r\nCittà,Città è bella\r\n');
  });

  it("writes a study guide's key terms", () => {
    expect(pairsCsv(artifact("study_guide", { key_terms: [{ term: "Republic", definition: "Representation", citations: [] }], concepts: [], review_questions: [] }))).toBe("Republic,Representation\r\n");
  });

  it("writes a quiz for Brightspace: no byte-order mark, CRLF, the correct choice at 100", () => {
    const csv = brightspaceCsv(
      artifact("quiz", {
        questions: [{ question: "What cures *faction*?", choices: ["Removing liberty", "Controlling effects", "A, B", "None"], correct_index: 1, explanation: "Madison prefers **control**.", citations: [1] }],
      }),
    );
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(csv.startsWith("NewQuestion,MC\r\n")).toBe(true);
    expect(csv.split("\r\n")).toEqual([
      "NewQuestion,MC",
      "Title,Q1: What cures faction?",
      "QuestionText,What cures faction?",
      "Points,1",
      "Option,0,Removing liberty",
      "Option,100,Controlling effects",
      'Option,0,"A, B"',
      "Option,0,None",
      'Feedback,"Madison prefers control. Sources: S2.14 (S2 Federalist 10, page 12)"',
      "",
    ]);
    expect(csv).not.toMatch(/[^\r]\n/u);
  });

  it("strips Markdown to plain text", () => {
    expect(plainText("## A [link](https://x.y) and `code` and _it_")).toBe("A link and code and it");
  });

  it("makes file names from titles", () => {
    expect(fileSlug("Week 5: Faction & the Republic!")).toBe("week-5-faction-the-republic");
    expect(fileSlug("Città dell’uomo")).toBe("città-dell-uomo");
    expect(fileSlug("x".repeat(80))).toHaveLength(60);
    expect(fileSlug("???")).toBe("notebook");
  });

  it("flashcard cells that would run as formulas get a leading single quote, negative numbers included", () => {
    const csv = pairsCsv(
      artifact("flashcards", {
        cards: [
          { front: "=HYPERLINK(\"http://x\",\"y\")", back: "+1", citations: [] },
          { front: "-3", back: "@SUM(A1)", citations: [] },
          { front: "\tTab", back: "Fine", citations: [] },
        ],
      }),
    );
    // Leading white space is trimmed from model text before writing, so the tab goes.
    expect(csv.split("\r\n")).toEqual(['"\'=HYPERLINK(""http://x"",""y"")",\'+1', "'-3,'@SUM(A1)", "Tab,Fine", ""]);
    expect(spreadsheetSafe("\t=1")).toBe("'\t=1");
    expect(spreadsheetSafe("\r=1")).toBe("'\r=1");
    expect(spreadsheetSafe("3-1")).toBe("3-1");
    expect(brightspaceSafe("\t=1")).toBe(" \t=1");
    expect(brightspaceSafe("Plain")).toBe("Plain");
  });

  it("Brightspace text cells that would run as formulas get a leading space; keywords and scores are untouched", () => {
    const csv = brightspaceCsv(
      artifact("quiz", { questions: [{ question: "=1+1", choices: ["-3", "+3", "@3", "3"], correct_index: 0, explanation: "-3 is right.", citations: [] }] }),
    );
    expect(csv.split("\r\n")).toEqual([
      "NewQuestion,MC",
      "Title,Q1: =1+1",
      "QuestionText, =1+1",
      "Points,1",
      "Option,100, -3",
      "Option,0, +3",
      "Option,0, @3",
      "Option,0,3",
      "Feedback, -3 is right.",
      "",
    ]);
    expect(csv).not.toContain("'");
  });

  it("writes a table: the source, each cell's text, then the row's cited passages; Markdown as a table", () => {
    rememberSources([{ id: "s", title: "Federalist 10", authors: ["James Madison"], year: "1787" }]);
    const table = artifact("matrix", {
      columns: [{ label: "Claim", ask: "" }, { label: "=Risk", ask: "" }],
      rows: [
        { source_id: "s", source_n: 2, status: "ok", cells: [{ text: "Faction is **sown** in us", citations: [1] }, { text: "Not stated in this source.", citations: [] }] },
        { source_id: "x", source_n: 3, status: "failed", cells: [] },
      ],
      pending: [],
    });
    expect(matrixCsv(table)).toBe("Source,Claim,'=Risk,Cited passages\r\nMadison 1787 (S2),Faction is sown in us,Not stated in this source.,S2.14\r\nS3,Could not read this source,Could not read this source,\r\n");
    expect(artifactToMarkdown(table)).toContain("| Source | Claim | =Risk |\n| --- | --- | --- |\n| Madison 1787 (S2) | Faction is **sown** in us [S2.14] | Not stated in this source. |");
    rememberSources([]);
  });
});
