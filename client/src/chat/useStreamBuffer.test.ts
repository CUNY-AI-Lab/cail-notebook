import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStreamBuffer } from "./useStreamBuffer";

let frames: FrameRequestCallback[] = [];
const runFrame = () => {
  const due = frames;
  frames = [];
  act(() => due.forEach((f) => f(performance.now())));
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("useStreamBuffer", () => {
  it("turns ten pushes in one frame into one render, in order", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useStreamBuffer();
    });
    const before = renders;
    act(() => {
      for (let i = 0; i < 10; i++) result.current.push(`w${i} `);
    });
    expect(renders).toBe(before);
    expect(frames).toHaveLength(1);
    runFrame();
    expect(renders).toBe(before + 1);
    expect(result.current.text.startsWith("w0 ")).toBe(true);
    while (frames.length) runFrame();
    expect(result.current.text).toBe("w0 w1 w2 w3 w4 w5 w6 w7 w8 w9 ");
  });

  it("reveals faster when it falls behind, so it never lags far", () => {
    const { result } = renderHook(() => useStreamBuffer());
    act(() => result.current.push(Array.from({ length: 200 }, (_, i) => `w${i} `).join("")));
    runFrame();
    // 200 words queued: a frame moves ceil(200 / 10) = 20 of them.
    expect(result.current.text.split(" ").filter(Boolean)).toHaveLength(20);
  });

  it("flushes everything at once when the answer is done", () => {
    const { result } = renderHook(() => useStreamBuffer());
    act(() => result.current.push("one two three four five "));
    act(() => result.current.flush());
    expect(result.current.text).toBe("one two three four five ");
    expect(frames).toHaveLength(0);
  });

  it("shows text at once under reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { result } = renderHook(() => useStreamBuffer());
    act(() => result.current.push("all of it "));
    expect(result.current.text).toBe("all of it ");
  });

  it("starts empty again after a reset", () => {
    const { result } = renderHook(() => useStreamBuffer());
    act(() => result.current.push("old "));
    act(() => result.current.reset());
    while (frames.length) runFrame();
    expect(result.current.text).toBe("");
  });
});
