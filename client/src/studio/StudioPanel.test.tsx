import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Artifact, Note, SourceSummary } from "../../../shared/types";
import { NotebookView } from "../pages/NotebookView";

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const source: SourceSummary = {
  id: "src-1", n: 1, kind: "text", title: "Smith 2019", origin: null, language: null, page_count: 0, char_count: 100, token_estimate: 25, status: "ready",
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: true,
};
const artifact: Artifact = {
  id: "art-1", kind: "summary", title: "Floods in the valley", model: "m-1", mode: "whole", created_at: now, mine: true, shared: true,
  citations: [{ marker: 1, id: "S1.4", source_id: "src-1", source_n: 1, source_title: "Smith 2019", seq: 4, page: "7" }] as Artifact["citations"],
  body: { title: "Floods in the valley", overview: "The river flooded.", sections: [{ heading: "Causes", points: [{ text: "Rain upstream.", citations: [1] }] }] },
};
const note: Note = { id: "note-1", title: "Reading list", body: "Read Smith first.", created_at: now, updated_at: now, mine: true, shared: true } as Note;

afterEach(() => vi.unstubAllGlobals());

const bodies: Array<{ key: string; body: unknown }> = [];
function mock(extra: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}) {
  const calls: string[] = [];
  bodies.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).replace(/\?.*$/u, "")}`;
    calls.push(key);
    if (typeof init?.body === "string") bodies.push({ key, body: JSON.parse(init.body) });
    const routes: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [source], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [note] }),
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

/** A request that only ends when it is cancelled, or when `finish` is called. */
function held() {
  let finish: (r: Response) => void = () => undefined;
  const route = (init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      finish = resolve;
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  return { route, finish: (r: Response) => finish(r) };
}

describe("studio", () => {
  it("pressing a tile puts a card in Saved at once, before the request returns; Cancel takes it away", async () => {
    const request = held();
    mock({ "POST /notebook/api/notebooks/nb-1/artifacts": request.route });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /^Summary/u }));
    const saved = await screen.findByRole("list", { name: "Saved study aids" });
    const card = within(saved).getByText("Writing a summary…").closest("li") as HTMLElement;
    expect(card.getAttribute("aria-busy")).toBe("true");
    await userEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Writing a summary…")).toBeNull());
  });

  it("when it is done the card becomes the output, which opens beside the conversation, not in a dialog", async () => {
    const request = held();
    mock({ "POST /notebook/api/notebooks/nb-1/artifacts": request.route });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /^Summary/u }));
    const saved = await screen.findByRole("list", { name: "Saved study aids" });
    const making = within(saved).getByText("Writing a summary…").closest("li") as HTMLElement;
    request.finish(json({ artifact }, 201));
    const open = await within(saved).findByRole("button", { name: /Floods in the valley/u });
    // The same card, now the finished object: its own title, then count · date (the kind is not said twice).
    expect(open.closest("li")).toBe(making);
    expect(open.querySelector("small")?.textContent).toMatch(/^1 section · \w+ \d+, \d{4}$/u);
    expect(open.textContent).toContain(", Summary");
    expect(making.getAttribute("aria-busy")).toBe("false");
    await userEvent.click(open);
    const doc = await screen.findByRole("article", { name: "Floods in the valley" });
    expect(within(doc).getByText("Rain upstream.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "Conversation" })).toBeTruthy();
    expect(document.activeElement).toBe(within(doc).getByRole("heading", { name: "Floods in the valley" }));
    await userEvent.click(within(doc).getByRole("button", { name: "Back to the studio" }));
    expect(screen.queryByRole("article", { name: "Floods in the valley" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Floods in the valley/u }));
  });

  it("the language is an option, folded under the tiles", async () => {
    mock({});
    render(<NotebookView id="nb-1" />);
    const field = await screen.findByLabelText(/^Language/u);
    const options = field.closest("details") as HTMLDetailsElement;
    expect(options.querySelector("summary")?.textContent).toBe("Options");
    expect(options.open).toBe(false);
  });

  it("explains why the tiles are off when no ticked source is ready", async () => {
    mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 1, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [{ ...source, included: false }], threads: [] }),
    });
    render(<NotebookView id="nb-1" />);
    const tile = await screen.findByRole("button", { name: /^Summary/u });
    expect((tile as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Study aids are made from ticked sources once they have been indexed.")).toBeTruthy();
  });

  it("Study aids and Notes are tabs; the Notes tab counts the notes; a note is removed with Undo", async () => {
    const calls = mock();
    render(<NotebookView id="nb-1" />);
    const tabs = await screen.findByRole("tablist", { name: "Study aids or notes" });
    const notesTab = within(tabs).getByRole("tab", { name: /^Notes/u });
    await waitFor(() => expect(notesTab.textContent).toContain("1"));
    within(tabs).getByRole("tab", { name: "Study aids" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(notesTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(notesTab);
    const panel = screen.getByRole("tabpanel", { name: /^Notes/u });
    await userEvent.click(within(panel).getByRole("button", { name: "Actions for note Reading list" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(within(panel).queryByText("Reading list")).toBeNull());
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await within(panel).findByText("Reading list")).toBeTruthy();
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
  });

  it("eight tiles; the focus is sent; the opened study aid says what it drew on", async () => {
    const drew: Artifact = { ...artifact, sources_used: [1], sources_offered: 3, sources_unused: [2, 3], focus: "week 5" };
    mock({ "POST /notebook/api/notebooks/nb-1/artifacts": () => json({ artifact: drew }, 201) });
    render(<NotebookView id="nb-1" />);
    const tiles = await screen.findByRole("group", { name: "Make a study aid" });
    expect(within(tiles).getAllByRole("button")).toHaveLength(8);
    expect(within(tiles).getByRole("button", { name: /^Flashcards/u })).toBeTruthy();
    expect(within(tiles).getByRole("button", { name: /^Discussion/u })).toBeTruthy();
    await userEvent.click(screen.getByText("Options"));
    await userEvent.type(screen.getByLabelText(/^Focus/u), "week 5");
    await userEvent.click(within(tiles).getByRole("button", { name: /^FAQ/u }));
    await waitFor(() => expect(bodies.find((b) => b.key.startsWith("POST") && b.key.endsWith("/artifacts"))?.body).toMatchObject({ kind: "faq", focus: "week 5" }));
    await userEvent.click(await screen.findByRole("button", { name: /Floods in the valley/u }));
    const doc = await screen.findByRole("article", { name: "Floods in the valley" });
    expect(within(doc).getByText(/Drew on 1 of 3 sources\. Focus: week 5/u)).toBeTruthy();
    await userEvent.click(within(doc).getByText("Sources not used"));
    expect(within(doc).getByText("S2 (removed)")).toBeTruthy();
  });
});

describe("study aids over many sources", () => {
  it("asks before reading more than ten unread sources, then reads them a few at a time and says how far it is", async () => {
    const unread = Array.from({ length: 12 }, (_, i) => `src-${i + 10}`);
    let inFlight = 0;
    let most = 0;
    const calls = mock({
      "POST /notebook/api/notebooks/nb-1/evidence/plan": () => json({ sources: 12, uncached: unread, estimate_usd: 0.034 }),
      "POST /notebook/api/notebooks/nb-1/evidence": async (init) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        const { source_id } = JSON.parse(String(init?.body));
        return json({ source_id, cached: false, failed: false, candidates: 3, dropped: 0, moved: 0 });
      },
      "POST /notebook/api/notebooks/nb-1/artifacts": () => json({ artifact }, 201),
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /^FAQ/u }));
    const saved = await screen.findByRole("list", { name: "Saved study aids" });
    expect(await within(saved).findByText("Read 12 sources for an FAQ?")).toBeTruthy();
    expect(within(saved).getByText(/This uses your allowance: about \$0\.04\./u)).toBeTruthy();
    expect(calls.filter((c) => c.endsWith("/evidence"))).toHaveLength(0);
    // The question takes focus when it appears, so it is not missed below the fold.
    expect(document.activeElement).toBe(within(saved).getByRole("button", { name: "Read them" }));
    await userEvent.click(within(saved).getByRole("button", { name: "Read them" }));
    expect(await within(saved).findByRole("button", { name: /Floods in the valley/u })).toBeTruthy();
    expect(calls.filter((c) => c.endsWith("/evidence"))).toHaveLength(12);
    expect(most).toBeLessThanOrEqual(4);
    expect(most).toBeGreaterThan(1);
    const reads = bodies.filter((b) => b.key.endsWith("/evidence")).map((b) => (b.body as { source_id: string; kind: string }));
    expect(reads.map((b) => b.source_id).sort()).toEqual([...unread].sort());
    expect(reads.every((b) => b.kind === "faq")).toBe(true);
  });

  it("Cancel at the question reads nothing and makes nothing", async () => {
    const calls = mock({ "POST /notebook/api/notebooks/nb-1/evidence/plan": () => json({ sources: 30, uncached: Array.from({ length: 30 }, (_, i) => `s${i}`), estimate_usd: 0.2 }) });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /^Quiz/u }));
    const saved = await screen.findByRole("list", { name: "Saved study aids" });
    await within(saved).findByText("Read 30 sources for a quiz?");
    await userEvent.click(within(saved).getByRole("button", { name: "Cancel" }));
    // The list goes with its last card, so ask the whole page.
    await waitFor(() => expect(screen.queryByText("Read 30 sources for a quiz?")).toBeNull());
    expect(calls.filter((c) => c.endsWith("/evidence") || (c.startsWith("POST") && c.endsWith("/artifacts")))).toHaveLength(0);
  });
});

describe("flashcards", () => {
  const cards: Artifact = {
    ...artifact,
    id: "art-2",
    kind: "flashcards",
    title: "Flashcards",
    body: { cards: [{ front: "Faction", back: "A group united by a common interest.", citations: [1] }, { front: "Republic", back: "Government by representatives.", citations: [] }, { front: "Liberty", back: "Air to fire.", citations: [] }] },
  };
  it("a card reveals its back; Show all and Hide all; Study mode by keyboard", async () => {
    mock({ "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [cards] }) });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(within(await screen.findByRole("list", { name: "Saved study aids" })).getByRole("button", { name: /^Flashcards/u }));
    const doc = await screen.findByRole("article", { name: "Flashcards" });
    const front = within(doc).getByRole("button", { name: "Faction" });
    expect(front.getAttribute("aria-expanded")).toBe("false");
    expect(within(doc).getByText(/A group united/u).closest("[hidden]")).toBeTruthy();
    front.focus();
    await userEvent.keyboard("{Enter}");
    expect(front.getAttribute("aria-expanded")).toBe("true");
    expect(within(doc).getByText(/A group united/u).closest("[hidden]")).toBeNull();
    await userEvent.click(within(doc).getByRole("button", { name: "Show all" }));
    expect(within(doc).getAllByRole("button", { expanded: true })).toHaveLength(3);
    await userEvent.click(within(doc).getByRole("button", { name: "Hide all" }));
    expect(within(doc).queryAllByRole("button", { expanded: true })).toHaveLength(0);

    await userEvent.click(within(doc).getByRole("button", { name: "Study one at a time" }));
    const study = within(doc).getByRole("group", { name: "Study the cards one at a time" });
    expect(within(study).getByText("Card 1 of 3")).toBeTruthy();
    const flip = within(study).getByRole("button", { name: "Flip" });
    flip.focus();
    await userEvent.keyboard("{Enter}");
    expect(flip.getAttribute("aria-pressed")).toBe("true");
    expect(within(study).getByText(/A group united/u)).toBeTruthy();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(study).getByText("Card 2 of 3")).toBeTruthy();
    expect(within(study).getByText("Republic")).toBeTruthy();
    await userEvent.keyboard("{ArrowLeft}");
    expect(within(study).getByText("Card 1 of 3")).toBeTruthy();
    // The arrows act only while focus is inside the study group.
    (within(doc).getByRole("button", { name: "Study one at a time" }) as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(study).getByText("Card 1 of 3")).toBeTruthy();
  });
});

describe("a table across sources", () => {
  const two: SourceSummary[] = [source, { ...source, id: "src-2", n: 2, title: "Jones 2021", authors: ["Ada Jones"], year: "2021" }];
  const columns = [{ label: "Method", ask: "How it was done" }];
  const table = (rows: unknown[], pending: string[], citations: unknown[] = []): Artifact =>
    ({ id: "tab-1", kind: "matrix", title: "Table", model: null, mode: "whole", created_at: now, mine: true, shared: true, citations, body: { columns, rows, pending } }) as Artifact;
  const cite = (marker: number, id: string, sid: string, n: number, title: string) => ({ marker, id, source_id: sid, source_n: n, source_title: title, seq: 1, page: null });
  const routes = (extra: Record<string, (init?: RequestInit) => Response | Promise<Response>>) =>
    mock({
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", role: "owner", source_count: 2, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: two, threads: [] }),
      ...extra,
    });

  it("the column editor starts from a preset, adds and removes columns, and the rows fill in one source at a time", async () => {
    let rowsAsked = 0;
    routes({
      "POST /notebook/api/notebooks/nb-1/artifacts": () => json({ artifact: table([], ["src-1", "src-2"]) }, 201),
      "POST /notebook/api/notebooks/nb-1/artifacts/tab-1/rows": (init) => {
        rowsAsked++;
        const { source_id } = JSON.parse(String(init?.body));
        const first = { source_id: "src-1", source_n: 1, status: "ok", cells: [{ text: "A survey.", citations: [1] }] };
        const second = { source_id: "src-2", source_n: 2, status: "ok", cells: [{ text: "Not stated in this source.", citations: [] }] };
        return json({ artifact: source_id === "src-1" ? table([first], ["src-2"], [cite(1, "S1.1", "src-1", 1, "Smith 2019")]) : table([first, second], [], [cite(1, "S1.1", "src-1", 1, "Smith 2019")]) });
      },
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: /^Table/u }));
    const dialog = await screen.findByRole("dialog", { name: "Make a table" });
    expect(within(dialog).getByRole("textbox", { name: "Column 1 label" })).toHaveProperty("value", "Research question");
    expect(within(dialog).getAllByRole("textbox", { name: /label$/u })).toHaveLength(5);
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Start from" }), "Blank");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Column 1 label" }), "Method");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "What to look for" }), "How it was done");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add column" }));
    expect(within(dialog).getAllByRole("textbox", { name: /label$/u })).toHaveLength(2);
    await userEvent.click(within(dialog).getByRole("button", { name: "Start the table" }));
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "Give every column a label, or remove it.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove column 2" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Start the table" }));
    await waitFor(() => expect(bodies.find((b) => b.key === "POST /notebook/api/notebooks/nb-1/artifacts")?.body).toMatchObject({ kind: "matrix", columns }));
    const region = await screen.findByRole("region", { name: /^Table of 2 sources by Method/u });
    expect(region.getAttribute("tabindex")).toBe("0");
    const grid = within(region).getByRole("table");
    await waitFor(() => expect(within(grid).getAllByRole("row")).toHaveLength(3));
    await waitFor(() => expect(within(grid).getByText("Not stated in this source.")).toBeTruthy());
    expect(within(grid).getByRole("columnheader", { name: /Method/u })).toBeTruthy();
    expect(within(grid).getByRole("rowheader", { name: "Jones 2021 (S2)" })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Citation 1: S1 Smith 2019" })).toBeTruthy();
    expect(rowsAsked).toBe(2);
    expect(await screen.findByText("The table is finished.")).toBeTruthy();
  });

  it("a failed row offers Retry; an unfinished table offers Continue", async () => {
    let retried = false;
    const failed = { source_id: "src-1", source_n: 1, status: "failed", cells: [] };
    routes({
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [table([failed], ["src-2"])] }),
      "POST /notebook/api/notebooks/nb-1/artifacts/tab-1/rows": (init) => {
        const { source_id } = JSON.parse(String(init?.body));
        if (source_id === "src-1") retried = true;
        return json({ artifact: source_id === "src-1" ? table([{ ...failed, status: "ok", cells: [{ text: "Fixed.", citations: [] }] }], ["src-2"]) : table([{ ...failed, status: "ok", cells: [{ text: "Fixed.", citations: [] }] }, { source_id: "src-2", source_n: 2, status: "ok", cells: [{ text: "Done.", citations: [] }] }], []) });
      },
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(within(await screen.findByRole("list", { name: "Saved study aids" })).getByRole("button", { name: /^Table/u }));
    const grid = await screen.findByRole("table");
    expect(within(grid).getByText(/Could not read this source/u)).toBeTruthy();
    await userEvent.click(within(grid).getByRole("button", { name: "Retry S1 Smith 2019" }));
    await waitFor(() => expect(within(grid).getByText("Fixed.")).toBeTruthy());
    expect(retried).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Continue (1 source left)" }));
    await waitFor(() => expect(within(grid).getByText("Done.")).toBeTruthy());
  });
});
