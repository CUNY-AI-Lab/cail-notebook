// Gateway access over the GATEWAY service binding only (a same-zone global fetch() to the public
// URL reaches the zone origin and answers 404). Catalog cache, model choice, model controls and
// the buffered-reply helpers live here.
import { CailError, createCailClient, createTopModelPicker, type CailClient, type CailCredential, type CailModelCatalogEntry } from "@cuny-ai-lab/cail-client";
import type { Env } from "../env";
import { AppError } from "../errors";
import { logger } from "../logging";
import { hasToolMarkup, markupToolCalls, withoutToolMarkup } from "./tool-markup";

export const APP = "notebook";
const CATALOG_CACHE_MS = 10 * 60 * 1000;
const CATALOG_RETRY_MS = 30_000;
const CATALOG_TIMEOUT_MS = 5_000;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;

export type CatalogRow = CailModelCatalogEntry;

/** A client whose every request goes to env.GATEWAY. */
export function gatewayClient(env: Env): CailClient {
  const binding = env.GATEWAY;
  return createCailClient({
    app: APP,
    fetchImpl: (input, init) => {
      if (!binding) throw new AppError("gateway_unavailable", "The model service is unreachable from this tool.", 503, true);
      return binding.fetch(input as RequestInfo, init);
    },
  });
}

// Per-isolate catalog cache keyed by binding. Concurrent requests share one read with its own short
// deadline, so one person cancelling cannot poison the cache. A failed read is held for 30 s.
interface CatalogCache {
  at: number;
  rows: Map<string, CatalogRow>;
  read: boolean;
  pending: Promise<Map<string, CatalogRow>> | null;
}
const caches = new WeakMap<object, CatalogCache>();

export function resetCatalogCache(env: Env): void {
  if (env.GATEWAY) caches.delete(env.GATEWAY);
}

export async function catalog(env: Env): Promise<{ rows: Map<string, CatalogRow>; read: boolean }> {
  const key = env.GATEWAY ?? env;
  let cache = caches.get(key);
  if (!cache) {
    cache = { at: 0, rows: new Map(), read: false, pending: null };
    caches.set(key, cache);
  }
  const current = cache;
  if (Date.now() - current.at <= CATALOG_CACHE_MS) return { rows: current.rows, read: current.read };
  current.pending ??= gatewayClient(env)
    .getCatalogSnapshot({ modality: "all", signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) })
    .then(
      (snapshot) => {
        current.at = Date.now();
        current.rows = new Map(snapshot.data.map((row) => [row.id, row]));
        current.read = true;
      },
      () => {
        current.at = Date.now() - CATALOG_CACHE_MS + CATALOG_RETRY_MS;
        current.rows = new Map();
        current.read = false;
      },
    )
    .then(() => current.rows)
    .finally(() => {
      current.pending = null;
    });
  await current.pending;
  return { rows: current.rows, read: current.read };
}

export const DEFAULT_VERIFIED_MODELS = "deepseek-v4.1-flash-1214";
export const DEFAULT_REMINDER_MODELS = "gpt-oss-120b";

/** A comma list of model IDs from a variable, or from its default when unset. */
export function modelList(value: string | undefined, fallback: string): string[] {
  return (value ?? fallback).split(",").map((id) => id.trim()).filter(Boolean);
}

/**
 * Catalog rows a person may pick for chat: active text-generation models that are on the verified
 * list (CHAT_MODELS_VERIFIED), in the list's order. Retrieval is run in code (BUILD-PLAN-4 phase 1),
 * so a model need not offer function calling.
 */
export function chatModels(rows: Map<string, CatalogRow>, verified: string[]): CatalogRow[] {
  return verified.map((id) => rows.get(id)).filter((row): row is CatalogRow => Boolean(row && row.status === "active" && row.capabilities.includes("text-generation")));
}

// Module scope, as cail-client asks: remembers the Gateway's top pick for five minutes.
const topModel = createTopModelPicker(["text-generation"]);

/**
 * The person's choice if it is verified and the catalog offers it; else the Gateway's top pick if
 * verified; else the first verified model. If no verified model is active (retired or renamed),
 * the top pick answers so chat never goes dark, and `notebook.model.unverified_default` is logged.
 */
export async function resolveChatModel(env: Env, requested: string | undefined): Promise<CatalogRow> {
  const { rows } = await catalog(env);
  const offered = chatModels(rows, modelList(env.CHAT_MODELS_VERIFIED, DEFAULT_VERIFIED_MODELS));
  const chosen = requested ? offered.find((row) => row.id === requested) : undefined;
  if (chosen) return chosen;
  const picked = await topModel(gatewayClient(env));
  const top = offered.find((row) => row.id === picked?.id) ?? offered[0];
  if (top) return top;
  const row = picked ? (rows.get(picked.id) ?? picked) : undefined;
  if (!row) throw new AppError("model_unavailable", "No model is available right now. Try again in a few minutes.", 503, false);
  logger(env).emit("notebook.model.unverified_default", { error_type: "no_verified_model" });
  return row;
}

/** The first model in `ids` that the catalog lists as active with every needed capability. */
export async function firstAvailable(env: Env, ids: string[], needs: string[]): Promise<CatalogRow | null> {
  const { rows } = await catalog(env);
  for (const id of ids) {
    const row = rows.get(id);
    if (row && row.status === "active" && needs.every((need) => row.capabilities.includes(need))) return row;
  }
  return null;
}

// Output budget and reasoning controls, from the model's catalog row (copied from Manuscript Desk's
// server/model.js). Workers AI defaults max_tokens to 256 when omitted, which truncates replies.
const MAX_OUTPUT_TOKENS = 16_000;
const REASONING_HEADROOM_TOKENS = 4_000;
const REASONING_MAX_TOKENS = 10_000;

export function modelControls(row: CatalogRow | undefined, expectedOutputTokens: number): Record<string, unknown> {
  const contextCap = Number.isInteger(row?.context_length) && (row?.context_length ?? 0) > 0 ? Math.floor((row?.context_length ?? 0) / 2) : Infinity;
  if (row?.capabilities.includes("reasoning")) {
    // The Gateway rejects reasoning_effort for a model without the reasoning capability.
    return {
      max_tokens: Math.min(REASONING_HEADROOM_TOKENS + expectedOutputTokens, REASONING_MAX_TOKENS, contextCap),
      reasoning_effort: "low",
      ...(row.provider === "workers-ai" ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    };
  }
  if (row && row.provider !== "workers-ai") return { max_tokens: Math.min(Math.max(expectedOutputTokens * 2, 4000), MAX_OUTPUT_TOKENS) };
  return { max_tokens: Math.min(MAX_OUTPUT_TOKENS, contextCap) };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ModelReply {
  content: string;
  tool_calls: ToolCall[];
  finish_reason: string | null;
  usage: { prompt_tokens?: number; completion_tokens?: number } | null;
}

export async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REPLY_BYTES) {
      await reader.cancel();
      throw new AppError("invalid_model_response", "The model returned a response this tool could not read. Try again.", 502);
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("invalid_model_response", "The model returned a response this tool could not read. Try again.", 502);
  }
}

/** One buffered chat call: its content and tool calls. A cut-off reply with nothing in it is an error. */
export async function chatOnce(env: Env, payload: Record<string, unknown>, credential: CailCredential, signal: AbortSignal, requestId: string, sessionId?: string): Promise<ModelReply> {
  const response = await gatewayClient(env).chatCompletions(payload as never, credential, { signal, correlation: correlation(requestId), ...(sessionId ? { sessionId } : {}) });
  const data = (await boundedJson(response)) as { choices?: Array<{ finish_reason?: string; message?: { content?: unknown; tool_calls?: unknown } }>; usage?: ModelReply["usage"] } | null;
  const choice = data?.choices?.[0];
  const message = choice?.message ?? {};
  let content = typeof message.content === "string" ? message.content : "";
  let calls = (Array.isArray(message.tool_calls) ? message.tool_calls : [])
    .filter((call): call is ToolCall => typeof call?.function?.name === "string" && typeof call.function.arguments === "string")
    .slice(0, 8)
    .map((call, at) => ({ id: typeof call.id === "string" && call.id.length <= 120 ? call.id : `call_${at + 1}`, type: "function" as const, function: { name: call.function.name.slice(0, 64), arguments: call.function.arguments.slice(0, 20_000) } }));
  if (hasToolMarkup(content)) {
    // A call written as text (DSML) is a call when tools were offered; it is never part of an answer.
    const offered = Array.isArray(payload.tools) && payload.tool_choice !== "none";
    if (offered && calls.length === 0) calls = markupToolCalls(content);
    content = withoutToolMarkup(content);
  }
  const finish = choice?.finish_reason ?? null;
  if (!content.trim() && calls.length === 0) {
    if (finish === "length") throw new AppError("model_output_limit", "The model ran out of room before it answered. Try a narrower question.", 502);
    throw new AppError("invalid_model_response", "The model returned an empty answer. Try again.", 502);
  }
  return { content, tool_calls: calls, finish_reason: finish, usage: data?.usage ?? null };
}

/** The streaming variant: the live Response (text/event-stream). */
export async function chatStream(env: Env, payload: Record<string, unknown>, credential: CailCredential, signal: AbortSignal, requestId: string, sessionId?: string): Promise<Response> {
  return gatewayClient(env).chatCompletions({ ...payload, stream: true } as never, credential, { signal, correlation: correlation(requestId), ...(sessionId ? { sessionId } : {}) });
}

export function correlation(requestId: string) {
  const hex = () => crypto.randomUUID().replaceAll("-", "");
  return { request_id: requestId, trace_id: hex(), span_id: hex().slice(0, 16), trace_flags: 0 as const };
}

export { CailError };
