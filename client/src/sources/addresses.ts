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

/** Text for an "N of M ready" summary of a big drop, or null when three or fewer things are in progress. */
export function progressSummary(sources: Array<{ status: string }>, uploads: number): string | null {
  const working = sources.filter((s) => s.status !== "ready" && s.status !== "failed").length + uploads;
  if (working <= 3) return null;
  const total = sources.filter((s) => s.status !== "failed").length + uploads;
  const ready = sources.filter((s) => s.status === "ready").length;
  return `${ready} of ${total} ready`;
}
