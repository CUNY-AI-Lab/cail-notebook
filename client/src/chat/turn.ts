// One chat turn: POST the question, then read the event stream into a growing answer.
import type { ChatEvent, Citation } from "../../../shared/types";
import { api, ApiError } from "../api/client";
import { endpoints } from "../api/endpoints";
import { readEvents } from "./sse";

export type DoneData = Extract<ChatEvent, { event: "done" }>["data"];

export interface TurnHandlers {
  onStatus: (text: string) => void;
  onDelta: (text: string) => void;
  onCitations: (citations: Citation[]) => void;
}

/** Runs a turn to its `done` event; throws ApiError on an `error` event or a stream cut short. */
export async function runTurn(
  notebookId: string,
  threadId: string,
  body: { content: string; model?: string; sourceIds?: string[] },
  handlers: TurnHandlers,
  signal: AbortSignal,
  start: typeof endpoints.ask = endpoints.ask,
): Promise<DoneData> {
  const response = await start(notebookId, threadId, body, signal);
  for await (const { event, data } of readEvents(response, signal)) {
    if (event === "status") handlers.onStatus(String((data as { text?: unknown })?.text ?? ""));
    else if (event === "delta") handlers.onDelta(String((data as { text?: unknown })?.text ?? ""));
    else if (event === "citations") {
      const list = (data as { citations?: unknown })?.citations;
      if (Array.isArray(list)) handlers.onCitations(list as Citation[]);
    } else if (event === "done") return data as DoneData;
    else if (event === "error") {
      const envelope = (data as { error?: { code?: string; launch?: string } })?.error ?? {};
      // A sign-in error inside the stream follows the same rule as any other 401.
      return api.failWith(envelope.launch ? 401 : 502, envelope);
    }
  }
  signal.throwIfAborted();
  throw new ApiError({ code: "stream_ended", message: "The answer was cut off before it finished. Try asking again." });
}
