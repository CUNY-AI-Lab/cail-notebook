import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Citation, Message, NotebookSummary, SourceSummary } from "../../shared/types";
import { App } from "./App";
import { AnswerView } from "./chat/AnswerView";
import { QuotaChip } from "./components/Shell";
import { forgetFinds } from "./sources/FindInSources";

const DAY = 86_400_000;
const now = Date.now();
const notebook = (over: Partial<NotebookSummary> = {}): NotebookSummary => ({
  id: "nb-1", title: "HIST 210", source_count: 2, passage_count: 40, stored_bytes: 0, created_at: now - 100 * DAY, last_active_at: now - 160 * DAY, delete_after: now + 20 * DAY, role: "owner", member_count: 0, owner_name: null, ...over,
});
const source = (over: Partial<SourceSummary> = {}): SourceSummary => ({
  id: "src-1", n: 1, kind: "pdf", title: "Smith 2019", origin: null, language: null, page_count: 12, char_count: 1000, token_estimate: 250, status: "ready",
  status_detail: null, included: true, has_original: true, original_type: "application/pdf", summary: "A history of the flood.", topics: ["floods"], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: true, ...over,
});
const citation: Citation = { marker: 1, id: "S1.4", source_id: "src-1", source_n: 1, source_title: "Smith 2019", page: "7", seq: 4 };

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function mockApi(routes: Record<string, (init?: RequestInit) => Response>) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    const key = `${method} ${url.replace(/\?.*$/u, "")}`;
    const handler = routes[key];
    if (!handler) return json({ error: { code: "not_found", message: `No route ${key}`, request_id: "r" } }, 404);
    return handler(init);
  }));
  return calls;
}

const base = {
  "GET /notebook/api/quota": () => json({ limit: 10_000_000, estimated_used: 6_580_000, estimated_remaining: 3_420_000, used_percent: 65.8, remaining_percent: 34.2, window_seconds: 30 * 86_400, calculated_at: now }),
  "GET /notebook/api/models": () => json({ models: [{ id: "m-1", name: "Model One", recommended: true, context_length: 1000 }, { id: "m-2", name: "Model Two", recommended: false, context_length: 1000 }], default: "m-1" }),
  "GET /notebook/api/notebooks": () => json({ notebooks: [notebook()], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
};

beforeEach(() => {
  history.replaceState(null, "", "/notebook/");
  forgetFinds();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shell and notebook list", () => {
  it("shows the logo, Beta tag, allowance in dollars, model picker, storage statement and footer", async () => {
    mockApi(base);
    render(<App />);
    expect(screen.getByRole("img", { name: "CUNY AI Lab" })).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
    expect(await screen.findByText("$3.42 of $10.00 left this month")).toBeTruthy();
    const picker = screen.getByLabelText("Model") as HTMLSelectElement;
    await waitFor(() => expect(within(picker).getByRole("option", { name: /^Model One/u })).toBeTruthy());
    expect(await screen.findByRole("link", { name: "HIST 210" })).toBeTruthy();
    expect(screen.getByText(/Do not add student work or identifiable research data/u)).toBeTruthy();
    expect(screen.getByText(/Will be deleted on/u)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Report a problem" }).getAttribute("href")).toBe("https://tools.ailab.gc.cuny.edu/help/projects/support/issues/new?topic=other");
    expect(screen.getByRole("link", { name: "GNU AGPL v3" }).getAttribute("href")).toBe("https://github.com/CUNY-AI-Lab/cail-notebook");
  });

  it("opening a notebook from the list shows its title and shell at once, before the notebook has loaded", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => gate.then(() => json({ notebook: notebook(), sources: [source()], threads: [] })) as unknown as Response,
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("link", { name: "HIST 210" }));
    expect(screen.getByRole("heading", { level: 1, name: "HIST 210" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Conversation" })).toBeTruthy();
    expect(screen.getByLabelText("Loading the sources").getAttribute("aria-busy")).toBe("true");
    release();
    expect(await screen.findByRole("button", { name: /Open S1/u })).toBeTruthy();
    expect(screen.queryByLabelText("Loading the sources")).toBeNull();
  });

  it("a tile's actions are in its menu; Delete still asks first; there are no Delete links on the tiles", async () => {
    mockApi(base);
    render(<App />);
    await screen.findByRole("link", { name: "HIST 210" });
    expect(screen.queryByRole("button", { name: /^(Delete|Rename) /u })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Actions for HIST 210" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rename", "Delete"]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByRole("dialog", { name: "Delete this notebook?" })).toBeTruthy();
  });

  it("Keep resets the retention clock", async () => {
    const calls = mockApi({ ...base, "POST /notebook/api/notebooks/nb-1/keep": () => json({ notebook: notebook({ delete_after: now + 180 * DAY }) }) });
    render(<App />);
    await screen.findByRole("link", { name: "HIST 210" });
    const keep = await screen.findByRole("button", { name: "Keep HIST 210" });
    await userEvent.click(keep);
    await waitFor(() => expect(screen.queryByText(/Will be deleted on/u)).toBeNull());
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/keep"))).toBe(true);
  });

  it("with one model offered, names it instead of showing a picker", async () => {
    mockApi({ ...base, "GET /notebook/api/models": () => json({ models: [{ id: "m-1", name: "Model One", recommended: true, context_length: 1000 }], default: "m-1" }) });
    render(<App />);
    expect(await screen.findByText("Model One")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Model" })).toBeNull();
  });

  it("remembers the model choice", async () => {
    mockApi(base);
    render(<App />);
    const picker = (await screen.findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    await userEvent.selectOptions(picker, "m-1");
    expect(localStorage.getItem("cail-notebook-model")).toBe("m-1");
  });
});

describe("notebook view", () => {
  it("opens a notebook, renders stored answers with chips, and a chip opens the viewer at the passage", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const messages: Message[] = [
      { id: "u1", thread_id: "t1", role: "user", content: "When did it flood?", citations: [], model: null, sources_used: null, created_at: now },
      { id: "a1", thread_id: "t1", role: "assistant", content: "It flooded in 1903 [[cite:1]].", citations: [citation], model: "m-1", sources_used: "Read the source in full", created_at: now },
    ];
    const calls = mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [{ id: "t1", title: "Floods", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () =>
        json({ source_id: "src-1", page_count: 12, from: 5, to: 7, pages: [{ index: 6, label: "7", start: 100, end: 160 }], offset: 100, text: "Before the passage. The river flooded in 1903. After it.", passages: [{ seq: 4, start: 120, end: 146 }] }),
    });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "HIST 210", level: 1 })).toBeTruthy();
    expect(screen.getByText(/This notebook will be deleted on/u)).toBeTruthy();
    const chip = await screen.findByRole("button", { name: "Citation 1: S1 Smith 2019, page 7" });
    expect(screen.getByText("Read the source in full")).toBeTruthy();
    await userEvent.click(chip);
    // On a wide screen the reader docks beside the answer, which stays on screen.
    const reader = await screen.findByRole("complementary", { name: "Source reader" });
    expect(within(reader).getByRole("heading", { name: "S1 · Smith 2019" })).toBeTruthy();
    const mark = await within(reader).findByText("The river flooded in 1903.");
    expect(mark.closest("mark")).toBeTruthy();
    expect(within(reader).getByText("Page 7")).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith("/sources/src-1/text?around=4"))).toBe(true);
    expect(chip.isConnected).toBe(true);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("region", { name: "Sources" })).toBeNull();
    // Escape puts the sources back and returns focus to the chip.
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "Source reader" })).toBeNull();
    expect(screen.getByRole("region", { name: "Sources" })).toBeTruthy();
    expect(document.activeElement).toBe(chip);
    expect(chip.hasAttribute("aria-pressed")).toBe(false);
  });

  it("previews a citation on focus, and Escape dismisses the preview without moving focus", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const messages: Message[] = [
      { id: "u1", thread_id: "t1", role: "user", content: "When did it flood?", citations: [], model: null, sources_used: null, created_at: now },
      { id: "a1", thread_id: "t1", role: "assistant", content: "It flooded in 1903 [[cite:1]].", citations: [citation], model: "m-1", sources_used: "Read the source in full", created_at: now },
    ];
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [{ id: "t1", title: "Floods", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () =>
        json({ source_id: "src-1", page_count: 12, from: 5, to: 7, pages: [{ index: 6, label: "7", start: 100, end: 160 }], offset: 100, text: "Before the passage. The river flooded in 1903. After it.", passages: [{ seq: 4, start: 120, end: 146 }] }),
    });
    render(<App />);
    const chip = await screen.findByRole("button", { name: "Citation 1: S1 Smith 2019, page 7" });
    chip.focus();
    const preview = await screen.findByRole("tooltip");
    expect(preview.textContent).toContain("S1 · Smith 2019");
    expect(await within(preview).findByText(/The river flooded in 1903\./u)).toBeTruthy();
    expect(chip.getAttribute("aria-describedby")).toBe(preview.id);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(document.activeElement).toBe(chip);
    expect(chip.hasAttribute("aria-describedby")).toBe(false);
  });

  it("on a phone a citation opens the reader as a dialog over the conversation", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 899px"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    history.replaceState(null, "", "/notebook/n/nb-1");
    const messages: Message[] = [
      { id: "a1", thread_id: "t1", role: "assistant", content: "It flooded in 1903 [[cite:1]].", citations: [citation], model: "m-1", sources_used: null, created_at: now },
    ];
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [{ id: "t1", title: "Floods", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () =>
        json({ source_id: "src-1", page_count: 12, from: 5, to: 7, pages: [{ index: 6, label: "7", start: 100, end: 160 }], offset: 100, text: "Before the passage. The river flooded in 1903. After it.", passages: [{ seq: 4, start: 120, end: 146 }] }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Citation 1: S1 Smith 2019, page 7" }));
    const dialog = await screen.findByRole("dialog", { name: "S1 · Smith 2019" });
    expect((await within(dialog).findByText("The river flooded in 1903.")).closest("mark")).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Source reader" })).toBeNull();
  });

  it("streams an answer: status, deltas, citations, then the stored message", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const stored: Message[] = [];
    const encoder = new TextEncoder();
    const sse = [
      'event: status\ndata: {"text":"Searching for \\u201cflood\\u201d"}\n\n',
      'event: citations\ndata: {"citations":[' + JSON.stringify(citation) + "]}\n\n",
      'event: delta\ndata: {"text":"It flooded "}\n\nevent: delta\ndata: {"text":"in 1903 [[cite:1]]."}\n\n',
      'event: done\ndata: {"message_id":"a2","user_message_id":"u2","uncited_count":0,"dropped_citations":0,"mode":"search","sources_read":"Searched 1 source"}\n\n',
    ];
    const calls = mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ delete_after: now + 170 * DAY }), sources: [source()], threads: [{ id: "t1", title: "Floods", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages: stored }),
      "POST /notebook/api/notebooks/nb-1/threads/t1/messages": () => {
        stored.push(
          { id: "u2", thread_id: "t1", role: "user", content: "When?", citations: [], model: null, sources_used: null, created_at: now },
          { id: "a2", thread_id: "t1", role: "assistant", content: "It flooded in 1903 [[cite:1]].", citations: [citation], model: "m-1", sources_used: "Searched 1 source", created_at: now },
        );
        return new Response(new ReadableStream({ start(c) { sse.forEach((s) => c.enqueue(encoder.encode(s))); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
      },
      "POST /notebook/api/notebooks/nb-1/notes": () => json({ note: { id: "n1", title: "When?", body: "x", updated_at: now } }, 201),
    });
    render(<App />);
    const box = await screen.findByLabelText("Your question");
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask" })).toBeTruthy());
    await userEvent.type(box, "When?{Enter}");
    expect(await screen.findByText("Searched 1 source")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Citation 1: S1 Smith 2019, page 7" })).toBeTruthy();
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/threads/t1/messages"));
    expect(post?.body).toEqual({ content: "When?", sourceIds: ["src-1"] });

    await userEvent.click(screen.getByRole("button", { name: "Save to notes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/notes"))).toBe(true));
    const note = calls.find((c) => c.method === "POST" && c.url.endsWith("/notes"))?.body as { title: string; body: string };
    expect(note.title).toBe("When?");
    expect(note.body).toContain("It flooded in 1903 [S1.4].");
  });
});

describe("streaming", () => {
  it("keeps the streamed answer's elements when the stored message replaces it, and starters fill the box", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const stored: Message[] = [];
    const encoder = new TextEncoder();
    let push: (text: string) => void = () => undefined;
    let close: () => void = () => undefined;
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ delete_after: now + 170 * DAY }), sources: [source()], threads: [{ id: "t1", title: "Floods", created_at: now }] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/threads/t1/messages": () => json({ messages: stored }),
      "POST /notebook/api/notebooks/nb-1/threads/t1/messages": () =>
        new Response(
          new ReadableStream({
            start(c) {
              push = (text) => c.enqueue(encoder.encode(text));
              close = () => c.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Where do these sources disagree?" }));
    const box = screen.getByLabelText("Your question") as HTMLTextAreaElement;
    expect(box.value).toBe("Where do these sources disagree?");
    expect(document.activeElement).toBe(box);
    await userEvent.clear(box);
    await userEvent.type(box, "When?{Enter}");
    await waitFor(() => expect(push).not.toBe(undefined));
    push('event: citations\ndata: {"citations":[' + JSON.stringify(citation) + ']}\n\nevent: delta\ndata: {"text":"It flooded "}\n\n');
    const paragraph = (await screen.findByText(/It flooded/u)).closest("p")!;
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    stored.push(
      { id: "u2", thread_id: "t1", role: "user", content: "When?", citations: [], model: null, sources_used: null, created_at: now },
      { id: "a2", thread_id: "t1", role: "assistant", content: "It flooded in 1903 [[cite:1]].", citations: [citation], model: "m-1", sources_used: "Searched 1 source", created_at: now },
    );
    push('event: delta\ndata: {"text":"in 1903 [[cite:1]]."}\n\nevent: done\ndata: {"message_id":"a2","user_message_id":"u2","uncited_count":0,"dropped_citations":0,"mode":"search","sources_read":"Searched 1 source"}\n\n');
    close();
    expect(await screen.findByText("Searched 1 source")).toBeTruthy();
    expect(paragraph.isConnected).toBe(true);
    expect(paragraph.textContent).toContain("It flooded in 1903");
    expect(screen.getByText("The answer is complete.")).toBeTruthy();
  });
});

describe("workspace", () => {
  const openNotebook = () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    });
    render(<App />);
  };
  const phone = () =>
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 899px"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));

  it("on a wide screen shows the three panes at once, with a splitter between each pair", async () => {
    openNotebook();
    expect(await screen.findByRole("region", { name: "Sources" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Conversation" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Studio and notes" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize sources" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize studio" })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Notebook sections" })).toBeNull();
  });

  it("hides a side pane to a rail and back, moving focus to the button that remains, and remembers it", async () => {
    openNotebook();
    await userEvent.click(await screen.findByRole("button", { name: "Hide sources" }));
    const show = screen.getByRole("button", { name: "Show sources" });
    expect(document.activeElement).toBe(show);
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(JSON.parse(localStorage.getItem("cail-notebook:panes") ?? "{}").leftCollapsed).toBe(true);
    await userEvent.click(show);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide sources" }));
  });

  it("resizes a pane from the keyboard and keeps the size", async () => {
    openNotebook();
    const handle = await screen.findByRole("separator", { name: "Resize studio" });
    handle.focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(handle.getAttribute("aria-valuenow")).toBe("404");
    expect(JSON.parse(localStorage.getItem("cail-notebook:panes") ?? "{}").right).toBe(404);
  });

  it("on a phone the panes are tabs named Sources, Chat and Studio, and only the chosen one is reachable", async () => {
    phone();
    openNotebook();
    const tabs = await screen.findByRole("tablist", { name: "Notebook sections" });
    const names = within(tabs).getAllByRole("tab").map((t) => t.textContent);
    expect(names).toEqual(["Sources", "Chat", "Studio"]);
    const chat = within(tabs).getByRole("tab", { name: "Chat" });
    expect(chat.getAttribute("aria-selected")).toBe("true");
    const sourcesPanel = document.getElementById("pane-sources")!;
    expect(sourcesPanel.getAttribute("role")).toBe("tabpanel");
    expect(sourcesPanel.hasAttribute("inert")).toBe(true);
    expect(document.getElementById("pane-conversation")!.hasAttribute("inert")).toBe(false);
    chat.focus();
    await userEvent.keyboard("{ArrowLeft}");
    const sourcesTab = within(tabs).getByRole("tab", { name: "Sources" });
    expect(document.activeElement).toBe(sourcesTab);
    expect(sourcesTab.getAttribute("aria-selected")).toBe("true");
    expect(sourcesPanel.hasAttribute("inert")).toBe(false);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});

describe("pieces", () => {
  it("QuotaChip renders microdollars as dollars", () => {
    render(<QuotaChip quota={{ limit: 25_000_000, estimated_used: 0, estimated_remaining: 12_345_678, used_percent: 0, remaining_percent: 0, window_seconds: 31 * 86_400, calculated_at: 0 }} failed={false} />);
    expect(screen.getByText("$12.34 of $25.00 left this month")).toBeTruthy();
    // The bar shows it short; the full sentence is the accessible text and the tooltip.
    expect(screen.getByText("$12.34 left").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("$12.34 left").closest("p")?.getAttribute("title")).toMatch(/^\$12\.34 of \$25\.00 left this month\. /u);
  });

  it("on a phone the model choice folds under the top bar behind a Model button", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }));
    mockApi(base);
    render(<App />);
    const toggle = await screen.findByRole("button", { name: "Model" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(panel.hidden).toBe(true);
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    expect(within(panel).getByLabelText("Model").tagName).toBe("SELECT");
  });

  it("a chip is keyboard-operable and reports its citation", async () => {
    const onCite = vi.fn();
    render(<AnswerView content="Claim [[cite:1]]." citations={[citation]} onCite={onCite} />);
    const chip = screen.getByRole("button", { name: /Citation 1/u });
    chip.focus();
    await userEvent.keyboard("{Enter}");
    expect(onCite).toHaveBeenCalledWith(citation, chip);
  });
});

describe("sources pane", () => {
  it("says indexing goes on only while the page is open, and that a long source's summary covers its opening", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () =>
        json({ notebook: notebook(), sources: [source({ token_estimate: 30_000 }), source({ id: "src-2", n: 2, title: "Jones 2020", token_estimate: 900, status: "indexing", job: { id: "j", state: "embedding", cursor: 1, total: 4 } as never })], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    });
    render(<App />);
    expect(await screen.findByText("Indexing continues while this page is open.")).toBeTruthy();
    expect(screen.getByText("Summary of the opening pages, and topics")).toBeTruthy();
  });

  it("says nothing about indexing when every source is ready", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    });
    render(<App />);
    expect(await screen.findByText("Summary and topics")).toBeTruthy();
    expect(screen.queryByText("Indexing continues while this page is open.")).toBeNull();
  });
});

describe("sharing", () => {
  const view = (over: Partial<NotebookSummary> = {}) => () => json({ notebook: notebook({ delete_after: now + 170 * DAY, ...over }), sources: [source()], threads: [] });
  const notebookRoutes = {
    "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
    "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
  };

  it("lists notebooks shared with you, with Leave instead of Rename and Delete in the tile's menu", async () => {
    mockApi({
      ...base,
      "GET /notebook/api/notebooks": () => json({ notebooks: [], shared: [notebook({ id: "nb-2", title: "Zach's readings", role: "member", member_count: 1, delete_after: now + 170 * DAY })], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
    });
    render(<App />);
    const heading = await screen.findByRole("heading", { name: "Shared with you" });
    const section = heading.closest("section")!;
    expect(within(section).getByRole("link", { name: "Zach's readings" })).toBeTruthy();
    // Its actions are in its "⋯" menu: Leave, and no Rename or Delete.
    await userEvent.click(within(section).getByRole("button", { name: "Actions for Zach's readings" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Leave" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: /Rename|Delete/u })).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Leave" }));
    expect(await screen.findByRole("dialog", { name: "Leave this notebook?" })).toBeTruthy();
  });

  it("the owner shares by pasted emails and a suggestion, and with a class", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const person = (id: string, label: string) => ({ id, kind: "person", label, since: now, joined: false, invitation: "sent", invitation_expires_at: now + 30 * DAY });
    let shared: Array<Record<string, unknown>> = [];
    const calls = mockApi({
      ...base,
      ...notebookRoutes,
      "GET /notebook/api/notebooks/nb-1": view(),
      "GET /notebook/api/notebooks/nb-1/sharing": () => json({ shared_with: shared, available: true }),
      "GET /notebook/api/sharing/options": () =>
        json({ available: true, suggestions: [{ ref: "c:abc", label: "zach@gc.cuny.edu", detail: null }], classes: [{ id: "k1", title: "HIST 210", term: "Spring 2027", student_count: 24 }] }),
      "POST /notebook/api/notebooks/nb-1/shares": (init) => {
        const body = JSON.parse(String(init?.body)) as { classIds?: string[] };
        if (body.classIds) shared = [...shared, { id: "s3", kind: "class", label: "HIST 210 (Spring 2027)", since: now, joined: false, invitation: null, invitation_expires_at: null }];
        else shared = [person("s1", "ana@hunter.cuny.edu"), { ...person("s2", "zach@gc.cuny.edu"), joined: true, invitation: null }];
        return json({ added: body.classIds ? 1 : 2, invalid: body.classIds ? [] : ["nope"], yourself: 0, full: 0, emailed: { sent: body.classIds ? 0 : 2, failed: 0, rate_limited: 0 }, shared_with: shared });
      },
      "POST /notebook/api/notebooks/nb-1/shares/s1/resend": () => json({ shared_with: shared }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: /Share/u });
    await userEvent.type(within(dialog).getByLabelText("Add people by CUNY email"), "ana@hunter.cuny.edu, nope, za");
    await userEvent.click(await within(dialog).findByRole("button", { name: "+ zach@gc.cuny.edu" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Share" }));
    expect(await within(dialog).findByText(/Shared with 2 more people\. 2 invitation emails sent\. Not a CUNY email address: nope\./u)).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ emails: "ana@hunter.cuny.edu, nope,", refs: ["c:abc"] });
    expect(within(dialog).getByRole("button", { name: "Remove ana@hunter.cuny.edu" })).toBeTruthy();
    expect(within(dialog).getByText(/Invited · link works until/u)).toBeTruthy();
    expect(within(dialog).getByText("Joined")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Resend invitation to zach@gc.cuny.edu" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Resend invitation to ana@hunter.cuny.edu" }));
    expect(await within(dialog).findByText(/Sent the invitation to ana@hunter\.cuny\.edu again/u)).toBeTruthy();

    await userEvent.click(within(dialog).getByRole("button", { name: "Share with class" }));
    expect(await within(dialog).findByText(/Students who join the class later get it too/u)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").at(-1)?.body).toEqual({ classIds: ["k1"] });
    expect(within(dialog).getByRole("button", { name: "Remove HIST 210 (Spring 2027)" })).toBeTruthy();
  });

  it("a member sees that the notebook is shared with them and has no Share button", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    mockApi({ ...base, ...notebookRoutes, "GET /notebook/api/notebooks/nb-1": view({ role: "member", member_count: 1 }) });
    render(<App />);
    expect(await screen.findByText("Shared with you")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Share/u })).toBeNull();
  });

  describe("each person's ticks and what they may change", () => {
    const two = [source({ id: "src-1", n: 1, title: "Smith 2019", included: true, mine: false }), source({ id: "src-2", n: 2, title: "Jones 2020", included: false, mine: true })];
    const memberRoutes = (over: Record<string, unknown> = {}) => ({
      ...base,
      "GET /notebook/api/notebooks/nb-1/notes": () =>
        json({ notes: [{ id: "n1", title: "Owner's reading list", body: "Read Smith.", updated_at: now, mine: false, shared: true }, { id: "n2", title: "My thoughts", body: "Hmm.", updated_at: now, mine: true, shared: false }] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ role: "member", member_count: 1, delete_after: now + 170 * DAY }), sources: two, threads: [], settings: { members_can_add: true }, ...over }),
    });
    beforeEach(() => {
      localStorage.clear();
      history.replaceState(null, "", "/notebook/n/nb-1");
    });
    const tick = (name: string) => screen.findByRole("checkbox", { name: `Use ${name} in answers` }) as Promise<HTMLInputElement>;

    it("a member's ticks start from the owner's selection", async () => {
      mockApi(memberRoutes());
      render(<App />);
      expect((await tick("S1 Smith 2019")).checked).toBe(true);
      expect((await tick("S2 Jones 2020")).checked).toBe(false);
      expect(screen.queryByRole("button", { name: "Use the owner's selection" })).toBeNull();
    });

    it("a member's tick stays in this browser, sends no change to the server, and can go back to the owner's", async () => {
      const calls = mockApi(memberRoutes());
      const view = render(<App />);
      await userEvent.click(await tick("S2 Jones 2020"));
      expect((await tick("S2 Jones 2020")).checked).toBe(true);
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
      expect(JSON.parse(localStorage.getItem("cail-notebook:ticks:nb-1") ?? "null")).toEqual([]);
      // Opened again, the ticks are as the member left them.
      view.unmount();
      render(<App />);
      expect((await tick("S2 Jones 2020")).checked).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "Use the owner's selection" }));
      expect((await tick("S2 Jones 2020")).checked).toBe(false);
      expect(localStorage.getItem("cail-notebook:ticks:nb-1")).toBeNull();
    });

    it("the owner's tick changes everyone's default on the server", async () => {
      const calls = mockApi({
        ...base,
        ...notebookRoutes,
        "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ member_count: 2, delete_after: now + 170 * DAY }), sources: two, threads: [], settings: { members_can_add: true } }),
        "PATCH /notebook/api/notebooks/nb-1/sources/src-2": () => json({ source: { ...two[1], included: true } }),
      });
      render(<App />);
      await userEvent.click(await tick("S2 Jones 2020"));
      await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ included: true }));
    });

    it("a member can rename or remove only the sources they added, and edit only their own notes", async () => {
      mockApi(memberRoutes());
      render(<App />);
      await tick("S1 Smith 2019");
      expect(screen.queryByRole("button", { name: "Actions for S1" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Actions for S2" }));
      expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
      expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
      await userEvent.keyboard("{Escape}");
      await userEvent.click(screen.getByRole("tab", { name: /Notes/u }));
      // A member can download or print the owner's note, not change it; their own note can be shown to everyone.
      expect(await screen.findByText("Owner's reading list")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Actions for note Owner's reading list" }));
      expect(screen.getByRole("menuitem", { name: "Download as Markdown" })).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
      await userEvent.keyboard("{Escape}");
      await userEvent.click(screen.getByRole("button", { name: "Actions for note My thoughts" }));
      expect(screen.getByRole("menuitem", { name: "Show to everyone in this notebook" })).toBeTruthy();
      expect(screen.getAllByText("Only you").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Everyone").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Notes and study aids you make are visible only to you unless you choose to show them.").length).toBeGreaterThan(0);
    });

    it("the owner of a notebook shared with nobody sees no visibility labels or line", async () => {
      mockApi({
        ...base,
        "GET /notebook/api/notebooks/nb-1": view(),
        "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [{ id: "n1", title: "Mine", body: "x", updated_at: now, mine: true, shared: true }] }),
        "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      });
      render(<App />);
      await userEvent.click(await screen.findByRole("tab", { name: /Notes/u }));
      expect(await screen.findByText("Mine")).toBeTruthy();
      expect(screen.queryByText("Everyone")).toBeNull();
      expect(screen.queryByText(/visible only to you/u)).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Actions for note Mine" }));
      expect(screen.queryByRole("menuitem", { name: /Show to everyone|Make private/u })).toBeNull();
    });

    it("when the owner has turned off adding, a member sees no Add source and is told why", async () => {
      mockApi(memberRoutes({ settings: { members_can_add: false } }));
      render(<App />);
      expect(await screen.findByText("The owner adds the sources for this notebook.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add source" })).toBeNull();
    });

    it("the owner turns adding sources off in the Share dialog", async () => {
      const calls = mockApi({
        ...base,
        ...notebookRoutes,
        "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ member_count: 1, delete_after: now + 170 * DAY }), sources: two, threads: [], settings: { members_can_add: true } }),
        "GET /notebook/api/notebooks/nb-1/sharing": () => json({ shared_with: [], available: true }),
        "GET /notebook/api/sharing/options": () => json({ available: true, suggestions: [], classes: [] }),
        "PATCH /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), settings: { members_can_add: false } }),
      });
      render(<App />);
      await userEvent.click(await screen.findByRole("button", { name: /^Share/u }));
      const dialog = await screen.findByRole("dialog", { name: /Share/u });
      const box = within(dialog).getByRole("checkbox", { name: "People with access can add sources" }) as HTMLInputElement;
      expect(box.checked).toBe(true);
      expect(within(dialog).getByText("Their uploads count toward your storage.")).toBeTruthy();
      await userEvent.click(box);
      await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ members_can_add: false }));
      await waitFor(() => expect(box.checked).toBe(false));
    });
  });

  it("the owner sees how many private items members made and deletes them after confirming", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const calls = mockApi({
      ...base,
      ...notebookRoutes,
      "GET /notebook/api/notebooks/nb-1": view({ member_count: 2 }),
      "GET /notebook/api/notebooks/nb-1/sharing": () => json({ shared_with: [], available: true }),
      "GET /notebook/api/sharing/options": () => json({ available: true, suggestions: [], classes: [] }),
      "GET /notebook/api/notebooks/nb-1/member-items": () => json({ private: { notes: 3, artifacts: 1 } }),
      "DELETE /notebook/api/notebooks/nb-1/member-items": () => json({ deleted: { notes: 3, artifacts: 1 } }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /^Share/u }));
    const dialog = await screen.findByRole("dialog", { name: /Share/u });
    expect(await within(dialog).findByText(/3 private notes and 1 private study aid/u)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete their private items" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await userEvent.click(await screen.findByRole("button", { name: "Delete private items" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/member-items"))).toBe(true));
    expect(await screen.findByText("Deleted the private notes and study aids people made here.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete their private items" })).toBeNull();
  });

  it("an emailed invitation is used, its code leaves the address bar, and the notebook opens", async () => {
    history.replaceState(null, "", `/notebook/join?code=${"c".repeat(43)}`);
    const calls = mockApi({
      ...base,
      ...notebookRoutes,
      "POST /notebook/api/invites/redeem": () => json({ notebook: notebook({ role: "member" }) }),
      "GET /notebook/api/notebooks/nb-1": view({ role: "member", member_count: 1, owner_name: "Zach M" }),
    });
    render(<App />);
    expect(await screen.findByText("Shared by Zach M")).toBeTruthy();
    expect(location.pathname).toBe("/notebook/n/nb-1");
    expect(location.search).toBe("");
    expect(calls.find((c) => c.url.endsWith("/invites/redeem"))?.body).toEqual({ token: "c".repeat(43) });
  });

  it("a used or expired invitation says so", async () => {
    history.replaceState(null, "", `/notebook/join?code=${"c".repeat(43)}`);
    mockApi({
      ...base,
      "POST /notebook/api/invites/redeem": () => json({ error: { code: "invite_invalid", message: "This invitation has already been used, was withdrawn, or has expired. Ask the person who shared it to send it again.", request_id: "r" } }, 404),
    });
    render(<App />);
    expect(await screen.findByText(/already been used/u)).toBeTruthy();
    expect(location.search).toBe("");
  });
});

describe("first open: starters, the owner's description and how the notebook answers", () => {
  const routes = (role: "owner" | "member", settings: Record<string, unknown>, sources: SourceSummary[] = [source({ id: "src-1", n: 1, title: "Smith 2019" })]) => ({
    ...base,
    "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
    "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook({ role, member_count: 1, delete_after: now + 170 * DAY }), sources, threads: [], settings }),
  });
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/notebook/n/nb-1");
  });

  it("starters come from the ticked sources, newest first, made up with the general ones", async () => {
    mockApi(
      routes("owner", { members_can_add: true }, [
        source({ id: "src-1", n: 1, title: "Smith 2019", created_at: now - 2000, questions: ["What did Smith find?", "Second of Smith's?"] }),
        source({ id: "src-2", n: 2, title: "Jones 2020", created_at: now - 1000, questions: ["Why did Jones disagree?"] }),
        source({ id: "src-3", n: 3, title: "Unticked", created_at: now, included: false, questions: ["Not offered?"] }),
      ]),
    );
    render(<App />);
    const group = await screen.findByRole("group", { name: "Questions to start with" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["Why did Jones disagree?", "What did Smith find?", "What are the main arguments?"]);
  });

  it("a member reads the description and, read-only, how the notebook answers; the header button shows only when something is set", async () => {
    mockApi(routes("member", { members_can_add: true, description: "Week 5: start with Smith.", answer_mode: "tutor", instructions: "Answer in Spanish." }));
    render(<App />);
    expect(await screen.findByText("Week 5: start with Smith.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Start here" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Tutor mode" }));
    const dialog = await screen.findByRole("dialog", { name: "How this notebook answers" });
    expect(within(dialog).getByText("Answer in Spanish.")).toBeTruthy();
    expect(within(dialog).queryByRole("radio")).toBeNull();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    // A member cannot edit the description.
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Notebook options" }));
    expect(screen.queryByRole("menuitem", { name: "Edit description" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "How this notebook answers" })).toBeTruthy();
  });

  it("no header button when the notebook answers in the standard way without instructions", async () => {
    mockApi(routes("member", { members_can_add: true }));
    render(<App />);
    expect(await screen.findByRole("group", { name: "Questions to start with" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tutor mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Owner's instructions" })).toBeNull();
  });

  it("the owner sets the mode and instructions, and edits the description", async () => {
    const calls = mockApi({
      ...routes("owner", { members_can_add: true }),
      "PATCH /notebook/api/notebooks/nb-1": (init) => {
        const body = JSON.parse(String(init?.body));
        return json({ notebook: notebook(), settings: { members_can_add: true, description: body.description ?? null, answer_mode: body.answer_mode ?? "standard", instructions: body.instructions || null } });
      },
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Notebook options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "How this notebook answers" }));
    const dialog = await screen.findByRole("dialog", { name: "How this notebook answers" });
    await userEvent.click(within(dialog).getByRole("radio", { name: /^Tutor/u }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Instructions for answers (optional)" }), "Be brief.");
    expect(within(dialog).getByText(/9 of 1,000 characters/u)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ answer_mode: "tutor", instructions: "Be brief." });
    expect(await screen.findByRole("button", { name: "Tutor mode" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Notebook options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit description" }));
    const edit = await screen.findByRole("dialog", { name: "Edit description" });
    await userEvent.type(within(edit).getByRole("textbox", { name: "Description" }), "Start with S1.");
    await userEvent.click(within(edit).getByRole("button", { name: "Save description" }));
    expect(await screen.findByText("Start with S1.")).toBeTruthy();
  });
});

describe("find in sources and the reader's selection", () => {
  const text = "Before the passage. The river flooded in 1903. After it.";
  const routes = {
    ...base,
    "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source(), source({ id: "src-2", n: 2, title: "Jones 2020", included: false })], threads: [] }),
    "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
    "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
    "GET /notebook/api/notebooks/nb-1/find": () =>
      json({
        hits: [
          { source_id: "src-1", source_n: 1, source_title: "Smith 2019", seq: 4, page: "7", snippet: "The river flooded in 1903.", marks: [[10, 17]] },
          { source_id: "src-2", source_n: 2, source_title: "Jones 2020", seq: 2, page: null, snippet: "Another flooded valley.", marks: [[8, 15]] },
        ],
        total: 2,
        matched: "all",
      }),
    "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () =>
      json({ source_id: "src-1", page_count: 12, from: 5, to: 7, pages: [{ index: 6, label: "7", start: 100, end: 160 }], offset: 100, text, passages: [{ seq: 3, start: 100, end: 120 }, { seq: 4, start: 120, end: 146 }, { seq: 5, start: 146, end: 160 }] }),
  };
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/notebook/n/nb-1");
  });

  it("finds after typing stops, shows grouped results with the words marked, and Escape brings the list and focus back", async () => {
    const calls = mockApi(routes);
    render(<App />);
    const search = await screen.findByRole("search", { name: "Find in sources" });
    const field = within(search).getByRole("searchbox", { name: "Find in sources" });
    expect(within(search).getByText("Finds exact words.")).toBeTruthy();
    await userEvent.type(field, "flooded");
    await waitFor(() => expect(screen.getByRole("heading", { name: "S1 · Smith 2019" })).toBeTruthy());
    // One request, after typing stopped.
    expect(calls.filter((c) => c.url.includes("/find?")).map((c) => c.url)).toEqual(["/notebook/api/notebooks/nb-1/find?q=flooded"]);
    expect(screen.getByRole("heading", { name: "S2 · Jones 2020" })).toBeTruthy();
    expect(screen.getAllByText("2 passages in 2 sources").length).toBeGreaterThan(0);
    const hit = screen.getByRole("button", { name: /Page 7 The river flooded in 1903\./u });
    expect(hit.querySelector("mark")?.textContent).toBe("flooded");
    expect(screen.queryByRole("list", { name: "Sources" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("list", { name: "Sources" })).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect((field as HTMLInputElement).value).toBe("");
  });

  it("a hit opens the reader at its passage", async () => {
    const calls = mockApi(routes);
    render(<App />);
    const field = await screen.findByRole("searchbox", { name: "Find in sources" });
    await userEvent.type(field, "flooded{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: /Page 7 The river flooded/u }));
    const reader = await screen.findByRole("complementary", { name: "Source reader" });
    expect((await within(reader).findByText("The river flooded in 1903.")).closest("mark")).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith("/sources/src-1/text?around=4"))).toBe(true);
  });

  it("the selection buttons wait for a selection in the source; a note gets the passage ID, and Ask fills the question box", async () => {
    const calls = mockApi({
      ...routes,
      "POST /notebook/api/notebooks/nb-1/notes": (init) => {
        const body = JSON.parse(String(init?.body));
        return json({ note: { id: "n-1", title: body.title, body: body.body, created_at: now, updated_at: now, mine: true } });
      },
    });
    render(<App />);
    await userEvent.type(await screen.findByRole("searchbox", { name: "Find in sources" }), "flooded{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: /Page 7 The river flooded/u }));
    const reader = await screen.findByRole("complementary", { name: "Source reader" });
    const ask = await within(reader).findByRole("button", { name: "Ask about selection" });
    const add = within(reader).getByRole("button", { name: "Add selection to a note" });
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    expect(add.getAttribute("title")).toBe("Select some text in the source first");
    await userEvent.click(add);
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    // Select "After it." (passage 5) in the reader's text.
    const after = within(reader).getByText(/After it\./u);
    const node = [...after.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes("After"))!;
    const range = document.createRange();
    range.setStart(node, node.textContent!.indexOf("After"));
    range.setEnd(node, node.textContent!.indexOf("After") + "After it.".length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await waitFor(() => expect(add.getAttribute("aria-disabled")).toBe("false"));
    await userEvent.click(add);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ title: "After it.", body: "> After it.\n\n[S1.5]" }));
    expect(await within(reader).findByText("Added to notes")).toBeTruthy();

    await userEvent.click(ask);
    const box = await screen.findByRole("textbox", { name: "Your question" });
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe("> After it.\n\n"));
    expect(document.activeElement).toBe(box);
  });
});

describe("Go to… offers to find what matches no command", () => {
  it("runs the find in the sources pane", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    const calls = mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [source()], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks/nb-1/find": () => json({ hits: [], total: 0, matched: "any" }),
    });
    render(<App />);
    await screen.findByRole("searchbox", { name: "Find in sources" });
    await userEvent.click(screen.getByRole("button", { name: /Go to…/u }));
    await userEvent.type(screen.getByRole("combobox", { name: "Go to a notebook, a source or an action" }), "zebra crossing");
    await userEvent.click(await screen.findByRole("option", { name: /Find “zebra crossing” in sources/u }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/find?q=zebra%20crossing"))).toBe(true));
    expect(await screen.findByText("Nothing found")).toBeTruthy();
    expect((screen.getByRole("searchbox", { name: "Find in sources" }) as HTMLInputElement).value).toBe("zebra crossing");
  });
});

describe("fetching a web page again", () => {
  it("adds a new copy and, only once it is ready, offers to remove the old one", async () => {
    history.replaceState(null, "", "/notebook/n/nb-1");
    let release: () => void = () => undefined;
    const stepped = new Promise<void>((resolve) => {
      release = resolve;
    });
    const old = source({ id: "src-1", n: 1, kind: "url", title: "Flood page", origin: "https://example.org/flood", has_original: false, original_type: null });
    const fresh = source({ id: "src-2", n: 2, kind: "url", title: "Flood page", origin: "https://example.org/flood", has_original: false, original_type: null });
    const calls = mockApi({
      ...base,
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources: [old], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "POST /notebook/api/notebooks/nb-1/sources/from-url": () => json({ source: { ...fresh, status: "indexing", job: { id: "j-2", source_id: "src-2", state: "embedding", cursor: 0, total: 1 } } }, 201),
    });
    // The indexing step answers only when released.
    const fetchMock = globalThis.fetch as unknown as { getMockImplementation: () => (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
    const inner = fetchMock.getMockImplementation();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/jobs/j-2/step")) {
        await stepped;
        return json({ job: { id: "j-2", source_id: "src-2", state: "done", cursor: 1, total: 1 }, source: fresh });
      }
      return inner(input, init);
    }));
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions for S1" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Fetch again" }));
    await screen.findByRole("button", { name: /Open S2: Flood page/u });
    expect(calls.find((c) => c.url.endsWith("/sources/from-url"))?.body).toEqual({ url: "https://example.org/flood" });
    expect(screen.queryByText(/A newer copy was added as S2/u)).toBeNull();
    release();
    expect(await screen.findByText(/A newer copy was added as S2\. Remove this one\?/u)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Keep both, hide this note about S1" }));
    expect(screen.queryByText(/A newer copy was added/u)).toBeNull();
  });
});

describe("long sources and bibliographic details", () => {
  const routes = (sources: SourceSummary[]) => ({
    ...base,
    "GET /notebook/api/notebooks/nb-1": () => json({ notebook: notebook(), sources, threads: [] }),
    "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
    "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
  });
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/notebook/n/nb-1");
  });

  it("says how far outlining has gone", async () => {
    mockApi(routes([source({ status: "indexing", job: { id: "j", source_id: "src-1", state: "outlining", cursor: 3, total: 14 } })]));
    render(<App />);
    expect(await screen.findByText("Outlining 3 of 14 sections")).toBeTruthy();
  });

  it("the Sections list moves the reader to a section's first passage", async () => {
    const calls = mockApi({
      ...routes([source({ section_count: 3 })]),
      "GET /notebook/api/notebooks/nb-1/sources/src-1/text": () =>
        json({ source_id: "src-1", page_count: 12, from: 0, to: 2, pages: [{ index: 0, label: "1", start: 0, end: 40 }], offset: 0, text: "Opening words of the long book go here.", passages: [{ seq: 1, start: 0, end: 40 }], sections: [{ idx: 0, title: "Arrival", from_seq: 1 }, { idx: 1, title: "Strike", from_seq: 40 }, { idx: 2, title: "Aftermath", from_seq: 90 }] }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /Open S1: Smith 2019/u }));
    const reader = await screen.findByRole("complementary", { name: "Source reader" });
    const select = await within(reader).findByRole("combobox", { name: "Sections" });
    await userEvent.selectOptions(select, "2. Strike");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/sources/src-1/text?around=40"))).toBe(true));
  });

  it("Edit details saves title, authors and year, and the row names the source by them", async () => {
    const calls = mockApi({
      ...routes([source()]),
      "PATCH /notebook/api/notebooks/nb-1/sources/src-1": (init) => {
        const body = JSON.parse(String(init?.body));
        return json({ source: source({ ...body }) });
      },
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions for S1" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
    const dialog = await screen.findByRole("dialog", { name: "Details of S1" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Authors" }), "W. E. B. Du Bois{Enter}Booker T. Washington");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Year" }), "1903");
    expect(within(dialog).getByText("Citations will name it “Du Bois and Washington 1903”.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ title: "Smith 2019", authors: ["W. E. B. Du Bois", "Booker T. Washington"], year: "1903" }));
    expect(await screen.findByText("Du Bois and Washington 1903")).toBeTruthy();
  });
});
