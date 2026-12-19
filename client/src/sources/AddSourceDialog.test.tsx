import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobState, SourceSummary } from "../../../shared/types";
import { NotebookView } from "../pages/NotebookView";

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const job = (cursor: number, state: JobState["state"]): JobState => ({ id: "job-1", source_id: "src-9", state, cursor, total: 40 });
const source = (status: SourceSummary["status"], j: JobState | null, over: Partial<SourceSummary> = {}): SourceSummary => ({
  id: "src-9", n: 3, kind: "transcript", title: "Interview", origin: null, language: null, page_count: 2, char_count: 100, token_estimate: 25, status,
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: j, created_at: now, mine: true, ...over,
});

afterEach(() => vi.unstubAllGlobals());

function mock(extra: Record<string, (init?: RequestInit) => Response>) {
  const calls: Array<{ key: string; body?: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).replace(/\?.*$/u, "")}`;
    calls.push({ key, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    const routes: Record<string, (init?: RequestInit) => Response> = {
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", source_count: 0, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "POST /notebook/api/notebooks/nb-1/evidence/plan": () => json({ sources: 1, uncached: [], estimate_usd: 0 }),
      "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
      ...extra,
    };
    const handler = routes[key];
    return handler ? handler(init) : json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
  }));
  return calls;
}

describe("adding a source", () => {
  it("reads an SRT file into a transcript with timestamp pages, then indexes it to Ready", async () => {
    let step = 0;
    const calls = mock({
      "POST /notebook/api/notebooks/nb-1/sources": () => json({ source: source("indexing", job(0, "embedding")) }, 201),
      "POST /notebook/api/notebooks/nb-1/jobs/job-1/step": () => {
        step++;
        return step === 1 ? json({ job: job(40, "summarising"), source: source("indexing", job(40, "summarising")) }) : json({ job: job(40, "done"), source: source("ready", job(40, "done"), { summary: "An interview." }) });
      },
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    const file = new File(["1\n00:00:01,000 --> 00:00:02,000\nHello.\n\n2\n00:02:00,000 --> 00:02:03,000\nLater.\n"], "interview.srt", { type: "" });
    // Choosing files closes the dialog at once; the file goes on as a row in the list.
    await userEvent.upload(within(dialog).getByLabelText("Files"), file);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a source" })).toBeNull());
    expect(await screen.findByText("Ready")).toBeTruthy();
    const post = calls.find((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")?.body as { kind: string; title: string; text: string; pages: unknown };
    expect(post).toEqual({ kind: "transcript", title: "interview", text: "[0:01] Hello.\n\n[2:00] Later.", pages: [[0, 13, "0:01"], [15, 28, "2:00"]], title_auto: true });
    expect(calls.filter((c) => c.key.endsWith("/step")).map((c) => c.body)).toEqual([{ cursor: 0 }, { cursor: 40 }]);
  });

  it("shows the server's message when a pasted source is refused", async () => {
    mock({ "POST /notebook/api/notebooks/nb-1/sources": () => json({ error: { code: "limit_reached", message: "A notebook can hold 50 sources. Remove one to add another.", request_id: "r" } }, 409) });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    await userEvent.click(within(dialog).getByRole("radio", { name: "Paste text" }));
    await userEvent.type(within(dialog).getByLabelText("Text"), "Some pasted text.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add source" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("A notebook can hold 50 sources. Remove one to add another.");
  });

  it("refuses an older .ppt file with a way forward", async () => {
    mock({});
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    await userEvent.upload(within(dialog).getByLabelText("Files"), new File(["x"], "old-deck.ppt"), { applyAccept: false });
    const list = await screen.findByRole("list", { name: "Sources" });
    const row = within(list).getByText("old-deck.ppt", { selector: ".upload-name" }).closest("li") as HTMLElement;
    expect(row.textContent).toMatch(/Save it as \.pptx first\./u);
  });

  it("refuses a file type it cannot read, in its own row, with a plain message", async () => {
    const calls = mock({});
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    await userEvent.upload(within(dialog).getByLabelText("Files"), new File(["x"], "budget.xlsx"), { applyAccept: false });
    const list = await screen.findByRole("list", { name: "Sources" });
    const row = within(list).getByText("budget.xlsx", { selector: ".upload-name" }).closest("li") as HTMLElement;
    expect(row.textContent).toMatch(/cannot be added/u);
    expect(within(row).queryByRole("button", { name: /Retry/u })).toBeNull();
    expect(calls.some((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")).toBe(false);
    await userEvent.click(within(row).getByRole("button", { name: "Remove budget.xlsx" }));
    expect(screen.queryByText("budget.xlsx")).toBeNull();
  });

  it("choosing three files creates three rows at once, saved one after another", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let n = 0;
    const posted: string[] = [];
    mock({
      "POST /notebook/api/notebooks/nb-1/sources": (init) => {
        const body = JSON.parse(String(init?.body)) as { title: string };
        posted.push(body.title);
        const k = ++n;
        // The first save is held until the rows have been seen.
        return (k === 1 ? gate : Promise.resolve()).then(() => json({ source: source("ready", null, { id: `src-${k}`, n: k, kind: "text", title: body.title }) }, 201)) as unknown as Response;
      },
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    const files = [new File(["one"], "one.txt", { type: "text/plain" }), new File(["two"], "two.md", { type: "text/markdown" }), new File(["three"], "three.txt", { type: "text/plain" })];
    await userEvent.upload(within(dialog).getByLabelText("Files"), files);
    const list = await screen.findByRole("list", { name: "Sources" });
    for (const name of ["one.txt", "two.md", "three.txt"]) expect(within(list).getByText(name, { selector: ".upload-name" })).toBeTruthy();
    await waitFor(() => expect(posted).toEqual(["one"]));
    expect(within(list).getAllByText("Waiting").length).toBe(2);
    release();
    await waitFor(() => expect(posted).toEqual(["one", "two", "three"]));
    await waitFor(() => expect(within(list).getAllByText("Ready").length).toBe(3));
    expect(within(list).queryByText("one.txt", { selector: ".upload-name" })).toBeNull();
  });

  it("removing a source hides it at once and sends nothing until the Undo bar goes; Undo brings it back", async () => {
    const calls = mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [source("ready", null)], threads: [] }),
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions for S3" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Open S3/u })).toBeNull());
    expect(screen.getByText("Removed “Interview”.").closest('[role="status"]')).toBeTruthy();
    expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: /Open S3/u })).toBeTruthy();
    expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(false);
  });

  it("a source waiting on Undo is left out of questions and study aids at once; Undo puts it back as it was, ticked", async () => {
    const other = source("ready", null, { id: "src-8", n: 4, title: "Letters" });
    const done = 'event: done\ndata: {"message_id":"a1","user_message_id":"u1","uncited_count":0,"dropped_citations":0,"mode":"search","sources_read":"Searched 1 source"}\n\n';
    const calls = mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 2, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [source("ready", null), other], threads: [{ id: "t1", title: "T", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages: [] }),
      "POST /notebook/api/notebooks/nb-1/threads/t1/messages": () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(done)); c.close(); } }), { headers: { "content-type": "text/event-stream" } }),
      "POST /notebook/api/notebooks/nb-1/artifacts": () => json({ error: { code: "upstream", message: "Not now.", request_id: "r" } }, 502),
    });
    const asked = () => calls.filter((c) => c.key === "POST /notebook/api/notebooks/nb-1/threads/t1/messages").map((c) => c.body);
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions for S3" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Open S3/u })).toBeNull());

    const box = screen.getByLabelText("Your question");
    await userEvent.type(box, "Why?{Enter}");
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]).toEqual({ content: "Why?", sourceIds: ["src-8"] });
    await userEvent.click(screen.getByRole("button", { name: /^FAQ/u }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /notebook/api/notebooks/nb-1/artifacts")).toBe(true));
    expect(calls.find((c) => c.key === "POST /notebook/api/notebooks/nb-1/artifacts")?.body).toEqual({ kind: "faq", sourceIds: ["src-8"] });

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    const tick = (await screen.findByRole("checkbox", { name: "Use S3 Interview in answers" })) as HTMLInputElement;
    expect(tick.checked).toBe(true);
    await userEvent.type(screen.getByLabelText("Your question"), "And now?{Enter}");
    await waitFor(() => expect(asked()).toHaveLength(2));
    // Ticks are always sent now (each person ticks their own); after Undo both are in again.
    expect(asked()[1]).toEqual({ content: "And now?", sourceIds: ["src-9", "src-8"] });
    expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(false);
  });

  it("renames a source in place: Enter saves at once, and the old title returns if the server refuses", async () => {
    mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [source("ready", null)], threads: [] }),
      "PATCH /notebook/api/notebooks/nb-1/sources/src-9": () => json({ error: { code: "bad_request", message: "That title is too long.", request_id: "r" } }, 400),
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions for S3" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "New title for S3" });
    await userEvent.clear(field);
    await userEvent.type(field, "Oral history{Enter}");
    expect(await screen.findByRole("button", { name: /Open S3/u })).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toContain("That title is too long.");
    expect(screen.getByRole("button", { name: /Open S3/u }).textContent).toContain("Interview");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Open S3/u }));
  });
});
