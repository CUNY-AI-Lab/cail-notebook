import { memo, useLayoutEffect, useMemo, useRef, type MouseEvent } from "react";
import type { Citation } from "../../../shared/types";
import { patchAppend, renderBlocks } from "./render";

/**
 * One block of an answer. Its HTML comes from markdown-it with raw HTML off, so it is safe to
 * insert. React owns the empty element; its content is brought up to date by appending, so text
 * already on screen is never re-created (a selection survives, a new chip animates once).
 */
const Block = memo(function Block({ html }: { html: string }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (el.current) patchAppend(el.current, html);
  }, [html]);
  return <div className="answer-block" ref={el} />;
});

/**
 * An assistant answer rendered from Markdown, block by block (blocks end at blank lines). While it
 * streams only the last block changes; finished blocks are rendered once. Chip buttons are handled
 * by one delegated click listener.
 */
export function AnswerView({
  content,
  citations,
  onCite,
  markUncited = true,
  streaming = false,
}: {
  content: string;
  citations: Citation[];
  onCite: (citation: Citation) => void;
  markUncited?: boolean;
  streaming?: boolean;
}) {
  const blocks = useMemo(() => renderBlocks(content, citations, { markUncited: markUncited && !streaming }), [content, citations, markUncited, streaming]);
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const chip = (event.target as HTMLElement).closest<HTMLButtonElement>("button.chip");
    if (!chip) return;
    const citation = citations.find((c) => c.marker === Number(chip.dataset.cite));
    if (citation) onCite(citation);
  };
  return (
    <div className="answer prose" onClick={onClick}>
      {blocks.map((block, index) => (
        <Block key={index} html={block.html} />
      ))}
    </div>
  );
}
