import { describe, expect, it } from "vitest";
import { htmlToText } from "./docx";

describe("Word HTML to text", () => {
  it("keeps headings as Markdown and separates blocks with blank lines", () => {
    const html = "<h1>Title</h1><p>First   paragraph.</p><h2>Part <strong>two</strong></h2><ul><li>one</li><li>two</li></ul><ol><li>a</li></ol><table><tr><td>x</td><td>y</td></tr></table><p></p>";
    expect(htmlToText(html)).toBe("# Title\n\nFirst paragraph.\n\n## Part two\n\n- one\n- two\n\n1. a\n\nx | y");
  });
});
