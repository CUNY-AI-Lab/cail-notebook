// Follow-the-end for a scrolling conversation. While the reader is within 56 px of the end, new
// content keeps them there; once they scroll up, nothing moves them, and `pinned` turns false so
// the page can offer a "Latest" button. jump() goes back to the end and follows again.
import { useCallback, useRef, useState } from "react";
import { reducedMotion } from "./motion";

const THRESHOLD = 56;

export function useStickToBottom() {
  const box = useRef<HTMLElement | null>(null);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);
  const detach = useRef<(() => void) | null>(null);

  const setPin = (value: boolean) => {
    pinnedRef.current = value;
    setPinned(value);
  };

  /** Callback ref for the scrolling element. */
  const ref = useCallback((el: HTMLElement | null) => {
    detach.current?.();
    detach.current = null;
    box.current = el;
    if (!el) return;
    const onScroll = () => {
      const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD;
      if (atEnd !== pinnedRef.current) setPin(atEnd);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    detach.current = () => el.removeEventListener("scroll", onScroll);
  }, []);

  /** Call after content changes: keeps the end in view if the reader was there. */
  const follow = useCallback(() => {
    const el = box.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, []);

  /** Back to the end, following again. */
  const jump = useCallback(() => {
    const el = box.current;
    setPin(true);
    if (!el) return;
    if (typeof el.scrollTo === "function" && !reducedMotion()) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
  }, []);

  return { ref, pinned, follow, jump };
}
