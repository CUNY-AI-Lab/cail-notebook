import { memo, useLayoutEffect, useMemo, useRef, type FocusEvent, type MouseEvent, type PointerEvent } from "react";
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
  onPreview,
}: {
  content: string;
  citations: Citation[];
  /** A chip was pressed; `chip` is the button, for aria-pressed and the return of focus. */
  onCite: (citation: Citation, chip: HTMLButtonElement) => void;
  markUncited?: boolean;
  streaming?: boolean;
  /** The pointer or focus arrived on a chip, or left it (null). */
  onPreview?: (target: { citation: Citation; chip: HTMLElement } | null, via: "pointer" | "focus", pointerType?: string) => void;
}) {
  const blocks = useMemo(() => renderBlocks(content, citations, { markUncited: markUncited && !streaming }), [content, citations, markUncited, streaming]);
  const chipOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLButtonElement>("button.chip") : null);
  const citationOf = (chip: HTMLElement) => citations.find((c) => c.marker === Number(chip.dataset.cite));
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const chip = chipOf(event.target);
    if (!chip) return;
    const citation = citationOf(chip);
    if (citation) onCite(citation, chip);
  };
  const enter = (chip: HTMLElement | null, via: "pointer" | "focus", pointerType?: string) => {
    const citation = chip ? citationOf(chip) : undefined;
    if (chip && citation) onPreview?.({ citation, chip }, via, pointerType);
  };
  const leave = (from: EventTarget | null, to: EventTarget | null, via: "pointer" | "focus", pointerType?: string) => {
    const chip = chipOf(from);
    if (chip && !(to instanceof Node && chip.contains(to))) onPreview?.(null, via, pointerType);
  };
  return (
    <div
      className="answer prose"
      onClick={onClick}
      onPointerOver={(e: PointerEvent<HTMLDivElement>) => {
        const chip = chipOf(e.target);
        if (chip && !(e.relatedTarget instanceof Node && chip.contains(e.relatedTarget))) enter(chip, "pointer", e.pointerType);
      }}
      onPointerOut={(e: PointerEvent<HTMLDivElement>) => leave(e.target, e.relatedTarget, "pointer", e.pointerType)}
      onFocus={(e: FocusEvent<HTMLDivElement>) => enter(chipOf(e.target), "focus")}
      onBlur={(e: FocusEvent<HTMLDivElement>) => leave(e.target, e.relatedTarget, "focus")}
    >
      {blocks.map((block, index) => (
        <Block key={index} html={block.html} />
      ))}
    </div>
  );
}
