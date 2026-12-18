// FLIP for a list React renders: after each change, rows that are new fade and slide in, and rows
// that moved glide from where they were. Positions are offsets inside the list, so scrolling the
// pane between renders does not count as movement. Nothing moves under reduced motion.
import { useLayoutEffect, useRef, type RefObject } from "react";
import { animate, EASE_OUT, reducedMotion } from "./motion";

export function useFlipList(ref: RefObject<HTMLElement | null>, key: unknown): void {
  const last = useRef<Map<Element, number> | null>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const now = new Map<Element, number>();
    for (const child of Array.from(list.children)) now.set(child, (child as HTMLElement).offsetTop);
    const before = last.current;
    last.current = now;
    if (!before || reducedMotion()) return;
    for (const [child, top] of now) {
      const was = before.get(child);
      if (was === undefined) animate(child, [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: EASE_OUT });
      else if (Math.abs(was - top) > 0.5) animate(child, [{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: 300, easing: EASE_OUT });
    }
  }, [ref, key]);
}
