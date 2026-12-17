import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Note, NotebookSummary, SourceSummary, Thread } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConversationPane } from "../chat/ConversationPane";
import { JobQueue, needsIndexing } from "../ingest/jobs";
import { formatDate, nearDeletion } from "../lib/format";
import { linkClick, listPath, navigate } from "../lib/route";
import { ConfirmDialog } from "../components/Modal";
import { ShareDialog } from "../sharing/ShareDialog";
import { useNarrow } from "../lib/useNarrow";
import { NotesPanel } from "../notes/NotesPanel";
import { SourcesPane } from "../sources/SourcesPane";
import { StudioPanel } from "../studio/StudioPanel";
import { SourceViewer } from "../viewer/SourceViewer";
import { NotebookContext, type NotebookState, type ViewerTarget } from "./notebookContext";

const TABS = [
  { id: "sources", label: "Sources" },
  { id: "conversation", label: "Conversation" },
  { id: "studio", label: "Notes & Studio" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const DAY_MS = 86_400_000;

export function NotebookView({ id }: { id: string }) {
  const [notebook, setNotebook] = useState<NotebookSummary | null>(null);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [notes, setNotesState] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnDays, setWarnDays] = useState(30);
  const [retentionDays, setRetentionDays] = useState(180);
  const [tab, setTab] = useState<Tab>("conversation");
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const [jobErrors, setJobErrors] = useState<Map<string, string>>(new Map());
  const [activeJob, setActiveJob] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const queue = useRef<JobQueue | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const narrow = useNarrow();

  const updateSource = useCallback((source: SourceSummary) => {
    setSources((list) => (list.some((s) => s.id === source.id) ? list.map((s) => (s.id === source.id ? source : s)) : [...list, source].sort((a, b) => a.n - b.n)));
  }, []);

  useEffect(() => {
    const jobs = new JobQueue(id, (event) => {
      if (event.source) updateSource(event.source);
      setJobErrors(new Map(event.errors));
      setActiveJob(event.active);
    });
    queue.current = jobs;
    let live = true;
    endpoints.getNotebook(id).then(
      (r) => {
        if (!live) return;
        setNotebook(r.notebook);
        setSources(r.sources);
        setThreads(r.threads);
        document.title = `${r.notebook.title} · CAIL Notebook`;
        // Indexing left running when the page last closed resumes from its cursor.
        r.sources.filter(needsIndexing).forEach((s) => jobs.enqueue(s));
      },
      (e) => live && setError(messageOf(e)),
    );
    endpoints.listNotes(id).then(
      (r) => live && setNotesState(r.notes),
      () => live && setNotesState([]),
    );
    endpoints.listNotebooks().then(
      (r) => {
        if (!live) return;
        setWarnDays(r.limits.retention_warn_days);
        setRetentionDays(r.limits.retention_days);
      },
      () => undefined,
    );
    return () => {
      live = false;
      jobs.stop();
    };
  }, [id, updateSource]);

  const touched = useCallback(() => {
    setNotebook((n) => (n ? { ...n, last_active_at: Date.now(), delete_after: Date.now() + retentionDays * DAY_MS } : n));
  }, [retentionDays]);

  const state = useMemo<NotebookState>(
    () => ({
      notebookId: id,
      sources,
      updateSource,
      removeSource: (sid) => setSources((list) => list.filter((s) => s.id !== sid)),
      index: (source) => queue.current?.enqueue(source),
      jobErrors,
      activeJob,
      openViewer: setViewer,
      notes,
      setNotes: (update) => setNotesState((current) => update(current ?? [])),
      touched,
    }),
    [id, sources, updateSource, jobErrors, activeJob, notes, touched],
  );

  const keep = async () => {
    setKeeping(true);
    try {
      setNotebook((await endpoints.keepNotebook(id)).notebook);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setKeeping(false);
    }
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : delta ? (index + delta + TABS.length) % TABS.length : -1;
    if (target < 0) return;
    event.preventDefault();
    setTab(TABS[target]!.id);
    tabRefs.current[target]?.focus();
  };

  if (error && !notebook) {
    return (
      <div className="page">
        <p className="breadcrumb">
          <a href={listPath()} onClick={linkClick(listPath())}>
            ← All notebooks
          </a>
        </p>
        <p className="error-banner" role="alert">
          {error}
        </p>
      </div>
    );
  }
  if (!notebook) {
    return (
      <div className="page">
        <p className="loading" role="status">
          Opening notebook…
        </p>
      </div>
    );
  }

  // Below 900 px the panes are tab panels; on wider screens they are three labelled regions.
  const pane = (name: Tab) => ({
    id: `pane-${name}`,
    className: `pane pane-${name}${tab === name ? " pane-active" : ""}`,
    ...(narrow ? { role: "tabpanel" as const, "aria-labelledby": `tab-${name}` } : { "aria-label": TABS.find((t) => t.id === name)?.label ?? name }),
  });

  return (
    <NotebookContext.Provider value={state}>
      <div className="page notebook-page">
        <div className="notebook-head">
          <p className="breadcrumb">
            <a href={listPath()} onClick={linkClick(listPath())}>
              ← All notebooks
            </a>
          </p>
          <div className="head-actions">
            <h1 className="notebook-heading">{notebook.title}</h1>
            {notebook.role === "owner" ? (
              <button type="button" className="button secondary small" onClick={() => setSharing(true)}>
                Share{notebook.member_count ? ` · ${notebook.member_count}` : ""}
                {notebook.member_count ? <span className="sr-only"> ({notebook.member_count} with access)</span> : null}
              </button>
            ) : (
              <>
                <span className="shared-badge">{notebook.owner_name ? `Shared by ${notebook.owner_name}` : "Shared with you"}</span>
                <button type="button" className="text-button danger" onClick={() => setLeaving(true)}>
                  Leave
                </button>
              </>
            )}
          </div>
        </div>
        {sharing ? (
          <ShareDialog
            notebookId={id}
            title={notebook.title}
            onClose={() => setSharing(false)}
            onCountChange={(member_count) => setNotebook((n) => (n && n.member_count !== member_count ? { ...n, member_count } : n))}
          />
        ) : null}
        {leaving ? (
          <ConfirmDialog
            title="Leave this notebook?"
            message={<p>You will no longer see “{notebook.title}”. Your conversations in it stay with the notebook but nobody else can read them. To come back, ask its owner to share it with you again.</p>}
            confirmLabel="Leave notebook"
            onConfirm={async () => {
              try {
                await endpoints.leaveNotebook(id);
                navigate(listPath());
              } catch (e) {
                setError(messageOf(e));
                setLeaving(false);
              }
            }}
            onClose={() => setLeaving(false)}
          />
        ) : null}
        {nearDeletion(notebook.delete_after, warnDays) ? (
          <div className="retention-banner" role="status">
            <p>
              This notebook will be deleted on <strong>{formatDate(notebook.delete_after)}</strong> because it has not been used for a while.
            </p>
            <button type="button" className="button primary small" onClick={keep} disabled={keeping}>
              Keep this notebook
            </button>
          </div>
        ) : null}
        {error ? (
          <p className="error-banner" role="alert">
            {error}
          </p>
        ) : null}

        <div className="pane-tabs" role="tablist" aria-label="Notebook sections" hidden={!narrow}>
          {TABS.map((t, index) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-controls={`pane-${t.id}`}
              aria-selected={tab === t.id}
              tabIndex={tab === t.id ? 0 : -1}
              className="pane-tab"
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => onTabKey(e, index)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="panes">
          <section {...pane("sources")}>
            <SourcesPane />
          </section>
          <section {...pane("conversation")}>
            <ConversationPane initialThreads={threads ?? []} />
          </section>
          <section {...pane("studio")}>
            <StudioPanel />
            <NotesPanel />
          </section>
        </div>
      </div>
      {viewer ? <SourceViewer target={viewer} onClose={() => setViewer(null)} /> : null}
    </NotebookContext.Provider>
  );
}
