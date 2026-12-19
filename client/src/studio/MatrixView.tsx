// A table across sources (plan section 11): the column editor that starts one, and the table
// itself. A real <table>, in a region that scrolls sideways by itself; the page never does.
import { useId, useState, type FormEvent } from "react";
import type { Artifact, Citation } from "../../../shared/types";
import { MATRIX_LIMITS } from "../../../shared/types";
import { messageOf } from "../api/client";
import { Modal } from "../components/Modal";
import { rowLabel } from "../lib/citeLabel";
import { useNotebook } from "../pages/notebookContext";
import { Chips } from "./ArtifactView";
import { read } from "./types";

export interface Column {
  label: string;
  ask: string;
}

export const PRESETS: Record<string, { name: string; columns: Column[] }> = {
  review: {
    name: "Literature review",
    columns: [
      { label: "Research question", ask: "The question or problem the work addresses" },
      { label: "Method", ask: "How the study was done" },
      { label: "Sample or data", ask: "Who or what was studied, and how much" },
      { label: "Main findings", ask: "What it found or argues" },
      { label: "Limitations", ask: "Weaknesses the authors name or that the text shows" },
    ],
  },
  blank: { name: "Blank", columns: [{ label: "", ask: "" }] },
};

/** "Table": names the columns, then starts the table over the ticked sources. */
export function MatrixDialog({ sourceCount, onStart, onClose }: { sourceCount: number; onStart: (columns: Column[]) => Promise<void>; onClose: () => void }) {
  const [preset, setPreset] = useState("review");
  const [columns, setColumns] = useState<Column[]>(PRESETS.review!.columns);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { preset: useId(), base: useId(), help: useId() };
  const change = (i: number, patch: Partial<Column>) => setColumns((list) => list.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const pick = (value: string) => {
    setPreset(value);
    setColumns(PRESETS[value]?.columns ?? [{ label: "", ask: "" }]);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const clean = columns.map((c) => ({ label: c.label.trim(), ask: c.ask.trim() }));
    if (clean.some((c) => !c.label)) return setError("Give every column a label, or remove it.");
    if (sourceCount > MATRIX_LIMITS.sources) return setError(`Tick ${MATRIX_LIMITS.sources} sources or fewer for a table.`);
    setBusy(true);
    setError(null);
    try {
      await onStart(clean);
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Make a table" onClose={onClose} busy={busy}>
      <form className="settings-form matrix-form" onSubmit={(e) => void submit(e)}>
        <p id={ids.help} className="help">
          Each ticked source becomes a row ({sourceCount === 1 ? "1 source" : `${sourceCount} sources`}), and each column a question asked of it. Cells cite the passages they rest on.
        </p>
        <label htmlFor={ids.preset}>Start from</label>
        <select id={ids.preset} value={preset} onChange={(e) => pick(e.target.value)}>
          {Object.entries(PRESETS).map(([key, p]) => (
            <option key={key} value={key}>
              {p.name}
            </option>
          ))}
        </select>
        <fieldset className="matrix-columns">
          <legend>Columns</legend>
          <ol>
            {columns.map((column, i) => (
              <li key={i} className="matrix-column">
                <span className="matrix-column-fields">
                  <label htmlFor={`${ids.base}-l${i}`}>Column {i + 1} label</label>
                  <input id={`${ids.base}-l${i}`} value={column.label} maxLength={MATRIX_LIMITS.label} onChange={(e) => change(i, { label: e.target.value })} />
                  <label htmlFor={`${ids.base}-a${i}`}>What to look for</label>
                  <input id={`${ids.base}-a${i}`} value={column.ask} maxLength={MATRIX_LIMITS.ask} onChange={(e) => change(i, { ask: e.target.value })} />
                </span>
                {columns.length > 1 ? (
                  <button type="button" className="text-button" onClick={() => setColumns((list) => list.filter((_, j) => j !== i))}>
                    Remove{" "}<span className="sr-only">column {i + 1}</span>
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
          {columns.length < MATRIX_LIMITS.columns ? (
            <button type="button" className="button secondary small" onClick={() => setColumns((list) => [...list, { label: "", ask: "" }])}>
              Add column
            </button>
          ) : (
            <p className="help">A table has at most {MATRIX_LIMITS.columns} columns.</p>
          )}
        </fieldset>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Start the table
          </button>
        </div>
      </form>
    </Modal>
  );
}

export interface MatrixControls {
  /** The source whose row is being made, if any. */
  reading: string | null;
  onRetry: (sourceId: string) => void;
}

export function MatrixTable({ artifact, onCite, controls }: { artifact: Artifact; onCite: (c: Citation, chip?: HTMLElement) => void; controls?: MatrixControls }) {
  const { openViewer, sources } = useNotebook();
  const body = read.matrix(artifact.body);
  const total = body.rows.length + body.pending.length;
  const span = body.columns.length;
  const name = (id: string, n: number) => rowLabel(id, n || (sources.find((s) => s.id === id)?.n ?? 0));
  const caption = `Table of ${total === 1 ? "1 source" : `${total} sources`} by ${body.columns.map((c) => c.label).join(", ")}`;
  return (
    <div className="matrix-scroll" role="region" aria-label={caption} tabIndex={0}>
      <table className="matrix">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Source</th>
            {body.columns.map((c, i) => (
              <th key={i} scope="col">
                {c.label}
                {c.ask ? <span className="matrix-ask">{c.ask}</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.rows.map((row) => (
            <tr key={row.source_id}>
              <th scope="row">
                <button type="button" className="text-button" onClick={(e) => openViewer({ sourceId: row.source_id, opener: e.currentTarget })}>
                  {name(row.source_id, row.source_n)}
                </button>
              </th>
              {row.status === "failed" ? (
                <td colSpan={span} className="matrix-failed">
                  Could not read this source.{" "}
                  {controls ? (
                    <button type="button" className="button secondary small" onClick={() => controls.onRetry(row.source_id)} disabled={Boolean(controls.reading)}>
                      Retry{" "}<span className="sr-only">{name(row.source_id, row.source_n)}</span>
                    </button>
                  ) : null}
                </td>
              ) : (
                row.cells.map((cell, i) => (
                  <td key={i} className={cell.citations.length ? undefined : "matrix-unstated"}>
                    {cell.text} <Chips cites={cell.citations} artifact={artifact} onCite={onCite} />
                  </td>
                ))
              )}
            </tr>
          ))}
          {body.pending.map((id) => (
            <tr key={id} className="matrix-pending">
              <th scope="row">{name(id, 0)}</th>
              <td colSpan={span}>{controls?.reading === id ? "Reading this source…" : "Not read yet"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
