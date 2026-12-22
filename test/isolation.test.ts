// Every route that takes a notebook ID answers 404 to anyone but its owner, and the owner's data
// stays intact (plan section 2.10).
import { env as testEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";
import { evidenceKey } from "../worker/src/artifacts/evidence";
import { notebookStub } from "../worker/src/store/address";

describe("isolation between people", () => {
  it("person B gets 404 on every route of person A's notebook", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE, "Alice's");
    const source = await addSource(env, id, "Private research notes about the archive. ".repeat(20), { kind: "pdf" });
    const bytes = new TextEncoder().encode("%PDF-1.7\nsecret");
    await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", body: bytes, headers: { "content-type": "application/pdf", "content-length": String(bytes.byteLength) }, env });
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
    const note = (await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", body: { body: "mine" }, env }))).note;
    const jobId = source.job?.id ?? "0190a000-0000-7000-8000-000000000001";
    const fake = "0190a000-0000-7000-8000-000000000000";

    const routes: Array<[string, string, unknown?, Record<string, string>?]> = [
      ["GET", `/notebooks/${id}`],
      ["PATCH", `/notebooks/${id}`, { title: "pwned" }],
      ["POST", `/notebooks/${id}/keep`],
      ["GET", `/notebooks/${id}/sources`],
      ["POST", `/notebooks/${id}/sources`, { kind: "text", title: "x", text: "y" }],
      ["POST", `/notebooks/${id}/sources/from-url`, { url: "https://example.org/" }],
      ["GET", `/notebooks/${id}/sources/${source.id}`],
      ["PATCH", `/notebooks/${id}/sources/${source.id}`, { included: false }],
      ["GET", `/notebooks/${id}/sources/${source.id}/text`],
      ["GET", `/notebooks/${id}/sources/${source.id}/original`],
      ["PUT", `/notebooks/${id}/sources/${source.id}/original`, bytes, { "content-type": "application/pdf", "content-length": String(bytes.byteLength) }],
      ["POST", `/notebooks/${id}/jobs/${jobId}/step`],
      ["GET", `/notebooks/${id}/threads`],
      ["POST", `/notebooks/${id}/threads`, {}],
      ["PATCH", `/notebooks/${id}/threads/${thread.id}`, { title: "Mine now" }],
      ["GET", `/notebooks/${id}/threads/${thread.id}/messages`],
      ["POST", `/notebooks/${id}/threads/${thread.id}/messages`, { content: "what is here?" }],
      ["GET", `/notebooks/${id}/notes`],
      ["POST", `/notebooks/${id}/notes`, { body: "x" }],
      ["PATCH", `/notebooks/${id}/notes/${note.id}`, { body: "x" }],
      ["DELETE", `/notebooks/${id}/notes/${note.id}`],
      ["GET", `/notebooks/${id}/artifacts`],
      ["POST", `/notebooks/${id}/artifacts`, { kind: "faq" }],
      ["DELETE", `/notebooks/${id}/artifacts/${fake}`],
      ["DELETE", `/notebooks/${id}/threads/${thread.id}`],
      ["DELETE", `/notebooks/${id}/sources/${source.id}`],
      ["DELETE", `/notebooks/${id}`],
    ];
    for (const [method, path, body, headers] of routes) {
      const res = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect((await json(res)).error.code).toBe("not_found");
    }
    const list = await json(await call(api("/notebooks"), { as: BOB, env }));
    expect(list.notebooks.some((n: any) => n.id === id)).toBe(false);

    // Alice's notebook is untouched.
    const mine = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(mine.notebook.title).toBe("Alice's");
    expect(mine.sources).toHaveLength(1);
    expect(mine.sources[0].included).toBe(true);
    const original = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { env });
    expect(await original.text()).toContain("secret");
    // R2 keys never carry the raw subject.
    const objects = await testEnv.FILES.list({ prefix: "u/" });
    for (const o of objects.objects) expect(o.key).not.toContain(ALICE);
  });

  it("someone without access cannot copy a notebook, nor fill or finish a copy of it", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE, "Alice's");
    await addSource(env, id, "Private research notes about the archive. ".repeat(20));
    const res = await call(api(`/notebooks/${id}/copy`), { method: "POST", as: BOB, env });
    expect(res.status).toBe(404);
    expect((await json(res)).error.code).toBe("not_found");
    for (const [method, path, body] of [
      ["GET", `/notebooks/${id}/copy`],
      ["POST", `/notebooks/${id}/copy/step`, { n: 1, part: 0 }],
      ["POST", `/notebooks/${id}/copy/finish`],
    ] as Array<[string, string, unknown?]>) {
      const r = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}) });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const list = await json(await call(api("/notebooks"), { as: BOB, env }));
    expect(list.notebooks.some((n: any) => n.title === "Copy of Alice's")).toBe(false);
  });

  it("a malformed ID is a 404, not an error", async () => {
    const res = await call(api("/notebooks/not-an-id"));
    expect(res.status).toBe(404);
  });
});

describe("evidence made for a member's focus", () => {
  it("member B asking with member A's focus text gets no cached evidence, and A's row stays A's", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE, "Alice's");
    const source = await addSource(env, id, "Letters from 1910 about the strike. ".repeat(20), { title: "Letters" });
    const stub = notebookStub(env, ALICE, id);
    const asked = { kind: "summary" as const, model: { id: "m" } as never, focus: "A private worry", language: null };
    const keyA = await evidenceKey({ ...asked, author: "member-a" }, 1);
    const keyB = await evidenceKey({ ...asked, author: "member-b" }, 1);
    expect(await stub.putEvidence(source.id, keyA, '{"candidates":[]}', { author: "member-a", owner: false })).toBe(true);
    expect(keyB.focus_hash).not.toBe(keyA.focus_hash);
    expect(await stub.evidence(source.id, keyB)).toBeNull();
    expect(await stub.evidenceCached([source.id], keyB)).toEqual([]);
    expect(await stub.evidenceCached([source.id], keyA)).toEqual([source.id]);
    // B leaving takes nothing of A's; A leaving takes A's.
    expect((await stub.deleteAuthored("member-b")).evidence).toBe(0);
    expect((await stub.deleteAuthored("member-a")).evidence).toBe(1);
    void BOB;
  });
});
