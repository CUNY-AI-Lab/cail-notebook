import { useMemo, type MouseEvent } from "react";
import type { Citation } from "../../../shared/types";
import { renderAnswer } from "./render";

/**
 * An assistant answer rendered from Markdown. The HTML comes from markdown-it with raw HTML off, so
 * it is safe to insert; chip buttons are handled by one delegated click listener.
 */
export function AnswerView({ content, citations, onCite, markUncited = true }: { content: string; citations: Citation[]; onCite: (citation: Citation) => void; markUncited?: boolean }) {
  const html = useMemo(() => renderAnswer(content, citations, { markUncited }), [content, citations, markUncited]);
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const chip = (event.target as HTMLElement).closest<HTMLButtonElement>("button.chip");
    if (!chip) return;
    const citation = citations.find((c) => c.marker === Number(chip.dataset.cite));
    if (citation) onCite(citation);
  };
  return <div className="answer prose" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
