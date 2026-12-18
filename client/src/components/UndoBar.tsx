// "Removed. Undo" in place of "Are you sure?". The removal shows at once; the request is held
// until the bar goes (about seven seconds, longer while the bar is hovered or focused, WCAG
// 2.2.1), and is sent with keepalive if the page is hidden first. A second removal sends the
// first at once. The bar is a status message with a real button.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export const UNDO_MS = 7000;

export interface Undoable {
  key: string;
  message: string;
  /** Puts the item back on screen. */
  undo: () => void;
  /** Sends the removal. */
  commit: () => Promise<void> | void;
  /** Sends the removal as the page goes away (fetch keepalive). */
  leave: () => void;
}

export function useUndo(): { offer: (item: Undoable) => void; bar: ReactNode } {
  const [item, setItem] = useState<Undoable | null>(null);
  const current = useRef<Undoable | null>(null);
  const timer = useRef<number | null>(null);
  const held = useRef(false);

  const stopTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const settle = useCallback((how: "commit" | "undo" | "leave") => {
    const it = current.current;
    if (!it) return;
    current.current = null;
    stopTimer();
    held.current = false;
    setItem(null);
    if (how === "undo") it.undo();
    else if (how === "leave") it.leave();
    else void it.commit();
  }, []);
  const startTimer = useCallback(() => {
    stopTimer();
    timer.current = window.setTimeout(() => {
      if (!held.current) settle("commit");
    }, UNDO_MS);
  }, [settle]);

  const offer = useCallback(
    (next: Undoable) => {
      settle("commit");
      current.current = next;
      setItem(next);
      startTimer();
    },
    [settle, startTimer],
  );

  useEffect(() => {
    const onLeave = () => settle("leave");
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      // Leaving the notebook inside the app: send what is held now.
      settle("commit");
    };
  }, [settle]);

  const hold = () => {
    held.current = true;
    stopTimer();
  };
  const release = () => {
    held.current = false;
    if (current.current) startTimer();
  };

  const bar = (
    <div className="undo-region">
      {item ? (
        <div
          className="undo-bar"
          role="status"
          onPointerEnter={hold}
          onPointerLeave={release}
          onFocus={hold}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release();
          }}
        >
          <span>{item.message}</span>
          <button type="button" className="text-button" onClick={() => settle("undo")}>
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
  return { offer, bar };
}
