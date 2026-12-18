// Text windows of a source around a cited passage, fetched once and shared by the citation preview
// and the reader, so that a chip read in the preview opens in the reader at once. Failures are not
// kept; the cache holds the most recent 60 windows.
import type { TextWindow } from "../../../shared/types";
import { endpoints } from "../api/endpoints";

const cache = new Map<string, Promise<TextWindow>>();

export function windowAround(notebookId: string, sourceId: string, seq: number): Promise<TextWindow> {
  const key = `${notebookId}\u0000${sourceId}\u0000${seq}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const request = endpoints.sourceText(notebookId, sourceId, { around: seq });
  cache.set(key, request);
  request.catch(() => cache.delete(key));
  if (cache.size > 60) cache.delete(cache.keys().next().value as string);
  return request;
}

/** The text of passage `seq` in a window, or null if the window does not hold it. */
export function passageText(window: TextWindow, seq: number): string | null {
  const passage = window.passages.find((p) => p.seq === seq);
  if (!passage) return null;
  return window.text.slice(passage.start - window.offset, passage.end - window.offset).trim();
}

/** Forgets every window (between tests). */
export function clearWindows(): void {
  cache.clear();
}
