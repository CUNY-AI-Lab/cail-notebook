import { afterEach, describe, expect, it, vi } from "vitest";
import { flip, flyFrom, reducedMotion, viewTransition } from "./motion";

const media = (reduce: boolean) =>
  vi.fn((query: string) => ({ matches: reduce && query.includes("reduce"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);

afterEach(() => {
  vi.unstubAllGlobals();
  delete (document as { startViewTransition?: unknown }).startViewTransition;
});

describe("motion", () => {
  it("reports reduced motion from the media query", () => {
    vi.stubGlobal("matchMedia", media(true));
    expect(reducedMotion()).toBe(true);
    vi.stubGlobal("matchMedia", media(false));
    expect(reducedMotion()).toBe(false);
  });

  it("viewTransition runs the change at once when the API is missing", async () => {
    vi.stubGlobal("matchMedia", media(false));
    const change = vi.fn();
    const done = viewTransition(change);
    expect(change).toHaveBeenCalledTimes(1);
    await done;
  });

  it("viewTransition skips the API when motion is reduced", () => {
    vi.stubGlobal("matchMedia", media(true));
    const start = vi.fn();
    (document as { startViewTransition?: unknown }).startViewTransition = start;
    const change = vi.fn();
    void viewTransition(change);
    expect(change).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("viewTransition uses the API when it exists and motion is allowed", async () => {
    vi.stubGlobal("matchMedia", media(false));
    const start = vi.fn((update: () => void) => {
      update();
      return { finished: Promise.resolve() };
    });
    (document as { startViewTransition?: unknown }).startViewTransition = start;
    const change = vi.fn();
    await viewTransition(change);
    expect(start).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("flip and flyFrom do not throw where element.animate is missing", () => {
    vi.stubGlobal("matchMedia", media(false));
    const list = document.createElement("ul");
    document.body.append(list);
    const change = vi.fn(() => list.append(document.createElement("li")));
    expect(() => flip(list, change)).not.toThrow();
    expect(change).toHaveBeenCalledTimes(1);
    expect(list.children).toHaveLength(1);
    expect(flyFrom(list.firstElementChild, new DOMRect(0, 0, 10, 10))).toBeNull();
    list.remove();
  });
});
