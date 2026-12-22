import { rememberSources } from "../lib/citeLabel";
import { CopyDialog } from "./CopyDialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Note, NotebookSettings, NotebookSummary, SourceSummary, Thread } from "../../../shared/types";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConversationPane } from "../chat/ConversationPane";
import { JobQueue, needsIndexing } from "../ingest/jobs";
import { formatDate, nearDeletion } from "../lib/format";
import { linkClick, listPath, navigate, setLeaveGuard } from "../lib/route";
import { backToList } from "../lib/morph";
import { useCommands, type Command } from "../lib/commands";
import { Skeleton } from "../components/Skeleton";
import { cachedNotebook, rememberNotebooks } from "../lib/notebookCache";
import { Icon } from "../components/Icon";
import { ConfirmDialog } from "../components/Modal";
import { Footer } from "../components/Shell";
import { Splitter } from "../components/Splitter";
import { reducedMotion } from "../lib/motion";
import { fitPanes, PANES, usePaneSizes, type Side } from "../lib/usePaneSizes";
import { ShareDialog } from "../sharing/ShareDialog";
import { useNarrow } from "../lib/useNarrow";
import { SourcesPane } from "../sources/SourcesPane";
import { StudioPanel } from "../studio/StudioPanel";
import { PrintHost } from "../lib/print";
import { Menu, type MenuItem } from "../components/Menu";
import { AnsweringDialog, DescriptionDialog } from "./NotebookSettingsDialogs";
import { DockedReader, ReaderSheet } from "../viewer/SourceViewer";
import { AddSourceDialog } from "../sources/AddSourceDialog";
import { UploadQueue, type Upload } from "../sources/uploads";
import { useDropFiles } from "../sources/useDropFiles";
import { useUndo } from "../components/UndoBar";
import { useApp } from "../lib/appContext";
import { plural } from "../lib/format";
import { NotebookContext, type AddMode, type NotebookState, type ViewerTarget } from "./notebookContext";

// On a wide screen the three panes are labelled regions side by side; on a phone they are tab
// panels the page swipes between, with short tab names.
const TABS = [
  { id: "sources", label: "Sources", region: "Sources", icon: "sources" },
  { id: "conversation", label: "Chat", region: "Conversation", icon: "chat" },
  { id: "studio", label: "Studio", region: "Studio and notes", icon: "studio" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const DAY_MS = 86_400_000;

/** A member's own ticks, kept in this browser: the sources they unticked. Null: follow the owner's. */
const ticksKey = (id: string) => `cail-notebook:ticks:${id}`;
function storedUnticked(id: string): string[] | null {
  try {
    const raw = localStorage.getItem(ticksKey(id));
    const value: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : null;
  } catch {
    return null;
  }
}
function storeUnticked(id: string, unticked: string[] | null): void {
  try {
    if (unticked === null) localStorage.removeItem(ticksKey(id));
    else localStorage.setItem(ticksKey(id), JSON.stringify(unticked));
  } catch {
    // Storage is full or blocked: the ticks last until the page closes.
  }
}
/** The docked reader takes the Sources pane's place, at least this wide. */
const READER = { min: 320, initial: 440, max: 720 };
/** An opened study aid widens the Studio pane to about this. */
const STUDIO_WIDE = 540;

/** Until the notebook loads, and for fields an older response leaves out. */
const DEFAULT_SETTINGS: NotebookSettings = { members_can_add: true, description: null, answer_mode: "standard", instructions: null, allow_copies: false };

export function NotebookView({ id }: { id: string }) {
  // The list's summary, if it has one, shows the notebook's title and shell at once.
  const [notebook, setNotebook] = useState<NotebookSummary | null>(() => cachedNotebook(id));
  const [copying, setCopying] = useState<"new" | "resume" | null>(null);
  const [copyState, setCopyState] = useState<{ done: number; total: number } | null>(null);
  // An unfinished copy (the page was closed while it was being filled) says how far it got.
  const unfinished = Boolean(notebook?.copying && notebook.role === "owner");
  useEffect(() => {
    if (!unfinished) return;
    let live = true;
    endpoints.copyProgress(id).then(
      (r) => live && setCopyState({ done: r.done.filter((n) => r.sources.some((s) => s.n === n)).length, total: r.sources.length }),
      () => live && setCopyState({ done: 0, total: 0 }),
    );
    return () => {
      live = false;
    };
  }, [id, unfinished]);
  const reloadCopy = () => {
    endpoints.getNotebook(id).then((r) => {
      setNotebook(r.notebook);
      setSources(r.sources);
      setCopyState(null);
    }, () => undefined);
  };
  const [loaded, setLoaded] = useState(false);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [settings, setSettingsState] = useState<NotebookSettings>(DEFAULT_SETTINGS);
  // How many sources this notebook holds: 50, or 100 for a notebook a Lab admin owns.
  const [sourceLimit, setSourceLimit] = useState(50);
  const setSettings = useCallback((next: Partial<NotebookSettings>) => setSettingsState({ ...DEFAULT_SETTINGS, ...next }), []);
  const [editing, setEditing] = useState<"description" | "answering" | null>(null);
  const [unticked, setUnticked] = useState<string[] | null>(() => storedUnticked(id));
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [notes, setNotesState] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnDays, setWarnDays] = useState(30);
  const [retentionDays, setRetentionDays] = useState(400);
  const [tab, setTab] = useState<Tab>("conversation");
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const [adding, setAdding] = useState<AddMode | null>(null);
  const [readerWidth, setReaderWidth] = useState(READER.initial);
  const [studioWide, setStudioWide] = useState(false);
  const readerHeading = useRef<HTMLHeadingElement | null>(null);
  const [jobErrors, setJobErrors] = useState<Map<string, string>>(new Map());
  const [activeJob, setActiveJob] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const queue = useRef<JobQueue | null>(null);
  const uploadQueue = useRef<UploadQueue | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  // Files still being added stop when the page goes: ask before leaving it.
  const adds = uploads.filter((u) => u.state !== "failed").length;
  const [leaveAsk, setLeaveAsk] = useState<{ leave: () => void; stay: () => void } | null>(null);
  useEffect(() => {
    if (!adds) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    setLeaveGuard((leave, stay) => setLeaveAsk({ leave, stay }));
    return () => {
      window.removeEventListener("beforeunload", warn);
      setLeaveGuard(null);
    };
  }, [adds]);
  const [notices, setNotices] = useState<Map<string, string>>(new Map());
  // "Fetch again": old source ID → the newer copy's ID.
  const [newer, setNewer] = useState<Map<string, string>>(new Map());
  const [announce, setAnnounce] = useState("");
  // Sources removed but held for Undo: job updates must not bring them back.
  const removed = useRef<Set<string>>(new Set());
  const { refreshQuota } = useApp();
  const { offer, bar: undoBar } = useUndo();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const narrow = useNarrow();
  const workspace = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const { sizes, resize, toggle, reset } = usePaneSizes();
  // After a pane is hidden or shown, focus moves to the button that took the place of the one pressed.
  const focusNext = useRef<string | null>(null);
  const paneButtons = useRef<Record<string, HTMLButtonElement | null>>({});

  const updateSource = useCallback((source: SourceSummary) => {
    if (removed.current.has(source.id)) return;
    setSources((list) => (list.some((s) => s.id === source.id) ? list.map((s) => (s.id === source.id ? source : s)) : [...list, source].sort((a, b) => a.n - b.n)));
  }, []);

  useEffect(() => {
    const jobs = new JobQueue(id, (event) => {
      if (event.source) updateSource(event.source);
      setJobErrors(new Map(event.errors));
      setActiveJob(event.active);
    });
    queue.current = jobs;
    const files = new UploadQueue(id, setUploads, (saved) => {
      updateSource(saved.source);
      jobs.enqueue(saved.source);
      if (saved.notice) setNotices((m) => new Map(m).set(saved.source.id, saved.notice as string));
      if (saved.replaces) setNewer((m) => new Map(m).set(saved.replaces as string, saved.source.id));
      if (saved.usedOcr) refreshQuota();
      setNotebook((n) => (n ? { ...n, last_active_at: Date.now() } : n));
    });
    uploadQueue.current = files;
    let live = true;
    endpoints.getNotebook(id).then(
      (r) => {
        if (!live) return;
        setNotebook(r.notebook);
        rememberNotebooks([r.notebook]);
        setSources(r.sources);
        if (r.settings) setSettings(r.settings);
        if (r.limits?.sources) setSourceLimit(r.limits.sources);
        setThreads(r.threads);
        setLoaded(true);
        document.title = `${r.notebook.title} · CAIL Notebook`;
        // Indexing left running when the page last closed resumes from its cursor.
        // Only the source's author or the owner may step its job.
        r.sources.filter((s) => needsIndexing(s) && (s.mine || r.notebook.role === "owner")).forEach((s) => jobs.enqueue(s));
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
      files.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, updateSource]);

  // One polite announcement when a source becomes ready (and none for those ready on arrival).
  const statuses = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (!notebook) return;
    const before = statuses.current;
    statuses.current = new Map(sources.map((s) => [s.id, s.status]));
    if (!before) return;
    const ready = sources.filter((s) => s.status === "ready" && before.has(s.id) && before.get(s.id) !== "ready");
    if (ready.length) setAnnounce(ready.map((s) => `S${s.n} ${s.title} is ready.`).join(" "));
  }, [sources, notebook]);

  const uploadFiles = useCallback((files: File[], language?: string) => {
    if (!files.length) return;
    uploadQueue.current?.add(files, language);
    setAnnounce(`${plural(files.length, "file")} added to the Sources list.`);
  }, []);
  const uploadUrls = useCallback((urls: string[], language?: string, replaces?: string) => {
    if (!urls.length) return;
    uploadQueue.current?.addUrls(urls, language, replaces);
    setAnnounce(replaces ? "Fetching the page again." : `${plural(urls.length, "web address", "web addresses")} added to the Sources list.`);
  }, []);
  const role = notebook?.role ?? "owner";
  const canAdd = role === "owner" || settings.members_can_add;
  const dropping = useDropFiles(uploadFiles, Boolean(notebook) && canAdd);

  // Sources removed but still within their Undo time.
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const settle = useCallback((sid: string) => setPending((p) => {
    const next = new Set(p);
    next.delete(sid);
    return next;
  }), []);
  // Each person's ticks. The owner's are the sources' `included` (everyone's default); a member's
  // start from those and, once changed, are kept in this browser. A source added later starts ticked.
  const memberTicks = role === "member" ? unticked : null;
  const ticks = useMemo(() => new Set(sources.filter((s) => (memberTicks ? !memberTicks.includes(s.id) : s.included)).map((s) => s.id)), [sources, memberTicks]);
  const ticksDiffer = memberTicks !== null && sources.some((s) => ticks.has(s.id) !== s.included);
  const setTick = useCallback(
    async (source: SourceSummary, ticked: boolean) => {
      if (role === "member") {
        const next = sources.filter((s) => (s.id === source.id ? !ticked : !ticks.has(s.id))).map((s) => s.id);
        setUnticked(next);
        storeUnticked(id, next);
        return;
      }
      updateSource({ ...source, included: ticked });
      try {
        updateSource((await endpoints.updateSource(id, source.id, { included: ticked })).source);
      } catch (e) {
        updateSource(source);
        throw e;
      }
    },
    [role, sources, ticks, id, updateSource],
  );
  const resetTicks = useCallback(() => {
    setUnticked(null);
    storeUnticked(id, null);
  }, [id]);
  const sourceScope = useMemo(() => sources.filter((s) => ticks.has(s.id) && s.status !== "failed" && !pending.has(s.id)).map((s) => s.id), [pending, sources, ticks]);

  const removeWithUndo = useCallback(
    (source: SourceSummary) => {
      removed.current.add(source.id);
      setPending((p) => new Set(p).add(source.id));
      setSources((list) => list.filter((s) => s.id !== source.id));
      setViewer((v) => (v?.sourceId === source.id ? null : v));
      offer({
        key: source.id,
        message: `Removed “${source.title}”.`,
        undo: () => {
          removed.current.delete(source.id);
          settle(source.id);
          // As it was, ticked or not.
          updateSource(source);
          setAnnounce(`S${source.n} ${source.title} is back.`);
        },
        commit: async () => {
          try {
            await endpoints.deleteSource(id, source.id);
            settle(source.id);
          } catch (e) {
            settle(source.id);
            removed.current.delete(source.id);
            updateSource(source);
            setError(`“${source.title}” could not be removed: ${messageOf(e)}`);
          }
        },
        leave: () => endpoints.deleteSourceOnLeave(id, source.id),
      });
    },
    [id, offer, updateSource, settle],
  );

  const touched = useCallback(() => {
    setNotebook((n) => (n ? { ...n, last_active_at: Date.now(), delete_after: Date.now() + retentionDays * DAY_MS } : n));
  }, [retentionDays]);

  // Set below, once the layout helpers exist; read through a ref so the context stays stable.
  const showPaneRef = useRef<(pane: Tab) => void>(() => undefined);
  // The question box registers how to fill it; the reader's "Ask about selection" uses it.
  const composerRef = useRef<((text: string) => void) | null>(null);
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;

  // Citation labels everywhere use the sources' authors and year.
  rememberSources(sources);

  const state = useMemo<NotebookState>(
    () => ({
      notebookId: id,
      showPane: (pane) => showPaneRef.current(pane),
      draftQuestion: (text) => {
        // On a phone the reader is a sheet over the conversation: it closes so the question box shows.
        if (narrowRef.current) setViewer(null);
        showPaneRef.current("conversation");
        requestAnimationFrame(() => composerRef.current?.(text));
      },
      setComposer: (fill) => {
        composerRef.current = fill;
      },
      loaded,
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
      addSource: (mode = "file") => setAdding(mode),
      uploads,
      uploadFiles,
      uploadUrls,
      newerCopies: newer,
      dismissNewer: (sid) => setNewer((m) => {
        const next = new Map(m);
        next.delete(sid);
        return next;
      }),
      uploadAction: (uid, action) => {
        const q = uploadQueue.current;
        if (!q) return;
        if (action === "retry") q.retry(uid);
        else if (action === "read-scanned") q.readScanned(uid);
        else if (action === "skip-scanned") q.skipScanned(uid);
        else q.remove(uid);
      },
      removeWithUndo,
      sourceScope,
      role,
      shared: role === "member" || (notebook?.member_count ?? 0) > 0,
      canAdd,
      sourceLimit,
      settings,
      openAnswering: () => setEditing("answering"),
      ticks,
      setTick,
      ticksDiffer,
      resetTicks,
      offerUndo: offer,
      setStudioWide,
      notices,
      dismissNotice: (sid) => setNotices((m) => {
        const next = new Map(m);
        next.delete(sid);
        return next;
      }),
    }),
    [id, loaded, sources, updateSource, jobErrors, activeJob, notes, touched, uploads, uploadFiles, uploadUrls, newer, removeWithUndo, sourceScope, notices, offer, role, notebook?.member_count, canAdd, sourceLimit, settings, ticks, setTick, ticksDiffer, resetTicks],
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

  // The workspace's width, for fitting the side panes; 0 until measured (and in jsdom).
  const hasNotebook = Boolean(notebook);
  useLayoutEffect(() => {
    const el = workspace.current;
    if (!el || narrow) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [narrow, hasNotebook]);

  const fitted = width > 0 ? fitPanes(sizes, width) : { left: sizes.leftCollapsed ? PANES.rail : sizes.left, right: sizes.rightCollapsed ? PANES.rail : sizes.right, leftRail: sizes.leftCollapsed, rightRail: sizes.rightCollapsed };
  const railed = (side: Side) => (side === "left" ? fitted.leftRail : fitted.rightRail);
  // The widest a side pane may be dragged to while the conversation keeps its 420 px.
  const maxWidth = (side: Side) => {
    if (width <= 0) return PANES[side].max;
    const other = side === "left" ? fitted.right : fitted.left;
    return Math.max(PANES[side].min, Math.min(PANES[side].max, width - 2 * PANES.gutter - other - PANES.centreMin));
  };
  const setPane = (side: Side, open: boolean, from: "head" | "rail" | "splitter") => {
    if (open === !railed(side)) return;
    const stored = side === "left" ? sizes.leftCollapsed : sizes.rightCollapsed;
    // Shown as a rail only for lack of room: make room by hiding the other side pane.
    if (open && !stored) toggle(side === "left" ? "right" : "left");
    else toggle(side);
    if (from !== "splitter") focusNext.current = `${open ? "hide" : "show"}-${side}`;
  };
  useEffect(() => {
    const key = focusNext.current;
    if (!key) return;
    focusNext.current = null;
    paneButtons.current[key]?.focus();
  });
  const preview = (side: Side) => (px: number | null) => {
    setDragging(px !== null);
    if (px !== null) workspace.current?.style.setProperty(side === "left" ? "--wl" : "--wr", `${px}px`);
  };

  // The source reader: docked in the Sources pane's place on a wide screen, a sheet on a phone.
  const reading = Boolean(viewer) && !narrow;
  const closeReader = useCallback(() => {
    setViewer((current) => {
      const opener = current?.opener;
      if (opener?.isConnected) queueMicrotask(() => opener.focus());
      return null;
    });
  }, []);
  // An opened study aid widens the Studio pane as far as the conversation's minimum allows.
  const studioRoom = width > 0 ? width - 2 * PANES.gutter - (reading ? READER.min : fitted.left) - PANES.centreMin : STUDIO_WIDE;
  const rightShown = studioWide && !narrow && !fitted.rightRail ? Math.max(fitted.right, Math.min(STUDIO_WIDE, studioRoom)) : fitted.right;
  const readerMax = width > 0 ? Math.max(READER.min, Math.min(READER.max, width - 2 * PANES.gutter - rightShown - PANES.centreMin)) : READER.max;
  const readerShown = Math.min(readerMax, Math.max(READER.min, readerWidth));
  // The chip that opened the reader is shown pressed while it is open.
  const opener = viewer?.opener ?? null;
  useEffect(() => {
    if (!opener) return;
    opener.setAttribute("aria-pressed", "true");
    return () => opener.removeAttribute("aria-pressed");
  }, [opener]);
  // Focus moves to the reader's heading when a citation docks it, so the passage is read next.
  useEffect(() => {
    if (reading && viewer?.opener) readerHeading.current?.focus({ preventScroll: true });
  }, [reading, viewer]);
  // Escape closes the docked reader, unless something on top of it (a dialog, a preview) took it.
  useEffect(() => {
    if (!reading) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      closeReader();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [reading, closeReader]);

  // Phone: the panes sit side by side in a scroll-snap strip; the tab follows the swipe.
  const tabIndex = TABS.findIndex((t) => t.id === tab);
  const scrollToTab = (index: number, smooth: boolean) => {
    const el = workspace.current;
    if (!el) return;
    const left = index * el.clientWidth;
    if (typeof el.scrollTo === "function") el.scrollTo({ left, behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
    else el.scrollLeft = left;
  };
  const selectTab = (id: Tab, smooth = true) => {
    setTab(id);
    scrollToTab(TABS.findIndex((t) => t.id === id), smooth);
  };
  showPaneRef.current = (pane: Tab) => {
    if (narrow) selectTab(pane);
    else if (pane === "sources" && railed("left")) setPane("left", true, "splitter");
    else if (pane === "studio" && railed("right")) setPane("right", true, "splitter");
  };

  useCommands("notebook", () => {
    if (!notebook) return [];
    const list: Command[] = canAdd ? [{ id: "add-source", label: "Add a source", group: "Action", icon: "plus", run: () => setAdding("file") }] : [];
    if (notebook.role === "owner") list.push({ id: "share", label: "Share this notebook", group: "Action", icon: "share", run: () => setSharing(true) });
    if (notebook.role === "owner") list.push({ id: "edit-description", label: "Edit description", group: "Action", icon: "notebook", run: () => setEditing("description") });
    list.push({ id: "answering", label: "How this notebook answers", group: "Action", icon: "chat", run: () => setEditing("answering") });
    if (!narrow) {
      list.push(
        { id: "toggle-sources", label: railed("left") ? "Show sources" : "Hide sources", group: "Action", icon: railed("left") ? "panel-left-open" : "panel-left-close", run: () => setPane("left", railed("left"), "splitter") },
        { id: "toggle-studio", label: railed("right") ? "Show studio and notes" : "Hide studio and notes", group: "Action", icon: railed("right") ? "panel-right-open" : "panel-right-close", run: () => setPane("right", railed("right"), "splitter") },
      );
    }
    list.push({ id: "all-notebooks", label: "All notebooks", group: "Action", icon: "back", run: () => backToList(listPath(), id) });
    return list;
  });
  useLayoutEffect(() => {
    if (narrow) scrollToTab(tabIndex, false);
    // Only on entering the phone layout or opening the notebook: later moves come from the tabs or a swipe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow, hasNotebook]);
  useEffect(() => {
    const el = workspace.current;
    if (!el || !narrow) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!el.clientWidth) return;
        const index = Math.min(TABS.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)));
        setTab(TABS[index]!.id);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
    };
  }, [narrow, hasNotebook]);

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : delta ? (index + delta + TABS.length) % TABS.length : -1;
    if (target < 0) return;
    event.preventDefault();
    selectTab(TABS[target]!.id);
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

  // Below 900 px the panes are tab panels, and those off screen are inert; on wider screens they are
  // three labelled regions, and a side pane can be a rail.
  const pane = (name: Tab) => {
    const t = TABS.find((x) => x.id === name)!;
    const docked = name === "sources" && reading;
    const rail = !narrow && ((name === "sources" && fitted.leftRail) || (name === "studio" && fitted.rightRail));
    return {
      id: `pane-${name}`,
      className: `pane pane-${name}${rail ? " pane-rail" : ""}`,
      ...(narrow ? { role: "tabpanel" as const, "aria-labelledby": `tab-${name}`, inert: tab !== name } : { "aria-label": t.region }),
      ...(docked ? { hidden: true } : {}),
    };
  };
  const hideButton = (side: Side) =>
    narrow ? null : (
      <button
        type="button"
        className="icon-button small"
        aria-label={side === "left" ? "Hide sources" : "Hide studio"}
        aria-expanded="true"
        aria-controls={side === "left" ? "pane-sources" : "pane-studio"}
        ref={(el) => {
          paneButtons.current[`hide-${side}`] = el;
        }}
        onClick={() => setPane(side, false, "head")}
      >
        <Icon name={side === "left" ? "panel-left-close" : "panel-right-close"} />
      </button>
    );
  const rail = (side: Side) =>
    narrow || !railed(side) ? null : (
      <div className="rail">
        <button
          type="button"
          className="icon-button"
          aria-label={side === "left" ? "Show sources" : "Show studio"}
          aria-expanded="false"
          aria-controls={side === "left" ? "pane-sources" : "pane-studio"}
          ref={(el) => {
            paneButtons.current[`show-${side}`] = el;
          }}
          onClick={() => setPane(side, true, "rail")}
        >
          <Icon name={side === "left" ? "panel-left-open" : "panel-right-open"} />
        </button>
        <Icon name={side === "left" ? "sources" : "studio"} />
      </div>
    );
  const splitter = (side: Side) =>
    narrow ? null : side === "left" && reading ? (
      <Splitter
        side="left"
        label="Resize reader"
        controls="source-reader"
        value={readerShown}
        min={READER.min}
        max={readerMax}
        collapsed={false}
        onChange={setReaderWidth}
        onToggle={closeReader}
        onReset={() => setReaderWidth(READER.initial)}
        onPreview={preview("left")}
      />
    ) : (
      <Splitter
        side={side}
        label={side === "left" ? "Resize sources" : "Resize studio"}
        controls={side === "left" ? "pane-sources" : "pane-studio"}
        value={side === "left" ? fitted.left : fitted.right}
        min={PANES[side].min}
        max={maxWidth(side)}
        collapsed={railed(side)}
        onChange={(px) => resize(side, px)}
        onToggle={() => setPane(side, railed(side), "splitter")}
        onReset={() => reset(side)}
        onPreview={preview(side)}
      />
    );
  const notebookMenu: MenuItem[] = [
    ...(notebook.role === "owner" ? [{ label: "Edit description", onSelect: () => setEditing("description") }] : []),
    { label: "How this notebook answers", onSelect: () => setEditing("answering") },
    ...(notebook.copying ? [] : notebook.role === "owner" ? [{ label: "Duplicate", onSelect: () => setCopying("new") }] : settings.allow_copies ? [{ label: "Make my own copy", onSelect: () => setCopying("new") }] : []),
  ];
  const workspaceStyle = (narrow ? { "--tab": String(tabIndex) } : { "--wl": `${reading ? readerShown : fitted.left}px`, "--wr": `${rightShown}px` }) as Record<string, string> as CSSProperties;

  return (
    <NotebookContext.Provider value={state}>
      <div className="workspace-page">
        <div className="notebook-head">
          <a
            className="back-link"
            href={listPath()}
            onClick={(event) => {
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              backToList(listPath(), id);
            }}
          >
            <Icon name="back" />
            <span>All notebooks</span>
          </a>
          <h1 className="notebook-heading" tabIndex={-1}>
            {notebook.title}
          </h1>
          <Menu label="Notebook options" className="notebook-menu" items={notebookMenu} />
          <div className="head-actions">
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
        {notebook.copying && copyState ? (
          <div className="notice copy-notice">
            <span>
              Copying sources: {copyState.done} of {copyState.total}.
            </span>
            <button type="button" className="button primary small" onClick={() => setCopying("resume")}>
              Continue copying
            </button>
          </div>
        ) : null}
        {copying ? (
          <CopyDialog
            notebookId={id}
            title={notebook.title}
            owner={notebook.role === "owner"}
            {...(copying === "resume" ? { resume: true, onFinished: reloadCopy } : {})}
            onClose={() => setCopying(null)}
          />
        ) : null}
        {sharing ? (
          <ShareDialog
            notebookId={id}
            title={notebook.title}
            settings={settings}
            onSettingsChange={setSettings}
            onClose={() => setSharing(false)}
            onCountChange={(member_count) => setNotebook((n) => (n && n.member_count !== member_count ? { ...n, member_count } : n))}
          />
        ) : null}
        {editing === "description" ? <DescriptionDialog notebookId={id} settings={settings} onSaved={setSettings} onClose={() => setEditing(null)} /> : null}
        {editing === "answering" ? <AnsweringDialog notebookId={id} settings={settings} onSaved={setSettings} onClose={() => setEditing(null)} owner={notebook.role === "owner"} /> : null}
        {leaveAsk ? (
          <ConfirmDialog
            title="Leave while files are being added?"
            message={<p>{adds === 1 ? "One file is" : `${adds} files are`} not saved yet. Leaving stops the reading, and anything already read with a model would have to be read again.</p>}
            confirmLabel="Leave and stop adding"
            onConfirm={leaveAsk.leave}
            onClose={() => {
              leaveAsk.stay();
              setLeaveAsk(null);
            }}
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
                setLeaveGuard(null);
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

        <div
          ref={workspace}
          className={`workspace${dragging ? " dragging" : ""}${reading ? " reading" : ""}`}
          style={workspaceStyle}
          aria-busy={!loaded || undefined}
          // On a phone the panes are a scroller; while they load nothing in the visible one can take
          // focus, so the scroller itself can, for keyboard scrolling.
          tabIndex={narrow && !loaded ? 0 : undefined}
        >
          <section {...pane("sources")}>
            {rail("left")}
            <div className="pane-body" hidden={!narrow && fitted.leftRail}>
              <SourcesPane collapse={hideButton("left")} />
            </div>
          </section>
          {reading && viewer ? <DockedReader target={viewer} onClose={closeReader} headingRef={readerHeading} /> : null}
          {splitter("left")}
          <section {...pane("conversation")}>
            {threads ? (
              <ConversationPane initialThreads={threads} />
            ) : (
              <Skeleton label="Loading the conversation">
                <span className="skeleton skeleton-line short" />
                <span className="skeleton skeleton-block" />
                <span className="skeleton skeleton-field" />
              </Skeleton>
            )}
          </section>
          {splitter("right")}
          <section {...pane("studio")}>
            {rail("right")}
            <div className="pane-body" hidden={!narrow && fitted.rightRail}>
              <StudioPanel collapse={hideButton("right")} />
              {narrow ? <Footer /> : null}
            </div>
          </section>
        </div>

        {narrow ? (
          <div className="tabbar" role="tablist" aria-label="Notebook sections" style={workspaceStyle}>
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
                onClick={() => selectTab(t.id)}
                onKeyDown={(e) => onTabKey(e, index)}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {adding ? <AddSourceDialog initialMode={adding} onClose={() => setAdding(null)} /> : null}
      {dropping ? (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <Icon name="upload" />
            <p>Drop to add to this notebook</p>
          </div>
        </div>
      ) : null}
      {undoBar}
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      {viewer && narrow ? <ReaderSheet target={viewer} onClose={() => setViewer(null)} /> : null}
      <PrintHost />
    </NotebookContext.Provider>
  );
}
