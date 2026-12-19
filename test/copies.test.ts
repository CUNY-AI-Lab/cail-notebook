// Phase 11: a personal copy of a shared notebook (plan section 13).
import { env as testEnv, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { notebookStub } from "../worker/src/store/address";
import type { NotebookStore } from "../worker/src/store/NotebookStore";
import type { Env } from "../worker/src/env";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";

/** Bob joins Alice's notebook as a member (an older invitation link: no Admission needed). */
async function join(id: string, who = BOB) {
  await testEnv.DB.prepare("INSERT INTO notebook_members (id, notebook_id, member_subject, label, joined_at) VALUES (?, ?, ?, 'Link', ?)").bind(crypto.randomUUID(), id, who, Date.now()).run();
}
const leave = (id: string, who = BOB) => testEnv.DB.prepare("DELETE FROM notebook_members WHERE notebook_id = ? AND member_subject = ?").bind(id, who).run();
const allow = (env: Env, id: string, allow_copies: boolean) => call(api(`/notebooks/${id}`), { method: "PATCH", env, body: { allow_copies } });
const start = (env: Env, id: string, as = BOB) => call(api(`/notebooks/${id}/copy`), { method: "POST", as, env });
const step = (env: Env, copy: string, n: number, part: number, as = BOB) => call(api(`/notebooks/${copy}/copy/step`), { method: "POST", as, env, body: { n, part } });

/** Copies every part of every source, then finishes. */
async function copyAll(env: Env, id: string, as = BOB) {
  const started = await start(env, id, as);
  expect(started.status).toBe(201);
  const { notebook, sources } = await json(started);
  for (const { n } of sources) {
    for (let part = 0; ; part++) {
      const res = await step(env, notebook.id, n, part, as);
      expect(res.status).toBe(200);
      if ((await json(res)).done) break;
    }
  }
  const finished = await call(api(`/notebooks/${notebook.id}/copy/finish`), { method: "POST", as, env });
  expect(finished.status).toBe(200);
  return notebook.id as string;
}

async function setup(overrides: Partial<Env> = {}) {
  const env = await makeEnv(overrides);
  const id = await createNotebook(env, ALICE, "Harbour history");
  const one = await addSource(env, id, "The dockers met at the harbour hall in 1911 to discuss wages. ".repeat(40), { title: "Minutes", kind: "pdf" });
  const two = await addSource(env, id, "Letters from families describe the long winter of the strike. ".repeat(40), { title: "Letters" });
  await join(id);
  return { env, id, one, two };
}

describe("personal copies", () => {
  it("a member may copy only while the owner allows it; the owner always may", async () => {
    const { env, id } = await setup();
    // New notebooks allow copies.
    expect((await json(await call(api(`/notebooks/${id}`), { as: BOB, env }))).settings.allow_copies).toBe(true);
    expect((await allow(env, id, false)).status).toBe(200);
    const refused = await start(env, id);
    expect(refused.status).toBe(403);
    expect((await json(refused)).error.message).toBe("The owner has turned off copying for this notebook.");
    expect((await start(env, id, ALICE)).status).toBe(201);
    expect((await call(api(`/notebooks/${id}`), { method: "PATCH", as: BOB, env, body: { allow_copies: true } })).status).toBe(403);
    expect((await call(api(`/notebooks/${id}`), { method: "PATCH", env, body: { allow_copies: "yes" } })).status).toBe(400);
  });

  it("is refused over the notebook limit or when the text does not fit the caller's storage", async () => {
    const { id } = await setup();
    const bobs = (await json(await call(api("/notebooks"), { as: BOB, env: await makeEnv() }))).notebooks.filter((n: any) => n.role === "owner").length;
    const full = await makeEnv({ MAX_NOTEBOOKS: String(Math.max(1, bobs)) } as Partial<Env>);
    if (bobs === 0) await createNotebook(full, BOB, "Bob's own");
    const over = await start(full, id);
    expect(over.status).toBe(409);
    expect((await json(over)).error.message).toContain("Delete one to make a copy");
    const small = await setup({ MAX_STORED_BYTES: "1000" } as Partial<Env>);
    const res = await start(small.env, small.id);
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toContain("not enough room");
  });

  it("copies sources with their numbers, text, outline and index: the same words and vector find the same passages", async () => {
    const { env, id, one } = await setup();
    await call(api(`/notebooks/${id}/sources/${one.id}`), { method: "PATCH", env, body: { authors: ["Ida Wells"], year: "1911", included: false } });
    const copy = await copyAll(env, id);
    const opened = await json(await call(api(`/notebooks/${copy}`), { as: BOB, env }));
    expect(opened.notebook).toMatchObject({ title: "Copy of Harbour history", role: "owner" });
    expect(opened.notebook.copying).toBeUndefined();
    expect(opened.sources.map((s: any) => [s.n, s.title, s.status, s.included, s.has_original, s.mine])).toEqual([
      [1, "Minutes", "ready", true, false, true],
      [2, "Letters", "ready", true, false, true],
    ]);
    expect(opened.sources[0]).toMatchObject({ authors: ["Ida Wells"], year: "1911", summary: one.summary ?? expect.anything() });
    await call(api(`/notebooks/${id}/sources/${one.id}`), { method: "PATCH", env, body: { included: true } });
    const vector = Array.from({ length: 1024 }, (_, i) => Math.sin(i));
    const search = (as: string, nb: string) =>
      runInDurableObject(notebookStub(env, as, nb), (instance: NotebookStore) => instance.search({ query: "harbour wages", vector, sourceIds: undefined as never, k: 5 }));
    const [a, b] = await Promise.all([search(ALICE, id), search(BOB, copy)]);
    expect(b.hits.flatMap((h) => h.passages.map((p) => [p.id, p.text]))).toEqual(a.hits.flatMap((h) => h.passages.map((p) => [p.id, p.text])));
    expect(b.vector_used).toBe(true);
    // The original file is not copied and cannot be fetched from the copy.
    const copied = opened.sources[0];
    expect((await call(api(`/notebooks/${copy}/sources/${copied.id}/original`), { as: BOB, env })).status).toBe(404);
  });

  it("only sources cross: no conversations, notes, study aids, sharing or settings; Alice cannot open Bob's copy", async () => {
    const { env, id } = await setup();
    await call(api(`/notebooks/${id}/threads`), { method: "POST", env, body: {} });
    await call(api(`/notebooks/${id}/notes`), { method: "POST", env, body: { body: "Alice's note" } });
    await call(api(`/notebooks/${id}`), { method: "PATCH", env, body: { description: "Week 5", instructions: "Answer briefly." } });
    const copy = await copyAll(env, id);
    const opened = await json(await call(api(`/notebooks/${copy}`), { as: BOB, env }));
    expect(opened.threads).toEqual([]);
    expect(opened.settings).toMatchObject({ description: null, instructions: null });
    expect((await json(await call(api(`/notebooks/${copy}/notes`), { as: BOB, env }))).notes).toEqual([]);
    expect((await json(await call(api(`/notebooks/${copy}/artifacts`), { as: BOB, env }))).artifacts).toEqual([]);
    expect((await json(await call(api(`/notebooks/${copy}/sharing`), { as: BOB, env }))).shared_with).toEqual([]);
    expect((await call(api(`/notebooks/${copy}`), { env })).status).toBe(404);
    // Bob's list shows the copy as his own.
    const list = await json(await call(api("/notebooks"), { as: BOB, env }));
    expect(list.notebooks.find((n: any) => n.id === copy)).toMatchObject({ role: "owner", source_count: 2 });
  });

  it("a step re-checks access: 404 once the member has left, 403 once copying is off; steps are idempotent", async () => {
    const { env, id } = await setup();
    const { notebook } = await json(await start(env, id));
    expect((await step(env, notebook.id, 1, 0)).status).toBe(200);
    expect((await step(env, notebook.id, 1, 0)).status).toBe(200);
    const again = await json(await step(env, notebook.id, 1, 1));
    expect(again.done).toBe(true);
    expect((await json(await step(env, notebook.id, 1, 1))).done).toBe(true);
    const progress = await json(await call(api(`/notebooks/${notebook.id}/copy`), { as: BOB, env }));
    expect(progress).toMatchObject({ done: [1], sources: [{ n: 1 }, { n: 2 }] });
    const passages = await runInDurableObject(notebookStub(env, BOB, notebook.id), (instance: NotebookStore) => instance.stats());
    const original = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.stats());
    const firstOnly = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.sourcesForModel());
    expect(passages.passage_count).toBeLessThan(original.passage_count);
    expect(firstOnly).toHaveLength(2);
    // The list shows it as a copy in progress.
    expect((await json(await call(api("/notebooks"), { as: BOB, env }))).notebooks.find((n: any) => n.id === notebook.id)).toMatchObject({ copying: true });
    await allow(env, id, false);
    expect((await step(env, notebook.id, 2, 0)).status).toBe(403);
    await allow(env, id, true);
    await leave(id);
    expect((await step(env, notebook.id, 2, 0)).status).toBe(404);
    // Finishing keeps what was copied whole and drops a source copied only in part.
    expect((await call(api(`/notebooks/${notebook.id}/copy/finish`), { method: "POST", as: BOB, env })).status).toBe(200);
    const sources = (await json(await call(api(`/notebooks/${notebook.id}`), { as: BOB, env }))).sources;
    expect(sources.map((s: any) => s.n)).toEqual([1]);
  });

  it("a part out of order is refused, and a source added after the copy keeps counting from the copied numbers", async () => {
    const { env, id } = await setup();
    const { notebook } = await json(await start(env, id));
    expect((await step(env, notebook.id, 2, 1)).status).toBe(409);
    const copy = notebook.id;
    for (const n of [1, 2]) for (let part = 0; !(await json(await step(env, copy, n, part))).done; part++);
    await call(api(`/notebooks/${copy}/copy/finish`), { method: "POST", as: BOB, env });
    const added = await addSource(env, copy, "Bob's own notes on the strike, added later.", { title: "Mine", as: BOB });
    expect(added.n).toBe(3);
  });

  it("a source is ready only with every passage, and a finished copy counts its text and vectors against the copier's storage", async () => {
    const { env, id } = await setup();
    const { notebook } = await json(await start(env, id));
    expect((await step(env, notebook.id, 1, 0)).status).toBe(200);
    // A last part that leaves passages missing is refused, and the source stays unfinished.
    const short = runInDurableObject(notebookStub(env, BOB, notebook.id), (instance: NotebookStore) =>
      instance.importSource({ n: 1, part: 1, parts: 2, passage_total: 999, source: null, text: null, passages: [] }),
    );
    await expect(short).rejects.toThrow("copy_out_of_order");
    expect((await json(await call(api(`/notebooks/${notebook.id}/copy`), { as: BOB, env }))).done).toEqual([]);
    for (const n of [1, 2]) for (let part = 0; !(await json(await step(env, notebook.id, n, part))).done; part++);
    await call(api(`/notebooks/${notebook.id}/copy/finish`), { method: "POST", as: BOB, env });
    const copied = await json(await call(api(`/notebooks/${notebook.id}`), { as: BOB, env }));
    const stats = await runInDurableObject(notebookStub(env, BOB, notebook.id), (instance: NotebookStore) => instance.stats());
    const chars = copied.sources.reduce((sum: number, s: any) => sum + s.char_count, 0);
    expect(copied.notebook.stored_bytes).toBe(chars + stats.passage_count * 1024);
  });
});
