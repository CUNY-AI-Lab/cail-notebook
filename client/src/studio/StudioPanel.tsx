import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Artifact, ArtifactKind, Citation } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConfirmDialog } from "../components/Modal";
import { validLanguage } from "../ingest/ingest";
import { modelParam, useApp } from "../lib/appContext";
import { formatDate } from "../lib/format";
import { useNotebook } from "../pages/notebookContext";
import { ArtifactBody } from "./ArtifactView";
import { artifactToMarkdown } from "./markdown";

const KINDS: Array<{ kind: ArtifactKind; label: string; noun: string }> = [
  { kind: "summary", label: "Summary", noun: "a summary" },
  { kind: "study_guide", label: "Study guide", noun: "a study guide" },
  { kind: "faq", label: "FAQ", noun: "an FAQ" },
  { kind: "timeline", label: "Timeline", noun: "a timeline" },
  { kind: "quiz", label: "Quiz", noun: "a quiz" },
];

function ArtifactCard({ artifact, open, onToggle, onDelete, onCite }: { artifact: Artifact; open: boolean; onToggle: () => void; onDelete: () => void; onCite: (c: Citation) => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const bodyId = useId();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(artifactToMarkdown(artifact));
      setCopied("Copied as Markdown.");
    } catch {
      setCopied("Copying was blocked by the browser.");
    }
  };
  return (
    <li className={`artifact-card${open ? " artifact-open" : ""}`}>
      <div className="artifact-head">
        <button type="button" className="artifact-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="artifact-title">{artifact.title}</span>
          <span className="artifact-date">{formatDate(artifact.created_at)}</span>
        </button>
      </div>
      {open ? (
        <div id={bodyId}>
          <p className="artifact-mode">
            {artifact.mode === "whole" ? "Made from every passage of the ticked sources." : "Made from source summaries and the passages found for it."}
          </p>
          <ArtifactBody artifact={artifact} onCite={onCite} />
          <div className="artifact-actions">
            <button type="button" className="button secondary small" onClick={() => void copy()}>
              Copy as Markdown
            </button>
            <button type="button" className="text-button danger" onClick={onDelete}>
              Delete{" "}<span className="sr-only">{artifact.title}</span>
            </button>
            <span className="copy-status" role="status">
              {copied}
            </span>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function StudioPanel({ collapse }: { collapse?: ReactNode }) {
  const { notebookId, sources, openViewer, touched } = useNotebook();
  const { model, refreshQuota } = useApp();
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [making, setMaking] = useState<ArtifactKind | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [language, setLanguage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Artifact | null>(null);
  const controller = useRef<AbortController | null>(null);
  const languageId = useId();
  const ready = sources.some((s) => s.included && s.status === "ready");

  useEffect(() => {
    endpoints.listArtifacts(notebookId).then(
      (r) => setArtifacts(r.artifacts),
      (e) => {
        setArtifacts([]);
        setError(messageOf(e));
      },
    );
    return () => controller.current?.abort();
  }, [notebookId]);

  useEffect(() => {
    if (!making) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [making]);

  const make = async (kind: ArtifactKind) => {
    if (!validLanguage(language)) {
      setError("Write the language as a code like en or es, or leave it empty.");
      return;
    }
    setError(null);
    setMaking(kind);
    const abort = (controller.current = new AbortController());
    try {
      const { artifact } = await endpoints.createArtifact(notebookId, { kind, ...modelParam(model), ...(language ? { language } : {}) }, abort.signal);
      setArtifacts((list) => [artifact, ...(list ?? [])]);
      setOpenId(artifact.id);
      touched();
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));
    } finally {
      setMaking(null);
      controller.current = null;
      refreshQuota();
    }
  };

  const remove = async (artifact: Artifact) => {
    try {
      await endpoints.deleteArtifact(notebookId, artifact.id);
      setArtifacts((list) => (list ?? []).filter((a) => a.id !== artifact.id));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setDeleting(null);
    }
  };

  const noun = KINDS.find((k) => k.kind === making)?.noun ?? "it";
  const onCite = (citation: Citation, chip?: HTMLElement) => openViewer({ sourceId: citation.source_id, seq: citation.seq, opener: chip ?? null });

  return (
    <div className="pane-inner studio">
      <div className="pane-head">
        <h2 id="studio-heading">Studio</h2>
        {collapse}
      </div>
      <p className="pane-note">One click makes a cited study aid from the ticked sources.</p>
      <div className="studio-buttons" role="group" aria-label="Make a study aid">
        {KINDS.map((k) => (
          <button key={k.kind} type="button" className="button secondary small" onClick={() => void make(k.kind)} disabled={Boolean(making) || !ready}>
            {k.label}
          </button>
        ))}
      </div>
      <div className="studio-language">
        <label htmlFor={languageId}>
          Language <span className="optional">(optional code, e.g. es)</span>
        </label>
        <input id={languageId} value={language} maxLength={20} onChange={(e) => setLanguage(e.target.value.trim())} disabled={Boolean(making)} />
      </div>
      <div role="status" aria-live="polite" className="studio-status">
        {making ? (
          <div className="making">
            <p>
              <span className="spinner" aria-hidden="true" /> Writing {noun}… {elapsed > 3 ? `${elapsed} s` : ""}
            </p>
            <p className="help">This can take up to a minute.</p>
            <button type="button" className="button secondary small" onClick={() => controller.current?.abort()}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {artifacts === null ? <p className="loading">Loading saved outputs…</p> : null}
      {artifacts?.length ? (
        <ul className="artifact-list" aria-labelledby="studio-heading">
          {artifacts.map((artifact) => (
            <ArtifactCard
              key={artifact.id}
              artifact={artifact}
              open={openId === artifact.id}
              onToggle={() => setOpenId((id) => (id === artifact.id ? null : artifact.id))}
              onDelete={() => setDeleting(artifact)}
              onCite={onCite}
            />
          ))}
        </ul>
      ) : null}
      {deleting ? (
        <ConfirmDialog title="Delete this output?" message={<p>“{deleting.title}” will be deleted for good.</p>} confirmLabel="Delete" onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />
      ) : null}
    </div>
  );
}
