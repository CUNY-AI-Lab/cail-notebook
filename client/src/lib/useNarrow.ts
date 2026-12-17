import { useEffect, useState } from "react";

const QUERY = "(max-width: 899px)";

/** True below 900 px, where the notebook's three panes become tabs. */
export function useNarrow(): boolean {
  const media = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;
  const [narrow, setNarrow] = useState(() => media?.matches ?? false);
  useEffect(() => {
    if (!media) return;
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [media]);
  return narrow;
}
