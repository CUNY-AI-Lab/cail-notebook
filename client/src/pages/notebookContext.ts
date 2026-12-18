import { createContext, useContext } from "react";
import type { Note, SourceSummary } from "../../../shared/types";

export interface ViewerTarget {
  sourceId: string;
  /** The passage to highlight, if any. */
  seq?: number;
  /** The control that opened the reader (a citation chip): it is shown pressed, and gets focus back. */
  opener?: HTMLElement | null;
}

export interface NotebookState {
  notebookId: string;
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
}

export type AddMode = "file" | "paste" | "url";

export const NotebookContext = createContext<NotebookState | null>(null);

export function useNotebook(): NotebookState {
  const state = useContext(NotebookContext);
  if (!state) throw new Error("useNotebook outside a notebook");
  return state;
}
