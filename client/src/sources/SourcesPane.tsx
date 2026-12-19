import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SourceKind, SourceSummary } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Menu, type MenuItem } from "../components/Menu";
import { plural } from "../lib/format";
import { animate, EASE_IN, pulse } from "../lib/motion";
import { useFlipList } from "../lib/useFlipList";
import { useNotebook } from "../pages/notebookContext";
import { RECORDING_WARNING, type Upload } from "./uploads";
import { useCommands, useQueryCommands } from "../lib/commands";
import { FindInSources } from "./FindInSources";
import { DetailsDialog } from "./DetailsDialog";
import { citeLabel } from "../lib/citeLabel";
import { progressSummary } from "./addresses";

export const SUMMARY_EVERY_MS = 5000;

/** "12 of 40 ready" above the list while a big drop is in progress; announced at most every five seconds. */
function DropProgress({ text }: { text: string | null }) {
  const [spoken, setSpoken] = useState(text ?? "");
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const say = () => {
      last.current = Date.now();
      timer.current = null;
      setSpoken(text ?? "");
    };
    const wait = SUMMARY_EVERY_MS - (Date.now() - last.current);
    if (wait <= 0) say();
    else if (!timer.current) timer.current = setTimeout(say, wait);
  }, [text]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <>
      {text ? (
        <p className="pane-note drop-progress" aria-hidden="true">
          {text}
        </p>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {spoken}
      </p>
    </>
  );
}
import { Skeleton } from "../components/Skeleton";

const KIND_LABEL: Record<SourceKind, string> = { pdf: "PDF", docx: "Word", text: "Text", url: "Web page", transcript: "Transcript", pptx: "Slides", image: "Image" };

/** Above this, a source's summary is written from its opening pages only (the Worker's summary input). */
const SUMMARY_COVERS_TOKENS = 20_000;

export function statusText(source: SourceSummary): string {
  switch (source.status) {
    case "received":
      return "Received";
    case "ocr":
      return "Reading scanned pages";
    case "indexing": {
      const job = source.job;
      if (job?.state === "outlining") return `Outlining ${Math.min(job.cursor, job.total)} of ${plural(job.total, "section")}`;
      if (job?.state === "summarising") return "Summarising";
      if (job && job.total > 0) return `Indexing ${Math.min(job.cursor, job.total)} of ${plural(job.total, "passage")}`;
      return "Indexing";
    }
    case "ready":
      // A refresh of a source indexed by an earlier version indexes it again before the summary.
      if (source.job?.state === "embedding") return `Indexing again ${Math.min(source.job.cursor, source.job.total)} of ${plural(source.job.total, "passage")}`;
      if (source.job?.state === "outlining") return `Outlining ${Math.min(source.job.cursor, source.job.total)} of ${plural(source.job.total, "section")}`;
      return source.job?.state === "summarising" ? "Refreshing the summary" : "Ready";
    case "failed":
      return "Needs attention";
  }
}

/** Where focus goes when a row leaves: the next row, else the one before, else the Add source button. */
function focusAfter(row: HTMLElement | null) {
  const target = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>(".source-title, .menu-button");
  (target ?? document.querySelector<HTMLElement>(".sources-add"))?.focus();
}

/** Plays a row out (unless motion is reduced), then runs `done`. */
function leave(row: HTMLElement | null, done: () => void) {
  const animation = animate(row, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-12px)" }], { duration: 180, easing: EASE_IN, fill: "forwards" });
  if (animation) animation.finished.then(done, done);
  else done();
}

function SourceItem({ source }: { source: SourceSummary }) {
  const { notebookId, sources, updateSource, openViewer, index, jobErrors, activeJob, removeWithUndo, notices, dismissNotice, ticks, setTick, role, canAdd, uploadUrls, newerCopies, dismissNewer } = useNotebook();
  const [renaming, setRenaming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(source.title);
  const [error, setError] = useState<string | null>(null);
  const checkId = useId();
  const renameId = useId();
  const row = useRef<HTMLLIElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const wasRenaming = useRef(false);
  const previous = useRef(source.status);
  const jobError = jobErrors.get(source.id);
  const notice = notices.get(source.id);
  const indexing = source.status === "indexing";
  const ticked = ticks.has(source.id);
  // The owner may rename or remove any source; a member only the ones they added.
  const mayChange = source.mine || role === "owner";

  // The status pulses once when the source becomes ready.
  useEffect(() => {
    if (previous.current !== "ready" && source.status === "ready") pulse(pill.current);
    previous.current = source.status;
  }, [source.status]);

  // Focus goes back to the title after renaming.
  useEffect(() => {
    if (wasRenaming.current && !renaming) titleButton.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  const toggle = async (on: boolean) => {
    setError(null);
    try {
      await setTick(source, on);
    } catch (e) {
      setError(messageOf(e));
    }
  };

  // Rename in place and at once; put the old title back if the server refuses.
  const rename = async () => {
    const title = draft.trim();
    setRenaming(false);
    if (!title || title === source.title) {
      setDraft(source.title);
      return;
    }
    updateSource({ ...source, title });
    setError(null);
    try {
      updateSource((await endpoints.updateSource(notebookId, source.id, { title })).source);
    } catch (e) {
      updateSource(source);
      setDraft(source.title);
      setError(`The title was not changed: ${messageOf(e)}`);
    }
  };
  const onRenameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void rename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDraft(source.title);
      setRenaming(false);
    }
  };

  // Writes the summary, topics and suggested questions again (and first indexes the passages again if
  // an earlier version indexed them); the job runs like indexing.
  const refresh = async () => {
    setError(null);
    try {
      const { source: next } = await endpoints.resummarise(notebookId, source.id);
      updateSource(next);
      index(next);
    } catch (e) {
      setError(`The summary was not refreshed: ${messageOf(e)}`);
    }
  };

  const remove = () => {
    const el = row.current;
    focusAfter(el);
    leave(el, () => removeWithUndo(source));
  };

  const web = source.origin && /^https?:\/\//u.test(source.origin) ? source.origin : null;
  // "Fetch again" adds a new copy (old citations stay valid); once it is ready, offer to remove this one.
  const newerId = newerCopies.get(source.id);
  const newerCopy = newerId ? sources.find((s) => s.id === newerId && s.status === "ready") : undefined;
  const items: MenuItem[] = [
    ...(mayChange ? [{ label: "Rename", onSelect: () => { setDraft(source.title); setRenaming(true); } }] : []),
    ...(mayChange ? [{ label: "Edit details", onSelect: () => setEditing(true) }] : []),
    ...(web ? [{ label: "Open the web page", onSelect: () => window.open(web, "_blank", "noopener,noreferrer") }] : []),
    ...(web && canAdd && source.status === "ready" ? [{ label: "Fetch again", onSelect: () => uploadUrls([web], source.language ?? undefined, source.id) }] : []),
    ...(mayChange && source.status === "ready" ? [{ label: "Refresh summary", onSelect: () => void refresh(), disabled: Boolean(source.job) }] : []),
    ...(mayChange ? [{ label: "Remove", onSelect: remove, danger: true }] : []),
  ];

  return (
    <li ref={row} className={`source-item status-${source.status}${ticked ? "" : " excluded"}`}>
      <div className="source-row">
        <input id={checkId} type="checkbox" checked={ticked} onChange={(e) => void toggle(e.target.checked)} aria-label={`Use S${source.n} ${source.title} in answers`} />
        <span className="source-tag" aria-hidden="true">
          S{source.n}
        </span>
        {renaming ? (
          <span className="rename-field">
            <label htmlFor={renameId} className="sr-only">
              New title for S{source.n}
            </label>
            <input
              id={renameId}
              value={draft}
              maxLength={300}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onRenameKey}
              onBlur={() => void rename()}
            />
          </span>
        ) : (
          <button ref={titleButton} type="button" className="source-title" onClick={() => openViewer({ sourceId: source.id })} disabled={source.status !== "ready" && source.status !== "indexing"}>
            <span className="sr-only">Open S{source.n}:</span> {source.title}
          </button>
        )}
        {items.length ? <Menu label={`Actions for S${source.n}`} items={items} /> : <span className="menu-spacer" aria-hidden="true" />}
      </div>
      <p className="source-meta">
        {source.authors.length ? <span className="source-cite">{citeLabel(source)}</span> : null}
        <span>{KIND_LABEL[source.kind]}</span>
        {source.page_count > 0 ? <span>{plural(source.page_count, source.kind === "transcript" ? "section" : source.kind === "pptx" ? "slide" : "page")}</span> : null}
        <span ref={pill} className={`status-pill status-pill-${source.status}`}>
          {statusText(source)}
        </span>
      </p>
      {editing ? <DetailsDialog notebookId={notebookId} source={source} onSaved={updateSource} onClose={() => setEditing(false)} /> : null}
      {source.job && (source.job.state === "embedding" || source.job.state === "outlining") && source.job.total > 0 && (indexing || source.job.state === "outlining") ? (
        <progress className="source-progress" max={source.job.total} value={source.job.cursor} aria-label={`${source.job.state === "outlining" ? "Outlining" : "Indexing"} S${source.n}`} />
      ) : null}
      {source.status_detail ? <p className="source-detail">{source.status_detail}</p> : null}
      {notice ? (
        <p className="notice source-notice">
          {notice}{" "}
          <button type="button" className="text-button" onClick={() => dismissNotice(source.id)}>
            OK<span className="sr-only">, hide this note about S{source.n}</span>
          </button>
        </p>
      ) : null}
      {newerCopy ? (
        <p className="notice source-notice">
          A newer copy was added as S{newerCopy.n}. {mayChange ? "Remove this one?" : null}{" "}
          {mayChange ? (
            <button type="button" className="text-button" onClick={() => { dismissNewer(source.id); remove(); }}>
              Remove<span className="sr-only"> S{source.n}</span>
            </button>
          ) : null}{" "}
          <button type="button" className="text-button" onClick={() => dismissNewer(source.id)}>
            {mayChange ? "Keep both" : "OK"}<span className="sr-only">, hide this note about S{source.n}</span>
          </button>
        </p>
      ) : null}
      {jobError ? (
        <p className="error-text" role="alert">
          Indexing stopped: {jobError}{" "}
          <button type="button" className="text-button" onClick={() => index(source)} disabled={activeJob === source.id}>
            Resume
          </button>
        </p>
      ) : null}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {source.summary || source.topics.length ? (
        <details className="source-summary">
          <summary>{source.token_estimate > SUMMARY_COVERS_TOKENS && !source.section_count ? "Summary of the opening pages, and topics" : "Summary and topics"}</summary>
          {source.summary ? <p>{source.summary}</p> : null}
          {source.topics.length ? (
            <ul className="topics" aria-label="Topics">
              {source.topics.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
    </li>
  );
}

const UPLOAD_LABEL: Record<Upload["state"], string> = { waiting: "Waiting", reading: "Reading", scanned: "Needs a choice", ocr: "Reading scanned pages", transcribing: "Transcribing", saving: "Saving", failed: "Not added" };

function UploadItem({ upload }: { upload: Upload }) {
  const { uploadAction } = useNotebook();
  const row = useRef<HTMLLIElement>(null);
  const act = (action: Parameters<typeof uploadAction>[1]) => () => uploadAction(upload.id, action);
  const failed = upload.state === "failed";
  return (
    <li ref={row} className={`source-item upload-item upload-${upload.state}`}>
      <div className="source-row">
        <span className="upload-mark" aria-hidden="true" />
        <span className="upload-name">{upload.name}</span>
      </div>
      <p className={failed ? "error-text upload-detail" : "source-meta upload-detail"}>
        <span className={`status-pill status-pill-${failed ? "failed" : "indexing"}`}>{UPLOAD_LABEL[upload.state]}</span>
        {upload.detail !== UPLOAD_LABEL[upload.state] ? <span>{upload.detail}</span> : null}
      </p>
      {upload.state === "scanned" && upload.recording ? (
        <p className="upload-warning">
          <strong>{RECORDING_WARNING}</strong>
        </p>
      ) : null}
      {upload.progress !== null ? <progress className="source-progress" max={1} value={upload.progress} aria-label={`${upload.state === "transcribing" ? "Transcribing" : "Reading"} ${upload.name}`} /> : null}
      <div className="upload-actions">
        {upload.state === "scanned" && upload.recording ? (
          <button type="button" className="button primary small" onClick={act("read-scanned")}>
            Transcribe
          </button>
        ) : upload.state === "scanned" && upload.image ? (
          <button type="button" className="button primary small" onClick={act("read-scanned")}>
            Read the image
          </button>
        ) : upload.state === "scanned" ? (
          <>
            <button type="button" className="button primary small" onClick={act("read-scanned")}>
              Read scanned pages
            </button>
            <button type="button" className="button secondary small" onClick={act("skip-scanned")}>
              Add without them
            </button>
          </>
        ) : null}
        {failed && upload.retry ? (
          <button type="button" className="button secondary small" onClick={act("retry")}>
            Retry{" "}<span className="sr-only">{upload.name}</span>
          </button>
        ) : null}
        {upload.state !== "saving" ? (
          <button type="button" className="text-button" onClick={() => { focusAfter(row.current); act("remove")(); }}>
            {failed || upload.state === "scanned" ? "Remove" : "Cancel"}{" "}
            <span className="sr-only">{upload.name}</span>
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function SourcesPane({ collapse }: { collapse?: ReactNode }) {
  const { sources, addSource, uploads, loaded, openViewer, ticks, canAdd, ticksDiffer, resetTicks, showPane } = useNotebook();
  // Once a big drop's summary shows, it stays until everything in it is saved and ready.
  const showingSummary = useRef(false);
  const dropSummary = progressSummary(sources, uploads, showingSummary.current);
  showingSummary.current = dropSummary !== null;
  useCommands("sources", () =>
    sources
      .filter((s) => s.status === "ready")
      .map((s) => ({ id: `source:${s.id}`, label: `S${s.n} · ${s.title}`, group: "Source" as const, icon: "sources" as const, run: () => openViewer({ sourceId: s.id }) })),
  );
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState<{ query: string; at: number } | null>(null);
  useQueryCommands("find", (query) =>
    sources.some((s) => s.status === "ready")
      ? [{ id: "find", label: `Find “${query}” in sources`, group: "Action" as const, icon: "search" as const, run: () => {
          showPane("sources");
          setFindRequest({ query, at: Date.now() });
        } }]
      : [],
  );
  const list = useRef<HTMLUListElement>(null);
  const included = sources.filter((s) => ticks.has(s.id) && s.status === "ready").length;
  const indexing = sources.some((s) => s.status === "indexing" || s.status === "received" || s.status === "ocr");
  useFlipList(list, `${sources.map((s) => s.id).join()}|${uploads.map((u) => u.id).join()}`);
  return (
    <div className="pane-inner">
      <div className="pane-head">
        <h2 id="sources-heading">Sources</h2>
        <div className="pane-tools">
          {canAdd ? (
            <button type="button" className="button primary small sources-add" onClick={() => addSource()} disabled={sources.length >= 50}>
              Add source
            </button>
          ) : null}
          {collapse}
        </div>
      </div>
      {!loaded ? (
        <Skeleton label="Loading the sources">
          <span className="skeleton skeleton-row" />
          <span className="skeleton skeleton-row" />
          <span className="skeleton skeleton-row" />
        </Skeleton>
      ) : null}
      <p className="pane-note" hidden={!loaded}>
        {sources.length || uploads.length
          ? `Answers and studio outputs use the ticked sources (${included} ready).`
          : canAdd
            ? "Add PDFs, Word files, text, web pages or transcripts to begin. You can drop files anywhere here."
            : "No sources yet."}
      </p>
      {loaded && !canAdd ? <p className="pane-note">The owner adds the sources for this notebook.</p> : null}
      {loaded && ticksDiffer ? (
        <p className="pane-note ticks-note">
          Your ticks differ from the owner's.{" "}
          <button type="button" className="text-button" onClick={resetTicks}>
            Use the owner's selection
          </button>
        </p>
      ) : null}
      {loaded && indexing ? <p className="pane-note">Indexing continues while this page is open.</p> : null}
      {loaded ? <DropProgress text={dropSummary} /> : null}
      {loaded && sources.some((s) => s.status === "ready") ? <FindInSources onActive={setFinding} request={findRequest} /> : null}
      {!finding && (sources.length || uploads.length) ? (
        <ul ref={list} className="source-list" aria-labelledby="sources-heading">
          {sources.map((source) => (
            <SourceItem key={source.id} source={source} />
          ))}
          {uploads.map((upload) => (
            <UploadItem key={upload.id} upload={upload} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
