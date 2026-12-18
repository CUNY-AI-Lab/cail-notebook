// The shape of what is coming, shown only if it is slow to come (after 150 ms), so a quick load
// never flashes. A screen reader hears the label once, as a status, not the shapes.
import { useEffect, useState, type ReactNode } from "react";

export const SKELETON_DELAY_MS = 150;

/** True once SKELETON_DELAY_MS have passed since mount. */
export function useDelayed(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return shown;
}

export function Skeleton({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const shown = useDelayed();
  return (
    <div className={`pane-skeleton${className ? ` ${className}` : ""}`} role="group" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}…
      </span>
      {shown ? (
        <div className="skeleton-shapes" aria-hidden="true">
          {children}
        </div>
      ) : null}
    </div>
  );
}
