// The notebook's side-pane widths and collapsed flags, remembered in localStorage under one key for
// every notebook. Stored widths are the person's preference; fitPanes() turns them into the widths
// that fit the window now, so a size chosen on a wide monitor never crowds a laptop screen.
import { useCallback, useState } from "react";

export const PANE_STORAGE_KEY = "cail-notebook:panes";

export const PANES = {
  left: { min: 220, max: 520, initial: 304 },
  right: { min: 280, max: 640, initial: 356 },
  /** The conversation never gets narrower than this while both side panes are beside it. */
  centreMin: 420,
  /** A splitter's width, between two panes. */
  gutter: 12,
  /** A collapsed pane's width. */
  rail: 56,
} as const;

export type Side = "left" | "right";
export type PaneSizes = { left: number; right: number; leftCollapsed: boolean; rightCollapsed: boolean };

const clamp = (side: Side, width: number) => Math.round(Math.min(PANES[side].max, Math.max(PANES[side].min, width)));

const defaults = (): PaneSizes => ({ left: PANES.left.initial, right: PANES.right.initial, leftCollapsed: false, rightCollapsed: false });

function read(): PaneSizes {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return defaults();
    const r = raw as Partial<Record<keyof PaneSizes, unknown>>;
    const d = defaults();
    return {
      left: typeof r.left === "number" && Number.isFinite(r.left) ? clamp("left", r.left) : d.left,
      right: typeof r.right === "number" && Number.isFinite(r.right) ? clamp("right", r.right) : d.right,
      leftCollapsed: r.leftCollapsed === true,
      rightCollapsed: r.rightCollapsed === true,
    };
  } catch {
    return defaults();
  }
}

function write(sizes: PaneSizes) {
  try {
    localStorage.setItem(PANE_STORAGE_KEY, JSON.stringify(sizes));
  } catch {
    // Storage full or blocked: the sizes still apply until the page closes.
  }
}

export type FittedPanes = { left: number; right: number; leftRail: boolean; rightRail: boolean };

/** The widths that fit `available` px (the workspace's inner width), keeping the centre ≥ 420 px. */
export function fitPanes(sizes: PaneSizes, available: number): FittedPanes {
  let leftRail = sizes.leftCollapsed;
  let rightRail = sizes.rightCollapsed;
  let left = leftRail ? PANES.rail : sizes.left;
  let right = rightRail ? PANES.rail : sizes.right;
  const room = () => available - 2 * PANES.gutter - left - right - PANES.centreMin;
  // Too little room: shrink the wider side pane first, then the other, down to their minimums.
  for (const side of (right - PANES.right.min >= left - PANES.left.min ? ["right", "left"] : ["left", "right"]) as Side[]) {
    const over = -room();
    if (over <= 0) break;
    if (side === "left" && !leftRail) left = Math.max(PANES.left.min, left - over);
    if (side === "right" && !rightRail) right = Math.max(PANES.right.min, right - over);
  }
  // Still too little: show the studio, then the sources, as a rail.
  if (room() < 0 && !rightRail) {
    rightRail = true;
    right = PANES.rail;
  }
  if (room() < 0 && !leftRail) {
    leftRail = true;
    left = PANES.rail;
  }
  return { left, right, leftRail, rightRail };
}

export function usePaneSizes() {
  const [sizes, setSizes] = useState<PaneSizes>(read);
  const update = useCallback((change: (s: PaneSizes) => PaneSizes) => {
    setSizes((current) => {
      const next = change(current);
      write(next);
      return next;
    });
  }, []);
  const resize = useCallback((side: Side, width: number) => update((s) => ({ ...s, [side]: clamp(side, width), [`${side}Collapsed`]: false })), [update]);
  const toggle = useCallback((side: Side) => update((s) => ({ ...s, [`${side}Collapsed`]: !s[`${side}Collapsed`] })), [update]);
  const reset = useCallback((side: Side) => update((s) => ({ ...s, [side]: PANES[side].initial, [`${side}Collapsed`]: false })), [update]);
  return { sizes, resize, toggle, reset };
}
