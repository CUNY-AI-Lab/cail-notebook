import { describe, expect, it } from "vitest";
import { readEvents, SseParser } from "./sse";

describe("SseParser", () => {
  it("handles events split across chunks at any point", () => {
    const stream = 'event: status\ndata: {"text":"Searching"}\n\nevent: delta\ndata: {"text":"Hello [[cite:1]]"}\n\nevent: done\ndata: {"message_id":"m"}\n\n';
    for (let size = 1; size <= stream.length; size++) {
      const parser = new SseParser();
      const events = [];
      for (let at = 0; at < stream.length; at += size) events.push(...parser.push(stream.slice(at, at + size)));
      events.push(...parser.flush());
      expect(events).toEqual([
        { event: "status", data: '{"text":"Searching"}' },
        { event: "delta", data: '{"text":"Hello [[cite:1]]"}' },
        { event: "done", data: '{"message_id":"m"}' },
      ]);
    }
  });

  it("accepts CRLF line ends, even split between chunks, and ignores comments", () => {
    const parser = new SseParser();
    const events = [...parser.push(": keep-alive\r\n\r\nevent: delta\r"), ...parser.push('\ndata: {"text":"a"}\r\n\r'), ...parser.push("\n")];
    expect(events).toEqual([{ event: "delta", data: '{"text":"a"}' }]);
  });

  it("joins multi-line data and defaults the event name", () => {
    const parser = new SseParser();
    expect(parser.push("data: one\ndata: two\n\n")).toEqual([{ event: "message", data: "one\ntwo" }]);
  });

  it("reads a streamed Response body", async () => {
    const encoder = new TextEncoder();
    const chunks = ['event: delta\ndata: {"te', 'xt":"Hi"}\n', '\nevent: done\ndata: {"ok":true}\n\n'];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readEvents(new Response(body))) events.push(event);
    expect(events).toEqual([
      { event: "delta", data: { text: "Hi" } },
      { event: "done", data: { ok: true } },
    ]);
  });
});
