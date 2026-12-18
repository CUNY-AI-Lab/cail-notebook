// A window splitter between two panes (the W3C ARIA pattern): drag it, or focus it and use the
// arrow keys (24 px a press), Home and End (the limits), Enter (collapse and restore). A double
// click goes back to the default width. While a drag is under way the width is shown through
// `onPreview` (a CSS custom property, set without a React render) and saved once, on release.
import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Side } from "../lib/usePaneSizes";

const STEP = 24;

type Props = {
  side: Side;
  label: string;
  controls: string;
  value: number;
  min: number;
  max: number;
  collapsed: boolean;
  onChange: (width: number) => void;
  onToggle: () => void;
  onReset: () => void;
  onPreview?: (width: number | null) => void;
};

export function Splitter({ side, label, controls, value, min, max, collapsed, onChange, onToggle, onReset, onPreview }: Props) {
  const drag = useRef<{ x: number; width: number; last: number } | null>(null);
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));
  // Moving the splitter right widens the left pane and narrows the right one.
  const toWidth = (dx: number) => clamp((drag.current?.width ?? value) + (side === "left" ? dx : -dx));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onToggle();
      return;
    }
    if (collapsed) return;
    let next: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const dx = event.key === "ArrowRight" ? STEP : -STEP;
      next = clamp(value + (side === "left" ? dx : -dx));
    } else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    onChange(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || collapsed) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    drag.current = { x: event.clientX, width: value, last: value };
    onPreview?.(value);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const width = toWidth(event.clientX - drag.current.x);
    if (width === drag.current.last) return;
    drag.current.last = width;
    onPreview?.(width);
  };
  const end = () => {
    if (!drag.current) return;
    const { last, width } = drag.current;
    drag.current = null;
    onPreview?.(null);
    if (last !== width) onChange(last);
  };

  return (
    <div
      className={`splitter splitter-${side}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={collapsed ? "Collapsed" : `${value} pixels`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
    />
  );
}
