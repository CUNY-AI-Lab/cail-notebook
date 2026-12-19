import { sourceRef } from "../lib/citeLabel";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Artifact, ArtifactKind, Citation } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Icon, type IconName } from "../components/Icon";
import { ConfirmDialog, Modal } from "../components/Modal";
import { formatCost } from "../ingest/audio";
import { validLanguage } from "../ingest/ingest";
import { modelParam, useApp } from "../lib/appContext";
import { formatDate, plural } from "../lib/format";
import { animate, EASE_OUT, flyFrom, pulse } from "../lib/motion";
import { useFlipList } from "../lib/useFlipList";
import { useNarrow } from "../lib/useNarrow";
import { MEMBER_VISIBILITY, NotesPanel, Visibility } from "../notes/NotesPanel";
import { useNotebook } from "../pages/notebookContext";
import { ArtifactBody } from "./ArtifactView";
import { artifactToMarkdown, artifactToSpeech } from "./markdown";
import { brightspaceCsv, hasPairs, matrixCsv, pairsCsv } from "./csv";
import { MatrixDialog, type Column } from "./MatrixView";
import { Menu, type MenuItem } from "../components/Menu";
import { ReadAloud } from "../components/ReadAloud";
import { downloadText, fileSlug } from "../lib/download";
import { printItem } from "../lib/print";
import { renderMarkdown } from "../chat/render";
import { read } from "./types";
import { useCommands } from "../lib/commands";

const KINDS: Array<{ kind: ArtifactKind; label: string; noun: string; hint: string }> = [
  { kind: "summary", label: "Summary", noun: "a summary", hint: "The main points, cited" },
  { kind: "study_guide", label: "Study guide", noun: "a study guide", hint: "Terms, ideas, questions" },
  { kind: "faq", label: "FAQ", noun: "an FAQ", hint: "Questions and answers" },
  { kind: "timeline", label: "Timeline", noun: "a timeline", hint: "Events in order" },
  { kind: "quiz", label: "Quiz", noun: "a quiz", hint: "Check what you know" },
  { kind: "flashcards", label: "Flashcards", noun: "flashcards", hint: "Terms to flip through" },
  { kind: "discussion", label: "Discussion", noun: "discussion questions", hint: "Open questions for a seminar" },
  { kind: "matrix", label: "Table", noun: "a table", hint: "Compare sources side by side" },
];

/** The longest focus the Worker accepts. */
const FOCUS_MAX = 300;
const kindOf = (kind: ArtifactKind) => KINDS.find((k) => k.kind === kind) ?? (KINDS[0] as (typeof KINDS)[number]);
const iconOf = (kind: ArtifactKind) => `k-${kind}` as IconName;

/** "6 questions", "4 sections"…: what the study aid holds. */
function contents(artifact: Artifact): string {
  switch (artifact.kind) {
    case "summary":
      return plural(read.summary(artifact.body).sections.length, "section");
    case "study_guide":
      return plural(read.study_guide(artifact.body).key_terms.length, "key term");
    case "faq":
      return plural(read.faq(artifact.body).items.length, "question");
    case "timeline":
      return plural(read.timeline(artifact.body).events.length, "event");
    case "quiz":
      return plural(read.quiz(artifact.body).questions.length, "question");
    case "flashcards":
      return plural(read.flashcards(artifact.body).cards.length, "card");
    case "discussion":
      return plural(read.discussion(artifact.body).groups.reduce((n, g) => n + g.questions.length, 0), "question");
    case "matrix": {
      const body = read.matrix(artifact.body);
      const total = body.rows.length + body.pending.length;
      return body.pending.length ? `${body.rows.length} of ${plural(total, "source")} read` : `${plural(body.columns.length, "column")}, ${plural(total, "source")}`;
    }
  }
}

/** "Drew on 31 of 40 sources", with the sources not used, and the focus, when known. */
function DrewOn({ artifact }: { artifact: Artifact }) {
  const { sources } = useNotebook();
  if (!artifact.sources_used || !artifact.sources_offered) return null;
  const unused = artifact.sources_unused ?? [];
  return (
    <div className="drew-on">
      <p>
        Drew on {artifact.sources_used.length} of {plural(artifact.sources_offered, "source")}.
        {artifact.focus ? <> Focus: {artifact.focus}</> : null}
        {artifact.items_dropped ? <> Left out {plural(artifact.items_dropped, "item")} that cited no passage.</> : null}
      </p>
      {unused.length ? (
        <details>
          <summary>Sources not used</summary>
          <ul>
            {unused.map((n) => (
              <li key={n}>
                S{n} {sources.find((s) => s.n === n)?.title ?? "(removed)"}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** A table being filled in, one source at a time. */
interface MatrixFill {
  reading: string | null;
  onContinue: () => void;
  onPause: () => void;
  onRetry: (sourceId: string) => void;
}

interface Making {
  key: string;
  kind: ArtifactKind;
  /** What it is doing now ("Reading the sources: 12 of 50"). */
  detail?: string;
  /** Asked before reading many sources: how many, and about what it costs. */
  confirm?: { count: number; cost: string; answer: (go: boolean) => void };
}

/** More unread sources than this, and the page asks before reading them. */
export const CONFIRM_ABOVE = 10;
/** Sources read at once for a study aid. */
const READ_AT_ONCE = 4;

let made = 0;

/** A saved study aid, or one being written. The same card goes from one to the other. */
function Card({ artifact, making, elapsed, onOpen, onCancel, fly, showVisibility }: { artifact?: Artifact; making?: Making; elapsed: number; onOpen?: () => void; onCancel?: () => void; fly?: DOMRect | null; showVisibility?: boolean }) {
  const row = useRef<HTMLLIElement>(null);
  const icon = useRef<HTMLSpanElement>(null);
  const wasMaking = useRef(Boolean(making));
  const kind = artifact?.kind ?? making?.kind ?? "summary";

  // The card leaves the tile that was pressed and settles here.
  useLayoutEffect(() => {
    if (making && fly) flyFrom(row.current, fly);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // When it is done, its icon pulses once.
  useEffect(() => {
    if (wasMaking.current && artifact) pulse(icon.current);
    wasMaking.current = Boolean(making);
  }, [artifact, making]);

  return (
    <li ref={row} className={`obj${making ? " making" : ""}`} aria-busy={Boolean(making)}>
      <span ref={icon} className={`kind-icon k-${kind}`} aria-hidden="true">
        <Icon name={iconOf(kind)} />
      </span>
      {artifact ? (
        <button type="button" id={`obj-${artifact.id}`} className="obj-open" onClick={onOpen}>
          {/* Its own title (a summary has one); otherwise the kind, said once. */}
          <b>
            {artifact.title}
            {artifact.title !== kindOf(artifact.kind).label ? <span className="sr-only">, {kindOf(artifact.kind).label}</span> : null}
          </b>
          <small>
            {showVisibility ? (
              <>
                <Visibility shared={artifact.shared} />{" "}
              </>
            ) : null}
            {contents(artifact)} · {formatDate(artifact.created_at)}
          </small>
        </button>
      ) : (
        <>
          {making?.confirm ? (
            <>
              <span className="obj-text">
                <b>
                  Read {making.confirm.count} sources for {kindOf(kind).noun}?
                </b>
                <small>Each is read on its own. This uses your allowance: {making.confirm.cost}.</small>
              </span>
              <FocusedButton className="button small" onClick={() => making.confirm?.answer(true)}>
                Read them
              </FocusedButton>
              <button type="button" className="button secondary small" onClick={() => making.confirm?.answer(false)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <span className="obj-text">
                <b>Writing {kindOf(kind).noun}…</b>
                <small aria-live="polite">{elapsed > 0 ? `${elapsed} s · ` : ""}{making?.detail ?? "This can take up to a minute."}</small>
              </span>
              <button type="button" className="button secondary small" onClick={onCancel}>
                Cancel
              </button>
            </>
          )}
        </>
      )}
    </li>
  );
}

/** An opened study aid: in the Studio pane (widened) on a wide screen, a sheet on a phone. */
function ArtifactDoc({
  artifact,
  onClose,
  onDelete,
  onCite,
  sheet,
  onShare,
  filling,
}: {
  artifact: Artifact;
  onClose: () => void;
  /** Absent when the viewer may not delete it. */
  onDelete?: () => void;
  onCite: (c: Citation, chip?: HTMLElement) => void;
  sheet: boolean;
  /** Present for the author in a shared notebook: shows it to everyone or makes it private. */
  onShare?: (shared: boolean) => void;
  /** A table's author drives its rows. */
  filling?: MatrixFill;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  useEffect(() => {
    if (!sheet) heading.current?.focus({ preventScroll: true });
  }, [sheet]);
  // Escape goes back to the list (not while a dialog or the reader holds it).
  useEffect(() => {
    if (sheet) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]") || document.querySelector(".reader")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheet, onClose]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(artifactToMarkdown(artifact));
      setCopied("Copied as Markdown.");
    } catch {
      setCopied("Copying was blocked by the browser.");
    }
  };
  const { sources } = useNotebook();
  const slug = fileSlug(artifact.title);
  const downloads: MenuItem[] = [
    { label: "Markdown (.md)", onSelect: () => downloadText(`${slug}.md`, "text/markdown", artifactToMarkdown(artifact)) },
    ...(hasPairs(artifact) ? [{ label: artifact.kind === "flashcards" ? "Cards as CSV (.csv)" : "Key terms as CSV (.csv)", onSelect: () => downloadText(`${slug}.csv`, "text/csv", pairsCsv(artifact)) }] : []),
    ...(artifact.kind === "quiz" ? [{ label: "Brightspace quiz (.csv)", onSelect: () => downloadText(`${slug}-brightspace.csv`, "text/csv", brightspaceCsv(artifact)) }] : []),
    ...(artifact.kind === "matrix" ? [{ label: "Table as CSV (.csv)", onSelect: () => downloadText(`${slug}.csv`, "text/csv", matrixCsv(artifact)) }] : []),
  ];
  const pending = artifact.kind === "matrix" ? read.matrix(artifact.body).pending.length : 0;
  // Read in the language of the first cited source, else the page's.
  const lang = sources.find((s) => s.id === artifact.citations[0]?.source_id)?.language ?? null;
  const print = () =>
    printItem(
      <article className={`print-item${artifact.kind === "matrix" ? " print-matrix" : ""}`}>
        <h1>{artifact.title}</h1>
        <p className="print-date">
          {kindOf(artifact.kind).label} · {formatDate(artifact.created_at)}
        </p>
        <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(artifactToMarkdown(artifact, { print: true })) }} />
        {artifact.citations.length ? (
          <section>
            <h2>Sources cited</h2>
            <ol>
              {artifact.citations.map((c) => (
                <li key={c.marker} value={c.marker}>
                  {sourceRef(c)}
                  {c.page ? `, page ${c.page}` : ""}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
      </article>,
    );
  const body = (
    <>
      <p className="artifact-mode">
        {onShare || !artifact.mine ? (
          <>
            <Visibility shared={artifact.shared} />{" "}
          </>
        ) : null}
        {kindOf(artifact.kind).label} · {formatDate(artifact.created_at)} ·{" "}
        {artifact.kind === "matrix"
          ? "One row per source, each read on its own."
          : artifact.mode === "sources"
            ? "Made from each ticked source, read on its own."
            : artifact.mode === "whole"
              ? "Made from every passage of the ticked sources."
              : "Made from source summaries and the passages found for it."}
      </p>
      <DrewOn artifact={artifact} />
      {filling && (pending > 0 || filling.reading) ? (
        <div className="matrix-progress">
          {filling.reading ? (
            <>
              <span>
                Reading the sources: {plural(pending, "source")} left.
              </span>
              <button type="button" className="button secondary small" onClick={filling.onPause}>
                Pause
              </button>
            </>
          ) : (
            <button type="button" className="button primary small" onClick={filling.onContinue}>
              Continue ({plural(pending, "source")} left)
            </button>
          )}
        </div>
      ) : null}
      <ArtifactBody artifact={artifact} onCite={onCite} {...(filling ? { matrix: { reading: filling.reading, onRetry: filling.onRetry } } : {})} />
      <div className="artifact-actions">
        <button type="button" className="button secondary small" onClick={() => void copy()}>
          Copy as Markdown
        </button>
        <Menu label="Download" text="Download" items={downloads} />
        <button type="button" className="button secondary small" onClick={print}>
          Print
        </button>
        <ReadAloud text={() => artifactToSpeech(artifact)} lang={lang} what={artifact.title} />
        {onShare ? (
          <button type="button" className="button secondary small" onClick={() => onShare(!artifact.shared)}>
            {artifact.shared ? "Make private to me" : "Show to everyone in this notebook"}
          </button>
        ) : null}
        {onDelete ? (
          <button type="button" className="text-button danger" onClick={onDelete}>
            Delete{" "}<span className="sr-only">{artifact.title}</span>
          </button>
        ) : null}
        <span className="copy-status" role="status">
          {copied}
        </span>
      </div>
      {artifact.kind === "quiz" ? <p className="help">To use the Brightspace file: in Brightspace, Quizzes → Question Library → Import → Upload a file.</p> : null}
    </>
  );
  if (sheet)
    return (
      <Modal title={artifact.title} onClose={onClose} className="modal-sheet" grab returnFocus={document.getElementById(`obj-${artifact.id}`)}>
        <div className="artifact-doc-body">{body}</div>
      </Modal>
    );
  return (
    <article className="artifact-doc" aria-labelledby={headingId}>
      <div className="artifact-doc-head">
        <button type="button" className="back-link" onClick={onClose} aria-label="Back to the studio">
          <Icon name="back" />
          <span aria-hidden="true">Studio</span>
        </button>
      </div>
      <h2 id={headingId} ref={heading} tabIndex={-1} className="artifact-doc-title">
        {artifact.title}
      </h2>
      <div className="artifact-doc-body">{body}</div>
    </article>
  );
}

export function StudioPanel({ collapse }: { collapse?: ReactNode }) {
  const { notebookId, sources, openViewer, touched, notes, setStudioWide, showPane, sourceScope, ticks, role, shared: sharedNotebook } = useNotebook();
  const { model, refreshQuota } = useApp();
  const narrow = useNarrow();
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [making, setMaking] = useState<Making | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [language, setLanguage] = useState("");
  const [focus, setFocus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Artifact | null>(null);
  const [announce, setAnnounce] = useState("");
  const [tab, setTab] = useState<"aids" | "notes">("aids");
  const [tabling, setTabling] = useState(false);
  const [reading, setReading] = useState<{ id: string; source: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const filler = useRef<AbortController | null>(null);
  const current = useRef<Artifact[] | null>(null);
  current.current = artifacts;
  const keys = useRef<Map<string, string>>(new Map());
  const flyRect = useRef<DOMRect | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const badge = useRef<HTMLSpanElement>(null);
  const noteCount = useRef<number | null>(null);
  const returnTo = useRef<string | null>(null);
  const languageId = useId();
  const tabIds = { aids: useId(), notes: useId() };
  const ready = sources.some((s) => ticks.has(s.id) && s.status === "ready");
  const open = artifacts?.find((a) => a.id === openId) ?? null;

  useEffect(() => {
    endpoints.listArtifacts(notebookId).then(
      (r) => setArtifacts(r.artifacts),
      (e) => {
        setArtifacts([]);
        setError(messageOf(e));
      },
    );
    return () => {
      controller.current?.abort();
      filler.current?.abort();
    };
  }, [notebookId]);

  // The timer runs from the press to the end; progress updates to the same card do not restart it.
  const makingKey = making?.key;
  useEffect(() => {
    if (!makingKey) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [makingKey]);

  // An opened study aid widens the pane on a wide screen.
  useEffect(() => {
    setStudioWide(Boolean(open) && !narrow);
    return () => setStudioWide(false);
  }, [open, narrow, setStudioWide]);

  // Focus goes back to the card that was opened.
  useEffect(() => {
    if (open || !returnTo.current) return;
    document.getElementById(`obj-${returnTo.current}`)?.focus();
    returnTo.current = null;
  }, [open]);

  // The Notes count bumps when a note is added (an answer saved, or one written).
  const count = notes?.length ?? 0;
  useEffect(() => {
    if (notes === null) return;
    if (noteCount.current !== null && count > noteCount.current) animate(badge.current, [{ transform: "scale(1)" }, { transform: "scale(1.5)" }, { transform: "scale(1)" }], { duration: 500, easing: EASE_OUT });
    noteCount.current = count;
  }, [count, notes]);

  useFlipList(list, artifacts?.map((a) => a.id).join() ?? "");

  const make = async (kind: ArtifactKind, tile: HTMLElement) => {
    if (!validLanguage(language)) {
      setError("Write the language as a code like en or es, or leave it empty.");
      return;
    }
    setError(null);
    flyRect.current = tile.getBoundingClientRect();
    const job: Making = { key: `making-${++made}`, kind };
    setMaking(job);
    setAnnounce(`Writing ${kindOf(kind).noun}.`);
    const abort = (controller.current = new AbortController());
    const request = { kind, ...modelParam(model), ...(language ? { language } : {}), ...(focus.trim() ? { focus: focus.trim() } : {}), sourceIds: sourceScope };
    try {
      // Each source is read on its own first (a source read before for this kind is not read again).
      const plan = await endpoints.evidencePlan(notebookId, request, abort.signal);
      if (plan.uncached.length > CONFIRM_ABOVE) {
        const go = await new Promise<boolean>((answer) => {
          setMaking({ ...job, confirm: { count: plan.uncached.length, cost: formatCost(plan.estimate_usd), answer } });
          if (abort.signal.aborted) answer(false);
          else abort.signal.addEventListener("abort", () => answer(false), { once: true });
        });
        if (!go) throw new DOMException("Cancelled", "AbortError");
      }
      let done = 0;
      const total = plan.uncached.length;
      const progress = () => setMaking({ ...job, detail: `Reading the sources: ${done} of ${total}` });
      if (total) progress();
      const queue = [...plan.uncached];
      await Promise.all(
        Array.from({ length: Math.min(READ_AT_ONCE, total) }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            await endpoints.readEvidence(notebookId, { ...request, source_id: next }, abort.signal);
            done++;
            progress();
          }
        }),
      );
      setMaking({ ...job, detail: total ? "Putting it together" : "This can take up to a minute." });
      const { artifact } = await endpoints.createArtifact(notebookId, request, abort.signal);
      keys.current.set(artifact.id, job.key);
      setArtifacts((list) => [artifact, ...(list ?? [])]);
      setAnnounce(`${artifact.title} is ready.`);
      touched();
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));
      setAnnounce(isAbort(e) ? "Cancelled." : "");
    } finally {
      setMaking(null);
      controller.current = null;
      flyRect.current = null;
      refreshQuota();
    }
  };

  /**
   * Fills in a table one source at a time, as indexing does: the rows still to do, or only `only`
   * (Retry). Pausing, closing the page or an error stops it; Continue picks up where it stopped.
   */
  const fill = async (id: string, only?: string) => {
    if (filler.current) return;
    const abort = (filler.current = new AbortController());
    let finished = false;
    try {
      for (;;) {
        const table = current.current?.find((a) => a.id === id);
        const next = table ? (only ?? read.matrix(table.body).pending[0]) : undefined;
        if (!next) break;
        setReading({ id, source: next });
        const { artifact } = await endpoints.matrixRow(notebookId, id, { source_id: next, ...modelParam(model), ...(language ? { language } : {}) }, abort.signal);
        current.current = (current.current ?? []).map((a) => (a.id === artifact.id ? artifact : a));
        setArtifacts(current.current);
        finished = read.matrix(artifact.body).pending.length === 0;
        if (only) break;
      }
      if (finished && !only) setAnnounce("The table is finished.");
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));
      setAnnounce(isAbort(e) ? "Paused." : "");
    } finally {
      filler.current = null;
      setReading(null);
      refreshQuota();
    }
  };

  const startTable = async (columns: Column[]) => {
    setError(null);
    const { artifact } = await endpoints.createArtifact(notebookId, { kind: "matrix", columns, sourceIds: sourceScope }, new AbortController().signal);
    current.current = [artifact, ...(current.current ?? [])];
    setArtifacts(current.current);
    setTabling(false);
    setOpenId(artifact.id);
    touched();
    void fill(artifact.id);
  };
  const ticked = sources.filter((s) => ticks.has(s.id) && s.status === "ready").length;
  const press = (kind: ArtifactKind, tile: HTMLElement) => (kind === "matrix" ? setTabling(true) : void make(kind, tile));
  const fillingOf = (artifact: Artifact) =>
    artifact.kind === "matrix" && artifact.mine
      ? {
          filling: {
            reading: reading?.id === artifact.id ? reading.source : null,
            onContinue: () => void fill(artifact.id),
            onPause: () => filler.current?.abort(),
            onRetry: (source: string) => void fill(artifact.id, source),
          },
        }
      : {};

  useCommands("studio", () =>
    ready && !making
      ? KINDS.map((k) => ({
          id: `make:${k.kind}`,
          label: `Make ${k.noun}`,
          group: "Study aid" as const,
          icon: `k-${k.kind}` as const,
          run: () => {
            showPane("studio");
            const tile = document.querySelector<HTMLElement>(`.tile.k-${k.kind}`);
            if (tile) press(k.kind, tile);
          },
        }))
      : [],
  );

  const remove = async (artifact: Artifact) => {
    try {
      await endpoints.deleteArtifact(notebookId, artifact.id);
      setArtifacts((list) => (list ?? []).filter((a) => a.id !== artifact.id));
      setOpenId(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setDeleting(null);
    }
  };

  const share = async (artifact: Artifact, shared: boolean) => {
    setError(null);
    try {
      const { artifact: saved } = await endpoints.shareArtifact(notebookId, artifact.id, shared);
      setArtifacts((list) => (list ?? []).map((a) => (a.id === saved.id ? saved : a)));
      setAnnounce(shared ? "Shown to everyone in this notebook." : "Now private to you.");
    } catch (e) {
      setError(messageOf(e));
    }
  };
  // The author deletes, and shows or hides; the owner may also delete one shown to everyone.
  const actions = (artifact: Artifact) => ({
    ...(artifact.mine || (role === "owner" && artifact.shared) ? { onDelete: () => setDeleting(artifact) } : {}),
    ...(artifact.mine && sharedNotebook ? { onShare: (shared: boolean) => void share(artifact, shared) } : {}),
  });

  const close = () => {
    returnTo.current = openId;
    setOpenId(null);
  };
  const onCite = (citation: Citation, chip?: HTMLElement) => openViewer({ sourceId: citation.source_id, seq: citation.seq, opener: chip ?? null });

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = event.key === "ArrowRight" || event.key === "ArrowLeft" ? (tab === "aids" ? "notes" : "aids") : event.key === "Home" ? "aids" : event.key === "End" ? "notes" : null;
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById(tabIds[next])?.focus();
  };

  // On a wide screen an opened study aid takes the pane; on a phone it is a sheet over it.
  if (open && !narrow)
    return (
      <div className="pane-inner studio studio-open">
        <ArtifactDoc artifact={open} onClose={close} {...actions(open)} {...fillingOf(open)} onCite={onCite} sheet={false} />
        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {deleting ? <ConfirmDialog title="Delete this output?" message={<p>“{deleting.title}” will be deleted for good.</p>} confirmLabel="Delete" onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} /> : null}
      </div>
    );

  return (
    <div className="pane-inner studio">
      <div className="pane-head">
        <h2 id="studio-heading">Studio</h2>
        {collapse}
      </div>
      <div className="seg" role="tablist" aria-label="Study aids or notes">
        <button type="button" role="tab" id={tabIds.aids} aria-selected={tab === "aids"} aria-controls={`${tabIds.aids}-panel`} tabIndex={tab === "aids" ? 0 : -1} onClick={() => setTab("aids")} onKeyDown={onTabKey}>
          Study aids
        </button>
        <button type="button" role="tab" id={tabIds.notes} aria-selected={tab === "notes"} aria-controls={`${tabIds.notes}-panel`} tabIndex={tab === "notes" ? 0 : -1} onClick={() => setTab("notes")} onKeyDown={onTabKey}>
          Notes{" "}
          <span ref={badge} className="badge">
            {count}
          </span>
        </button>
      </div>

      <div role="tabpanel" id={`${tabIds.aids}-panel`} aria-labelledby={tabIds.aids} hidden={tab !== "aids"} className="studio-panel">
        <div className="tiles" role="group" aria-label="Make a study aid" aria-describedby={ready ? undefined : `${languageId}-why`}>
          {KINDS.map((k) => (
            <button key={k.kind} type="button" className={`tile k-${k.kind}`} onClick={(e) => press(k.kind, e.currentTarget)} disabled={Boolean(making) || !ready}>
              <Icon name={iconOf(k.kind)} />
              <span className="tile-label">{k.label}</span>
              <span className="tile-hint">{k.hint}</span>
            </button>
          ))}
        </div>
        {!ready ? (
          <p className="pane-note" id={`${languageId}-why`}>
            Study aids are made from ticked sources once they have been indexed.
          </p>
        ) : null}
        {role === "member" ? <p className="pane-note">{MEMBER_VISIBILITY}</p> : null}
        <details className="studio-options" open={language || focus ? true : undefined}>
          <summary>Options</summary>
          <div className="studio-option-fields">
            <div className="studio-language">
              <label htmlFor={languageId}>
                Language <span className="optional">(optional code, e.g. es)</span>
              </label>
              <input id={languageId} value={language} maxLength={20} onChange={(e) => setLanguage(e.target.value.trim())} disabled={Boolean(making)} />
            </div>
            <div className="studio-focus">
              <label htmlFor={`${languageId}-focus`}>
                Focus <span className="optional">(optional)</span>
              </label>
              <input
                id={`${languageId}-focus`}
                value={focus}
                maxLength={FOCUS_MAX}
                onChange={(e) => setFocus(e.target.value)}
                disabled={Boolean(making)}
                aria-describedby={`${languageId}-focus-help`}
              />
              <p className="help" id={`${languageId}-focus-help`}>
                For example: week 5 readings, or harder questions
              </p>
            </div>
          </div>
        </details>
        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {artifacts === null ? <p className="loading">Loading saved study aids…</p> : null}
        {artifacts?.length || making ? (
          <>
            <h3 className="saved-heading" id={`${languageId}-saved`}>
              Saved
            </h3>
            {/* One flat list of children, so the card being written keeps its element when it is done. */}
            <ul ref={list} className="saved" aria-label="Saved study aids">
              {[
                ...(making ? [<Card key={making.key} making={making} elapsed={elapsed} fly={flyRect.current} onCancel={() => controller.current?.abort()} />] : []),
                ...(artifacts ?? []).map((artifact) => <Card key={keys.current.get(artifact.id) ?? artifact.id} artifact={artifact} elapsed={0} onOpen={() => setOpenId(artifact.id)} showVisibility={sharedNotebook} />),
              ]}
            </ul>
          </>
        ) : null}
      </div>
      <div role="tabpanel" id={`${tabIds.notes}-panel`} aria-labelledby={tabIds.notes} hidden={tab !== "notes"} className="studio-panel">
        <NotesPanel />
      </div>
      {open && narrow ? <ArtifactDoc artifact={open} onClose={close} {...actions(open)} {...fillingOf(open)} onCite={onCite} sheet /> : null}
      {tabling ? <MatrixDialog sourceCount={ticked} onStart={startTable} onClose={() => setTabling(false)} /> : null}
      {deleting ? <ConfirmDialog title="Delete this output?" message={<p>“{deleting.title}” will be deleted for good.</p>} confirmLabel="Delete" onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} /> : null}
    </div>
  );
}

/**
 * A button that scrolls into view and takes focus when it appears: the question "Read 50 sources?"
 * sits below the study-aid buttons and was easy to miss on a short window.
 */
function FocusedButton({ className, onClick, children }: { className: string; onClick: () => void; children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <button ref={ref} type="button" className={className} onClick={onClick}>
      {children}
    </button>
  );
}
