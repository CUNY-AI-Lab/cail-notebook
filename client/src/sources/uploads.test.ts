// Paid reading in the upload queue: never when the notebook is full, and never twice for the same pages.
import { afterEach, describe, expect, it, vi } from "vitest";
import { UploadQueue, type Saved, type Upload } from "./uploads";

vi.mock("../ingest/pdf", async (original) => ({ ...(await original<typeof import("../ingest/pdf")>()), pageImage: async (_doc: unknown, page: number) => `page-${page}` }));
vi.mock("../ingest/image", async (original) => ({ ...(await original<typeof import("../ingest/image")>()), scaleImage: async () => ({ blob: new Blob(["x"]), base64: "scaled" }) }));
vi.mock("../ingest/ingest", async (original) => ({
  ...(await original<typeof import("../ingest/ingest")>()),
  readPdf: async () => ({ doc: { loadingTask: { destroy: async () => undefined } }, texts: ["", "", ""], labels: null, scanned: [1, 2, 3], classes: ["scanned", "scanned", "scanned"], pictures: [], meta: { title: null, author: null } }),
}));

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const refusal = (code: string, message: string, status: number) => json({ error: { code, message, request_id: "r" } }, status);
const source = { id: "src-1", n: 1, title: "scan" };

function stub({ held = () => 0, ocr = () => json({ text: "Words.", truncated: false, model: "m" }), save = () => json({ source }, 201) }: { held?: () => number; ocr?: (image: string) => Response; save?: () => Response } = {}) {
  const read: string[] = [];
  const saved: Array<{ text: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    if (key === "GET /notebook/api/notebooks/nb-1") return json({ notebook: {}, threads: [], sources: Array.from({ length: held() }, (_, i) => ({ id: `s${i}` })), limits: { sources: 50 } });
    if (key === "POST /notebook/api/ocr") {
      const { image } = JSON.parse(String(init?.body)) as { image: string };
      read.push(image);
      return ocr(image);
    }
    if (key === "POST /notebook/api/notebooks/nb-1/sources") {
      saved.push(JSON.parse(String(init?.body)) as { text: string });
      return save();
    }
    if (init?.method === "PUT") return json({ source });
    return refusal("not_found", key, 404);
  }));
  return { read, saved };
}

function queue() {
  let rows: Upload[] = [];
  const done: Saved[] = [];
  const q = new UploadQueue("nb-1", (uploads) => (rows = uploads), (s) => done.push(s));
  const until = (state: string) => vi.waitFor(() => expect(rows[0]?.state).toBe(state));
  return { q, done, row: () => rows[0]!, until };
}
const pdf = () => new File(["%PDF"], "scan.pdf", { type: "application/pdf" });
const photo = () => new File(["x"], "photo.png", { type: "image/png" });

afterEach(() => vi.unstubAllGlobals());

describe("paid reading", () => {
  it.each([["a scanned PDF", pdf, 3], ["an image", photo, 1]])("reads nothing of %s into a full notebook; Retry goes on once there is room", async (_, file, calls) => {
    let held = 50;
    const { read } = stub({ held: () => held });
    const { q, done, row, until } = queue();
    q.add([file()]);
    await until("scanned");
    q.readScanned(row().id);
    await until("failed");
    expect(row()).toMatchObject({ retry: true, detail: "This notebook is full: it holds 50 sources. Remove one, then choose Retry." });
    expect(read).toEqual([]);
    held = 49;
    q.retry(row().id);
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(read).toHaveLength(calls);
  });

  it.each([["a scanned PDF", pdf, 3], ["an image", photo, 1]])("keeps what was read of %s when saving fails: Retry only saves", async (_, file, calls) => {
    let fail = true;
    const { read, saved } = stub({ save: () => (fail ? refusal("service_unavailable", "Try again.", 503) : json({ source }, 201)) });
    const { q, done, row, until } = queue();
    q.add([file()]);
    await until("scanned");
    q.readScanned(row().id);
    await until("failed");
    fail = false;
    q.retry(row().id);
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(read).toHaveLength(calls);
    expect(saved.at(-1)!.text).toContain("Words.");
    expect(done[0]!.usedOcr).toBe(true);
  });

  it("reads only the pages left when the allowance ran out partway", async () => {
    let out = true;
    const { read } = stub({ ocr: (image) => (out && image === "page-2" ? refusal("quota_exceeded", "You have used this month's allowance.", 429) : json({ text: `Text of ${image}.`, truncated: false, model: "m" })) });
    const { q, done, row, until } = queue();
    q.add([pdf()]);
    await until("scanned");
    q.readScanned(row().id);
    await until("failed");
    const before = read.length;
    out = false;
    q.retry(row().id);
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(read.slice(before)).toEqual(["page-2"]);
  });
});
