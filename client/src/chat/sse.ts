// Server-sent events read from a fetch body (not EventSource: the turn is a POST). Events may arrive
// split across chunks in any place; the parser keeps the unfinished tail until its blank line.

export interface SseEvent {
  event: string;
  data: string;
}

export class SseParser {
  private buffer = "";
  private carriage = false;

  /** Feeds a decoded chunk; returns every event it completed. */
  push(chunk: string): SseEvent[] {
    // A CR at a chunk's end may be the first half of a CRLF; it is held until the next chunk.
    let text = (this.carriage ? "\r" : "") + chunk;
    this.carriage = text.endsWith("\r");
    if (this.carriage) text = text.slice(0, -1);
    this.buffer += text.replace(/\r\n?/gu, "\n");
    const events: SseEvent[] = [];
    let end = this.buffer.indexOf("\n\n");
    while (end >= 0) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const parsed = parseBlock(block);
      if (parsed) events.push(parsed);
      end = this.buffer.indexOf("\n\n");
    }
    return events;
  }

  /** Whatever is left when the stream ends (a final event without its blank line). */
  flush(): SseEvent[] {
    const rest = this.buffer;
    this.buffer = "";
    this.carriage = false;
    const parsed = rest.trim() ? parseBlock(rest) : null;
    return parsed ? [parsed] : [];
  }
}

function parseBlock(block: string): SseEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  return { event, data: data.join("\n") };
}

/** Reads a streamed Response body and yields its events with their JSON data parsed. */
export async function* readEvents(response: Response, signal?: AbortSignal): AsyncGenerator<{ event: string; data: unknown }> {
  const body = response.body;
  if (!body) return;
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const parser = new SseParser();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const event of parser.push(value)) yield { event: event.event, data: safeJson(event.data) };
    }
    for (const event of parser.flush()) yield { event: event.event, data: safeJson(event.data) };
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
