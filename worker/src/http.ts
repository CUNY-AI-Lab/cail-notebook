// Request helpers: bounded JSON bodies, response helpers, store-error mapping.
import { AppError } from "./errors";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers } });
}

/** Reads a request body as text, refusing more than `limit` bytes (declared or streamed). */
export async function boundedText(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get("content-length"));
  if (declared > limit) throw new AppError("body_too_large", "This is too large to send. Try a smaller file or less text.", 413);
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new AppError("body_too_large", "This is too large to send. Try a smaller file or less text.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export type JsonObject = { [key: string]: unknown };

export async function readJson(request: Request, limit: number): Promise<JsonObject> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new AppError("invalid_request", "Send a JSON request.", 415);
  let data: unknown;
  try {
    data = JSON.parse(await boundedText(request, limit));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_request", "The request could not be read.", 400);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new AppError("invalid_request", "The request could not be read.", 400);
  return data as JsonObject;
}

const STORE_ERRORS: Record<string, [number, string, string]> = {
  not_found: [404, "not_found", "Not found."],
  source_not_found: [404, "not_found", "Not found."],
  job_not_found: [404, "not_found", "Not found."],
  note_not_found: [404, "not_found", "Not found."],
  source_not_ready: [409, "source_not_ready", "This source is still being indexed. Try again when it is ready."],
  source_empty: [400, "source_empty", "This source has no text to read."],
  source_too_long: [413, "source_too_long", "This source is longer than the 1.5 million characters one source can hold. Split it into parts."],
  too_many_sources: [409, "limit_reached", "A notebook can hold 50 sources. Remove one to add another."],
  too_many_passages: [409, "limit_reached", "This notebook is full (about a million words). Remove a source or start a new notebook."],
  too_many_notes: [409, "limit_reached", "You can keep 500 notes in a notebook. Delete some to add more."],
  too_many_artifacts: [409, "limit_reached", "You can keep 200 study aids in a notebook. Delete some to make more."],
  member_notes_limit: [409, "limit_reached", "You can keep 100 notes of your own in a notebook shared with you. Delete some of yours to add more."],
  member_artifacts_limit: [409, "limit_reached", "You can keep 40 study aids of your own in a notebook shared with you. Delete some of yours to make more."],
  members_notes_full: [409, "limit_reached", "People with access to this notebook have made as many notes as it holds. Ask its owner to clear some."],
  members_artifacts_full: [409, "limit_reached", "People with access to this notebook have made as many study aids as it holds. Ask its owner to clear some."],
  copy_out_of_order: [409, "copy_out_of_order", "Copy this source's parts in order, from the first."],
  vector_invalid: [502, "invalid_model_response", "The embedding service returned a response this tool could not read. Try again."],
};

/** Maps an error thrown by a NotebookStore RPC (its message is a code) to the app's errors. */
export function storeError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : "";
  const known = STORE_ERRORS[message];
  return known ? new AppError(known[1], known[2], known[0]) : error;
}

export async function viaStore<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    throw storeError(error);
  }
}

/** A trimmed single-line string of 1..max characters, or the fallback when absent. */
export function cleanTitle(value: unknown, max: number, fallback?: string): string {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback;
    throw new AppError("invalid_request", "Give it a title.", 400);
  }
  if (typeof value !== "string") throw new AppError("invalid_request", "A title must be text.", 400);
  const title = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!title) {
    if (fallback !== undefined) return fallback;
    throw new AppError("invalid_request", "Give it a title.", 400);
  }
  return title.slice(0, max);
}
