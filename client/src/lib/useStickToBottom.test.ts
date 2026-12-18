import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useStickToBottom } from "./useStickToBottom";

/** A scroll box whose content is `height` px tall in a 300 px window (jsdom does no layout). */
function box(height: number) {
  const el = document.createElement("div");
  let top = 0;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 300 });
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(el, "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = Math.max(0, Math.min(v, height - 300))) });
  document.body.append(el);
  return { el, grow: (by: number) => (height += by) };
}

describe("useStickToBottom", () => {
  it("follows new content while the reader is at the end", () => {
    const { el, grow } = box(1000);
    const { result } = renderHook(() => useStickToBottom());
    act(() => result.current.ref(el));
    act(() => result.current.follow());
    expect(el.scrollTop).toBe(700);
    grow(200);
    act(() => result.current.follow());
    expect(el.scrollTop).toBe(900);
    expect(result.current.pinned).toBe(true);
  });

  it("stops following when the reader scrolls up, and offers to jump back", () => {
    const { el, grow } = box(1000);
    const { result } = renderHook(() => useStickToBottom());
    act(() => result.current.ref(el));
    act(() => result.current.follow());
    act(() => {
      el.scrollTop = 200;
      el.dispatchEvent(new Event("scroll"));
    });
    expect(result.current.pinned).toBe(false);
    grow(400);
    act(() => result.current.follow());
    expect(el.scrollTop).toBe(200);
    act(() => result.current.jump());
    expect(el.scrollTop).toBe(1100);
    expect(result.current.pinned).toBe(true);
  });

  it("counts as at the end within 56 px of it", () => {
    const { el } = box(1000);
    const { result } = renderHook(() => useStickToBottom());
    act(() => result.current.ref(el));
    act(() => {
      el.scrollTop = 650;
      el.dispatchEvent(new Event("scroll"));
    });
    expect(result.current.pinned).toBe(true);
  });
});
