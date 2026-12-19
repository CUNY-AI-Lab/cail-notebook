// "Find in sources": exact words across every source, ticked or not, with no model call. The
// results take the place of the source list until Escape or Clear brings it back.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { FindHit, FindResult } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { useNotebook } from "../pages/notebookContext";
import { pageUnit } from "../viewer/SourceViewer";

export const FIND_DELAY_MS = 300;

// The last find of each notebook, so the results are still there after a hit's reader closes (the
// reader takes the sources pane's place on a wide screen, so the pane is mounted afresh).
const remembered = new Map<string, { query: string; result: FindResult }>();
/** Forgets every remembered find (for tests, and a fresh start). */
export const forgetFinds = () => remembered.clear();

/** What the polite status says about a result (pure). */
export function findStatus(result: FindResult): string {
  if (!result.hits.length) return "Nothing found";
  const sources = new Set(result.hits.map((h) => h.source_id)).size;
  const passages = result.total === 1 ? "1 passage" : `${result.total} passages`;
  const count = `${passages} in ${sources === 1 ? "1 source" : `${sources} sources`}${result.total > result.hits.length ? ` (the first ${result.hits.length} shown)` : ""}`;
  return result.matched === "any" ? `No passage has all of these words; showing passages with any of them. ${count}` : count;
}

/** A snippet with its marks as <mark> elements. */
function Snippet({ hit }: { hit: FindHit }) {
  const parts: ReactNode[] = [];
  let at = 0;
  hit.marks.forEach(([from, to], i) => {
    if (from > at) parts.push(hit.snippet.slice(at, from));
    parts.push(<mark key={i}>{hit.snippet.slice(from, to)}</mark>);
    at = to;
  });
  parts.push(hit.snippet.slice(at));
  return <>{parts}</>;
}

/** The results, grouped by source in source order. */
function FindResults({ result }: { result: FindResult }) {
  const { openViewer, sources } = useNotebook();
  const unitOf = (id: string) => pageUnit(sources.find((s) => s.id === id)?.kind);
  const groups: Array<{ id: string; n: number; title: string; hits: FindHit[] }> = [];
  for (const hit of result.hits) {
    const last = groups.at(-1);
    if (last?.id === hit.source_id) last.hits.push(hit);
    else groups.push({ id: hit.source_id, n: hit.source_n, title: hit.source_title, hits: [hit] });
  }
  return (
    <div className="find-results">
      {groups.map((group) => (
        <Fragment key={group.id}>
          <h3 className="find-source">
            S{group.n} · {group.title}
          </h3>
          <ul className="find-hits">
            {group.hits.map((hit) => (
              <li key={hit.seq}>
                <button type="button" className="find-hit" onClick={(e) => openViewer({ sourceId: hit.source_id, seq: hit.seq, opener: e.currentTarget })}>
                  {hit.page ? <span className="find-page">{unitOf(hit.source_id)} {hit.page}</span> : null}{" "}
                  <span className="find-snippet">
                    <Snippet hit={hit} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * The search field and, while there are results, the results. `onActive` tells the pane to hide its
 * source list. `request` (from "Go to…") fills the field and runs it.
 */
export function FindInSources({ onActive, request }: { onActive: (active: boolean) => void; request?: { query: string; at: number } | null }) {
  const { notebookId } = useNotebook();
  const [query, setQuery] = useState(() => remembered.get(notebookId)?.query ?? "");
  const [result, setResult] = useState<FindResult | null>(() => remembered.get(notebookId)?.result ?? null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const ids = { field: useId(), help: useId() };

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const run = (text: string) => {
    clearTimer();
    const q = text.trim();
    if (!q) return;
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    endpoints.find(notebookId, q.slice(0, 200), controller.signal).then(
      (found) => {
        if (controller.signal.aborted) return;
        setError(null);
        setResult(found);
        remembered.set(notebookId, { query: q, result: found });
        setStatus(findStatus(found));
        onActive(true);
      },
      (e) => {
        if (controller.signal.aborted) return;
        setError(messageOf(e));
        setStatus("");
      },
    );
  };

  const clear = () => {
    clearTimer();
    inflight.current?.abort();
    setQuery("");
    setResult(null);
    remembered.delete(notebookId);
    setError(null);
    setStatus("");
    onActive(false);
    field.current?.focus();
  };

  useEffect(() => {
    if (remembered.has(notebookId)) onActive(true);
    return () => {
      clearTimer();
      inflight.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!request) return;
    setQuery(request.query);
    run(request.query);
    field.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const onChange = (text: string) => {
    setQuery(text);
    clearTimer();
    if (text.trim().length >= 2) timer.current = setTimeout(() => run(text), FIND_DELAY_MS);
  };

  const active = result !== null || error !== null;
  return (
    <>
      <div role="search" className="find" aria-label="Find in sources">
        <label htmlFor={ids.field} className="sr-only">
          Find in sources
        </label>
        <div className="control-row">
          <input
            ref={field}
            id={ids.field}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={200}
            placeholder="Find in sources"
            aria-describedby={ids.help}
            value={query}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                run(query);
              } else if (e.key === "Escape" && (active || query)) {
                e.preventDefault();
                e.stopPropagation();
                clear();
              }
            }}
          />
          {active ? (
            <button type="button" className="button secondary small find-clear" onClick={clear}>
              Clear
            </button>
          ) : null}
        </div>
        <p id={ids.help} className="pane-note find-help">
          Finds exact words.
        </p>
      </div>
      {/* Always in the page, so the count is announced when it arrives; shown while there are results. */}
      <p className={result ? "pane-note find-summary" : "sr-only"} role="status" aria-live="polite">
        {status}
      </p>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {result ? <FindResults result={result} /> : null}
    </>
  );
}
