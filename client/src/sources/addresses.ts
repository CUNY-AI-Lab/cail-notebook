// Web addresses typed into "Add a source": one per line, at most ten.
export const MAX_ADDRESSES = 10;

export interface ParsedAddresses {
  urls: string[];
  /** Lines that are not http(s) addresses. */
  invalid: string[];
  /** More than MAX_ADDRESSES distinct addresses were given. */
  tooMany: boolean;
}

/** Blank lines are ignored and repeats dropped; the order is kept. */
export function parseAddresses(text: string): ParsedAddresses {
  const urls: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    if (!/^https?:\/\/\S+$/iu.test(line)) {
      invalid.push(line);
      continue;
    }
    if (seen.has(line)) continue;
    seen.add(line);
    urls.push(line);
  }
  return { urls: urls.slice(0, MAX_ADDRESSES), invalid, tooMany: urls.length > MAX_ADDRESSES };
}

/**
 * Text for an "N of M ready" summary of a big drop. It appears when more than three things are in
 * progress and, once shown (`showing`), stays until nothing is: files still being read or uploaded in
 * the page count as in progress until they are saved (BUILD-PLAN-4 phase 2). Failed ones do not count.
 */
export function progressSummary(sources: Array<{ status: string }>, uploads: Array<{ state: string }>, showing = false): string | null {
  const pending = uploads.filter((u) => u.state !== "failed").length;
  const working = sources.filter((s) => s.status !== "ready" && s.status !== "failed").length + pending;
  if (working === 0 || (working <= 3 && !showing)) return null;
  const total = sources.filter((s) => s.status !== "failed").length + pending;
  const ready = sources.filter((s) => s.status === "ready").length;
  return `${ready} of ${total} ready`;
}
