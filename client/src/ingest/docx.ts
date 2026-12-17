// Word (.docx) files: mammoth turns the document into simple HTML in the browser, and that HTML
// becomes plain text with Markdown headings ("# ", "## ") so passage splitting keeps the sections.

/** Simple HTML (headings, paragraphs, lists, tables) → text with Markdown headings. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const blocks: string[] = [];
  const inline = (node: Element) => (node.textContent ?? "").replace(/\s+/gu, " ").trim();
  const walk = (parent: Element, depth: number) => {
    for (const node of Array.from(parent.children)) {
      const tag = node.tagName.toLowerCase();
      if (/^h[1-6]$/u.test(tag)) {
        const text = inline(node);
        if (text) blocks.push(`${"#".repeat(Number(tag[1]))} ${text}`);
      } else if (tag === "p") {
        const text = inline(node);
        if (text) blocks.push(text);
      } else if (tag === "ul" || tag === "ol") {
        const items: string[] = [];
        Array.from(node.children).forEach((li, index) => {
          if (li.tagName.toLowerCase() !== "li") return;
          // Nested lists are flattened into the item's own line.
          const text = inline(li);
          if (text) items.push(`${"  ".repeat(depth)}${tag === "ol" ? `${index + 1}.` : "-"} ${text}`);
        });
        if (items.length) blocks.push(items.join("\n"));
      } else if (tag === "table") {
        const rows = Array.from(node.querySelectorAll("tr"))
          .map((tr) => Array.from(tr.children).map((cell) => inline(cell)).join(" | "))
          .filter((row) => row.replace(/[|\s]/gu, ""));
        if (rows.length) blocks.push(rows.join("\n"));
      } else if (tag === "blockquote" || tag === "div" || tag === "section") {
        walk(node, depth);
      } else {
        const text = inline(node);
        if (text) blocks.push(text);
      }
    }
  };
  walk(doc.body, 0);
  return blocks.join("\n\n");
}

/** Reads a .docx file's text. mammoth is loaded only when a Word file is added. */
export async function readDocx(buffer: ArrayBuffer): Promise<string> {
  type Convert = (input: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }>;
  // mammoth is CommonJS: depending on the bundler's interop its API is the module or its default.
  const mod = (await import("mammoth")) as unknown as { convertToHtml?: Convert; default?: { convertToHtml?: Convert } };
  const convert = mod.convertToHtml ?? mod.default?.convertToHtml;
  if (!convert) throw new Error("The Word reader could not be loaded. Reload the page and try again.");
  const result = await convert({ arrayBuffer: buffer });
  return htmlToText(result.value);
}
