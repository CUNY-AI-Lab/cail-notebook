import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { clearNotebookCache } from "./lib/notebookCache";
import { clearWindows } from "./lib/sourceWindows";

// jsdom lacks matchMedia; components ask it for the phone breakpoint and for reduced motion.
// The default answers "no" to every query: a wide screen with motion allowed. `element.animate`,
// `startViewTransition` and the Popover API stay missing, so the code paths without them are tested.
if (typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }),
  });
}

afterEach(() => {
  cleanup();
  clearWindows();
  clearNotebookCache();
  sessionStorage.clear();
  localStorage.clear();
});
