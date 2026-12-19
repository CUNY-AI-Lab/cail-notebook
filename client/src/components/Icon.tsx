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
  "k-summary": "M5 5h14M5 10h14M5 15h9M5 20h6",
  "k-study_guide": "M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2zM4 19V5M8 7h6",
  "k-faq": "M9 9a3 3 0 1 1 4 2.8c-.6.3-1 .9-1 1.6V15M12 19h.01",
  "k-timeline": "M12 3v18M12 7h5M12 12H7M12 17h5",
  "k-quiz": "M4 4h16v16H4zM8 12l3 3 5-6",
  // Two cards, one behind the other.
  "k-flashcards": "M7 7h13v12H7zM4 4h13v3M4 4v12h3",
  // Two speech bubbles.
  "k-discussion": "M3 4h12v8H8l-4 3v-3H3zM9 15v2h7l4 3v-3h1V9h-3",
  "k-matrix": "M3 4h18v16H3zM3 9h18M3 14.5h18M9 4v16M15 4v16",
  chevron: "M6 9l6 6 6-6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  plus: "M12 5v14M5 12h14",
  notebook: "M6 3h12v18H6zM9 3v18M12 8h4M12 12h4",
  share: "M16 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM10.6 13.5l2.8 3M13.4 6.5l-2.8 3",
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
