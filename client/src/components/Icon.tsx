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
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
