// The cited chat loop (plan section 2.6): whole-context or tool-based retrieval, then a streamed
// answer whose citation markers are rewritten as they arrive. Server-sent events to the page.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Message } from "../../shared/types";
import { uncitedParagraphs } from "../../shared/citations";
import { chipsToIds, CitationRewriter, type CitationTarget } from "./citations";
import type { Env } from "./env";
import { AppError, errorBody, errorShape } from "./errors";
import { chatOnce, chatStream, modelControls, type CatalogRow, type ToolCall } from "./gateway/client";
import { MarkupGuard } from "./gateway/tool-markup";
import { embed } from "./gateway/embeddings";
import { estimateTokens } from "./passages";
import { escapeText, outlineBlock, passageBlock, retrievalPrompt, sourceList, TOOLS, wholeContextPrompt, type AnswerStyle } from "./prompts/chat";
import type { ContextPassage, Hit, SourceForModel } from "./store/NotebookStore";
import type { notebookStub } from "./store/address";

export const MAX_TOOL_ROUNDS = 4;
const TOOL_RESULT_TOKENS = 12_000;
const HISTORY_MESSAGES = 8;
/** Most passages cited in earlier turns that are shown again on a follow-up (retrieval mode). */
const EARLIER_PASSAGES = 24;
const ANSWER_TOKENS = 2_500;
const MAX_QUESTION_CHARS = 8_000;
/** Asked once when a model answers the final round with a tool call written as text and nothing else. */
const ANSWER_NOW = "You cannot search any more. Answer the question now, in prose, from the passages above, citing them by their IDs. If they do not answer it, say so.";

/** The conversation without tool calls, for a final request that offers no tools. */
function withoutTools(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return messages.map((m) => {
    if (m.role === "tool") return { role: "user", content: `Search results:\n${String(m.content ?? "")}` };
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) return { role: "assistant", content: String(m.content || "I searched the sources.") };
    return m;
  });
}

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
  rounds: number;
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

/** Parses an OpenAI-style SSE stream: yields content deltas, then finish reason and usage. */
async function* streamDeltas(response: Response, signal: AbortSignal): AsyncGenerator<{ content?: string; finish?: string | null }> {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) return;
  // Stop reading the moment the person cancels, whatever the upstream body does.
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  let buffer = "";
  for (;;) {
    signal.throwIfAborted();
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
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
 * event. The person's message is stored first; the answer only if it completes.
 */
export async function runTurn(input: TurnInput, send: Send): Promise<TurnOutcome> {
  const { stub, env, credential, signal, requestId, model } = input;
  const outcome: TurnOutcome = { status: "ok", code: null, whole: false, rounds: 0, citations: 0, dropped: 0, uncited: 0, searches: 0, hits: 0 };
  const supplied = new Map<string, CitationTarget>();
  const readSources = new Set<number>();
  try {
    const sources = await stub.sourcesForModel(input.sourceIds);
    if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, before asking.", 409);
    const history = await stub.messages(input.threadId, HISTORY_MESSAGES);
    const userMessage = await stub.addMessage({ thread_id: input.threadId, role: "user", content: input.content, citations: [], model: null, sources_used: null });
    if (history.length === 0) await stub.renameThread(input.threadId, input.content.replace(/\s+/gu, " ").slice(0, 80));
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

    const messages: Array<Record<string, unknown>> = [];
    let finalPayload: Record<string, unknown>;
    let directAnswer: string | null = null;
    const controls = modelControls(model, ANSWER_TOKENS);

    if (totalTokens <= input.wholeContextTokens) {
      outcome.whole = true;
      await send("status", { text: sources.length === 1 ? "Reading the source" : `Reading ${sources.length} sources` });
      const passages: ContextPassage[] = await stub.allPassages(sources.map((s: SourceForModel) => s.id));
      await register(passages);
      messages.push({ role: "system", content: wholeContextPrompt(sources, passages, input.style) }, ...historyMessages, { role: "user", content: input.content });
      finalPayload = { model: model.id, messages, ...controls };
    } else {
      // A follow-up often builds on passages cited before. They go back in with their text, and count
      // as supplied this turn, so the model can cite them again without a fresh search.
      const earlierIds = [...new Set(history.flatMap((m: Message) => (m.role === "assistant" ? m.citations.map((c) => c.id) : [])).reverse())].slice(0, EARLIER_PASSAGES);
      const earlier: ContextPassage[] = earlierIds.length ? await stub.passagesByIds(earlierIds, input.sourceIds) : [];
      await register(earlier);
      messages.push({ role: "system", content: retrievalPrompt(sources, earlier, input.style) }, ...historyMessages, { role: "user", content: input.content });
      let vectorFailed = false;
      const tool = async (call: ToolCall, budget: number, quiet = false) => {
        const result = await runTool(call, input, sources, quiet ? async () => undefined : send, (failed) => (vectorFailed ||= failed), budget);
        if (result.searched) {
          outcome.searches++;
          outcome.hits += result.passages.length;
        }
        await register(result.passages);
        messages.push({ role: "tool", tool_call_id: call.id, content: result.text });
        return result;
      };
      // Search the question before asking the model anything, so the first answer it could give is
      // already grounded in passages (the summaries in the prompt are not citable). This is round one.
      await send("status", { text: "Searching your sources" });
      const first: ToolCall = { id: "pre", type: "function", function: { name: "search", arguments: JSON.stringify({ query: input.content.slice(0, 500) }) } };
      messages.push({ role: "assistant", content: "", tool_calls: [first] });
      await tool(first, TOOL_RESULT_TOKENS, true);
      outcome.rounds++;
      for (let round = 1; round < MAX_TOOL_ROUNDS; round++) {
        signal.throwIfAborted();
        const reply = await chatOnce(env, { model: model.id, messages, tools: TOOLS, tool_choice: "auto", ...controls }, credential, signal, requestId, input.threadId);
        if (reply.tool_calls.length === 0) {
          directAnswer = reply.content;
          break;
        }
        outcome.rounds++;
        messages.push({ role: "assistant", content: reply.content || "", tool_calls: reply.tool_calls });
        let budget = TOOL_RESULT_TOKENS;
        for (const call of reply.tool_calls.slice(0, 4)) {
          const result = await tool(call, budget);
          budget = Math.max(1000, budget - estimateTokens(result.text));
        }
      }
      if (vectorFailed) await send("status", { text: "Meaning search was unavailable; searched by keywords only" });
      finalPayload = { model: model.id, messages, tools: TOOLS, tool_choice: "none", ...controls };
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
    if (directAnswer !== null) {
      // The model answered in a tool round (not streamed by the Gateway): pass it on in pieces.
      for (let at = 0; at < directAnswer.length; at += 60) await emit(rewriter.push(directAnswer.slice(at, at + 60)));
    } else {
      await send("status", { text: "Writing the answer" });
      const response = await chatStream(env, finalPayload, credential, signal, requestId, input.threadId);
      let finish: string | null = null;
      for await (const delta of streamDeltas(response, signal)) {
        if (delta.content) await emit(rewriter.push(guard.push(delta.content)));
        if (delta.finish) finish = delta.finish;
      }
      await emit(rewriter.push(guard.flush()));
      if (guard.tripped && !content.trim()) {
        // It asked for another search instead of answering: ask once more, offering no tools.
        const retry = await chatOnce(env, { model: model.id, messages: [...withoutTools(finalPayload.messages as Array<Record<string, unknown>>), { role: "user", content: ANSWER_NOW }], ...controls }, credential, signal, requestId, input.threadId);
        const again = new MarkupGuard();
        const text = again.push(retry.content) + again.flush();
        for (let at = 0; at < text.length; at += 60) await emit(rewriter.push(text.slice(at, at + 60)));
        if (!content.trim()) throw new AppError("invalid_model_response", "The model asked to search again instead of answering. Try again, or choose another model.", 502);
      }
      if (!content.trim() && !rewriter.citations.length && finish === "length") throw new AppError("model_output_limit", "The model ran out of room before it answered. Try a narrower question.", 502);
    }
    await emit(rewriter.flush());
    const tail = rewriter.takeNew();
    if (tail.length) await send("citations", { citations: tail });
    if (!content.trim()) throw new AppError("invalid_model_response", "The model returned an empty answer. Try again.", 502);

    const sourcesRead = footer(outcome, sources.length, readSources);
    const assistant = await stub.addMessage({ thread_id: input.threadId, role: "assistant", content, citations: rewriter.citations, model: model.id, sources_used: sourcesRead });
    outcome.citations = rewriter.citations.length;
    outcome.dropped = rewriter.dropped;
    outcome.uncited = uncitedParagraphs(content).length;
    await send("done", { message_id: assistant.id, user_message_id: userMessage.id, uncited_count: outcome.uncited, dropped_citations: outcome.dropped, mode: outcome.whole ? "whole" : "search", sources_read: sourcesRead });
  } catch (error) {
    const shape = errorShape(error);
    outcome.status = shape.status === 499 || signal.aborted ? "cancelled" : "error";
    outcome.code = shape.code;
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

async function runTool(
  call: ToolCall,
  input: TurnInput,
  sources: SourceForModel[],
  send: Send,
  noteVectorFailure: (failed: boolean) => void,
  budget: number,
): Promise<{ text: string; passages: Array<{ id: string }>; searched?: boolean }> {
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(call.function.arguments || "{}");
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch {
    return { text: "The tool arguments were not valid JSON.", passages: [] };
  }
  const byN = new Map(sources.map((s) => [s.n, s]));
  if (call.function.name === "search") {
    const query = typeof args.query === "string" ? args.query.slice(0, 500) : "";
    if (!query.trim()) return { text: "Give a query.", passages: [] };
    const wanted = Array.isArray(args.source_ids)
      ? args.source_ids.map((v) => (typeof v === "string" ? sourceTag(v) : null)).filter((n): n is number => n !== null && byN.has(n)).map((n) => (byN.get(n) as SourceForModel).id)
      : [];
    await send("status", { text: `Searching for “${query.slice(0, 80)}”` });
    let vector: number[] | null = null;
    try {
      [vector] = (await embed(input.env, input.embeddingModel, [query], input.credential, input.signal, input.requestId)) as [number[]];
    } catch (error) {
      // Quota and sign-in problems stop the turn; anything else falls back to keyword search.
      const shape = errorShape(error);
      if (shape.status === 401 || shape.code === "quota_exceeded" || input.signal.aborted) throw error;
      noteVectorFailure(true);
    }
    const ids = wanted.length ? wanted : input.sourceIds;
    const { hits } = await input.stub.search({ query, vector, ...(ids?.length ? { sourceIds: ids } : {}), k: 12 });
    const kept = capByTokens(hits, budget);
    return { text: hitBlock(kept), passages: kept.flatMap((hit) => hit.passages), searched: true };
  }
  if (call.function.name === "read_passages") {
    const n = typeof args.source_id === "string" ? sourceTag(args.source_id) : typeof args.source_id === "number" ? args.source_id : null;
    const source = n === null ? undefined : byN.get(n);
    if (!source) return { text: "No such source.", passages: [] };
    const from = Number(args.from_seq);
    const to = Number(args.to_seq);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { text: "Give from_seq and to_seq as numbers.", passages: [] };
    await send("status", { text: `Reading ${source.title.slice(0, 60)}${from === to ? "" : `, passages ${from}–${to}`}` });
    const passages = capByTokens(await input.stub.readPassages(source.n, from, to, input.sourceIds), budget);
    return { text: passages.length ? passageBlock(passages) : "No passages in that range.", passages };
  }
  if (call.function.name === "list_sources") {
    return { text: sourceList(sources), passages: [] };
  }
  if (call.function.name === "outline") {
    const n = typeof args.source_id === "string" ? sourceTag(args.source_id) : typeof args.source_id === "number" ? args.source_id : null;
    const source = n === null ? undefined : byN.get(n);
    if (!source) return { text: "No such source.", passages: [] };
    await send("status", { text: `Reading the outline of ${source.title.slice(0, 60)}` });
    const outline = await input.stub.outlineOf(source.n, input.sourceIds);
    return { text: outline ? outlineBlock(source.n, outline.sections) : "No such source.", passages: [] };
  }
  return { text: `Unknown tool ${call.function.name.slice(0, 40)}.`, passages: [] };
}

/** A text/event-stream Response fed by `run`. */
export function eventStream(run: (send: Send) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send: Send = async (event, data) => {
    await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  };
  const done = run(send).finally(() => writer.close().catch(() => undefined));
  void done;
  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-accel-buffering": "no",
    },
  });
}
