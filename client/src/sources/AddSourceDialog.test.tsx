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
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], job: j, created_at: now, ...over,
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
      "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 180, retention_warn_days: 30, stored_bytes: 0 } }),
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
    await userEvent.upload(within(dialog).getByLabelText("File"), file);
    await userEvent.click(within(dialog).getByRole("button", { name: "Add source" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a source" })).toBeNull());
    expect(await screen.findByText("Ready")).toBeTruthy();
    const post = calls.find((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")?.body as { kind: string; title: string; text: string; pages: unknown };
    expect(post).toEqual({ kind: "transcript", title: "interview", text: "[00:00:01] Hello.\n\n[00:02:00] Later.", pages: [[0, 17, "00:00:01"], [19, 36, "00:02:00"]] });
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

  it("refuses a file type it cannot read", async () => {
    mock({});
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a source" });
    await userEvent.upload(within(dialog).getByLabelText("File"), new File(["x"], "slides.pptx"), { applyAccept: false });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add source" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/cannot be added/u);
  });
});
