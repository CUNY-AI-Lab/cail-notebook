// Line icons drawn inline (no icon font, no extra request). Decorative: the button that holds one
// carries the accessible name.
const PATHS = {
  // A panel with its left side shaded, and the arrow that closes or opens it.
  "panel-left-close": "M4 4h16v16H4zM9 4v16M16 9l-3 3 3 3",
  "panel-left-open": "M4 4h16v16H4zM9 4v16M13 9l3 3-3 3",
  "panel-right-close": "M4 4h16v16H4zM15 4v16M8 9l3 3-3 3",
  "panel-right-open": "M4 4h16v16H4zM15 4v16M11 9l-3 3 3 3",
  back: "M15 18l-6-6 6-6",
  sources: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5",
  chat: "M4 5h16v11H9l-5 4z",
  studio: "M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3-5 3 1.4-6.2L4 9l5.8-.7z",
  send: "M12 19V5M6 11l6-6 6 6",
  stop: "M8 8h8v8H8z",
  down: "M12 5v14M6 13l6 6 6-6",
  upload: "M12 16V4M7 9l5-5 5 5M5 20h14",
  paste: "M9 4h6v3H9zM7 5H5v15h14V5h-2M8 12h8M8 16h5",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
