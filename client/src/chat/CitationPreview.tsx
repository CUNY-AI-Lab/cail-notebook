// A small card that previews a citation: the source, the page and the start of the passage. It is
// shown 140 ms after the pointer rests on a chip or keyboard focus reaches it, and meets WCAG 1.4.13:
// the pointer can move onto the card without it closing, Escape dismisses it without moving focus,
// and it stays until the pointer or focus leaves. It is tied to the chip with aria-describedby.
// Not shown for touch, where a tap goes straight to the reader.
import { authoredLabel } from "../lib/citeLabel";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Citation } from "../../../shared/types";
import { useNotebook } from "../pages/notebookContext";
import { passageText, windowAround } from "../lib/sourceWindows";

export const PREVIEW_DELAY = 140;
const HIDE_DELAY = 160;
const MAX_CHARS = 280;

export interface PreviewTarget {
  citation: Citation;
  chip: HTMLElement;
}

/** Hover and focus handling for the chips in a conversation; returns the target to preview. */
export function useCitationPreview() {
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const lastPointer = useRef<string>("mouse");

  const clear = () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    showTimer.current = hideTimer.current = null;
  };
  const show = (next: PreviewTarget) => {
    clear();
    showTimer.current = window.setTimeout(() => setTarget(next), PREVIEW_DELAY);
  };
  const hideSoon = () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    showTimer.current = null;
    if (hideTimer.current === null) hideTimer.current = window.setTimeout(() => setTarget(null), HIDE_DELAY);
  };
  const hideNow = () => {
    clear();
    setTarget(null);
  };
  useEffect(() => clear, []);

  return {
    target,
    /** From the answer: the pointer or focus arrived on a chip (null: it left). */
    onChip: (next: PreviewTarget | null, via: "pointer" | "focus", pointerType?: string) => {
      if (pointerType) lastPointer.current = pointerType;
      if (!next) return hideSoon();
      if ((via === "pointer" && pointerType === "touch") || (via === "focus" && lastPointer.current === "touch")) return;
      show(next);
    },
    keep: () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    },
    hideSoon,
    hideNow,
    notePointer: (type: string) => {
      lastPointer.current = type;
    },
  };
}

export function CitationPreview({ target, onEnter, onLeave, onDismiss }: { target: PreviewTarget; onEnter: () => void; onLeave: () => void; onDismiss: () => void }) {
  const { notebookId, sources } = useNotebook();
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const { citation, chip } = target;
  const source = sources.find((s) => s.id === citation.source_id);
  const unit = source?.kind === "transcript" ? "At" : source?.kind === "pptx" ? "Slide" : "Page";

  useEffect(() => {
    let live = true;
    setText(undefined);
    windowAround(notebookId, citation.source_id, citation.seq).then(
      (w) => live && setText(passageText(w, citation.seq)),
      () => live && setText(null),
    );
    return () => {
      live = false;
    };
  }, [notebookId, citation.source_id, citation.seq]);

  // Tie the chip to the card for assistive technology while it is shown.
  useEffect(() => {
    chip.setAttribute("aria-describedby", id);
    return () => chip.removeAttribute("aria-describedby");
  }, [chip, id]);

  // Escape dismisses the card, and only the card (it runs before the reader's own Escape).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onDismiss();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onDismiss]);

  // Above the chip when there is room, otherwise below; kept inside the window.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const r = chip.getBoundingClientRect();
    const w = el.offsetWidth || 320;
    const h = el.offsetHeight || 120;
    const gap = 8;
    const top = r.top - h - gap >= 8 ? r.top - h - gap : r.bottom + gap;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    setPlace({ top, left });
  }, [chip, text]);

  const excerpt = text && text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS).replace(/\s+\S*$/u, "")}…` : text;
  return (
    <div
      ref={card}
      id={id}
      role="tooltip"
      className={`preview${place ? " preview-placed" : ""}`}
      style={place ? { top: `${place.top}px`, left: `${place.left}px` } : undefined}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <p className="preview-source">
        S{citation.source_n} · {authoredLabel(citation.source_id) ? `${authoredLabel(citation.source_id)}, ${citation.source_title}` : citation.source_title}
      </p>
      {citation.page ? (
        <p className="preview-page">
          {unit} {citation.page}
        </p>
      ) : null}
      <p className="preview-text">{excerpt === undefined ? "Loading the passage…" : (excerpt ?? "Select the number to read the passage.")}</p>
    </div>
  );
}
