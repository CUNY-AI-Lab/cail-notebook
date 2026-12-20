import { createContext, useContext } from "react";
import type { Note, NotebookRole, NotebookSettings, SourceSummary } from "../../../shared/types";
import type { Upload } from "../sources/uploads";
import type { Undoable } from "../components/UndoBar";

export interface ViewerTarget {
  sourceId: string;
  /** The passage to highlight, if any. */
  seq?: number;
  /** The control that opened the reader (a citation chip): it is shown pressed, and gets focus back. */
  opener?: HTMLElement | null;
}

export interface NotebookState {
  notebookId: string;
  /** False while the notebook is shown from the list's summary and its sources are still loading. */
  loaded: boolean;
  sources: SourceSummary[];
  updateSource: (source: SourceSummary) => void;
  removeSource: (id: string) => void;
  /** Starts (or resumes) the indexing job of a source. */
  index: (source: SourceSummary) => void;
  jobErrors: Map<string, string>;
  activeJob: string | null;
  openViewer: (target: ViewerTarget) => void;
  notes: Note[] | null;
  setNotes: (update: (notes: Note[]) => Note[]) => void;
  /** Marks the notebook as used (the server reset its retention clock). */
  touched: () => void;
  /** Opens the Add a source dialog, on the given way of adding. */
  addSource: (mode?: AddMode) => void;
  /** Files being read and saved, each shown as a row until it becomes a source. */
  uploads: Upload[];
  uploadFiles: (files: File[], language?: string) => void;
  /** Web addresses, each fetched as its own row; `replaces` marks "Fetch again" of that source. */
  uploadUrls: (urls: string[], language?: string, replaces?: string) => void;
  /** "Fetch again": an old source's ID → the newer copy's ID, until dismissed or removed. */
  newerCopies: ReadonlyMap<string, string>;
  dismissNewer: (sourceId: string) => void;
  uploadAction: (id: string, action: UploadAction) => void;
  /**
   * The sources questions and study aids use: the viewer's ticked ones that have not failed and are
   * not waiting on an Undo bar. Always sent, since each person ticks their own.
   */
  sourceScope: string[];
  /** The owner's or a member's view. */
  role: NotebookRole;
  /** True when anyone besides the owner has access (labels and visibility choices show only then). */
  shared: boolean;
  /** True when the viewer may add sources (the owner always; members unless the owner turned it off). */
  canAdd: boolean;
  /** How many sources this notebook can hold (more when a Lab admin owns it). */
  sourceLimit: number;
  /** The owner's choices: description, answer mode and instructions; everyone with access reads them. */
  settings: NotebookSettings;
  /** Opens "How this notebook answers". */
  openAnswering: () => void;
  /** The sources the viewer has ticked. */
  ticks: ReadonlySet<string>;
  /** Ticks or unticks a source: for the owner this is also everyone's default; for a member, only theirs. */
  setTick: (source: SourceSummary, ticked: boolean) => Promise<void>;
  /** For a member whose ticks differ from the owner's: true, and `resetTicks` goes back to the owner's. */
  ticksDiffer: boolean;
  resetTicks: () => void;
  /** Removes a source at once, with Undo; the delete is sent when the Undo bar goes. */
  removeWithUndo: (source: SourceSummary) => void;
  /** Things to know about a source just added (pages not read, original not kept), until dismissed. */
  notices: Map<string, string>;
  dismissNotice: (sourceId: string) => void;
  /** Shows the Undo bar for something just removed (see components/UndoBar). */
  offerUndo: (item: Undoable) => void;
  /** Brings a pane into view: its tab on a phone; out of its rail on a wide screen. */
  showPane: (pane: "sources" | "conversation" | "studio") => void;
  /** Puts text in the question box and focuses it, without sending. */
  draftQuestion: (text: string) => void;
  /** The question box registers how it is filled (null when it goes). */
  setComposer: (fill: ((text: string) => void) | null) => void;
  /** An opened study aid widens the Studio pane on a wide screen. */
  setStudioWide: (wide: boolean) => void;
}

export type UploadAction = "retry" | "read-scanned" | "skip-scanned" | "remove";

export type AddMode = "file" | "paste" | "url";

export const NotebookContext = createContext<NotebookState | null>(null);

export function useNotebook(): NotebookState {
  const state = useContext(NotebookContext);
  if (!state) throw new Error("useNotebook outside a notebook");
  return state;
}
