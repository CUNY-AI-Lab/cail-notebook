import { describe, expect, it } from "vitest";
import type { Citation } from "../../../shared/types";
import { chipsToIds, paragraphLines, renderAnswer, renderMarkdown } from "./render";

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

  it("marks [[nosource]]", () => {
    const mark = dom(renderAnswer("The sources do not say. [[nosource]]", [])).querySelector(".nosource");
    expect(mark?.textContent).toBe("not in sources");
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
