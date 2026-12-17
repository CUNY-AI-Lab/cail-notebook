// Sharing a notebook by a single-use invitation link: who can see what, who can do what.
import { env as testEnv } from "cloudflare:workers";
import { TEST_SUBJECTS } from "@cuny-ai-lab/cail-identity/testing";
import { describe, expect, it } from "vitest";
import type { Env } from "../worker/src/env";
import { SHARING_LIMITS } from "../worker/src/index-db";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";

const CAROL = TEST_SUBJECTS.carol;

async function invite(env: Env, id: string, label = "Bob") {
  const res = await call(api(`/notebooks/${id}/invites`), { method: "POST", body: { label }, env });
  expect(res.status).toBe(201);
  return json(res);
}

async function redeem(env: Env, token: string, as: string) {
  return call(api("/invites/redeem"), { method: "POST", body: { token }, as, env });
}

async function share(env: Env, id: string, as = BOB) {
  const { token } = await invite(env, id);
  const res = await redeem(env, token, as);
  expect(res.status).toBe(200);
  return token as string;
}

describe("sharing a notebook", () => {
  it("an invitation lets one other person in, once, and never exposes subjects", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE, "Shared reading");
    await addSource(env, id, "The archive holds letters from 1910 about the strike. ".repeat(20));

    const made = await invite(env, id, "Bob from History");
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(made.invite.label).toBe("Bob from History");

    // Before joining, Bob sees nothing.
    expect((await call(api(`/notebooks/${id}`), { as: BOB, env })).status).toBe(404);

    const joined = await redeem(env, made.token, BOB);
    expect(joined.status).toBe(200);
    const body = await json(joined);
    expect(body.notebook).toMatchObject({ id, role: "member", title: "Shared reading" });

    // Bob now sees the notebook and its sources, and lists it as shared with him.
    const view = await json(await call(api(`/notebooks/${id}`), { as: BOB, env }));
    expect(view.notebook.role).toBe("member");
    expect(view.sources).toHaveLength(1);
    const bobList = await json(await call(api("/notebooks"), { as: BOB, env }));
    expect(bobList.notebooks.some((n: any) => n.id === id)).toBe(false);
    expect(bobList.shared.find((n: any) => n.id === id)?.role).toBe("member");

    // The link is used up: Carol cannot use it.
    const late = await redeem(env, made.token, CAROL);
    expect(late.status).toBe(404);
    expect((await json(late)).error.code).toBe("invite_invalid");
    expect((await call(api(`/notebooks/${id}`), { as: CAROL, env })).status).toBe(404);

    // Alice sees Bob by the name she gave the invitation, and no subject anywhere.
    const sharing = await call(api(`/notebooks/${id}/sharing`), { env });
    const text = await sharing.clone().text();
    expect(text).not.toContain(BOB);
    expect(text).not.toContain(ALICE);
    const info = await json(sharing);
    expect(info.members).toHaveLength(1);
    expect(info.members[0].label).toBe("Bob from History");
    expect(info.invites).toHaveLength(0);
    const aliceList = await json(await call(api("/notebooks"), { env }));
    expect(aliceList.notebooks.find((n: any) => n.id === id)).toMatchObject({ role: "owner", member_count: 1 });
  });

  it("the owner opening their own link, or a member opening another, does not use it up", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    const first = await invite(env, id);
    expect((await redeem(env, first.token, ALICE)).status).toBe(200);
    await share(env, id, BOB);
    const second = await invite(env, id, "Carol");
    expect((await redeem(env, second.token, BOB)).status).toBe(200);
    // Both links still work for someone new.
    expect((await redeem(env, first.token, CAROL)).status).toBe(200);
    const info = await json(await call(api(`/notebooks/${id}/sharing`), { env }));
    expect(info.members).toHaveLength(2);
    expect(info.invites.map((i: any) => i.label)).toEqual(["Carol"]);
  });

  it("members can work in the notebook but only the owner renames, deletes or shares", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    await share(env, id);

    // Bob can add a source, a note and see studio outputs.
    const added = await call(api(`/notebooks/${id}/sources`), { method: "POST", as: BOB, env, body: { kind: "text", title: "Bob's notes", text: "Some text Bob added about the strike." } });
    expect(added.status).toBe(201);
    expect((await call(api(`/notebooks/${id}/notes`), { method: "POST", as: BOB, env, body: { body: "A shared note" } })).status).toBe(201);
    const notes = await json(await call(api(`/notebooks/${id}/notes`), { env }));
    expect(notes.notes).toHaveLength(1);
    expect((await call(api(`/notebooks/${id}/keep`), { method: "POST", as: BOB, env })).status).toBe(200);

    for (const [method, path, body] of [
      ["PATCH", `/notebooks/${id}`, { title: "mine now" }],
      ["DELETE", `/notebooks/${id}`],
      ["GET", `/notebooks/${id}/sharing`],
      ["POST", `/notebooks/${id}/invites`, { label: "Mallory" }],
    ] as Array<[string, string, unknown?]>) {
      const res = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await json(res)).error.code).toBe("owner_only");
    }
    const still = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(still.notebook.title).toBe("Notebook");
    expect(still.sources).toHaveLength(1);
  });

  it("conversations are private to the person who started them", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    const aliceThread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: { title: "Alice's question" }, env }))).thread;
    await share(env, id);
    const bobThread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", as: BOB, body: { title: "Bob's question" }, env }))).thread;

    const aliceSees = await json(await call(api(`/notebooks/${id}/threads`), { env }));
    expect(aliceSees.threads.map((t: any) => t.id)).toEqual([aliceThread.id]);
    const bobSees = await json(await call(api(`/notebooks/${id}`), { as: BOB, env }));
    expect(bobSees.threads.map((t: any) => t.id)).toEqual([bobThread.id]);

    for (const [as, tid] of [[BOB, aliceThread.id], [ALICE, bobThread.id]] as const) {
      expect((await call(api(`/notebooks/${id}/threads/${tid}/messages`), { as, env })).status).toBe(404);
      expect((await call(api(`/notebooks/${id}/threads/${tid}/messages`), { method: "POST", as, env, body: { content: "what is here?" } })).status).toBe(404);
      expect((await call(api(`/notebooks/${id}/threads/${tid}`), { method: "DELETE", as, env })).status).toBe(404);
    }
    expect((await call(api(`/notebooks/${id}/threads/${bobThread.id}/messages`), { as: BOB, env })).status).toBe(200);
  });

  it("removing a member, or the member leaving, ends their access", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    await share(env, id, BOB);
    await share(env, id, CAROL);
    const info = await json(await call(api(`/notebooks/${id}/sharing`), { env }));
    const bob = info.members[0];
    expect((await call(api(`/notebooks/${id}/members/${bob.id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await call(api(`/notebooks/${id}`), { as: BOB, env })).status).toBe(404);

    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: CAROL, env })).status).toBe(204);
    expect((await call(api(`/notebooks/${id}`), { as: CAROL, env })).status).toBe(404);
    // The owner cannot "leave" their own notebook.
    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", env })).status).toBe(400);
  });

  it("a withdrawn or expired invitation does not work", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    const withdrawn = await invite(env, id);
    expect((await call(api(`/notebooks/${id}/invites/${withdrawn.invite.id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await redeem(env, withdrawn.token, BOB)).status).toBe(404);

    const expired = await invite(env, id);
    await testEnv.DB.prepare("UPDATE notebook_invites SET expires_at = 1 WHERE id = ?").bind(expired.invite.id).run();
    expect((await redeem(env, expired.token, BOB)).status).toBe(404);
    expect((await redeem(env, "x".repeat(43), BOB)).status).toBe(404);
    expect((await redeem(env, "not a token", BOB)).status).toBe(404);
  });

  it("deleting the notebook removes every membership and invitation", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    await share(env, id);
    const pending = await invite(env, id, "Carol");
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await json(await call(api("/notebooks"), { as: BOB, env }))).shared.some((n: any) => n.id === id)).toBe(false);
    expect((await redeem(env, pending.token, CAROL)).status).toBe(404);
    const left = await testEnv.DB.prepare("SELECT (SELECT COUNT(*) FROM notebook_members WHERE notebook_id = ?1) + (SELECT COUNT(*) FROM notebook_invites WHERE notebook_id = ?1) AS n").bind(id).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("a member's uploads count against the owner's storage", async () => {
    const env = await makeEnv({ MAX_STORED_BYTES: "100" });
    const id = await createNotebook(env, ALICE);
    await share(env, id);
    const source = await addSource(env, id, "A scanned document Bob added about the strike. ".repeat(20), { kind: "pdf", as: BOB });
    const big = new Uint8Array(150);
    const res = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", as: BOB, env, body: big, headers: { "content-type": "application/pdf", "content-length": "150" } });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toContain("owner");
  });

  it("a notebook stops taking invitations at the member limit", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    for (let i = 0; i < SHARING_LIMITS.invites; i++) await invite(env, id, `Person ${i}`);
    const over = await call(api(`/notebooks/${id}/invites`), { method: "POST", body: { label: "One too many" }, env });
    expect(over.status).toBe(409);
    expect((await call(api(`/notebooks/${id}/invites`), { method: "POST", body: { label: "" }, env })).status).toBe(400);
  });

  it("a member changes or deletes only what they added; the owner can change anything", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    const aliceSource = await addSource(env, id, "The owner's reading about the strike. ".repeat(20), { kind: "pdf" });
    const aliceNote = (await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", body: { body: "Owner's note" }, env }))).note;
    await share(env, id);
    const bobSource = (await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", as: BOB, env, body: { kind: "text", title: "Bob's", text: "Bob added this text about the strike." } }))).source;
    const bobNote = (await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", as: BOB, env, body: { body: "Bob's note" } }))).note;

    const bytes = new Uint8Array([37, 80, 68, 70]);
    for (const [method, path, body, headers] of [
      ["DELETE", `/notebooks/${id}/sources/${aliceSource.id}`],
      ["PATCH", `/notebooks/${id}/sources/${aliceSource.id}`, { included: false }],
      ["PUT", `/notebooks/${id}/sources/${aliceSource.id}/original`, bytes, { "content-type": "application/pdf", "content-length": "4" }],
      ["PATCH", `/notebooks/${id}/notes/${aliceNote.id}`, { body: "overwritten" }],
      ["DELETE", `/notebooks/${id}/notes/${aliceNote.id}`],
    ] as Array<[string, string, unknown?, Record<string, string>?]>) {
      const res = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    const intact = await json(await call(api(`/notebooks/${id}`), { env }));
    expect(intact.sources.find((s: any) => s.id === aliceSource.id)?.included).toBe(true);
    expect((await json(await call(api(`/notebooks/${id}/notes`), { env }))).notes.find((n: any) => n.id === aliceNote.id)?.body).toBe("Owner's note");

    // Bob can change his own; Alice can change Bob's.
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: BOB, env, body: { body: "Bob's edited note" } })).status).toBe(200);
    expect((await call(api(`/notebooks/${id}/sources/${bobSource.id}`), { method: "PATCH", as: BOB, env, body: { title: "Bob's renamed" } })).status).toBe(200);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await call(api(`/notebooks/${id}/sources/${bobSource.id}`), { method: "DELETE", env })).status).toBe(204);
    // Something that does not exist is still a 404.
    expect((await call(api(`/notebooks/${id}/notes/0190a000-0000-7000-8000-000000000009`), { method: "DELETE", as: BOB, env })).status).toBe(404);
  });
});
