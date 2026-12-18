// An accessible modal on the native <dialog>: focus is trapped and Escape closes it.
import { useEffect, useId, useRef, type ReactNode } from "react";

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /** While busy, Escape does not close the dialog (the person cancels with a button). */
  busy?: boolean;
  description?: string;
  /** Where focus goes when the dialog closes, if not the element that had it when it opened. */
  returnFocus?: HTMLElement | null;
  /** A bottom sheet with a handle that can be dragged down to close it (it also closes by button and Escape). */
  grab?: boolean;
}

export function Modal({ title, onClose, children, className, busy = false, description, returnFocus, grab = false }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const returnRef = useRef(returnFocus);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const active = document.activeElement as HTMLElement | null;
    const opener = returnRef.current?.isConnected ? returnRef.current : active;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else dialog.setAttribute("open", "");
    return () => {
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
      opener?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${className ?? ""}`}
      aria-labelledby={titleId}
      {...(description ? { "aria-describedby": descriptionId } : {})}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) closeRef.current();
      }}
    >
      {grab ? (
        <div
          className="sheet-grab"
          aria-hidden="true"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            drag.current = { y: e.clientY, dy: 0 };
          }}
          onPointerMove={(e) => {
            if (!drag.current || !ref.current) return;
            drag.current.dy = Math.max(0, e.clientY - drag.current.y);
            ref.current.style.setProperty("translate", `0 ${drag.current.dy}px`);
          }}
          onPointerUp={() => {
            const dy = drag.current?.dy ?? 0;
            drag.current = null;
            ref.current?.style.removeProperty("translate");
            if (dy > 96 && !busy) closeRef.current();
          }}
          onPointerCancel={() => {
            drag.current = null;
            ref.current?.style.removeProperty("translate");
          }}
        />
      ) : null}
      <div className="modal-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" onClick={() => closeRef.current()} aria-label="Close" disabled={busy}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {description ? <p id={descriptionId} className="modal-description">{description}</p> : null}
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  danger?: boolean;
}

export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onClose, danger = true }: ConfirmProps) {
  return (
    <Modal title={title} onClose={onClose} className="modal-small">
      <div className="confirm-message">{message}</div>
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose} autoFocus>
          Cancel
        </button>
        <button
          type="button"
          className={`button ${danger ? "danger" : "primary"}`}
          onClick={() => {
            void onConfirm();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
