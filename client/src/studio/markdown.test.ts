import { describe, expect, it } from "vitest";
import type { Artifact, Citation } from "../../../shared/types";
import { artifactToMarkdown } from "./markdown";

const cite = (marker: number, id: string, page: string | null): Citation => ({ marker, id, source_id: "s", source_n: Number(id.slice(1).split(".")[0]), source_title: "Reading", page, seq: 1 });
const artifact = (kind: Artifact["kind"], title: string, body: unknown): Artifact => ({ id: "a", kind, title, body, citations: [cite(1, "S1.4", "12"), cite(2, "S2.9", null)], model: "m", mode: "whole", created_at: 0, mine: true, shared: true });

describe("Copy as Markdown", () => {
  it("writes a summary with passage IDs and a source list", () => {
    const md = artifactToMarkdown(artifact("summary", "Summary", { title: "The flood", overview: "An overview.", sections: [{ heading: "Causes", points: [{ text: "Rain fell.", citations: [1, 2] }, { text: "No cite.", citations: [] }] }] }));
    expect(md).toBe("# The flood\n\nAn overview.\n\n## Causes\n\n- Rain fell. [S1.4][S2.9]\n- No cite.\n\n---\n\nSources cited:\n\n- [S1.4] S1 Reading, page 12\n- [S2.9] S2 Reading\n");
  });

  it("writes a quiz with lettered choices and the answer", () => {
    const md = artifactToMarkdown(artifact("quiz", "Quiz", { questions: [{ question: "When?", choices: ["1901", "1902", "1903", "1904"], correct_index: 2, explanation: "The report says so.", citations: [1] }] }));
    expect(md).toContain("1. When?\n\n   A. 1901\n   B. 1902\n   C. 1903\n   D. 1904\n\n   Answer: C. The report says so. [S1.4]");
  });

  it("orders a timeline by sort key", () => {
    const md = artifactToMarkdown(artifact("timeline", "Timeline", { events: [{ date_text: "1910", sort_key: "1910", event: "Later.", citations: [2] }, { date_text: "1903", sort_key: "1903", event: "Earlier.", citations: [1] }] }));
    expect(md.indexOf("Earlier.")).toBeLessThan(md.indexOf("Later."));
    expect(md).toContain("- **1903**: Earlier. [S1.4]");
  });

  it("writes study guides and FAQs", () => {
    const guide = artifactToMarkdown(artifact("study_guide", "Study guide", { key_terms: [{ term: "Levee", definition: "A bank.", citations: [1] }], concepts: [{ heading: "Flooding", explanation: "Water rises.", citations: [] }], review_questions: [{ question: "Why?", answer: "Rain.", citations: [2] }] }));
    expect(guide).toContain("## Key terms\n\n- **Levee**: A bank. [S1.4]");
    expect(guide).toContain("### Flooding\n\nWater rises.");
    expect(guide).toContain("1. Why?\n   - Answer: Rain. [S2.9]");
    const faq = artifactToMarkdown(artifact("faq", "FAQ", { items: [{ question: "What?", answer: "This.", citations: [1] }] }));
    expect(faq).toContain("# FAQ\n\n## What?\n\nThis. [S1.4]");
  });

  it("writes flashcards and discussion questions", () => {
    const cards = artifactToMarkdown(artifact("flashcards", "Flashcards", { cards: [{ front: "Faction", back: "A group.", citations: [1] }] }));
    expect(cards).toContain("- **Faction**: A group. [S1.4]");
    const discussion = artifactToMarkdown(artifact("discussion", "Discussion questions", { groups: [{ heading: "Power", questions: [{ question: "Who rules?", draws_on: "The charter.", citations: [2] }] }, { heading: "Law", questions: [{ question: "Why obey?", draws_on: "The oath.", citations: [] }] }] }));
    expect(discussion).toContain("## Power\n\n1. Who rules?\n   - Draws on: The charter. [S2.9]");
    expect(discussion).toContain("## Law\n\n2. Why obey?");
  });
});
