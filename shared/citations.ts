// Citation chips in stored assistant text, shared by the Worker (which writes them) and the client
// (which renders them). The model writes passage IDs like [S2.14]; the Worker replaces each ID it
// supplied that turn with [[cite:n]] and each "not in the sources" mark with [[nosource]].

export const CHIP = /\[\[cite:(\d{1,4})\]\]/gu;
export const NO_SOURCE = "[[nosource]]";

/** Paragraphs of an answer, split on blank lines. */
export function paragraphs(content: string): string[] {
  return content.split(/\n{2,}/u);
}

/**
 * Indexes of paragraphs that state something without any citation: not a heading (a Markdown one,
 * a line set wholly in bold, or a short line with no sentence ending), not a short lead-in line,
 * carrying no chip and no "not in the sources" mark.
 */
export function uncitedParagraphs(content: string): number[] {
  const result: number[] = [];
  paragraphs(content).forEach((paragraph, index) => {
    const text = paragraph.trim();
    if (!text || /^#{1,6}\s/u.test(text)) return;
    if (text.includes("[[cite:") || text.includes(NO_SOURCE)) return;
    const words = text.replace(/[*_`>#-]/gu, " ").split(/\s+/u).filter(Boolean);
    if (words.length < 8 && /[:：]$/u.test(text)) return;
    if (words.length < 4) return;
    if (!text.includes("\n") && (/^(\*\*|__)[^*_].*\1$/u.test(text) || (words.length < 12 && !/[.!?。！？…]["”’)\]*_]*$/u.test(text)))) return;
    result.push(index);
  });
  return result;
}
