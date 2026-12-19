// Recordings in the upload queue (phase 12): ask first, transcribe part by part, resume, cancel.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceSummary } from "../../../shared/types";
import { encodeWav } from "../ingest/audio";
import { NotebookView } from "../pages/NotebookView";
import { RECORDING_WARNING, UploadQueue, type Saved, type Upload } from "./uploads";

const now = Date.now();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const created = (over: Partial<SourceSummary> = {}): SourceSummary => ({
  id: "src-1", n: 1, kind: "transcript", title: "lecture", origin: null, language: "en", page_count: 2, char_count: 100, token_estimate: 25, status: "indexing",
  status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: null, created_at: now, mine: true, ...over,
});

/** `seconds` of a tone at 16 kHz mono, as a WAV file. */
const recording = (seconds: number, name = "lecture.wav") => {
  const pcm = new Int16Array(seconds * 16000);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i / 3) * 8000);
  return new File([encodeWav(pcm)], name, { type: "audio/wav" });
};

interface Call {
  key: string;
  url: string;
  body?: unknown;
}

function stubFetch(transcribe: (call: number, url: string) => Response, extra: Record<string, () => Response> = {}) {
  const calls: Call[] = [];
  let parts = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = `${init?.method ?? "GET"} ${url.replace(/\?.*$/u, "")}`;
    calls.push({ key, url, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    if (key === "POST /notebook/api/transcribe") return transcribe(++parts, url);
    if (key === "POST /notebook/api/notebooks/nb-1/sources") return json({ source: created() }, 201);
    const handler = extra[key];
    return handler ? handler() : json({ error: { code: "not_found", message: key, request_id: "r" } }, 404);
  }));
  return calls;
}

const said = (part: number) => json({ segments: [{ start: 2, end: 6, text: `Words of part ${part}.` }], language: "en", duration: 240, model: "whisper-large-v3-turbo" });

function queue() {
  const rows: Upload[][] = [];
  const saved: Saved[] = [];
  const q = new UploadQueue("nb-1", (uploads) => rows.push(uploads), (s) => saved.push(s));
  const latest = () => rows.at(-1) ?? [];
  return { q, saved, latest };
}

afterEach(() => vi.unstubAllGlobals());

describe("recordings in the upload queue", () => {
  it("asks before transcribing, with the length and the cost, and spends nothing until then", async () => {
    const calls = stubFetch(said);
    const { q, latest } = queue();
    q.add([recording(600)]);
    await waitFor(() => expect(latest()[0]?.state).toBe("scanned"));
    expect(latest()[0]).toMatchObject({ recording: true });
    expect(latest()[0]?.detail).toMatch(/A recording of 10 min\. Transcribe it with a speech model\? This uses your allowance: less than \$0\.01 \(3 parts, about 1 minute\)\./u);
    expect(calls).toHaveLength(0);
  });

  it("transcribes the parts in order, one call each, and saves a transcript timed on the recording's clock", async () => {
    const calls = stubFetch(said);
    const { q, saved, latest } = queue();
    q.add([recording(600)], "es");
    await waitFor(() => expect(latest()[0]?.state).toBe("scanned"));
    q.readScanned(latest()[0]!.id);
    await waitFor(() => expect(saved).toHaveLength(1));
    const parts = calls.filter((c) => c.key === "POST /notebook/api/transcribe");
    expect(parts).toHaveLength(3);
    expect(parts[0]!.url).toContain("language=es");
    const post = calls.find((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")!.body as { kind: string; title: string; text: string; pages: Array<[number, number, string]>; language: string };
    expect(post.kind).toBe("transcript");
    expect(post.title).toBe("lecture");
    expect(post.language).toBe("es");
    // Part 1 starts at 0:00, each later part between 3:45 and 4:00 after the one before (cut at
    // the quietest moment of its last 15 seconds); each segment is two seconds into its part.
    const at = post.pages.map((p) => p[2]);
    const seconds = at.map((label) => Number(label.split(":")[0]) * 60 + Number(label.split(":")[1]));
    expect(at[0]).toBe("0:02");
    expect(seconds[1]! - seconds[0]!).toBeGreaterThanOrEqual(225);
    expect(seconds[1]! - seconds[0]!).toBeLessThanOrEqual(240);
    expect(seconds[2]! - seconds[1]!).toBeGreaterThanOrEqual(225);
    expect(post.text).toContain(`[${at[1]}] Words of part 2.`);
    expect(saved[0]!.usedOcr).toBe(true);
    expect(latest()).toEqual([]);
  });

  it("stops at a quota error, and Retry carries on from the part that failed", async () => {
    let failOnce = true;
    const calls = stubFetch((part) => {
      if (part === 2 && failOnce) {
        failOnce = false;
        return json({ error: { code: "quota_exceeded", message: "You have used this month's allowance.", request_id: "r" } }, 429);
      }
      return said(part);
    });
    const { q, saved, latest } = queue();
    q.add([recording(600)]);
    await waitFor(() => expect(latest()[0]?.state).toBe("scanned"));
    q.readScanned(latest()[0]!.id);
    await waitFor(() => expect(latest()[0]?.state).toBe("failed"));
    expect(latest()[0]).toMatchObject({ retry: true });
    expect(latest()[0]?.detail).toBe("Stopped at part 2: You have used this month's allowance. Retry carries on from part 2; the parts already done are kept.");
    expect(calls.filter((c) => c.key === "POST /notebook/api/transcribe")).toHaveLength(2);
    q.retry(latest()[0]!.id);
    await waitFor(() => expect(saved).toHaveLength(1));
    // Part 1 was not sent again: 2 before the error, then parts 2 and 3.
    expect(calls.filter((c) => c.key === "POST /notebook/api/transcribe")).toHaveLength(4);
    const post = calls.find((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")!.body as { text: string };
    expect(post.text.match(/Words of part/gu)).toHaveLength(3);
  });

  it("cancelling stops the calls and saves nothing", async () => {
    const calls = stubFetch(said);
    const { q, saved, latest } = queue();
    q.add([recording(600)]);
    await waitFor(() => expect(latest()[0]?.state).toBe("scanned"));
    q.readScanned(latest()[0]!.id);
    await waitFor(() => expect(latest()[0]?.state).toBe("transcribing"));
    q.remove(latest()[0]!.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(latest()).toEqual([]);
    expect(saved).toHaveLength(0);
    expect(calls.filter((c) => c.key === "POST /notebook/api/notebooks/nb-1/sources")).toHaveLength(0);
    expect(calls.filter((c) => c.key === "POST /notebook/api/transcribe").length).toBeLessThan(3);
  });

  it("a recording with no speech is not added", async () => {
    stubFetch(() => json({ segments: [], language: null, duration: 5, model: "whisper-large-v3-turbo" }));
    const { q, saved, latest } = queue();
    q.add([recording(5)]);
    await waitFor(() => expect(latest()[0]?.state).toBe("scanned"));
    q.readScanned(latest()[0]!.id);
    await waitFor(() => expect(latest()[0]?.state).toBe("failed"));
    expect(latest()[0]).toMatchObject({ detail: "No speech was found in this recording.", retry: false });
    expect(saved).toHaveLength(0);
  });

  it("refuses a recording too long to read whole before decoding it", async () => {
    stubFetch(said);
    const { q, latest } = queue();
    q.add([new File([new Uint8Array(33 * 1024 * 1024)], "talk.ogg", { type: "audio/ogg" })]);
    await waitFor(() => expect(latest()[0]?.state).toBe("failed"));
    expect(latest()[0]?.detail).toMatch(/read whole in your browser/u);
    expect(latest()[0]?.retry).toBe(false);
  });
});

describe("a recording's row", () => {
  it("carries the warning in full, and Transcribe starts it", async () => {
    stubFetch(said, {
      "GET /notebook/api/notebooks/nb-1": () => json({ notebook: { id: "nb-1", title: "N", source_count: 0, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [], threads: [] }),
      "GET /notebook/api/notebooks/nb-1/notes": () => json({ notes: [] }),
      "GET /notebook/api/notebooks/nb-1/artifacts": () => json({ artifacts: [] }),
      "GET /notebook/api/notebooks": () => json({ notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } }),
      "GET /notebook/api/notebooks/nb-1/sources/src-1": () => json({ source: created() }),
    });
    render(<NotebookView id="nb-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = screen.getByRole("dialog", { name: "Add a source" });
    expect(within(dialog).getByText(/recording/iu)).toBeTruthy();
    await userEvent.upload(within(dialog).getByLabelText("Files"), recording(30, "seminar.wav"));
    const list = await screen.findByRole("list", { name: "Sources" });
    expect(await within(list).findByText(RECORDING_WARNING)).toBeTruthy();
    expect(within(list).getByText(/A recording of 30 s/u)).toBeTruthy();
    await userEvent.click(within(list).getByRole("button", { name: "Transcribe" }));
    await waitFor(() => expect(within(list).queryByText(RECORDING_WARNING)).toBeNull());
  });
});
