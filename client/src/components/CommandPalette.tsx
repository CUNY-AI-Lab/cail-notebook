// "Go to…": a native <dialog> with a combobox and a listbox (the APG pattern with
// aria-activedescendant). Ctrl K or ⌘K opens and closes it anywhere; the button in the top bar does
// the same, so the shortcut never has to be known. Commands come from lib/commands.
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { endpoints } from "../api/endpoints";
import { collectCommands, collectQueryCommands, commandsVersion, filterCommands, subscribeCommands, type Command } from "../lib/commands";
import { cachedNotebooks, rememberNotebooks } from "../lib/notebookCache";
import { navigate, notebookPath, parseRoute } from "../lib/route";
import { Icon } from "./Icon";

const MAX = 50;

function notebookCommands(): Command[] {
  const route = parseRoute(location.pathname);
  return cachedNotebooks()
    .filter((n) => !(route.name === "notebook" && route.id === n.id))
    .map((n) => ({ id: `notebook:${n.id}`, label: n.title, group: "Notebook" as const, icon: "notebook" as const, run: () => navigate(notebookPath(n.id)) }));
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform || navigator.userAgent);

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  // Bumped when the notebooks arrive, so the list is gathered again.
  const [version, setVersion] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const listId = useId();
  const labelId = useId();
  const optionId = (i: number) => `${listId}-${i}`;


  const show = useCallback(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setAt(0);
    setOpen(true);
    // The notebooks come from the list; if it has not been seen yet, fetch it once.
    if (!cachedNotebooks().length) {
      endpoints.listNotebooks().then(
        (r) => {
          rememberNotebooks([...r.notebooks, ...(r.shared ?? [])]);
          setVersion((v) => v + 1);
        },
        () => undefined,
      );
    }
  }, []);

  const hide = useCallback((then?: () => void) => {
    setOpen(false);
    const back = opener.current;
    // Focus goes back where it was; a command then moves it where it needs to.
    setTimeout(() => {
      if (back?.isConnected) back.focus({ preventScroll: true });
      then?.();
    }, 0);
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) {
      if (typeof el.showModal === "function") {
        if (!el.open) el.showModal();
      } else el.setAttribute("open", "");
      input.current?.focus();
    } else if (typeof el.close === "function" && el.open) el.close();
    else el.removeAttribute("open");
  }, [open]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (dialog.current?.open || open) hide();
      else show();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, show, hide]);

  // Gathered again whenever what is on screen changes, so what is offered is what is there now.
  const live = useSyncExternalStore(subscribeCommands, commandsVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const commands = useMemo<Command[]>(() => (open ? [...collectCommands(), ...notebookCommands()] : []), [open, live, version]);
  const shown = useMemo(() => {
    const matched = filterCommands(commands, query).slice(0, MAX);
    return matched.length || !open ? matched : collectQueryCommands(query);
  }, [commands, query, open]);
  const current = Math.min(at, Math.max(0, shown.length - 1));

  useEffect(() => {
    if (!open) return;
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, open]);

  const run = (command: Command | undefined) => {
    if (command) hide(command.run);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const n = shown.length;
    if (event.key === "ArrowDown" && n) {
      event.preventDefault();
      setAt((current + 1) % n);
    } else if (event.key === "ArrowUp" && n) {
      event.preventDefault();
      setAt((current - 1 + n) % n);
    } else if (event.key === "Home" && event.ctrlKey && n) {
      event.preventDefault();
      setAt(0);
    } else if (event.key === "End" && event.ctrlKey && n) {
      event.preventDefault();
      setAt(n - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(shown[current]);
    }
  };

  return (
    <>
      <button type="button" className="goto-button" onClick={show} aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog">
        <Icon name="search" />
        <span>Go to…</span>
        <kbd aria-hidden="true">{isMac() ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <dialog
        ref={dialog}
        className="palette"
        aria-labelledby={labelId}
        onCancel={(event) => {
          event.preventDefault();
          hide();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) hide();
        }}
      >
        {open ? (
          <>
            <div className="palette-field">
              <Icon name="search" />
              <label id={labelId} htmlFor={`${listId}-input`} className="sr-only">
                Go to a notebook, a source or an action
              </label>
              <input
                ref={input}
                id={`${listId}-input`}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={shown.length ? optionId(current) : undefined}
                autoComplete="off"
                spellCheck={false}
                placeholder="Go to a notebook, a source or an action…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAt(0);
                }}
                onKeyDown={onKeyDown}
              />
            </div>
            <ul id={listId} role="listbox" aria-label="Results" className="palette-list">
              {shown.map((c, i) => (
                <li
                  key={c.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === current}
                  className="palette-item"
                  onClick={() => run(c)}
                  onPointerMove={() => {
                    if (i !== current) setAt(i);
                  }}
                >
                  <Icon name={c.icon} />
                  <span className="palette-label">{c.label}</span>
                  <span className="palette-group">
                    <span className="sr-only">, </span>
                    {c.group}
                  </span>
                </li>
              ))}
            </ul>
            {!shown.length ? <p className="palette-empty">Nothing matches “{query}”.</p> : null}
            <p className="palette-hint" aria-hidden="true">
              ↑ ↓ to choose · Enter to go · Esc to close
            </p>
          </>
        ) : null}
      </dialog>
    </>
  );
}
