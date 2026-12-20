import { env as testEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";
import { sweep } from "../worker/src/retention";
import { DAY_MS } from "../worker/src/limits";
import { uuidv7 } from "../worker/src/ids";
import { notebookStub } from "../worker/src/store/address";
import { setCounts, usedBytes } from "../worker/src/index-db";

const ESSAY = `# The Federalist No. 10

Among the numerous advantages promised by a well constructed Union, none deserves to be more accurately developed than its tendency to break and control the violence of faction.

By a faction, I understand a number of citizens, whether amounting to a majority or a minority of the whole, who are united and actuated by some common impulse of passion, or of interest.

There are two methods of curing the mischiefs of faction: the one, by removing its causes; the other, by controlling its effects.`;

describe("notebooks", () => {
  it("creates, lists, renames, keeps and deletes", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE, "  Readings   for week 1 ");
    const list = await json(await call(api("/notebooks"), { env }));
    const mine = list.notebooks.find((n: any) => n.id === id);
    expect(mine.title).toBe("Readings for week 1");
    expect(list.limits).toMatchObject({ notebooks: 25, sources: 50, retention_days: 400 });

    const renamed = await call(api(`/notebooks/${id}`), { method: "PATCH", body: { title: "Week 1" }, env });
    expect((await json(renamed)).notebook.title).toBe("Week 1");

    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = 1 WHERE id = ?").bind(id).run();
    const kept = await json(await call(api(`/notebooks/${id}/keep`), { method: "POST", env }));
    expect(kept.notebook.delete_after).toBeGreaterThan(Date.now() + 179 * DAY_MS);

    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await call(api(`/notebooks/${id}`), { env })).status).toBe(404);
  });

  it("refuses a notebook over the per-person limit", async () => {
    const env = await makeEnv({ MAX_NOTEBOOKS: "2" });
    await createNotebook(env, BOB, "a");
    await createNotebook(env, BOB, "b");
    const res = await call(api("/notebooks"), { method: "POST", body: { title: "over" }, as: BOB, env });
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("limit_reached");
  });

  it("lets a notebook a Lab admin owns hold more sources than anyone else's", async () => {
    const env = await makeEnv({ MAX_SOURCES: "2", ADMIN_SUBJECTS: `cail-not-a-subject, ${ALICE}` });
    const admins = await createNotebook(env, ALICE, "admin");
    const others = await createNotebook(env, BOB, "other");
    for (const n of [1, 2, 3]) await addSource(env, admins, `${ESSAY}\n\nPart ${n}.`, { title: `Part ${n}` });
    expect((await json(await call(api(`/notebooks/${admins}`), { env }))).limits).toEqual({ sources: 100 });
    expect((await json(await call(api("/notebooks"), { env }))).limits.sources).toBe(100);

    for (const n of [1, 2]) await addSource(env, others, `${ESSAY}\n\nPart ${n}.`, { as: BOB, title: `Part ${n}` });
    const over = await call(api(`/notebooks/${others}/sources`), { method: "POST", body: { kind: "text", title: "Part 3", text: ESSAY }, as: BOB, env });
    expect(over.status).toBe(409);
    expect((await json(over)).error).toMatchObject({ code: "limit_reached", message: "A notebook can hold 2 sources. Remove one to add another." });
    expect((await json(await call(api(`/notebooks/${others}`), { as: BOB, env }))).limits).toEqual({ sources: 2 });
  });

  it("answers with up to 100 sources ticked, the most an admin's notebook holds", async () => {
    const env = await makeEnv({ ADMIN_SUBJECTS: ALICE });
    const id = await createNotebook(env);
    const source = await addSource(env, id, ESSAY, { title: "Federalist 10" });
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
    const ask = (sourceIds: string[]) => call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content: "What is a faction?", sourceIds }, env });
    const others = (n: number) => Array.from({ length: n }, () => uuidv7());
    const ticked = await ask([source.id, ...others(92)]);
    expect(ticked.status).toBe(200);
    await ticked.text();
    const over = await ask([source.id, ...others(100)]);
    expect(over.status).toBe(400);
    expect((await json(over)).error.message).toBe("The list of sources could not be read.");
  });

  it("adds a text source, indexes it, and serves its text window", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await addSource(env, id, ESSAY, { title: "Federalist 10" });
    expect(source.status).toBe("ready");
    expect(source.n).toBe(1);
    expect(source.summary).toBeTruthy();
    const window = await json(await call(api(`/notebooks/${id}/sources/${source.id}/text?around=0`), { env }));
    expect(window.passages.length).toBeGreaterThan(0);
    expect(window.text).toContain("faction");

    const notebook = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(notebook.notebook.source_count).toBe(1);
    expect(notebook.notebook.passage_count).toBeGreaterThan(0);

    const excluded = await json(await call(api(`/notebooks/${id}/sources/${source.id}`), { method: "PATCH", body: { included: false, title: "F10" }, env }));
    expect(excluded.source).toMatchObject({ included: false, title: "F10" });
  });

  it("rejects bad source requests with stable codes", async () => {
    const env = await makeEnv({ MAX_SOURCE_CHARS: "100" });
    const id = await createNotebook(env);
    const empty = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "text", title: "x", text: "   " }, env });
    expect((await json(empty)).error.code).toBe("source_empty");
    const long = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "text", title: "x", text: "a ".repeat(200) }, env });
    expect(long.status).toBe(413);
    const kind = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "exe", title: "x", text: "hi" }, env });
    expect(kind.status).toBe(400);
    const pages = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "pdf", title: "x", text: "hello", pages: [[0, 999, "1"]] }, env });
    expect(pages.status).toBe(400);
    const notJson = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: "kind=text", headers: { "content-type": "text/plain" }, env });
    expect(notJson.status).toBe(415);
  });

  it("indexing steps are idempotent: replaying a cursor does not double-store", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const res = await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "text", title: "x", text: ESSAY }, env });
    const { source } = await json(res);
    const first = await json(await call(api(`/notebooks/${id}/jobs/${source.job.id}/step`), { method: "POST", env }));
    const replay = await json(await call(api(`/notebooks/${id}/jobs/${source.job.id}/step`), { method: "POST", body: { cursor: 0 }, env }));
    expect(replay.job.cursor).toBe(first.job.cursor);
  });

  it("a 401 from the Gateway during a step leaves the job resumable", async () => {
    const { cailErrorResponse } = await import("@cuny-ai-lab/cail-client/testing");
    let fail = true;
    const env = await makeEnv({}, { embeddings: (inputs) => (fail ? cailErrorResponse(401) : inputs.map(() => new Array(1024).fill(1 / 32))) });
    const id = await createNotebook(env);
    const { source } = await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", body: { kind: "text", title: "x", text: ESSAY }, env }));
    const failed = await call(api(`/notebooks/${id}/jobs/${source.job.id}/step`), { method: "POST", env });
    expect(failed.status).toBe(401);
    fail = false;
    const again = await json(await call(api(`/notebooks/${id}/jobs/${source.job.id}/step`), { method: "POST", env }));
    expect(again.job.cursor).toBeGreaterThan(0);
  });

  it("stores and serves an original PDF, counted against the person's storage", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await addSource(env, id, ESSAY, { kind: "pdf", title: "paper.pdf" });
    const bytes = new TextEncoder().encode("%PDF-1.7\n% test\n");
    const put = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "application/pdf", "content-length": String(bytes.byteLength) }, env });
    expect(put.status).toBe(201);
    const got = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { env });
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    const nb = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(nb.notebook.stored_bytes).toBeGreaterThanOrEqual(bytes.byteLength);

    const wrongType = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "image/png", "content-length": String(bytes.byteLength) }, env });
    expect(wrongType.status).toBe(415);

    expect((await call(api(`/notebooks/${id}/sources/${source.id}`), { method: "DELETE", env })).status).toBe(204);
    const listed = await testEnv.FILES.list({ prefix: "u/" });
    expect(listed.objects.some((o) => o.key.includes(source.id))).toBe(false);
  });

  it("accepts slide and image sources; keeps a scaled JPEG as an image source's original, and refuses an oversized one", async () => {
    const env = await makeEnv({ MAX_OCR_BYTES: "64" } as any);
    const id = await createNotebook(env);
    const slides = await addSource(env, id, "Slide one.\n\nSlide two.", { kind: "pptx", title: "deck.pptx", pages: [[0, 11, "1"], [12, 22, "2"]] });
    expect(slides.kind).toBe("pptx");
    const image = await addSource(env, id, "Text read from the photograph.", { kind: "image", title: "photo.jpg" });
    expect(image.kind).toBe("image");
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const put = (sid: string, bytes: Uint8Array, type = "image/jpeg") => call(api(`/notebooks/${id}/sources/${sid}/original`), { method: "PUT", body: bytes, headers: { "content-type": type, "content-length": String(bytes.byteLength) }, env });
    expect((await put(image.id, jpeg)).status).toBe(201);
    const got = await call(api(`/notebooks/${id}/sources/${image.id}/original`), { env });
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(jpeg);
    // Over the OCR byte limit, refused; a JPEG for a slide deck, refused; a PDF for an image, refused.
    expect((await put(image.id, new Uint8Array(65))).status).toBe(413);
    expect((await put(slides.id, jpeg)).status).toBe(415);
    expect((await put(image.id, new TextEncoder().encode("%PDF-1.7"), "application/pdf")).status).toBe(415);
  });

  it("reserves storage before an upload, so concurrent uploads cannot pass the per-person limit together", async () => {
    // 100 bytes allowed; two 60-byte uploads at once: exactly one may be stored.
    const env = await makeEnv({ MAX_STORED_BYTES: "100" });
    const id = await createNotebook(env);
    const a = await addSource(env, id, ESSAY, { kind: "pdf", title: "a.pdf" });
    const b = await addSource(env, id, ESSAY, { kind: "pdf", title: "b.pdf" });
    const bytes = new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(51)}`);
    expect(bytes.byteLength).toBe(60);
    // Hold both bodies open until both requests are in flight, so both checks happen before either put.
    const gates: Array<() => void> = [];
    const slowBody = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          gates.push(() => {
            controller.enqueue(bytes);
            controller.close();
          });
        },
      });
    const put = (sid: string) =>
      call(api(`/notebooks/${id}/sources/${sid}/original`), { method: "PUT", body: slowBody(), headers: { "content-type": "application/pdf", "content-length": "60" }, env });
    const pending = [put(a.id), put(b.id)];
    while (gates.length < 2) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 50));
    for (const open of gates) open();
    const results = await Promise.all(pending);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    const refusedBody = await json(results.find((r) => r.status === 409)!);
    expect(refusedBody.error.code).toBe("limit_reached");
    const nb = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(nb.notebook.stored_bytes).toBe(60);
    // The reservation is released: after deleting the stored original there is room again.
    const stored = results[0]!.status === 201 ? a : b;
    const other = stored === a ? b : a;
    expect((await call(api(`/notebooks/${id}/sources/${stored.id}`), { method: "DELETE", env })).status).toBe(204);
    const retry = await call(api(`/notebooks/${id}/sources/${other.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "application/pdf", "content-length": "60" }, env });
    expect(retry.status).toBe(201);
    // Storage is per person across tests in this file: leave none behind.
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("releases the reservation when an upload fails", async () => {
    const env = await makeEnv({ MAX_STORED_BYTES: "100" });
    const id = await createNotebook(env);
    const a = await addSource(env, id, ESSAY, { kind: "pdf", title: "a.pdf" });
    const bytes = new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(51)}`);
    // Declares 60 bytes, sends 10: the fixed-length stream refuses it.
    const short = await call(api(`/notebooks/${id}/sources/${a.id}/original`), { method: "PUT", body: bytes.slice(0, 10), headers: { "content-type": "application/pdf", "content-length": "60" }, env });
    expect(short.status).toBeGreaterThanOrEqual(400);
    const listed = await testEnv.FILES.list({ prefix: "u/" });
    expect(listed.objects.some((o) => o.key.includes(a.id))).toBe(false);
    const ok = await call(api(`/notebooks/${id}/sources/${a.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "application/pdf", "content-length": "60" }, env });
    expect(ok.status).toBe(201);
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("evidence never keeps an original out: it gives way, members' focused rows first; only originals beyond the limit are refused", async () => {
    // Earlier tests in this file leave some of Alice's storage in use: the limit is 200 bytes above it.
    const before = await usedBytes(testEnv.DB, ALICE, Date.now());
    const env = await makeEnv({ MAX_STORED_BYTES: String(before + 200) });
    const id = await createNotebook(env);
    const a = await addSource(env, id, ESSAY, { kind: "pdf", title: "a.pdf" });
    const b = await addSource(env, id, ESSAY, { kind: "pdf", title: "b.pdf" });
    const stub = notebookStub(env, ALICE, id);
    const key = (focus: string, model = "m") => ({ kind: "summary:5", model, prompt_version: 3, focus_hash: focus, language: "" });
    // 150 bytes of evidence: 60 a member's, 90 shared.
    await stub.putEvidence(a.id, key("f-member"), "m".repeat(60), { author: "member-hash", owner: false });
    await stub.putEvidence(a.id, key("", "m1"), "s".repeat(45), { author: "owner-hash", owner: true });
    await stub.putEvidence(a.id, key("", "m2"), "t".repeat(45), { author: "owner-hash", owner: true });
    await setCounts(testEnv.DB, ALICE, id, await stub.stats());
    expect((await json(await call(api(`/notebooks/${id}`), { env }))).notebook.stored_bytes).toBe(150);
    const put = (sid: string, n: number) => call(api(`/notebooks/${id}/sources/${sid}/original`), { method: "PUT", body: new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(n - 9)}`), headers: { "content-type": "application/pdf", "content-length": String(n) }, env });
    // 100 bytes need 50 freed: the member's row alone (60) is enough, and the shared rows stay.
    expect((await put(a.id, 100)).status).toBe(201);
    expect(await stub.evidence(a.id, key("f-member"))).toBeNull();
    expect(await stub.evidence(a.id, key("", "m1"))).not.toBeNull();
    expect((await json(await call(api(`/notebooks/${id}`), { env }))).notebook.stored_bytes).toBe(190);
    // 100 more fit only once shared evidence goes too; the reported total stays exact.
    expect((await put(b.id, 100)).status).toBe(201);
    expect((await json(await call(api(`/notebooks/${id}`), { env }))).notebook.stored_bytes).toBe(200);
    // Originals alone at the limit: refused, however the evidence stands.
    const c3 = await addSource(env, id, ESSAY, { kind: "pdf", title: "c.pdf" });
    const refused = await put(c3.id, 10);
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("limit_reached");
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("notes and threads", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const note = await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", body: { body: "First line\nsecond" }, env }));
    expect(note.note.title).toBe("First line");
    const edited = await json(await call(api(`/notebooks/${id}/notes/${note.note.id}`), { method: "PATCH", body: { title: "T", body: "B" }, env }));
    expect(edited.note).toMatchObject({ title: "T", body: "B" });
    expect((await call(api(`/notebooks/${id}/notes/${note.note.id}`), { method: "DELETE", env })).status).toBe(204);
    const thread = await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }));
    expect(thread.thread.title).toBe("New conversation");
    const messages = await call(api(`/notebooks/${id}/threads/${thread.thread.id}/messages`), { env });
    const body = await json(messages);
    expect(body, JSON.stringify(body)).toMatchObject({ messages: [] });
  });

  it("quota and models come through the binding", async () => {
    const env = await makeEnv();
    const quota = await call(api("/quota"), { env });
    expect(quota.status).toBe(200);
    const models = await json(await call(api("/models"), { env }));
    expect(models.models.map((m: any) => m.id)).toContain("deepseek-v4.1-flash-1214");
    expect(models.models.map((m: any) => m.id)).not.toContain("bge-m3");
    expect(models.default).toBe("deepseek-v4.1-flash-1214");
  });
});

describe("retention", () => {
  it("the sweep deletes expired notebooks with their objects and leaves others", async () => {
    const env = await makeEnv();
    const old = await createNotebook(env, ALICE, "old");
    const fresh = await createNotebook(env, ALICE, "fresh");
    const source = await addSource(env, old, ESSAY, { kind: "pdf" });
    const bytes = new TextEncoder().encode("%PDF-1.7\n");
    await call(api(`/notebooks/${old}/sources/${source.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "application/pdf", "content-length": String(bytes.byteLength) }, env });
    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(Date.now() - 1000, old).run();
    const result = await sweep(env);
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect((await call(api(`/notebooks/${old}`), { env })).status).toBe(404);
    expect((await call(api(`/notebooks/${fresh}`), { env })).status).toBe(200);
    const counts = await notebookStub(env, ALICE, old).rowCounts();
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
    const objects = await testEnv.FILES.list({ prefix: "u/" });
    expect(objects.objects.some((o) => o.key.includes(old))).toBe(false);
  });
});
