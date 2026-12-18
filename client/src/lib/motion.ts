// Motion on platform APIs only (View Transitions, Web Animations). Every helper degrades to "the
// change still happens, without the animation" where an API is missing (older browsers, jsdom) or
// the person asked for reduced motion. Nothing here injects a style element: the CSP allows none.
import { flushSync } from "react-dom";

export const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";
export const EASE_IN = "cubic-bezier(0.3, 0, 1, 1)";

/** True when the person prefers reduced motion (or the environment cannot tell). */
export function reducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type StartViewTransition = (update: () => void) => { finished: Promise<void> };

/**
 * Runs a DOM change inside a same-document view transition where the browser has them. React state
 * set in `change` is flushed synchronously so the new picture is ready when the browser takes it.
 * Without the API, or with reduced motion, `change` runs at once.
 */
export function viewTransition(change: () => void, rendered?: () => void): Promise<void> {
  const start = (document as Document & { startViewTransition?: StartViewTransition }).startViewTransition;
  const run = () => {
    flushSync(change);
    // The new page is in the DOM now: name its elements for the transition.
    rendered?.();
  };
  if (typeof start !== "function" || reducedMotion()) {
    change();
    return Promise.resolve();
  }
  try {
    return start.call(document, run).finished.catch(() => undefined);
  } catch {
    change();
    return Promise.resolve();
  }
}

function canAnimate(element: Element): element is Element & { animate: Element["animate"] } {
  return typeof (element as Partial<Element>).animate === "function";
}

/** Animates an element if the platform allows it; returns the animation or null. */
export function animate(element: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (!element || reducedMotion() || !canAnimate(element)) return null;
  try {
    return element.animate(keyframes, options);
  } catch {
    return null;
  }
}

/** Remembers where the children of a container are, for a FLIP after the DOM changes. */
export function measure(container: Element | null): Map<Element, DOMRect> {
  const rects = new Map<Element, DOMRect>();
  if (!container) return rects;
  for (const child of Array.from(container.children)) rects.set(child, child.getBoundingClientRect());
  return rects;
}

/**
 * FLIP: children that are new fade and slide in; children that moved glide from where they were.
 * Call with the rectangles from `measure` taken before the change.
 */
export function play(container: Element | null, before: Map<Element, DOMRect>): void {
  if (!container || reducedMotion()) return;
  for (const child of Array.from(container.children)) {
    const was = before.get(child);
    if (!was) {
      animate(child, [{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: EASE_OUT });
      continue;
    }
    const now = child.getBoundingClientRect();
    const dy = was.top - now.top;
    if (Math.abs(dy) > 0.5) animate(child, [{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 300, easing: EASE_OUT });
  }
}

/** FLIP around a synchronous DOM change. */
export function flip(container: Element | null, change: () => void): void {
  const before = measure(container);
  change();
  play(container, before);
}

/** Makes `element` start at `from` (another element's rectangle) and settle where it is. */
export function flyFrom(element: Element | null, from: DOMRect | null): Animation | null {
  if (!element || !from) return null;
  const to = element.getBoundingClientRect();
  if (!to.width || !to.height) return null;
  const transform = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  return animate(
    element,
    [
      { transform, opacity: 0.4, transformOrigin: "top left" },
      { transform: "none", opacity: 1, transformOrigin: "top left" },
    ],
    { duration: 460, easing: EASE_OUT },
  );
}

/** One soft pulse, e.g. when a source becomes ready. */
export function pulse(element: Element | null): void {
  animate(element, [{ transform: "scale(1)" }, { transform: "scale(1.12)" }, { transform: "scale(1)" }], { duration: 500, easing: EASE_OUT });
}
