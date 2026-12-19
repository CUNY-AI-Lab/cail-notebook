// Fixes from the independent review of plan-4 (December 19, 2026): inputs that grew faster than linear.
import { describe, expect, it } from "vitest";
import { MarkupGuard, hasToolMarkup } from "../worker/src/gateway/tool-markup";
import { closedPrefixes } from "../worker/src/artifacts/json";
import { cleanDoi } from "../worker/src/crossref";
import { focusHash } from "../worker/src/artifacts/evidence";

const timed = (fn: () => void) => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

describe("review fixes", () => {
  it("the markup guard stays fast on '<' followed by a long run of whitespace", () => {
    const ms = timed(() => {
      const g = new MarkupGuard();
      let out = g.push("Text <");
      const run = " \n".repeat(4_000);
      for (let at = 0; at < run.length; at += 16) out += g.push(run.slice(at, at + 16));
      out += g.flush();
      expect(out.length).toBe(6 + run.length);
    });
    expect(ms).toBeLessThan(200);
    expect(timed(() => hasToolMarkup("<" + " ".repeat(50_000) + "x"))).toBeLessThan(50);
    // Still caught with some spacing.
    expect(hasToolMarkup("< /\uFF5CDSML\uFF5C invoke>")).toBe(true);
  });

  it("recovering a cut-off reply tries only the last cuts", () => {
    const text = '{"items":[' + "[],".repeat(8_000);
    expect(timed(() => [...closedPrefixes(text)])).toBeLessThan(1_000);
  });

  it("a DOI with a long tail of punctuation is cleaned in linear time", () => {
    expect(timed(() => cleanDoi("10.1000/abc" + ".".repeat(30_000)))).toBeLessThan(50);
    expect(cleanDoi("https://doi.org/10.1080/0740770X.2012.720826.")).toBe("10.1080/0740770x.2012.720826");
  });

  it("a focus is salted with who asked; no focus stays empty", async () => {
    expect(await focusHash("labour", "a")).not.toBe(await focusHash("labour", "b"));
    expect(await focusHash("Labour ", "a")).toBe(await focusHash("labour", "a"));
    expect(await focusHash("", "a")).toBe("");
  });
});
