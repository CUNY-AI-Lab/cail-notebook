import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fitPanes, PANES, PANE_STORAGE_KEY, usePaneSizes } from "./usePaneSizes";

describe("usePaneSizes", () => {
  it("starts from the defaults", () => {
    const { result } = renderHook(() => usePaneSizes());
    expect(result.current.sizes).toEqual({ left: PANES.left.initial, right: PANES.right.initial, leftCollapsed: false, rightCollapsed: false });
  });

  it("restores sizes and collapsed panes from storage, clamped to the limits", () => {
    localStorage.setItem(PANE_STORAGE_KEY, JSON.stringify({ left: 9999, right: 300, leftCollapsed: false, rightCollapsed: true }));
    const { result } = renderHook(() => usePaneSizes());
    expect(result.current.sizes).toEqual({ left: PANES.left.max, right: 300, leftCollapsed: false, rightCollapsed: true });
  });

  it("ignores a damaged stored value", () => {
    localStorage.setItem(PANE_STORAGE_KEY, "{not json");
    const { result } = renderHook(() => usePaneSizes());
    expect(result.current.sizes.left).toBe(PANES.left.initial);
  });

  it("saves a change, a collapse and a reset", () => {
    const { result } = renderHook(() => usePaneSizes());
    act(() => result.current.resize("left", 400));
    act(() => result.current.toggle("right"));
    expect(JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) ?? "{}")).toEqual({ left: 400, right: PANES.right.initial, leftCollapsed: false, rightCollapsed: true });
    act(() => result.current.reset("left"));
    expect(result.current.sizes.left).toBe(PANES.left.initial);
  });
});

describe("fitPanes", () => {
  const open = { left: 500, right: 600, leftCollapsed: false, rightCollapsed: false };

  it("keeps the remembered widths when there is room", () => {
    expect(fitPanes(open, 2400)).toEqual({ left: 500, right: 600, leftRail: false, rightRail: false });
  });

  it("never lets the conversation fall under 420 px", () => {
    const fit = fitPanes(open, 1300);
    expect(1300 - fit.left - fit.right - 2 * PANES.gutter).toBeGreaterThanOrEqual(PANES.centreMin);
  });

  it("shows a side pane as a rail when even its smallest width leaves too little room", () => {
    const fit = fitPanes(open, 880);
    expect(fit.rightRail).toBe(true);
    expect(880 - fit.left - fit.right - 2 * PANES.gutter).toBeGreaterThanOrEqual(PANES.centreMin);
  });

  it("gives a collapsed pane the rail's width", () => {
    expect(fitPanes({ ...open, leftCollapsed: true }, 2400).left).toBe(PANES.rail);
  });
});
