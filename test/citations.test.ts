import { describe, expect, it } from "vitest";
import { chipsToIds, CitationRewriter, type CitationTarget } from "../worker/src/citations";
import { uncitedParagraphs } from "../shared/citations";

const target = (id: string): CitationTarget => {
  const [s, seq] = id.slice(1).split(".");
  return { id, source_id: `src-${s}`, source_n: Number(s), source_title: `Source ${s}`, page: "4", seq: Number(seq) };
};
const supplied = new Map(["S1.2", "S1.3", "S2.10"].map((id) => [id, target(id)]));

function run(chunks: string[]) {
  const r = new CitationRewriter(supplied);
  const out = chunks.map((c) => r.push(c)).join("") + r.flush();
  return { out, r };
}

describe("citation rewriting", () => {
  it("rewrites supplied IDs to numbered chips, reusing numbers", () => {
    const { out, r } = run(["Faction is passion [S1.2]. Majorities [S2.10][S1.2] too."]);
    expect(out).toBe("Faction is passion [[cite:1]]. Majorities [[cite:2]][[cite:1]] too.");
    expect(r.citations.map((c) => [c.marker, c.id])).toEqual([[1, "S1.2"], [2, "S2.10"]]);
  });

  it("drops invented IDs and counts them", () => {
    const { out, r } = run(["Claim [S9.99]. Other [S1.3][S1.4]."]);
    expect(out).toBe("Claim . Other [[cite:1]].");
    expect(r.dropped).toBe(2);
  });

  it("handles a marker split across chunks", () => {
    const { out } = run(["Faction [S", "1.", "2] and ", "[S2", ".10]."]);
    expect(out).toBe("Faction [[cite:1]] and [[cite:2]].");
  });

  it("accepts comma lists and [no-source]", () => {
    const { out } = run(["A [S1.2, S1.3]. The sources do not say [no-source]."]);
    expect(out).toBe("A [[cite:1]][[cite:2]]. The sources do not say [[nosource]].");
  });

  it("a model cannot write chips itself", () => {
    const { out } = run(["Sneaky [[cite:7]] and [[nosource]]"]);
    expect(out).not.toContain("[[cite:7]]");
  });

  it("leaves ordinary brackets alone", () => {
    const { out } = run(["See [1] and [a note] and arr[0]."]);
    expect(out).toBe("See [1] and [a note] and arr[0].");
  });

  it("turns chips back into IDs for history", () => {
    const { out, r } = run(["X [S1.2]. Y [no-source]."]);
    expect(chipsToIds(out, r.citations)).toBe("X [S1.2]. Y [no-source].");
  });

  it("does not mark headings or lead-ins as uncited", () => {
    const answer = [
      "**Accessing OneRF after setup**",
      "Sign in with your CUNY login and open the dashboard [[cite:1]].",
      "Accessing OneRF after setup",
      "### Accessing OneRF after setup",
      "To reset a password, you need:",
      "This sentence claims something about the setup without any citation at all.",
    ].join("\n\n");
    expect(uncitedParagraphs(answer)).toEqual([5]);
  });

  it("finds uncited paragraphs", () => {
    expect(uncitedParagraphs("Cited [[cite:1]].\n\nThis paragraph states a claim without support.\n\nShort:\n\n## Heading\n\nNo source [[nosource]].")).toHaveLength(1);
  });
});
