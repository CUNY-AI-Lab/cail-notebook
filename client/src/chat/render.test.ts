import { describe, expect, it } from "vitest";
import type { Citation } from "../../../shared/types";
import { chipsToIds, paragraphLines, patchAppend, renderAnswer, renderBlocks, renderMarkdown, splitBlocks } from "./render";
import { renderNote } from "./render";

const citation = (marker: number, id: string, page: string | null = "7"): Citation => ({ marker, id, source_id: "s", source_n: Number(id.slice(1).split(".")[0]), source_title: "Smith 2019", page, seq: Number(id.split(".")[1]) });

function dom(html: string): HTMLElement {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
}

describe("answer rendering", () => {
  it("turns [[cite:n]] into a button labelled for citation n", () => {
    const root = dom(renderAnswer("The river flooded in 1903 [[cite:2]].", [citation(2, "S2.14")]));
    const chip = root.querySelector("button.chip") as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.type).toBe("button");
    expect(chip.dataset.cite).toBe("2");
    expect(chip.textContent).toBe("2");
    expect(chip.getAttribute("aria-label")).toBe("Citation 2: S2 Smith 2019, page 7");
  });

  it("labels a chip whose citation has not arrived yet", () => {
    const chip = dom(renderAnswer("Text [[cite:5]]", [])).querySelector("button.chip");
    expect(chip?.getAttribute("aria-label")).toBe("Citation 5");
  });

  it("drops a [[nosource]] mark from a heading, and marks no heading as uncited", () => {
    const root = dom(renderAnswer("## Accessing OneRF after setup [[nosource]]\n\n**Signing in**\n\nSign in with your CUNY login [[cite:1]].", [citation(1, "S1.2")], { markUncited: true }));
    expect(root.querySelector("h2")?.textContent).toBe("Accessing OneRF after setup");
    expect(root.querySelector(".nosource")).toBeNull();
    expect(root.querySelector(".uncited-mark")).toBeNull();
  });

  it("marks [[nosource]]", () => {
    const mark = dom(renderAnswer("The sources do not say. [[nosource]]", [])).querySelector(".nosource");
    expect(mark?.textContent).toBe("not in sources");
  });

  it("moves a mid-sentence [[nosource]] to the end of its paragraph, once, with no uncited mark", () => {
    const root = dom(renderAnswer("The sources [[nosource]] do not say when the dam was built. [[nosource]]\n\nThey cover the flood [[cite:1]].", [citation(1, "S1.2")], { markUncited: true }));
    const [first, second] = Array.from(root.querySelectorAll("p"));
    const marks = first!.querySelectorAll(".nosource");
    expect(marks).toHaveLength(1);
    expect(first!.lastElementChild?.classList.contains("nosource")).toBe(true);
    expect(first!.textContent).toBe("The sources do not say when the dam was built. not in sources");
    expect(first!.classList.contains("uncited")).toBe(false);
    expect(first!.querySelector(".uncited-mark")).toBeNull();
    expect(second!.querySelector(".nosource")).toBeNull();
  });

  it("escapes HTML in model text", () => {
    const html = renderAnswer('<img src=x onerror="alert(1)"> <script>alert(2)</script> [[cite:1]]', [citation(1, "S1.1")]);
    const root = dom(html);
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("script")).toBeNull();
    expect(root.textContent).toContain("<script>alert(2)</script>");
  });

  it("does not render javascript: or data: links, and opens http(s) links in a new tab", () => {
    const root = dom(renderAnswer("[click](javascript:alert(1)) [data](data:text/html,hi) [ok](https://example.org/a) and https://www.cuny.edu/about", []));
    const links = Array.from(root.querySelectorAll("a"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.org/a", "https://www.cuny.edu/about"]);
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noopener");
    }
    expect(root.innerHTML).not.toMatch(/href="javascript:/u);
    expect(root.textContent).toContain("[click](javascript:alert(1))");
    expect(root.innerHTML).not.toMatch(/href="data:/u);
  });

  it("does not load images", () => {
    expect(dom(renderAnswer("![x](https://example.org/x.png)", [])).querySelector("img")).toBeNull();
  });

  it("marks paragraphs with no citation as uncited", () => {
    const content = "## Findings\n\nThe first claim is supported by the reading [[cite:1]].\n\nThis second claim has no citation at all in it.\n\nNot covered here. [[nosource]]";
    const root = dom(renderAnswer(content, [citation(1, "S1.2")], { markUncited: true }));
    const marks = root.querySelectorAll(".uncited-mark");
    expect(marks).toHaveLength(1);
    expect(marks[0]?.closest("p")?.textContent).toContain("This second claim");
    expect(root.querySelector("p.uncited")?.textContent).toContain("This second claim");
  });

  it("marks an uncited list once, at its last item", () => {
    const content = "Points:\n\n- one point without any source here\n- another point without any source";
    const root = dom(renderAnswer(content, [], { markUncited: true }));
    const marks = root.querySelectorAll(".uncited-mark");
    expect(marks).toHaveLength(1);
    expect(marks[0]?.closest("li")?.textContent).toContain("another point");
  });

  it("maps blank-line paragraphs to source lines", () => {
    expect(paragraphLines("a\n\nb\nc\n\n\nd")).toEqual([[0, 1], [2, 4], [6, 7]]);
  });
});

describe("notes", () => {
  it("writes chips as passage IDs", () => {
    expect(chipsToIds("Claim [[cite:1]][[cite:2]]. Gap [[nosource]] [[cite:9]]", [citation(1, "S2.14"), citation(2, "S5.3")])).toBe("Claim [S2.14][S5.3]. Gap (not in the sources) ");
  });

  it("renders person-written Markdown without raw HTML", () => {
    const root = dom(renderMarkdown("**bold** <b>raw</b>"));
    expect(root.querySelector("strong")?.textContent).toBe("bold");
    expect(root.querySelector("b")).toBeNull();
  });
});

describe("splitBlocks", () => {
  it("cuts at blank lines", () => {
    expect(splitBlocks("One.\n\nTwo [[cite:1]].\n\n\nThree.")).toEqual(["One.", "Two [[cite:1]].", "Three."]);
  });

  it("keeps a fenced code block whole, blank lines and all", () => {
    const fence = "```\nline one\n\nline three\n```";
    expect(splitBlocks(`Before.\n\n${fence}\n\nAfter.`)).toEqual(["Before.", fence, "After."]);
  });

  it("keeps an unfinished fence whole while it streams", () => {
    expect(splitBlocks("Before.\n\n```\ncode\n\nmore")).toEqual(["Before.", "```\ncode\n\nmore"]);
  });

  it("keeps indented continuations and loose lists with what they continue", () => {
    expect(splitBlocks("- one\n\n- two\n\n   more of two\n\nAfter.")).toEqual(["- one\n\n- two\n\n   more of two", "After."]);
    expect(splitBlocks("1. one\n\n2. two\n\nAfter.")).toEqual(["1. one\n\n2. two", "After."]);
  });

  it("gives no blocks for empty text", () => {
    expect(splitBlocks("")).toEqual([]);
    expect(splitBlocks("\n\n")).toEqual([]);
  });
});

describe("renderBlocks", () => {
  it("marks the same paragraphs as uncited as rendering the whole answer does", () => {
    const content = "Cited [[cite:1]].\n\nNot cited at all, a claim.\n\n- a [[cite:1]]\n- b";
    const whole = dom(renderAnswer(content, [citation(1, "S1.4")], { markUncited: true }));
    const parts = dom(renderBlocks(content, [citation(1, "S1.4")], { markUncited: true }).map((b) => b.html).join(""));
    expect(parts.querySelectorAll(".uncited-mark").length).toBe(whole.querySelectorAll(".uncited-mark").length);
    expect(parts.textContent).toBe(whole.textContent);
  });
});

describe("patchAppend", () => {
  it("appends new words to the text node already on screen", () => {
    const el = document.createElement("div");
    patchAppend(el, "<p>The river</p>");
    const text = el.querySelector("p")!.firstChild;
    expect(patchAppend(el, "<p>The river flooded in 1903.</p>")).toBe("appended");
    expect(el.querySelector("p")!.firstChild).toBe(text);
    expect(el.textContent).toBe("The river flooded in 1903.");
  });

  it("inserts a new chip once and leaves the chips before it alone", () => {
    const el = document.createElement("div");
    patchAppend(el, '<p>One <button class="chip" data-cite="1">1</button> and</p>');
    const first = el.querySelector("button");
    expect(patchAppend(el, '<p>One <button class="chip" data-cite="1">1</button> and two <button class="chip" data-cite="2">2</button></p>')).toBe("appended");
    expect(el.querySelector("button")).toBe(first);
    expect(el.querySelectorAll("button")).toHaveLength(2);
  });

  it("replaces the block when the new HTML is not an extension of the old", () => {
    const el = document.createElement("div");
    patchAppend(el, "<p>| a | b |</p>");
    expect(patchAppend(el, "<table><tr><td>a</td><td>b</td></tr></table>")).toBe("replaced");
    expect(el.querySelector("table")).toBeTruthy();
    patchAppend(el, "<p>Word</p>");
    expect(patchAppend(el, "<p>Other</p>")).toBe("replaced");
    expect(el.textContent).toBe("Other");
  });

  it("a note's passage ID becomes a chip only when its source is in the notebook", () => {
    const html = renderNote("See [S2.5] and [S9.1].", [{ n: 2, title: "Federalist <10>" }]);
    expect(html).toContain('<button type="button" class="chip note-chip" data-source-n="2" data-seq="5" aria-label="Open S2, passage 5: Federalist &lt;10&gt;"');
    expect(html).toContain("[S9.1]");
    expect(html.match(/note-chip/gu)).toHaveLength(1);
  });
});
