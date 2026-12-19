// Phase 11: making one's own copy, and continuing an unfinished one.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotebookSettings, SourceSummary } from "../../../shared/types";
import { NotebookView } from "./NotebookView";

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const source = (n: number): SourceSummary => ({
  id: `src-${n}`, n, kind: "text", title: `Source ${n}`, origin: null, language: null, page_count: 0, char_count: 100, token_estimate: 25, status: "ready",
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: false,
});
const settings = (allow_copies: boolean): NotebookSettings => ({ members_can_add: true, description: null, answer_mode: "standard", instructions: null, allow_copies });
const nb = (id: string, role: "owner" | "member", extra: Record<string, unknown> = {}) => ({ id, title: "Harbour", role, source_count: 2, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000, member_count: 0, owner_name: null, ...extra });

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/notebook/");
});

function mock(routes: Record<string, (init?: RequestInit) => Response>) {
  const calls: Array<{ key: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).replace(/\?.*$/u, "")}`;
    calls.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const base: Record<string, (init?: RequestInit) => Response> = {
      "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
    };
    const handler = routes[key] ?? base[key] ?? (key.endsWith("/notes") ? () => json({ notes: [] }) : key.endsWith("/artifacts") ? () => json({ artifacts: [] }) : undefined);
    return handler ? handler(init) : json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
  }));
  return calls;
}

describe("personal copies", () => {
  it("a member makes a copy: the dialog says what is copied, shows progress, then opens the copy", async () => {
    const steps: string[] = [];
    const calls = mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: nb("nb-1", "member"), sources: [source(1), source(2)], threads: [], settings: settings(true) }),
      "POST /notebook/api/notebooks/nb-1/copy": () => json({ notebook: nb("nb-2", "owner", { copying: true, title: "Copy of Harbour" }), sources: [{ n: 1, title: "Source 1" }, { n: 2, title: "Source 2" }] }, 201),
      "POST /notebook/api/notebooks/nb-2/copy/step": (init) => {
        const { n, part } = JSON.parse(String(init?.body));
        steps.push(`${n}.${part}`);
        // Source 1 has two parts; source 2 has gone from the original.
        if (n === 2) return json({ error: { code: "source_gone", message: "Gone.", request_id: "r" } }, 404);
        return json({ n, part, parts: 2, done: part === 1 });
      },
      "POST /notebook/api/notebooks/nb-2/copy/finish": () => json({ notebook: nb("nb-2", "owner") }),
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Notebook options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Make my own copy" }));
    const dialog = await screen.findByRole("dialog", { name: "Make your own copy" });
    expect(within(dialog).getByText(/The original files, conversations, notes and study aids are not copied\./u)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Make my copy" }));
    await waitFor(() => expect(location.pathname).toBe("/notebook/n/nb-2"));
    expect(steps).toEqual(["1.0", "1.1", "2.0"]);
    expect(calls.some((c) => c.key === "POST /notebook/api/notebooks/nb-2/copy/finish")).toBe(true);
  });

  it("no copy item when the owner has turned copying off; the owner sees Duplicate", async () => {
    mock({ "GET /notebook/api/notebooks/nb-1": () => json({ notebook: nb("nb-1", "member"), sources: [source(1)], threads: [], settings: settings(false) }) });
    const { unmount } = render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Notebook options" }));
    expect(screen.queryByRole("menuitem", { name: "Make my own copy" })).toBeNull();
    unmount();
    mock({ "GET /notebook/api/notebooks/nb-3": () => json({ notebook: nb("nb-3", "owner"), sources: [source(1)], threads: [], settings: settings(false) }) });
    render(<NotebookView id="nb-3" />);
    await userEvent.click(await screen.findByRole("button", { name: "Notebook options" }));
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
  });

  it("an unfinished copy says how far it got after a reload, and Continue finishes it", async () => {
    let finished = false;
    mock({
      "GET /notebook/api/notebooks/nb-2": () => json({ notebook: nb("nb-2", "owner", finished ? {} : { copying: true }), sources: finished ? [source(1), source(2)] : [source(1)], threads: [], settings: settings(true) }),
      "GET /notebook/api/notebooks/nb-2/copy": () => json({ sources: [{ n: 1, title: "Source 1" }, { n: 2, title: "Source 2" }], done: [1] }),
      "POST /notebook/api/notebooks/nb-2/copy/step": (init) => json({ ...JSON.parse(String(init?.body)), parts: 1, done: true }),
      "POST /notebook/api/notebooks/nb-2/copy/finish": () => {
        finished = true;
        return json({ notebook: nb("nb-2", "owner") });
      },
    });
    render(<NotebookView id="nb-2" />);
    expect(await screen.findByText("Copying sources: 1 of 2.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Continue copying" }));
    await waitFor(() => expect(screen.queryByText("Copying sources: 1 of 2.")).toBeNull());
    await waitFor(() => expect(finished).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Continue copying" })).toBeNull());
  });
});
