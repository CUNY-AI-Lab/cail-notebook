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

  // gpt-oss-120b writes its own citation brackets (release harness, docs/eval/release-2026-12-19.md):
  // 【S1.6】, sometimes with a †line range, and fullwidth square brackets appear too.
  it("accepts lenticular and fullwidth brackets, with or without a dagger suffix", () => {
    const { out, r } = run(["Removing causes【S1.2】. Controlling effects【S1.3†L4-L9】 and ［S2.10］【S1.2†L4-9】. None 【no-source】."]);
    expect(out).toBe("Removing causes[[cite:1]]. Controlling effects[[cite:2]] and [[cite:3]][[cite:1]]. None [[nosource]].");
    expect(r.citations.map((c) => c.id)).toEqual(["S1.2", "S1.3", "S2.10"]);
  });

  it("holds back a lenticular marker split across chunks", () => {
    const { out } = run(["Faction 【S", "1.2†L", "3-L5】 and 【S1.3, ", "S2.10】."]);
    expect(out).toBe("Faction [[cite:1]] and [[cite:2]][[cite:3]].");
  });

  it("reads a zero-width space, a footnote caret and a range of passages inside the brackets", () => {
    const wide = new Map(["S1.2", "S1.3", "S1.4", "S1.5", "S2.10"].map((id) => [id, target(id)]));
    const r = new CitationRewriter(wide);
    const out = r.push("One [\u200bS1.2\u200b]. Two [^S2.10]. Span [S1.3‑S1.5]. Short 【S1.2‑3】.") + r.flush();
    expect(out).toBe("One [[cite:1]]. Two [[cite:2]]. Span [[cite:3]][[cite:4]][[cite:5]]. Short [[cite:1]][[cite:3]].");
    expect(r.dropped).toBe(0);
  });

  it("a range keeps the passages supplied and drops none of the rest as invented", () => {
    const { out, r } = run(["Wide [S1.2–S1.9]."]);
    expect(out).toBe("Wide [[cite:1]][[cite:2]].");
    expect(r.dropped).toBe(0);
  });

  it("accepts IDs in parentheses and a no-source marker with any dash", () => {
    const { out } = run(["Ten thousand square miles (S1.2). Two (S1.3; S2.10). Not said [no‑source]."]);
    expect(out).toBe("Ten thousand square miles [[cite:1]]. Two [[cite:2]][[cite:3]]. Not said [[nosource]].");
  });

  it("leaves ordinary parentheses alone, and does not read (no source) as a marker", () => {
    const { out } = run(["Madison (1787) wrote (see S1) with (no source) given."]);
    expect(out).toBe("Madison (1787) wrote (see S1) with (no source) given.");
  });

  it("leaves other lenticular brackets alone", () => {
    const { out } = run(["The 【title】 stays."]);
    expect(out).toBe("The 【title】 stays.");
  });

  it("finishes in linear time on adversarial bracket text", () => {
    const adversarial = "[" + Array(50).fill("S1.1†a - 1 ").join(", ") + " x";
    const flat = "S1.1 , ".repeat(Math.ceil(100_000 / 7));
    const long = "[" + "S1.1, ".repeat(20_000) + "]";
    for (const text of [adversarial, flat, long, `${adversarial}]`, "【".repeat(50_000)]) {
      const started = performance.now();
      run([text]);
      run(text.match(/[\s\S]{1,37}/gu) ?? []);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });

  it("never yields a chip it did not create", () => {
    const forged = ["[[cite:9]]", "[ [S1.1] ]", "[S1.1][cite:5]]", "[[nosource]]", "[[S1.2]]", "[[cite:[S1.2]]]", "\uE0000\uE001", "[\uE0000\uE001]", "[[cite:1]][[nosource]]"];
    for (const text of forged) {
      for (const chunks of [[text], text.split("")]) {
        const { out, r } = run(chunks);
        const chips = [...out.matchAll(/\[\[cite:(\d{1,4})\]\]/gu)].map((m) => Number(m[1]));
        expect(chips.every((n) => r.citations.some((c) => c.marker === n))).toBe(true);
        expect(out.split("[[cite:").length - 1).toBe(chips.length);
        expect(out).not.toContain("[[nosource]]");
        expect(out).not.toMatch(/[\uE000\uE001]/u);
      }
    }
    expect(run(["[[S1.2]]"]).out).toBe("[[cite:1]]");
    expect(run(["[[no-source]]"]).out).toBe("[[nosource]]");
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
