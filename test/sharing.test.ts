// Sharing a notebook by CUNY email and by class, through a stand-in for Admission's
// AdmissionSharing entrypoint: who can see what, and who can do what.
import { env as testEnv } from "cloudflare:workers";
import { canonicalTestSubject, TEST_SUBJECTS } from "@cuny-ai-lab/cail-identity/testing";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/src/env";
import { SHARE_LIMITS, type AdmissionSharing, type TaughtClass } from "../worker/src/sharing";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";

const CAROL = TEST_SUBJECTS.carol;
const DAVE = canonicalTestSubject("dave");

async function hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const handle = (email: string) => hex(`handle:${email.trim().toLowerCase()}`);

interface Person {
  emails: string[];
  name?: string;
  classes?: string[];
}

/** Invitation emails the stand-in "sent", newest last. */
const outbox: Array<{ email: string; token: string; sharerSubject: string; notebookTitle: string }> = [];

/** A stand-in for AdmissionSharing: handles are a pure function of the email, as in Admission. */
function admission(people: Record<string, Person>, taught: Record<string, TaughtClass[]> = {}, options: { profileFails?: boolean; profileRefuses?: boolean; mailDown?: boolean } = {}): AdmissionSharing {
  return {
    async sharingHandles({ emails }) {
      return { ok: true, results: await Promise.all(emails.map(async (e) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(e) ? { email: e.toLowerCase(), handle: await handle(e) } : { email: e, invalid: true as const }))) };
    },
    async sharingProfile({ subject }) {
      if (options.profileFails) throw new Error("Admission is down");
      if (options.profileRefuses) return { ok: false, code: "invalid", retryable: false };
      const p = people[subject];
      return { ok: true, handles: p ? await Promise.all(p.emails.map(handle)) : [], displayName: p?.name ?? null, classIds: p?.classes ?? [] };
    },
    async sharingTaughtClasses({ subject }) {
      return { ok: true, classes: taught[subject] ?? [] };
    },
    async sendShareInvitation(input) {
      if (options.mailDown) return { status: "rejected", code: "unavailable", retryable: true, requestId: input.requestId };
      outbox.push(input);
      return { status: "accepted", requestId: input.requestId };
    },
  };
}

const PEOPLE: Record<string, Person> = {
  [ALICE]: { emails: ["alice@gc.cuny.edu"], name: "Alice Archivist" },
  [BOB]: { emails: ["bob@hunter.cuny.edu", "Robert.B@cuny.edu"], name: "Bob Bibliographer" },
  [CAROL]: { emails: ["carol@bmcc.cuny.edu"], name: "Carol Cataloguer", classes: ["class-hist210"] },
};
const TAUGHT = { [ALICE]: [{ classId: "class-hist210", title: "HIST 210", termLabel: "Spring 2027", studentCount: 24 }] };

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM sharing_profiles").run();
  outbox.length = 0;
});

async function setup(people = PEOPLE, taught: Record<string, TaughtClass[]> = TAUGHT, options = {}) {
  const env = await makeEnv({ ADMISSION_SHARING: admission(people, taught, options) } as Partial<Env>);
  const id = await createNotebook(env, ALICE, "Shared reading");
  return { env, id };
}

const share = (env: Env, id: string, body: Record<string, unknown>, as = ALICE) => call(api(`/notebooks/${id}/shares`), { method: "POST", body, as, env });
const canOpen = async (env: Env, id: string, as: string) => (await call(api(`/notebooks/${id}`), { as, env })).status === 200;

describe("sharing by email", () => {
  it("shares with pasted addresses, answers the same for everyone, and never exposes subjects or handles", async () => {
    const { env, id } = await setup();
    await addSource(env, id, "Letters from 1910 about the strike. ".repeat(20));
    expect(await canOpen(env, id, BOB)).toBe(false);

    const res = await share(env, id, { emails: "bob@hunter.cuny.edu,  newcomer@york.cuny.edu\nnot-an-email; alice@gc.cuny.edu someone@gmail.com" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ added: 2, invalid: ["not-an-email", "someone@gmail.com"], yourself: 1, full: 0 });
    expect(body.shared_with.map((s: any) => [s.kind, s.label])).toEqual([["person", "bob@hunter.cuny.edu"], ["person", "newcomer@york.cuny.edu"]]);
    const text = JSON.stringify(body);
    for (const secret of [ALICE, BOB, await handle("bob@hunter.cuny.edu")]) expect(text).not.toContain(secret);

    // Bob sees it, with Alice's name; Carol does not.
    expect(await canOpen(env, id, BOB)).toBe(true);
    const bobList = await json(await call(api("/notebooks"), { as: BOB, env }));
    expect(bobList.shared.find((n: any) => n.id === id)).toMatchObject({ role: "member", owner_name: "Alice Archivist" });
    expect(await canOpen(env, id, CAROL)).toBe(false);
  });

  it("any of a person's addresses works, and someone without CAIL access yet gets in once they have it", async () => {
    const people: Record<string, Person> = { ...PEOPLE, [CAROL]: { emails: [] } };
    const env = await makeEnv({ ADMISSION_SHARING: admission(people) } as Partial<Env>);
    const id = await createNotebook(env, ALICE);
    await share(env, id, { emails: ["ROBERT.B@cuny.edu", "carol@bmcc.cuny.edu"] });
    expect(await canOpen(env, id, BOB)).toBe(true);
    expect(await canOpen(env, id, CAROL)).toBe(false);
    // Carol's address is linked to her later (her cached profile has expired).
    people[CAROL] = { emails: ["carol@bmcc.cuny.edu"] };
    await testEnv.DB.prepare("DELETE FROM sharing_profiles").run();
    expect(await canOpen(env, id, CAROL)).toBe(true);
  });

  it("removing a person, or the person leaving, ends their access", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["bob@hunter.cuny.edu", "carol@bmcc.cuny.edu"] });
    const info = await json(await call(api(`/notebooks/${id}/sharing`), { env }));
    const bob = info.shared_with.find((s: any) => s.label === "bob@hunter.cuny.edu");
    expect((await call(api(`/notebooks/${id}/shares/${bob.id}`), { method: "DELETE", env })).status).toBe(204);
    expect(await canOpen(env, id, BOB)).toBe(false);

    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: CAROL, env })).status).toBe(204);
    expect(await canOpen(env, id, CAROL)).toBe(false);
    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", env })).status).toBe(400);
  });

  it("suggests people you shared with before and people who shared with you, and shares back by suggestion", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    const aliceOptions = await json(await call(api("/sharing/options"), { env }));
    expect(aliceOptions.suggestions.map((s: any) => s.label)).toContain("bob@hunter.cuny.edu");
    expect(aliceOptions.classes).toEqual([{ id: "class-hist210", title: "HIST 210", term: "Spring 2027", student_count: 24 }]);

    const bobOptions = await json(await call(api("/sharing/options"), { as: BOB, env }));
    const back = bobOptions.suggestions.find((s: any) => s.label === "Alice Archivist");
    expect(back.detail).toContain("Shared reading");
    expect(JSON.stringify(bobOptions)).not.toContain("alice@gc.cuny.edu");
    const bobs = await createNotebook(env, BOB, "Bob's notebook");
    expect((await share(env, bobs, { refs: [back.ref] }, BOB)).status).toBe(200);
    expect(await canOpen(env, bobs, ALICE)).toBe(true);

    // A made-up suggestion is refused.
    expect((await share(env, bobs, { refs: ["n:0190a000-0000-7000-8000-000000000000"] }, BOB)).status).toBe(400);
  });

  it("limits a request to 50 addresses", async () => {
    const { env, id } = await setup();
    const many = Array.from({ length: SHARE_LIMITS.emailsPerRequest + 1 }, (_, i) => `p${i}@cuny.edu`);
    expect((await share(env, id, { emails: many })).status).toBe(400);
    expect((await share(env, id, {})).status).toBe(400);
  });
});

describe("emailed invitations", () => {
  const redeem = (env: Env, token: string, as: string) => call(api("/invites/redeem"), { method: "POST", as, env, body: { token } });

  it("everyone named by address is emailed, and the link lets someone in whose address is not on record", async () => {
    // Carol signed in with a different address from the one Alice knows.
    const { env, id } = await setup();
    await share(env, id, { emails: ["carol.c@login.cuny.edu", "bob@hunter.cuny.edu", "nobody@york.cuny.edu"] });
    expect(outbox.map((m) => m.email).sort()).toEqual(["bob@hunter.cuny.edu", "carol.c@login.cuny.edu", "nobody@york.cuny.edu"]);
    expect(outbox[0]).toMatchObject({ sharerSubject: ALICE, notebookTitle: "Shared reading" });
    expect(await canOpen(env, id, CAROL)).toBe(false);

    const carolMail = outbox.find((m) => m.email === "carol.c@login.cuny.edu")!;
    const res = await redeem(env, carolMail.token, CAROL);
    expect(res.status).toBe(200);
    expect((await json(res)).notebook.id).toBe(id);
    expect(await canOpen(env, id, CAROL)).toBe(true);

    // The link works once.
    expect((await redeem(env, carolMail.token, DAVE)).status).toBe(404);
    const info = await json(await call(api(`/notebooks/${id}/sharing`), { env }));
    expect(info.shared_with.find((s: any) => s.label === "carol.c@login.cuny.edu")).toMatchObject({ joined: true, invitation: null });
    expect(info.shared_with.find((s: any) => s.label === "nobody@york.cuny.edu")).toMatchObject({ joined: false, invitation: "sent" });
    expect(info.shared_with).toHaveLength(3);
  });

  it("the owner, or someone who already has access, opening a link does not use it up", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    const token = outbox[0]!.token;
    expect((await redeem(env, token, ALICE)).status).toBe(200);
    expect((await redeem(env, token, BOB)).status).toBe(200);
    expect((await redeem(env, token, CAROL)).status).toBe(200);
    expect(await canOpen(env, id, CAROL)).toBe(true);
  });

  it("removing the person withdraws the link and the access of whoever used it", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["carol.c@login.cuny.edu", "x@york.cuny.edu"] });
    const [carolMail, xMail] = outbox;
    await redeem(env, carolMail!.token, CAROL);
    const info = await json(await call(api(`/notebooks/${id}/sharing`), { env }));
    for (const s of info.shared_with) expect((await call(api(`/notebooks/${id}/shares/${s.id}`), { method: "DELETE", env })).status).toBe(204);
    expect(await canOpen(env, id, CAROL)).toBe(false);
    expect((await redeem(env, xMail!.token, DAVE)).status).toBe(404);
  });

  it("leaving removes the share it came from", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["carol.c@login.cuny.edu"] });
    await redeem(env, outbox[0]!.token, CAROL);
    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: CAROL, env })).status).toBe(204);
    expect(await canOpen(env, id, CAROL)).toBe(false);
    expect((await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with).toEqual([]);
  });

  it("sharing again or Resend sends a fresh link and retires the old one; expired links fail", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["x@york.cuny.edu"] });
    await share(env, id, { emails: ["X@york.cuny.edu"] });
    expect(outbox).toHaveLength(2);
    expect((await redeem(env, outbox[0]!.token, CAROL)).status).toBe(404);
    const sid = (await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with[0].id;
    expect((await call(api(`/notebooks/${id}/shares/${sid}/resend`), { method: "POST", env })).status).toBe(200);
    expect(outbox).toHaveLength(3);
    expect((await redeem(env, outbox[1]!.token, CAROL)).status).toBe(404);
    await testEnv.DB.prepare("UPDATE share_invites SET expires_at = ? WHERE share_id = ?").bind(Date.now() - 1, sid).run();
    expect((await redeem(env, outbox[2]!.token, CAROL)).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/shares/${sid}/resend`), { method: "POST", as: BOB, env })).status).toBe(404);
  });

  it("if mail cannot be sent the share still stands and says so", async () => {
    const env = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT, { mailDown: true }) } as Partial<Env>);
    const id = await createNotebook(env, ALICE);
    const body = await json(await share(env, id, { emails: ["bob@hunter.cuny.edu"] }));
    expect(body.emailed).toEqual({ sent: 0, failed: 1, rate_limited: 0 });
    expect(body.shared_with[0]).toMatchObject({ invitation: "failed" });
    expect(await canOpen(env, id, BOB)).toBe(true);
  });

  it("a malformed or unknown code fails the same way", async () => {
    const { env } = await setup();
    for (const token of ["short", "a".repeat(43)]) {
      const res = await redeem(env, token, BOB);
      expect(res.status).toBe(404);
      expect((await json(res)).error.code).toBe("invite_invalid");
    }
  });
});

describe("sharing with a class", () => {
  it("everyone in a class the owner teaches gets the notebook; other classes are refused", async () => {
    const { env, id } = await setup();
    expect(await canOpen(env, id, CAROL)).toBe(false);
    const res = await share(env, id, { classIds: ["class-hist210"] });
    expect(res.status).toBe(200);
    expect((await json(res)).shared_with).toEqual([expect.objectContaining({ kind: "class", label: "HIST 210 (Spring 2027)" })]);
    expect(await canOpen(env, id, CAROL)).toBe(true);
    expect(await canOpen(env, id, BOB)).toBe(false);
    expect((await share(env, id, { classIds: ["class-not-mine"] })).status).toBe(400);

    // A student cannot leave a class share on their own.
    const left = await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: CAROL, env });
    expect(left.status).toBe(409);
    expect((await json(left)).error.code).toBe("shared_with_class");

    // Leaving with both a personal and a class share changes nothing: the personal share stays.
    await share(env, id, { emails: ["carol@bmcc.cuny.edu"] });
    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: CAROL, env })).status).toBe(409);
    const kinds = (await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with.map((s: any) => s.kind).sort();
    expect(kinds).toEqual(["class", "person"]);
  });
});

describe("what members can do", () => {
  it("only the owner renames, deletes or shares", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    for (const [method, path, body] of [
      ["PATCH", `/notebooks/${id}`, { title: "mine now" }],
      ["DELETE", `/notebooks/${id}`],
      ["GET", `/notebooks/${id}/sharing`],
      ["POST", `/notebooks/${id}/shares`, { emails: ["mallory@cuny.edu"] }],
    ] as Array<[string, string, unknown?]>) {
      const res = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await json(res)).error.code).toBe("owner_only");
    }
  });

  it("conversations are private to the person who started them", async () => {
    const { env, id } = await setup();
    const aliceThread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: { title: "Alice's" }, env }))).thread;
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    const bobThread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", as: BOB, body: { title: "Bob's" }, env }))).thread;
    expect((await json(await call(api(`/notebooks/${id}/threads`), { env }))).threads.map((t: any) => t.id)).toEqual([aliceThread.id]);
    expect((await json(await call(api(`/notebooks/${id}`), { as: BOB, env }))).threads.map((t: any) => t.id)).toEqual([bobThread.id]);
    for (const [as, tid] of [[BOB, aliceThread.id], [ALICE, bobThread.id]] as const) {
      expect((await call(api(`/notebooks/${id}/threads/${tid}/messages`), { as, env })).status).toBe(404);
      expect((await call(api(`/notebooks/${id}/threads/${tid}/messages`), { method: "POST", as, env, body: { content: "what is here?" } })).status).toBe(404);
      expect((await call(api(`/notebooks/${id}/threads/${tid}`), { method: "DELETE", as, env })).status).toBe(404);
    }
  });

  it("a member changes or deletes only what they added; the owner can change anything", async () => {
    const { env, id } = await setup();
    const aliceSource = await addSource(env, id, "The owner's reading about the strike. ".repeat(20), { kind: "pdf" });
    const aliceNote = (await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", body: { body: "Owner's note" }, env }))).note;
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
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
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: BOB, env, body: { body: "Bob's edited note" } })).status).toBe(200);
    expect((await call(api(`/notebooks/${id}/sources/${bobSource.id}`), { method: "PATCH", as: BOB, env, body: { title: "Bob's renamed" } })).status).toBe(200);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await call(api(`/notebooks/${id}/sources/${bobSource.id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("a member's uploads count against the owner's storage", async () => {
    const env = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE), MAX_STORED_BYTES: "100" } as Partial<Env>);
    const id = await createNotebook(env, ALICE);
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    const source = await addSource(env, id, "A scanned document Bob added. ".repeat(20), { kind: "pdf", as: BOB });
    const res = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", as: BOB, env, body: new Uint8Array(150), headers: { "content-type": "application/pdf", "content-length": "150" } });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toContain("owner");
  });

  it("deleting the notebook removes every share", async () => {
    const { env, id } = await setup();
    await share(env, id, { emails: ["bob@hunter.cuny.edu"], classIds: ["class-hist210"] });
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).status).toBe(204);
    expect((await json(await call(api("/notebooks"), { as: BOB, env }))).shared.some((n: any) => n.id === id)).toBe(false);
    const left = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM notebook_shares WHERE notebook_id = ?").bind(id).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("when Admission is unavailable", () => {
  it("without the binding, sharing is off but everything else works", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env, ALICE);
    expect((await share(env, id, { emails: ["bob@hunter.cuny.edu"] })).status).toBe(503);
    expect(await json(await call(api("/sharing/options"), { env }))).toMatchObject({ available: false });
    expect(await canOpen(env, id, ALICE)).toBe(true);
  });

  it("if Admission fails, shared access fails closed and owners are unaffected", async () => {
    const { env, id } = await setup(PEOPLE, TAUGHT);
    await share(env, id, { emails: ["bob@hunter.cuny.edu"] });
    await testEnv.DB.prepare("DELETE FROM sharing_profiles").run();
    const down = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT, { profileFails: true }) } as Partial<Env>);
    expect(await canOpen(down, id, BOB)).toBe(false);
    expect(await canOpen(down, id, ALICE)).toBe(true);
  });

  it("a cached profile covers a short outage only, and a definite refusal clears it", async () => {
    const { env, id } = await setup(PEOPLE, TAUGHT);
    await share(env, id, { classIds: ["class-hist210"] });
    expect(await canOpen(env, id, CAROL)).toBe(true);
    const age = async (ms: number) => testEnv.DB.prepare("UPDATE sharing_profiles SET fetched_at = ?").bind(Date.now() - ms).run();

    const down = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT, { profileFails: true }) } as Partial<Env>);
    await age(10 * 60 * 1000);
    expect(await canOpen(down, id, CAROL)).toBe(true);
    await age(2 * 60 * 60 * 1000);
    expect(await canOpen(down, id, CAROL)).toBe(false);

    await age(10 * 60 * 1000);
    const refuses = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT, { profileRefuses: true }) } as Partial<Env>);
    expect(await canOpen(refuses, id, CAROL)).toBe(false);
    expect(await canOpen(down, id, CAROL)).toBe(false);
  });
});
