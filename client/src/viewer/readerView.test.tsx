// "Page or text" is remembered per source for the session (phase 10).
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceSummary } from "../../../shared/types";

vi.mock("../ingest/pdf", async (actual) => ({
  ...(await actual<typeof import("../ingest/pdf")>()),
  openPdf: async () => ({ numPages: 2 }),
  renderPage: async () => undefined,
  pageTextItems: async () => ({ items: [], width: 100, height: 140 }),
}));

const { NotebookView } = await import("../pages/NotebookView");

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const pdf: SourceSummary = {
  id: "src-1", n: 1, kind: "pdf", title: "Report", origin: null, language: null, page_count: 2, char_count: 100, token_estimate: 25, status: "ready",
  status_detail: null, included: true, has_original: true, original_type: "application/pdf", summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function mock() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).replace(/\?.*$/u, "")}`;
    const routes: Record<string, () => Response> = {
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [pdf], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () => json({ source_id: "src-1", page_count: 2, from: 0, to: 1, pages: [{ index: 0, label: "1", start: 0, end: 30 }, { index: 1, label: "2", start: 30, end: 60 }], offset: 0, text: "First page words of the report.Second page words go here.", passages: [{ seq: 1, start: 0, end: 30 }, { seq: 2, start: 30, end: 58 }] }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/original": () => new Response(new ArrayBuffer(8), { headers: { "content-type": "application/pdf" } }),
    };
    return routes[key]?.() ?? json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
  }));
}

describe("page or text", () => {
  it("the reader opens on the page again once the page was chosen for that source", async () => {
    mock();
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /Open S1: Report/u }));
    let reader = await screen.findByRole("complementary", { name: "Source reader" });
    const toggle = await within(reader).findByRole("button", { name: "Show original page" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(toggle);
    expect(await within(reader).findByText(/^Original page 1 of 2\./u)).toBeTruthy();
    expect(sessionStorage.getItem("cail-notebook:reader-view:src-1")).toBe("page");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Source reader" })).toBeNull());
    await userEvent.click(await screen.findByRole("button", { name: /Open S1: Report/u }));
    reader = await screen.findByRole("complementary", { name: "Source reader" });
    expect(await within(reader).findByRole("button", { name: "Show text" })).toBeTruthy();
    await userEvent.click(within(reader).getByRole("button", { name: "Show text" }));
    expect(sessionStorage.getItem("cail-notebook:reader-view:src-1")).toBe("text");
  });
});

describe("a transcript's reader", () => {
  it("goes to a time: the section covering it opens and takes focus", async () => {
    const transcript: SourceSummary = { ...pdf, id: "src-2", n: 2, kind: "transcript", title: "Lecture", has_original: false, original_type: null, page_count: 3 };
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const key = `${init?.method ?? "GET"} ${url.replace(/\?.*$/u, "")}`;
      if (key === "GET /notebook/api/notebooks/nb-1/sources/src-2/text") {
        asked.push(url.replace(/^.*\?/u, ""));
        const at = new URLSearchParams(url.replace(/^.*\?/u, "")).get("at");
        return at
          ? json({ source_id: "src-2", page_count: 3, from: 2, to: 2, pages: [{ index: 2, label: "4:05", start: 60, end: 90 }], offset: 60, text: "[4:05] The republican remedy.", passages: [] })
          : json({ source_id: "src-2", page_count: 3, from: 0, to: 1, pages: [{ index: 0, label: "0:00", start: 0, end: 28 }, { index: 1, label: "1:00", start: 30, end: 58 }], offset: 0, text: "[0:00] Opening remarks here.\n\n[1:00] Faction and its causes.", passages: [] });
      }
      const routes: Record<string, () => Response> = {
        "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [transcript], threads: [] }),
        "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
        "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
        "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
      };
      return routes[key]?.() ?? json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
    }));
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /Open S2: Lecture/u }));
    const reader = await screen.findByRole("complementary", { name: "Source reader" });
    const field = await within(reader).findByRole("textbox", { name: "Go to" });
    await userEvent.type(field, "four");
    await userEvent.click(within(reader).getByRole("button", { name: "Go" }));
    expect(within(reader).getByRole("alert").textContent).toBe("Write a time like 12:34 or 1:02:03.");
    await userEvent.clear(field);
    await userEvent.type(field, "4:10{Enter}");
    const heading = await within(reader).findByRole("heading", { name: "At 4:05" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(asked.at(-1)).toBe("at=250");
  });
});
