// The notebook summaries the list already has, kept in memory so that opening a notebook can show
// its title and shell at once (and the route transition has something to arrive at) while the
// rest loads. Nothing is stored beyond the page.
import type { NotebookSummary } from "../../../shared/types";

const summaries = new Map<string, NotebookSummary>();

export function rememberNotebooks(list: NotebookSummary[]): void {
  for (const n of list) summaries.set(n.id, n);
}

export function cachedNotebook(id: string): NotebookSummary | null {
  return summaries.get(id) ?? null;
}

export function forgetNotebook(id: string): void {
  summaries.delete(id);
}

/** Every summary seen this page, in the order the list gave them. */
export function cachedNotebooks(): NotebookSummary[] {
  return [...summaries.values()];
}

/** For tests: forget everything. */
export function clearNotebookCache(): void {
  summaries.clear();
}
