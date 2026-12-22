// Conversations: answers that end early, asking again, New, renaming, and the questions to start with.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnswerCut, Message, SourceSummary, Thread } from "../../../shared/types";
import { NotebookView } from "../pages/NotebookView";
import { starterQuestions } from "./ConversationPane";

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const source = (over: Partial<SourceSummary> = {}): SourceSummary => ({
  id: "src-1", n: 1, kind: "text", title: "Smith", origin: null, language: "en", page_count: 1, char_count: 100, token_estimate: 25, status: "ready",
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: true, ...over,
});
const asked = (content: string, id = "u1"): Message => ({ id, thread_id: "t1", role: "user", content, citations: [], model: null, sources_used: null, created_at: now });
const answered = (content: string, cut: AnswerCut | null, id = "a1"): Message => ({ id, thread_id: "t1", role: "assistant", content, citations: [], model: "m", sources_used: "Read 1 source", cut, created_at: now });
const thread = (over: Partial<Thread> = {}): Thread => ({ id: "t1", title: "Floods", created_at: now, ...over });

/** `ask` answers the POST of a question; `stored` is what the server holds for every conversation. */
function open({ stored = [], threads = [thread()], ask }: { stored?: Message[]; threads?: Thread[]; ask?: (content: string, signal: AbortSignal | null | undefined) => Response }) {
  const calls: Array<{ key: string; body: any }> = [];
  const opened = [...threads];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).replace("/notebook/api/notebooks", "")}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    if (key === "GET /nb-1") return json({ notebook: { id: "nb-1", title: "N", source_count: 1, passage_count: 1, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [source()], threads: opened });
    if (key === "GET /nb-1/notes") return json({ notes: [] });
    if (key === "GET /nb-1/artifacts") return json({ artifacts: [] });
    if (key === "GET /nb-1/threads") return json({ threads });
    if (key === "POST /nb-1/threads") return json({ thread: thread({ id: "t-new", title: "New conversation" }) }, 201);
    if (key.startsWith("PATCH /nb-1/threads/")) return json({ thread: thread({ title: body.title }) });
    if (key === "POST /nb-1/threads/t1/messages" && ask) return ask(body.content, init?.signal);
    if (/^GET .*\/messages$/u.test(key)) return json({ messages: stored });
    return json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
  }));
  render(<NotebookView id="nb-1" />);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("an answer that ends early", () => {
  it.each([
    ["stopped", "You stopped this answer.", "Ask again", "Why?"],
    ["dropped", "The connection to the model was lost, so this answer is not complete.", "Ask again", "Why?"],
    ["length", "This answer reached its length limit and is not complete.", "Continue", "Continue your last answer from where it stopped."],
  ] as const)("says why (%s) and offers the next step", async (cut, words, button, sends) => {
    const calls = open({ stored: [asked("Why?"), answered("Because", cut)], ask: () => new Response("", { headers: { "content-type": "text/event-stream" } }) });
    expect(await screen.findByText(words)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /nb-1/threads/t1/messages")?.body.content).toBe(sends));
  });

  it("offers it on the last answer only, and says nothing about a whole one", async () => {
    open({ stored: [asked("Why?"), answered("Because", "stopped"), asked("When?", "u2"), answered("In 1903.", null, "a2")] });
    expect(await screen.findByText("You stopped this answer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  it("Stop keeps the answer on screen, waiting for the server to store it, and leaves the box empty", async () => {
    const stored: Message[] = [];
    open({
      stored,
      ask: (content, signal) => {
        stored.push(asked(content));
        // The Worker stores the partial answer a moment after the page goes.
        signal?.addEventListener("abort", () => setTimeout(() => stored.push(answered("Half of it", "stopped")), 150));
        return new Response(new ReadableStream({ start: (c) => {
          c.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"Half of it"}\n\n'));
          signal?.addEventListener("abort", () => c.error(new DOMException("Aborted", "AbortError")));
        } }), { headers: { "content-type": "text/event-stream" } });
      },
    });
    const box = (await screen.findByLabelText("Your question")) as HTMLTextAreaElement;
    await userEvent.type(box, "Why?{Enter}");
    await screen.findByText("Half of it");
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("You stopped this answer.")).toBeTruthy();
    expect(screen.getByText("Half of it")).toBeTruthy();
    expect(box.value).toBe("");
  });
});

describe("conversations", () => {
  it("New goes to the empty conversation there already is", async () => {
    const calls = open({ stored: [asked("Why?"), answered("Because.", null)], threads: [thread(), thread({ id: "t2", title: "New conversation" })] });
    await screen.findByText("Because.");
    await userEvent.click(screen.getByRole("button", { name: "New" }));
    await waitFor(() => expect((screen.getByLabelText("Conversation", { selector: "select" }) as HTMLSelectElement).value).toBe("t2"));
    expect(calls.some((c) => c.key === "POST /nb-1/threads")).toBe(false);
  });

  it("New makes one when every conversation has been used", async () => {
    const calls = open({ stored: [asked("Why?"), answered("Because.", null)] });
    await screen.findByText("Because.");
    await userEvent.click(screen.getByRole("button", { name: "New" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /nb-1/threads")).toBe(true));
  });

  it("a notebook's first conversation takes its question's name without a reload", async () => {
    const threads: Thread[] = [];
    const stored: Message[] = [];
    open({ stored, threads });
    const box = await screen.findByLabelText("Your question");
    // The server names it once asked; the POST for t-new is answered as a failure, which is enough here.
    threads.push(thread({ id: "t-new", title: "Why?" }));
    await userEvent.type(box, "Why?{Enter}");
    expect(await screen.findByRole("option", { name: "Why?" })).toBeTruthy();
  });

  it("can be renamed", async () => {
    const calls = open({});
    await userEvent.click(await screen.findByRole("button", { name: "Conversation options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const field = within(screen.getByRole("dialog", { name: "Rename conversation" })).getByLabelText("Name");
    await userEvent.clear(field);
    await userEvent.type(field, "Week 5{Enter}");
    expect(await screen.findByRole("option", { name: "Week 5" })).toBeTruthy();
    expect(calls.find((c) => c.key === "PATCH /nb-1/threads/t1")?.body).toEqual({ title: "Week 5" });
  });
});

describe("questions to start with", () => {
  it("asks where sources disagree only when two or more are ticked and ready", () => {
    const two = [source(), source({ id: "src-2", n: 2 })];
    const disagree = "Where do these sources disagree?";
    expect(starterQuestions(two, new Set(["src-1", "src-2"]))).toContain(disagree);
    expect(starterQuestions(two, new Set(["src-1"]))).not.toContain(disagree);
    expect(starterQuestions(two, new Set(["src-1"]))).toHaveLength(3);
    expect(starterQuestions([two[0]!, source({ id: "src-2", status: "indexing" })], new Set(["src-1", "src-2"]))).not.toContain(disagree);
  });
});
