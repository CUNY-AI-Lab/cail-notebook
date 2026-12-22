// The cited chat loop (plan section 2.6): whole-context or tool-based retrieval, then a streamed
// answer whose citation markers are rewritten as they arrive. Server-sent events to the page.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { AnswerCut, Message } from "../../shared/types";
import { uncitedParagraphs } from "../../shared/citations";
import { chipsToIds, CitationRewriter, type CitationTarget } from "./citations";
import type { Env } from "./env";
import { AppError, errorBody, errorShape } from "./errors";
import { z } from "zod";
import { readModelJson } from "./artifacts/json";
import { chatOnce, chatStream, DEFAULT_REMINDER_MODELS, modelControls, modelList, type CatalogRow } from "./gateway/client";
import { jsonFormat, PLAN_SCHEMA } from "./gateway/formats";
import { MarkupGuard } from "./gateway/tool-markup";
import { embed } from "./gateway/embeddings";
import { estimateTokens } from "./passages";
import { citingReminder, escapeText, outlineBlock, passageBlock, PLAN_LIMITS, planPrompt, planRequest, retrievalPrompt, retrievalQuestion, wholeContextPrompt, type AnswerStyle } from "./prompts/chat";
import type { ContextPassage, Hit, SourceForModel } from "./store/NotebookStore";
import type { notebookStub } from "./store/address";

/** Planning calls per turn: one, and a second only when the first found it was not enough. */
export const MAX_PLANS = 2;
/** Passages the first search may supply, and all searches and reads together. */
const FIRST_SEARCH_TOKENS = 12_000;
const FOUND_TOKENS = 28_000;
/** What the planner sees of the conversation. */
const PLAN_HISTORY_MESSAGES = 6;
const PLAN_MESSAGE_CHARS = 1_000;
const PLAN_TOKENS = 800;
const HISTORY_MESSAGES = 8;
/** Most passages cited in earlier turns that are shown again on a follow-up (retrieval mode). */
const EARLIER_PASSAGES = 24;
const ANSWER_TOKENS = 2_500;
const MAX_QUESTION_CHARS = 8_000;
/** Asked once when a model answers the final round with a tool call written as text and nothing else. */
const ANSWER_NOW = "You cannot search. Answer the question now, in prose, from the passages above, citing them by their IDs. If they do not answer it, say so.";

type Stub = ReturnType<typeof notebookStub>;

export interface TurnInput {
  env: Env;
  stub: Stub;
  credential: CailCredential;
  threadId: string;
  content: string;
  model: CatalogRow;
  sourceIds?: string[];
  requestId: string;
  signal: AbortSignal;
  wholeContextTokens: number;
  embeddingModel: string;
  /** The owner's answer mode and instructions; standard with none when absent. */
  style?: AnswerStyle;
}

export interface TurnOutcome {
  status: "ok" | "error" | "cancelled";
  code: string | null;
  whole: boolean;
  /** Planning calls made (retrieval mode). */
  rounds: number;
  /** Times the markup guard caught tool markup in a reply (it never reaches the page). */
  markup: number;
  citations: number;
  dropped: number;
  uncited: number;
  /** Searches run this turn (the one before the loop included) and passages they returned. */
  searches: number;
  hits: number;
}

export function validQuestion(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new AppError("invalid_request", "Type a question.", 400);
  if (value.length > MAX_QUESTION_CHARS) throw new AppError("invalid_request", "That question is too long. Keep it under 8,000 characters.", 400);
  return value.trim();
}

type Send = (event: string, data: unknown) => Promise<void>;

/** Parses an OpenAI-style SSE stream: yields content deltas and the finish reason, and `end` at [DONE]. A stream that ends with neither was cut off. */
async function* streamDeltas(response: Response, signal: AbortSignal): AsyncGenerator<{ content?: string; finish?: string | null; end?: boolean }> {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) return;
  // Stop reading the moment the person cancels, whatever the upstream body does.
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  let buffer = "";
  for (;;) {
    signal.throwIfAborted();
    const { value, done } = await reader.read();
    // A last line may arrive without its newline.
    buffer += done ? "\n" : value;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        yield { end: true };
        return;
      }
      let event: { choices?: Array<{ delta?: { content?: unknown }; finish_reason?: string | null }>; error?: { code?: string; message?: string } };
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.error) throw new AppError("upstream_error", "The model stopped with an error. Try again.", 502, true);
      const choice = event.choices?.[0];
      const content = typeof choice?.delta?.content === "string" ? choice.delta.content : undefined;
      if (content || choice?.finish_reason) yield { content, finish: choice?.finish_reason ?? null };
    }
    if (done) return;
  }
}

function sourceTag(value: string): number | null {
  const match = /^S?(\d{1,4})$/iu.exec(value.trim());
  return match ? Number(match[1]) : null;
}

function capByTokens<T extends { text: string }>(items: T[], budget: number): T[] {
  const out: T[] = [];
  let used = 0;
  for (const item of items) {
    const tokens = estimateTokens(item.text) + 20;
    if (used + tokens > budget && out.length > 0) break;
    out.push(item);
    used += tokens;
  }
  return out;
}

/** Search results: each hit with its neighbours, every passage under its own ID so a citation is exact. */
function hitBlock(hits: Hit[]): string {
  if (hits.length === 0) return "No passages matched.";
  return hits
    .map((hit) => {
      const attrs = `source="${escapeText(hit.source_title)}"${hit.heading ? ` section="${escapeText(hit.heading)}"` : ""}`;
      return `<result ${attrs}>\n${hit.passages.map((p) => `<passage id="${p.id}"${p.page ? ` page="${escapeText(p.page)}"` : ""}>${escapeText(p.text)}</passage>`).join("\n")}\n</result>`;
    })
    .join("\n");
}

/**
 * Runs one turn and writes its events through `send`. Never throws: an error becomes an `error`
 * event. The person's message is stored first (once: asking an unanswered question again reuses it).
 * An answer that ends early, because the person stopped it or left, the model hit its length limit or
 * the connection dropped, is stored as far as it got, with why (`cut`).
 */
export async function runTurn(input: TurnInput, sendEvent: Send): Promise<TurnOutcome> {
  const { stub, env, credential, signal, requestId, model } = input;
  const outcome: TurnOutcome = { status: "ok", code: null, whole: false, rounds: 0, markup: 0, citations: 0, dropped: 0, uncited: 0, searches: 0, hits: 0 };
  const supplied = new Map<string, CitationTarget>();
  const readSources = new Set<number>();
  // The page has gone: a write to it failed.
  let gone = false;
  const send: Send = async (event, data) => {
    try {
      await sendEvent(event, data);
    } catch (error) {
      gone = true;
      throw error;
    }
  };
  /** Stores what has been written, with why it ends there; false when nothing has. Set once an answer starts. */
  let keep: ((cut: AnswerCut) => Promise<boolean>) | null = null;
  try {
    const sources = await stub.sourcesForModel(input.sourceIds);
    if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, before asking.", 409);
    const stored: Message[] = await stub.messages(input.threadId, HISTORY_MESSAGES);
    // A question that failed or was stopped before any answer is not part of the conversation the model sees.
    const history = stored.filter((m, i) => m.role === "assistant" || stored[i + 1]?.role === "assistant");
    const newest = stored.at(-1);
    const userMessage = newest?.role === "user" && newest.content === input.content ? newest : await stub.addMessage({ thread_id: input.threadId, role: "user", content: input.content, citations: [], model: null, sources_used: null });
    if (history.length === 0) await stub.nameThread(input.threadId, input.content.replace(/\s+/gu, " ").slice(0, 80));
    const historyMessages = history.map((m: Message) => ({ role: m.role, content: m.role === "assistant" ? chipsToIds(m.content, m.citations) : m.content }));

    const totalTokens = sources.reduce((sum: number, s: SourceForModel) => sum + s.token_estimate, 0);
    const register = async (passages: Array<{ id: string }>) => {
      const unknown = passages.map((p) => p.id).filter((id) => !supplied.has(id));
      if (unknown.length === 0) return;
      for (const target of await stub.resolvePassages(unknown)) {
        supplied.set(target.id, target);
        readSources.add(target.source_n);
      }
    };

    let finalPayload: Record<string, unknown>;
    const controls = modelControls(model, ANSWER_TOKENS);
    // Empty for the default model, whose request stays byte-for-byte as before.
    const reminder = citingReminder(model.id, modelList(env.CITING_REMINDER_MODELS, DEFAULT_REMINDER_MODELS));
    const last = (content: string) => (reminder ? `${content}\n\n${reminder}` : content);

    if (totalTokens <= input.wholeContextTokens) {
      outcome.whole = true;
      await send("status", { text: sources.length === 1 ? "Reading the source" : `Reading ${sources.length} sources` });
      const passages: ContextPassage[] = await stub.allPassages(sources.map((s: SourceForModel) => s.id));
      await register(passages);
      finalPayload = { model: model.id, messages: [{ role: "system", content: wholeContextPrompt(sources, passages, input.style) }, ...historyMessages, { role: "user", content: last(input.content) }], ...controls };
    } else {
      // A follow-up often builds on passages cited before. They go back in with their text, and count
      // as supplied this turn, so the model can cite them again without a fresh search.
      const earlierIds = [...new Set(history.flatMap((m: Message) => (m.role === "assistant" ? m.citations.map((c) => c.id) : [])).reverse())].slice(0, EARLIER_PASSAGES);
      const earlier: ContextPassage[] = earlierIds.length ? await stub.passagesByIds(earlierIds, input.sourceIds) : [];
      await register(earlier);
      const found = await gather(input, sources, history, outcome, send);
      await register(found.passages);
      // The answer request offers no tools and holds no tool messages: the passages arrive with the question.
      finalPayload = {
        model: model.id,
        messages: [{ role: "system", content: retrievalPrompt(sources, earlier, input.style) }, ...historyMessages, { role: "user", content: last(retrievalQuestion(found.block, input.content)) }],
        ...controls,
      };
    }

    const rewriter = new CitationRewriter(supplied);
    const guard = new MarkupGuard();
    let content = "";
    const emit = async (text: string) => {
      if (!text) return;
      const fresh = rewriter.takeNew();
      if (fresh.length) await send("citations", { citations: fresh });
      content += text;
      await send("delta", { text });
    };
    let saved = false;
    const finishTurn = async (cut: AnswerCut | null) => {
      const sourcesRead = footer(outcome, sources.length, readSources);
      outcome.citations = rewriter.citations.length;
      outcome.dropped = rewriter.dropped;
      outcome.uncited = uncitedParagraphs(content).length;
      const assistant = await stub.addMessage({ thread_id: input.threadId, role: "assistant", content, citations: rewriter.citations, model: model.id, sources_used: sourcesRead, cut });
      saved = true;
      await send("done", { message_id: assistant.id, user_message_id: userMessage.id, uncited_count: outcome.uncited, dropped_citations: outcome.dropped, mode: outcome.whole ? "whole" : "search", sources_read: sourcesRead, cut });
    };
    keep = async (cut) => {
      if (saved) return true;
      const rest = rewriter.push(guard.flush()) + rewriter.flush();
      content += rest;
      if (!content.trim()) return false;
      if (!gone && !signal.aborted) {
        const fresh = rewriter.takeNew();
        if (fresh.length) await send("citations", { citations: fresh });
        if (rest) await send("delta", { text: rest });
      }
      try {
        await finishTurn(cut);
      } catch (error) {
        if (!saved) throw error;
      }
      return true;
    };
    await send("status", { text: "Writing the answer" });
    const response = await chatStream(env, finalPayload, credential, signal, requestId, input.threadId);
    let finish: string | null = null;
    let ended = false;
    for await (const delta of streamDeltas(response, signal)) {
      if (delta.content) await emit(rewriter.push(guard.push(delta.content)));
      if (delta.finish) finish = delta.finish;
      if (delta.finish || delta.end) ended = true;
    }
    // Cancelling the read ends the loop as if the stream had finished.
    signal.throwIfAborted();
    await emit(rewriter.push(guard.flush()));
    if (guard.tripped) outcome.markup++;
    if (guard.tripped && !content.trim()) {
      // Markup instead of an answer: ask once more, saying plainly that there is nothing to call.
      const retry = await chatOnce(env, { ...finalPayload, messages: [...(finalPayload.messages as Array<Record<string, unknown>>), { role: "user", content: ANSWER_NOW }] }, credential, signal, requestId, input.threadId);
      const again = new MarkupGuard();
      const text = again.push(retry.content) + again.flush();
      if (again.tripped) outcome.markup++;
      for (let at = 0; at < text.length; at += 60) await emit(rewriter.push(text.slice(at, at + 60)));
      if (!content.trim()) throw new AppError("invalid_model_response", "The model did not write an answer. Try again, or choose another model.", 502);
    }
    if (!content.trim() && !rewriter.citations.length && finish === "length") throw new AppError("model_output_limit", "The model ran out of room before it answered. Try a narrower question.", 502);
    await emit(rewriter.flush());
    const tail = rewriter.takeNew();
    if (tail.length) await send("citations", { citations: tail });
    if (!content.trim()) throw new AppError("invalid_model_response", "The model returned an empty answer. Try again.", 502);

    // Tool markup ends an answer on purpose; what came before it, or the second try, is whole.
    const cut: AnswerCut | null = guard.tripped ? null : !ended ? "dropped" : finish === "length" ? "length" : null;
    if (cut === "dropped") {
      outcome.status = "error";
      outcome.code = "stream_ended";
    }
    await finishTurn(cut);
  } catch (error) {
    const shape = errorShape(error);
    outcome.status = shape.status === 499 || signal.aborted ? "cancelled" : "error";
    outcome.code = shape.code;
    const stopped = gone || (signal.aborted && (signal.reason as { name?: string } | undefined)?.name !== "TimeoutError");
    try {
      if (keep && (await keep(stopped ? "stopped" : "dropped"))) return outcome;
    } catch {
      // Nothing could be kept: the error is reported below.
    }
    if (!signal.aborted) {
      try {
        await send("error", errorBody(shape, requestId));
      } catch {
        // The page has gone; nothing more to tell it.
      }
    }
  }
  return outcome;
}

/** The line under an answer saying what it drew on. */
function footer(outcome: TurnOutcome, sourceCount: number, readSources: Set<number>): string {
  if (outcome.whole) return `Read ${sourceCount === 1 ? "the source" : `all ${sourceCount} sources`} in full`;
  if (readSources.size)
    return `Searched ${sourceCount === 1 ? "the source" : `${sourceCount} sources`}; read passages from ${[...readSources].sort((a, b) => a - b).map((n) => `S${n}`).join(", ")}`;
  if (outcome.searches) return `Searched the sources ${outcome.searches === 1 ? "once" : `${outcome.searches} times`}; nothing matched`;
  return "Answered without reading passages";
}

/** What a planning call may ask for; anything malformed reads as "enough" (answer with what was found). */
const PlanSchema = z.object({
  enough: z.boolean().catch(true),
  queries: z.array(z.string()).catch([]),
  sources: z.array(z.string()).catch([]),
  read: z.array(z.object({ source: z.string(), from: z.coerce.number(), to: z.coerce.number() })).catch([]),
  outline: z.array(z.string()).catch([]),
});
export type Plan = z.infer<typeof PlanSchema>;
const ENOUGH: Plan = { enough: true, queries: [], sources: [], read: [], outline: [] };

/** A planner's reply as a plan. Garbage, tool markup or an empty reply is "enough". */
export function parsePlan(content: string): Plan {
  const value = readModelJson(content);
  if (!value || typeof value !== "object" || Array.isArray(value)) return ENOUGH;
  const plan = PlanSchema.safeParse(value);
  if (!plan.success) return ENOUGH;
  return {
    enough: plan.data.enough,
    queries: plan.data.queries.map((q) => q.replace(/\s+/gu, " ").trim().slice(0, 500)).filter(Boolean).slice(0, PLAN_LIMITS.queries),
    sources: plan.data.sources.slice(0, 50),
    read: plan.data.read.filter((r) => Number.isFinite(r.from) && Number.isFinite(r.to)).slice(0, PLAN_LIMITS.read),
    outline: plan.data.outline.slice(0, PLAN_LIMITS.outline),
  };
}

/** The first search: the question, and for a follow-up the person's previous question with it. */
export function firstQuery(question: string, history: Message[]): string {
  const previous = [...history].reverse().find((m) => m.role === "user")?.content;
  return (previous ? `${previous.replace(/\s+/gu, " ").trim().slice(0, 240)} ${question}` : question).slice(0, 500);
}

/** The last turns, for the planner: assistant turns with their citation IDs, each kept short. */
function conversationText(history: Message[]): string {
  return history
    .slice(-PLAN_HISTORY_MESSAGES)
    .map((m) => `${m.role === "user" ? "Person" : "Assistant"}: ${escapeText((m.role === "assistant" ? chipsToIds(m.content, m.citations) : m.content).replace(/\s+/gu, " ").trim().slice(0, PLAN_MESSAGE_CHARS))}`)
    .join("\n");
}

interface Found {
  /** Search results and read ranges, each passage under its own ID. */
  block: string;
  passages: ContextPassage[];
}

/**
 * Retrieval for one question, run in code: a search for the question, then at most two planning
 * calls in JSON mode whose searches, reads and outlines the Worker runs. A planning call that fails
 * or returns nothing usable ends the planning; the answer is written from what was found.
 */
async function gather(input: TurnInput, sources: SourceForModel[], history: Message[], outcome: TurnOutcome, send: Send): Promise<Found> {
  const { stub, env, credential, signal, requestId, model } = input;
  const byN = new Map(sources.map((s) => [s.n, s]));
  const seen = new Set<string>();
  const blocks: string[] = [];
  const passages: ContextPassage[] = [];
  const searched: string[] = [];
  let outlines = "";
  let used = 0;
  let vectorFailed = false;
  const keep = (list: ContextPassage[]): ContextPassage[] => list.filter((p) => !seen.has(p.id));
  const add = (block: string, list: ContextPassage[]) => {
    for (const p of list) seen.add(p.id);
    passages.push(...list);
    used += list.reduce((sum, p) => sum + estimateTokens(p.text) + 20, 0);
    blocks.push(block);
  };
  const search = async (query: string, sourceIds: string[] | undefined, budget: number, quiet: boolean) => {
    searched.push(query);
    if (!quiet) await send("status", { text: `Searching for “${query.slice(0, 80)}”` });
    let vector: number[] | null = null;
    try {
      [vector] = (await embed(env, input.embeddingModel, [query], credential, signal, requestId)) as [number[]];
    } catch (error) {
      // Quota and sign-in problems stop the turn; anything else falls back to keyword search.
      const shape = errorShape(error);
      if (shape.status === 401 || shape.code === "quota_exceeded" || signal.aborted) throw error;
      vectorFailed = true;
    }
    const ids = sourceIds?.length ? sourceIds : input.sourceIds;
    const { hits } = await stub.search({ query, vector, ...(ids?.length ? { sourceIds: ids } : {}), k: 12 });
    outcome.searches++;
    const fresh = hits.map((hit: Hit) => ({ ...hit, passages: keep(hit.passages) })).filter((hit: Hit) => hit.passages.length);
    const kept = capByTokens(fresh.map((hit: Hit) => ({ ...hit, text: hit.passages.map((p) => p.text).join(" ") })), Math.max(0, Math.min(budget, FOUND_TOKENS - used)));
    outcome.hits += kept.reduce((n: number, hit: Hit) => n + hit.passages.length, 0);
    if (kept.length) add(hitBlock(kept), kept.flatMap((hit: Hit) => hit.passages));
  };

  await send("status", { text: "Searching your sources" });
  await search(firstQuery(input.content, history), undefined, FIRST_SEARCH_TOKENS, true);

  for (let round = 0; round < MAX_PLANS && used < FOUND_TOKENS; round++) {
    signal.throwIfAborted();
    let plan = ENOUGH;
    try {
      const reply = await chatOnce(
        env,
        {
          model: model.id,
          temperature: 0,
          response_format: jsonFormat(model, "plan", PLAN_SCHEMA),
          messages: [
            { role: "system", content: planPrompt(sources) },
            { role: "user", content: planRequest(conversationText(history), input.content, blocks.join("\n") || "None yet.", searched, outlines) },
          ],
          ...modelControls(model, PLAN_TOKENS),
        },
        credential,
        signal,
        requestId,
        input.threadId,
      );
      plan = parsePlan(reply.content);
    } catch (error) {
      const shape = errorShape(error);
      if (shape.status === 401 || shape.code === "quota_exceeded" || signal.aborted) throw error;
      plan = ENOUGH;
    }
    outcome.rounds++;
    if (plan.enough) break;
    const wanted = plan.sources.map(sourceTag).filter((n): n is number => n !== null && byN.has(n)).map((n) => (byN.get(n) as SourceForModel).id);
    const fresh = plan.queries.filter((q) => !searched.some((s) => s.toLowerCase() === q.toLowerCase()));
    for (const query of fresh) await search(query, wanted, 6_000, false);
    for (const range of plan.read) {
      const n = sourceTag(range.source);
      const source = n === null ? undefined : byN.get(n);
      if (!source || used >= FOUND_TOKENS) continue;
      await send("status", { text: `Reading ${source.title.slice(0, 60)}${range.from === range.to ? "" : `, passages ${range.from}–${range.to}`}` });
      const read = capByTokens(keep(await stub.readPassages(source.n, range.from, range.to, input.sourceIds)), Math.min(6_000, FOUND_TOKENS - used));
      if (read.length) add(`<result source="${escapeText(source.title)}">\n${passageBlock(read)}\n</result>`, read);
    }
    for (const tag of plan.outline) {
      const n = sourceTag(tag);
      const source = n === null ? undefined : byN.get(n);
      if (!source) continue;
      await send("status", { text: `Reading the outline of ${source.title.slice(0, 60)}` });
      const outline = await stub.outlineOf(source.n, input.sourceIds);
      if (outline) outlines += `${outlines ? "\n" : ""}${outlineBlock(source.n, outline.sections)}`;
    }
    if (!fresh.length && !plan.read.length && !plan.outline.length) break;
  }
  if (vectorFailed) await send("status", { text: "Meaning search was unavailable; searched by keywords only" });
  return { block: blocks.join("\n") || "No passages matched.", passages };
}

/** A text/event-stream Response fed by `run`. `waitUntil` lets a turn the person stopped store what it had written. */
export function eventStream(run: (send: Send) => Promise<void>, waitUntil?: (work: Promise<unknown>) => void): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send: Send = async (event, data) => {
    await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  };
  const done = run(send).finally(() => writer.close().catch(() => undefined));
  const settled = done.catch(() => undefined);
  waitUntil?.(settled);
  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-accel-buffering": "no",
    },
  });
}
