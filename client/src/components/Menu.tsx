// A menu button (the W3C APG pattern) on the Popover API: the menu sits in the top layer, so no
// pane's overflow clips it, and a click outside closes it. Arrow keys move between items and
// wrap, Home and End go to the ends, Escape closes and returns focus to the button, Tab closes.
// Where the Popover API is missing (jsdom, old browsers) the menu is shown and hidden by `hidden`.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

const canPopover = () => typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

/** `text`: a visible label on a small secondary button instead of the "⋯" icon button. */
export function Menu({ label, items, icon = "⋯", className, text }: { label: string; items: MenuItem[]; icon?: string; className?: string; text?: string }) {
  const [open, setOpen] = useState<false | "first" | "last">(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const popover = canPopover();

  const itemsOf = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  // Show in the top layer, place under the button (right edges aligned), focus the first or last item.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !open) return;
    if (popover && !el.matches(":popover-open")) el.showPopover();
    const r = button.current?.getBoundingClientRect();
    if (r) {
      const w = el.offsetWidth || 200;
      const h = el.offsetHeight || 0;
      const below = r.bottom + 4;
      const top = below + h > window.innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : below;
      // Placed before the browser paints (a layout effect), through the CSSOM, which the CSP allows.
      el.style.setProperty("top", `${top}px`);
      el.style.setProperty("left", `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`);
    }
    const all = itemsOf();
    (open === "last" ? all[all.length - 1] : all[0])?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Light dismiss (a click outside) closes the popover by itself: keep the state in step.
  useEffect(() => {
    const el = menu.current;
    if (!el || !popover) return;
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") setOpen(false);
    };
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, [popover]);

  useEffect(() => {
    const el = menu.current;
    if (!open && el && popover && el.matches(":popover-open")) el.hidePopover();
  }, [open, popover]);

  const onButtonKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setOpen("first");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen("last");
    }
  };

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = itemsOf();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => all[(i + all.length) % all.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        go(at + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        go(at - 1);
        break;
      case "Home":
        event.preventDefault();
        go(0);
        break;
      case "End":
        event.preventDefault();
        go(all.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={text ? `button secondary small menu-text-button ${className ?? ""}` : `icon-button menu-button ${className ?? ""}`}
        aria-label={text ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={Boolean(open)}
        aria-controls={id}
        onClick={() => (open ? close(false) : setOpen("first"))}
        onKeyDown={onButtonKey}
      >
        {text ?? <span aria-hidden="true">{icon}</span>}
      </button>
      <div
        ref={menu}
        id={id}
        role="menu"
        aria-label={label}
        className="menu"
        {...(popover ? { popover: "auto" as const } : {})}
        hidden={!popover && !open ? true : undefined}
        onKeyDown={onMenuKey}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`menu-item${item.danger ? " danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              close(true);
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
