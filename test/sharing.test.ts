// Sharing a notebook by CUNY email and by class, through a stand-in for Admission's
// AdmissionSharing entrypoint: who can see what, and who can do what.
import { runInDurableObject } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { canonicalTestSubject, TEST_SUBJECTS } from "@cuny-ai-lab/cail-identity/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/src/env";
import { SHARE_LIMITS, type AdmissionSharing, type TaughtClass } from "../worker/src/sharing";
import { ALICE, BOB, addSource, api, call, createNotebook, json, makeEnv } from "./helpers";
import { notebookStub, subjectHash } from "../worker/src/store/address";
import { setCounts, usedBytes } from "../worker/src/index-db";
import { ITEM_LIMITS, NotebookStore } from "../worker/src/store/NotebookStore";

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
    async sendRetentionWarning(input) {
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

  it("a member changes or deletes only what they added; the owner can change any source", async () => {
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
    ] as Array<[string, string, unknown?, Record<string, string>?]>) {
      const res = await call(api(path), { method, as: BOB, env, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    // Notes are the author's alone to change: someone else's is "not found", not "forbidden".
    expect((await call(api(`/notebooks/${id}/notes/${aliceNote.id}`), { method: "PATCH", as: BOB, env, body: { body: "overwritten" } })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${aliceNote.id}`), { method: "DELETE", as: BOB, env })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: BOB, env, body: { body: "Bob's edited note" } })).status).toBe(200);
    expect((await call(api(`/notebooks/${id}/sources/${bobSource.id}`), { method: "PATCH", as: BOB, env, body: { title: "Bob's renamed" } })).status).toBe(200);
    // Bob's note is private to him, so the owner cannot delete it until he shows it to everyone.
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "DELETE", env })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: BOB, env, body: { shared: true } })).status).toBe(200);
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

/** A scripted summary: evidence quoting the first passage shown, then a reduce resting on the first key. */
function studyReply(body: any, overview: string): string {
  const user = String(body.messages[1]?.content ?? "");
  if (String(body.messages[0].content).startsWith("You turn candidate items")) return JSON.stringify({ title: "Summary", overview, sections: [{ heading: "Strike", points: [{ text: "Workers struck in 1910.", keys: ["K1"] }] }] });
  const passage = /<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/u.exec(user);
  return JSON.stringify({ points: [{ text: "Workers struck in 1910.", citations: [passage?.[1] ?? "S1.1"], quote: (passage?.[2] ?? "").split(/\s+/u).slice(0, 8).join(" ") }] });
}

describe("who sees notes and study aids", () => {
  // A study aid: each source's evidence quotes the first passage it was shown; the summary rests on the first key.
  const study = (body: any) => studyReply(body, "Letters about a strike.");
  const made: Array<{ env: Env; id: string }> = [];
  afterEach(async () => {
    for (const { env, id } of made.splice(0)) await call(api(`/notebooks/${id}`), { method: "DELETE", env });
  });
  async function threePeople(vars: Record<string, string> = {}) {
    const env = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT), ...vars } as Partial<Env>, {
      chat: async (body) => (body.response_format && String(body.messages[0]?.content).startsWith("You describe one source") ? { content: JSON.stringify({ summary: "Letters.", topics: ["strike"] }) } : body.response_format ? { content: study(body) } : { content: "ok [S1.1]" }),
    });
    const id = await createNotebook(env, ALICE, "Class notebook");
    made.push({ env, id });
    await addSource(env, id, "Letters from 1910 about the strike. ".repeat(20), { title: "Letters" });
    await share(env, id, { emails: ["bob@hunter.cuny.edu"], classIds: ["class-hist210"] });
    const note = async (as: string, text: string) => (await json(await call(api(`/notebooks/${id}/notes`), { method: "POST", as, env, body: { body: text } }))).note;
    const notes = async (as: string) => (await json(await call(api(`/notebooks/${id}/notes`), { as, env }))).notes as Array<{ id: string; body: string; mine: boolean; shared: boolean }>;
    const aid = async (as: string) => call(api(`/notebooks/${id}/artifacts`), { method: "POST", as, env, body: { kind: "summary" } });
    const aids = async (as: string) => (await json(await call(api(`/notebooks/${id}/artifacts`), { as, env }))).artifacts as Array<{ id: string; mine: boolean; shared: boolean }>;
    return { env, id, note, notes, aid, aids };
  }

  it("a member's notes are private by default; the owner's are everyone's; the author can show and hide", async () => {
    const { env, id, note, notes } = await threePeople();
    const aliceNote = await note(ALICE, "Owner's note");
    const bobNote = await note(BOB, "Bob's private thought");
    expect(aliceNote).toMatchObject({ mine: true, shared: true });
    expect(bobNote).toMatchObject({ mine: true, shared: false });

    // Bob sees the owner's and his own; Alice does not see Bob's; Carol sees only the owner's.
    expect((await notes(BOB)).map((n) => [n.body, n.mine, n.shared])).toEqual(expect.arrayContaining([["Owner's note", false, true], ["Bob's private thought", true, false]]));
    expect((await notes(BOB))).toHaveLength(2);
    expect((await notes(ALICE)).map((n) => n.body)).toEqual(["Owner's note"]);
    expect((await notes(CAROL)).map((n) => n.body)).toEqual(["Owner's note"]);
    // A private note answers 404 to the owner, whatever she tries.
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", env, body: { body: "x" } })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "DELETE", env })).status).toBe(404);
    // Only the author changes who sees it; Carol cannot share Bob's note.
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: CAROL, env, body: { shared: true } })).status).toBe(404);
    const shown = await json(await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", as: BOB, env, body: { shared: true } }));
    expect(shown.note).toMatchObject({ body: "Bob's private thought", mine: true, shared: true });
    for (const who of [ALICE, BOB, CAROL]) expect((await notes(who)).map((n) => n.body).sort()).toEqual(["Bob's private thought", "Owner's note"]);
    expect((await notes(ALICE)).find((n) => n.id === bobNote.id)).toMatchObject({ mine: false, shared: true });
    // The owner may delete a shared member note, but not edit it.
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", env, body: { body: "edited by owner" } })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "PATCH", env, body: { shared: false } })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/notes/${bobNote.id}`), { method: "DELETE", env })).status).toBe(204);
    // The owner makes her own note private; then members no longer see it.
    expect((await call(api(`/notebooks/${id}/notes/${aliceNote.id}`), { method: "PATCH", env, body: { shared: false } })).status).toBe(200);
    expect(await notes(BOB)).toEqual([]);
    expect((await call(api(`/notebooks/${id}/notes/${aliceNote.id}`), { method: "PATCH", env, body: { shared: "yes" } })).status).toBe(400);
  });

  it("a member's table is private to them, and only its author adds rows", async () => {
    const { env, id } = await threePeople();
    const make = async (as: string) => (await json(await call(api(`/notebooks/${id}/artifacts`), { method: "POST", as, env, body: { kind: "matrix", columns: [{ label: "Who", ask: "Who wrote it" }] } }))).artifact;
    const bobs = await make(BOB);
    expect(bobs).toMatchObject({ kind: "matrix", mine: true, shared: false });
    const alices = await make(ALICE);
    const source = alices.body.pending[0];
    expect((await call(api(`/notebooks/${id}/artifacts/${alices.id}/rows`), { method: "POST", as: BOB, env, body: { source_id: source } })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/artifacts/${bobs.id}/rows`), { method: "POST", as: ALICE, env, body: { source_id: source } })).status).toBe(404);
  });

  it("study aids follow the same rules", async () => {
    const { env, id, aid, aids } = await threePeople();
    const mine = (await json(await aid(ALICE))).artifact;
    const bobs = (await json(await aid(BOB))).artifact;
    expect(mine).toMatchObject({ mine: true, shared: true });
    expect(bobs).toMatchObject({ mine: true, shared: false });
    expect((await aids(ALICE)).map((a) => a.id)).toEqual([mine.id]);
    expect((await aids(CAROL)).map((a) => a.id)).toEqual([mine.id]);
    expect((await aids(BOB)).map((a) => [a.id, a.mine]).sort()).toEqual([[mine.id, false], [bobs.id, true]].sort());
    expect((await call(api(`/notebooks/${id}/artifacts/${bobs.id}`), { method: "DELETE", env })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/artifacts/${mine.id}`), { method: "DELETE", as: BOB, env })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}/artifacts/${mine.id}`), { method: "PATCH", as: BOB, env, body: { shared: false } })).status).toBe(404);
    const shown = await json(await call(api(`/notebooks/${id}/artifacts/${bobs.id}`), { method: "PATCH", as: BOB, env, body: { shared: true } }));
    expect(shown.artifact).toMatchObject({ id: bobs.id, mine: true, shared: true });
    expect((await aids(CAROL)).map((a) => a.id).sort()).toEqual([mine.id, bobs.id].sort());
    expect((await call(api(`/notebooks/${id}/artifacts/${bobs.id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("mine is right on sources for the owner and a member", async () => {
    const { env, id } = await threePeople();
    const bobSource = (await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", as: BOB, env, body: { kind: "text", title: "Bob's", text: "Bob added this text about the strike." } }))).source;
    expect(bobSource.mine).toBe(true);
    const mineFor = async (as: string) => Object.fromEntries((await json(await call(api(`/notebooks/${id}`), { as, env }))).sources.map((s: any) => [s.title, s.mine]));
    expect(await mineFor(ALICE)).toEqual({ Letters: true, "Bob's": false });
    expect(await mineFor(BOB)).toEqual({ Letters: false, "Bob's": true });
    expect(await mineFor(CAROL)).toEqual({ Letters: false, "Bob's": false });
    const text = JSON.stringify(await json(await call(api(`/notebooks/${id}`), { as: BOB, env })));
    expect(text).not.toContain(BOB);
    expect(text).not.toMatch(/"author"/u);
  });

  it("each person's ticks: a request that names sources uses them, even ones the owner unticked", async () => {
    const { env, id } = await threePeople();
    const second = await addSource(env, id, "A diary of the harbour lighthouse keeper. ".repeat(20), { title: "Diary" });
    const { sources } = await json(await call(api(`/notebooks/${id}`), { env }));
    const letters = sources.find((s: any) => s.title === "Letters");
    // The owner unticks the diary: her default.
    await call(api(`/notebooks/${id}/sources/${second.id}`), { method: "PATCH", env, body: { included: false } });
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", as: BOB, env, body: {} }))).thread;
    const ask = async (body: Record<string, unknown>) => {
      const text = await (await call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", as: BOB, env, body: { content: "What is in it?", ...body } })).text();
      return /event: done\ndata: (.*)/u.exec(text)?.[1] ?? text;
    };
    // Without a list, the owner's ticks apply: only Letters.
    expect(await ask({})).toContain("Read the source in full");
    // Bob ticks the diary only: it is used although the owner unticked it.
    expect(await ask({ sourceIds: [second.id] })).toContain("Read the source in full");
    const bodies = (env.GATEWAY as any).calls.filter((r: Request) => new URL(r.url).pathname === "/v1/chat/completions");
    const last = await bodies.at(-1).clone().json();
    expect(last.messages[0].content).toContain('title="Diary"');
    expect(last.messages[0].content).not.toContain('title="Letters"');
    // Both ticked.
    expect(await ask({ sourceIds: [letters.id, second.id] })).toContain("Read all 2 sources in full");
    // A study aid with sourceIds naming the unticked source uses it too.
    const made = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", as: BOB, env, body: { kind: "summary", sourceIds: [second.id] } });
    expect(made.status).toBe(201);
  });

  it("the owner can stop members adding sources; the owner is never stopped", async () => {
    const { env, id } = await threePeople();
    const before = await json(await call(api(`/notebooks/${id}`), { as: BOB, env }));
    expect(before.settings).toEqual({ members_can_add: true, description: null, answer_mode: "standard", instructions: null, allow_copies: true });
    const { sources } = before;
    // Only the owner changes it.
    expect((await call(api(`/notebooks/${id}`), { method: "PATCH", as: BOB, env, body: { members_can_add: false } })).status).toBe(403);
    const patched = await json(await call(api(`/notebooks/${id}`), { method: "PATCH", env, body: { members_can_add: false } }));
    expect(patched.settings).toMatchObject({ members_can_add: false });
    expect(patched.notebook.title).toBe("Class notebook");
    const bytes = new Uint8Array([37, 80, 68, 70]);
    for (const [method, path, body, headers] of [
      ["POST", `/notebooks/${id}/sources`, { kind: "text", title: "Bob's", text: "Bob tries to add this." }],
      ["POST", `/notebooks/${id}/sources/from-url`, { url: "https://example.org/page" }],
      ["PUT", `/notebooks/${id}/sources/${sources[0].id}/original`, bytes, { "content-type": "application/pdf", "content-length": "4" }],
    ] as Array<[string, string, unknown, Record<string, string>?]>) {
      const res = await call(api(path), { method, as: BOB, env, body, ...(headers ? { headers } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await json(res)).error).toMatchObject({ code: "owner_only", message: "The owner has turned off adding sources to this notebook." });
    }
    expect((await call(api(`/notebooks/${id}/sources`), { method: "POST", env, body: { kind: "text", title: "Alice's", text: "The owner adds this." } })).status).toBe(201);
    expect((await json(await call(api(`/notebooks/${id}`), { as: BOB, env }))).settings).toMatchObject({ members_can_add: false });
    // A rename alone leaves the setting as it is.
    await call(api(`/notebooks/${id}`), { method: "PATCH", env, body: { title: "Renamed" } });
    expect((await json(await call(api(`/notebooks/${id}`), { env }))).settings).toMatchObject({ members_can_add: false });
  });

  it("leaving deletes the leaver's private notes, private study aids and conversations; shared items and sources stay", async () => {
    const { env, id, note, notes, aid, aids } = await threePeople();
    const kept = await note(BOB, "Bob shares this");
    await call(api(`/notebooks/${id}/notes/${kept.id}`), { method: "PATCH", as: BOB, env, body: { shared: true } });
    await note(BOB, "Bob keeps this to himself");
    await aid(BOB);
    const bobSource = (await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", as: BOB, env, body: { kind: "text", title: "Bob's", text: "Bob added this text about the strike." } }))).source;
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", as: BOB, env, body: {} }))).thread;
    expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: BOB, env })).status).toBe(204);
    expect((await notes(ALICE)).map((n) => n.body)).toEqual(["Bob shares this"]);
    expect(await aids(ALICE)).toEqual([]);
    expect((await json(await call(api(`/notebooks/${id}`), { env }))).sources.some((s: any) => s.id === bobSource.id)).toBe(true);
    // His conversation is gone from the store (nobody could open it; check the row count).
    const { notebookStub } = await import("../worker/src/store/address");
    const counts = await notebookStub(env, ALICE, id).rowCounts();
    expect(counts.threads).toBe(0);
    void thread;
  });

  // BUILD-PLAN-5 phase 1: evidence made for a member's focus leaves with them, all of it.
  const focusedAid = (env: Env, id: string, as: string, focus: string) => call(api(`/notebooks/${id}/artifacts`), { method: "POST", as, env, body: { kind: "summary", focus } });
  const evidenceRows = (env: Env, id: string) =>
    runInDurableObject(notebookStub(env, ALICE, id), (_instance, state) => ({
      members: Number(state.storage.sql.exec("SELECT COUNT(*) AS c FROM evidence WHERE author IS NOT NULL").one().c),
      unfocused: Number(state.storage.sql.exec("SELECT COUNT(*) AS c FROM evidence WHERE focus_hash = ''").one().c),
    }));
  const storedBytes = async (id: string) => (await testEnv.DB.prepare("SELECT stored_bytes FROM notebooks WHERE id = ?").bind(id).first<{ stored_bytes: number }>())!.stored_bytes;
  const removeShare = async (env: Env, id: string, label: string) => {
    const target = ((await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with as Array<{ id: string; label: string }>).find((x) => x.label.includes(label))!;
    return call(api(`/notebooks/${id}/shares/${target.id}`), { method: "DELETE", env });
  };

  for (const how of ["the member leaves", "the owner removes their share", "the owner deletes members' private items"] as const) {
    it(`a member's focused evidence goes when ${how}; unfocused evidence stays and storage falls`, async () => {
      const { env, id, aid } = await threePeople();
      expect((await aid(ALICE)).status).toBe(201);
      expect((await focusedAid(env, id, BOB, "the strike's leaders")).status).toBe(201);
      const before = await evidenceRows(env, id);
      expect(before.members).toBe(1);
      expect(before.unfocused).toBeGreaterThan(0);
      const bytesBefore = await storedBytes(id);
      if (how === "the member leaves") expect((await call(api(`/notebooks/${id}/membership`), { method: "DELETE", as: BOB, env })).status).toBe(204);
      else if (how === "the owner removes their share") {
        // Bob is certain to lose access only once the class share is gone too.
        expect((await removeShare(env, id, "HIST 210")).status).toBe(204);
        expect((await removeShare(env, id, "bob@")).status).toBe(204);
      } else expect((await json(await call(api(`/notebooks/${id}/member-items`), { method: "DELETE", env }))).deleted.evidence).toBe(1);
      const after = await evidenceRows(env, id);
      expect(after.members).toBe(0);
      expect(after.unfocused).toBe(before.unfocused);
      expect(await storedBytes(id)).toBeLessThan(bytesBefore);
    });
  }

  it("a member's upload frees evidence only in the notebook it goes to; an upload that cannot fit frees nothing", async () => {
    // Earlier tests leave some of Alice's storage in use: the limit is 200 bytes above it.
    const before = await usedBytes(testEnv.DB, ALICE, Date.now());
    const { env, id } = await threePeople({ MAX_STORED_BYTES: String(before + 200) });
    const own = await createNotebook(env, ALICE, "Alice's own");
    made.push({ env, id: own });
    const ownSource = await addSource(env, own, "Her own reading. ".repeat(10), { kind: "pdf", title: "own.pdf" });
    const key = (model: string) => ({ kind: "summary:5", model, prompt_version: 3, focus_hash: "", language: "" });
    const owner = { author: "owner-hash", owner: true };
    const sharedStub = notebookStub(env, ALICE, id);
    const ownStub = notebookStub(env, ALICE, own);
    const sharedSource = (await sharedStub.listSources())[0]!;
    await sharedStub.putEvidence(sharedSource.id, key("m-shared"), "s".repeat(40), owner);
    await ownStub.putEvidence(ownSource.id, key("m-own"), "o".repeat(120), owner);
    await setCounts(testEnv.DB, ALICE, id, await sharedStub.stats());
    await setCounts(testEnv.DB, ALICE, own, await ownStub.stats());
    const put = (as: string, nb: string, sid: string, n: number) =>
      call(api(`/notebooks/${nb}/sources/${sid}/original`), { method: "PUT", as, env, body: new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(n - 9)}`), headers: { "content-type": "application/pdf", "content-length": String(n) } });
    const bobs = async (title: string) => addSource(env, id, "Bob's scan of the minutes. ".repeat(10), { kind: "pdf", title, as: BOB });
    // 70 bytes need 30 freed: the shared notebook's own 40 give way; Alice's other notebook is untouched.
    expect((await put(BOB, id, (await bobs("b1.pdf")).id, 70)).status).toBe(201);
    expect(await sharedStub.evidence(sharedSource.id, key("m-shared"))).toBeNull();
    expect(await ownStub.evidence(ownSource.id, key("m-own"))).not.toBeNull();
    // 50 more need 40: this notebook has none left, so Bob is refused and Alice's evidence stays.
    const refused = await put(BOB, id, (await bobs("b2.pdf")).id, 50);
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("limit_reached");
    expect(await ownStub.evidence(ownSource.id, key("m-own"))).not.toBeNull();
    // Alice's 140 bytes could not fit even with all evidence gone (70 + 140 > 200): refused, nothing freed.
    expect((await put(ALICE, own, ownSource.id, 140)).status).toBe(409);
    expect(await ownStub.evidence(ownSource.id, key("m-own"))).not.toBeNull();
    // Alice's 50 fit once her other notebook's evidence goes: the owner may free it.
    const third = await addSource(env, id, "Alice's second letter. ".repeat(10), { kind: "pdf", title: "a2.pdf" });
    expect((await put(ALICE, id, third.id, 50)).status).toBe(201);
    expect(await ownStub.evidence(ownSource.id, key("m-own"))).toBeNull();
  });

  it("a count left stale by a concurrent request does not keep refusing uploads", async () => {
    const before = await usedBytes(testEnv.DB, ALICE, Date.now());
    const { env, id } = await threePeople({ MAX_STORED_BYTES: String(before + 200) });
    const source = await addSource(env, id, "A letter. ".repeat(10), { kind: "pdf", title: "a.pdf" });
    const stub = notebookStub(env, ALICE, id);
    // D1 still shows 150 bytes of evidence the store has already freed.
    const stats = await stub.stats();
    await setCounts(testEnv.DB, ALICE, id, { ...stats, stored_bytes: stats.stored_bytes + 150, evidence_bytes: 150 });
    const put = await call(api(`/notebooks/${id}/sources/${source.id}/original`), { method: "PUT", env, body: new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(91)}`), headers: { "content-type": "application/pdf", "content-length": "100" } });
    expect(put.status).toBe(201);
    expect(await storedBytes(id)).toBe((await stub.stats()).stored_bytes);
  });

  it("a member with a second way in keeps their focused evidence, as their notes", async () => {
    const { env, id } = await threePeople();
    // Carol has the class and, now, her own email share; removing the email share leaves the class.
    await share(env, id, { emails: ["carol@bmcc.cuny.edu"] });
    expect((await focusedAid(env, id, CAROL, "the strike's end")).status).toBe(201);
    expect((await removeShare(env, id, "carol@")).status).toBe(204);
    expect((await evidenceRows(env, id)).members).toBe(1);
  });

  it("stored bytes in D1 are the originals plus evidence after a study aid", async () => {
    const { env, id, aid } = await threePeople();
    const bytesBefore = await storedBytes(id);
    expect((await aid(ALICE)).status).toBe(201);
    const evidenceBytes = await runInDurableObject(notebookStub(env, ALICE, id), (_instance, state) => Number(state.storage.sql.exec("SELECT COALESCE(SUM(bytes), 0) AS b FROM evidence").one().b));
    expect(evidenceBytes).toBeGreaterThan(0);
    expect(await storedBytes(id)).toBe(bytesBefore + evidenceBytes);
  });
});

describe("members' private items cannot crowd out the notebook", () => {
  const made: Array<{ env: Env; id: string }> = [];
  afterEach(async () => {
    for (const { env, id } of made.splice(0)) await call(api(`/notebooks/${id}`), { method: "DELETE", env });
  });
  const study = (body: any) => studyReply(body, "Letters.");
  async function notebook() {
    const env = await makeEnv({ ADMISSION_SHARING: admission(PEOPLE, TAUGHT) } as Partial<Env>, {
      chat: async (body) => (body.response_format && String(body.messages[0]?.content).startsWith("You describe one source") ? { content: JSON.stringify({ summary: "Letters.", topics: ["strike"] }) } : body.response_format ? { content: study(body) } : { content: "ok [S1.1]" }),
    });
    const id = await createNotebook(env, ALICE, "Class notebook");
    made.push({ env, id });
    await addSource(env, id, "Letters from 1910 about the strike. ".repeat(20), { title: "Letters" });
    await share(env, id, { emails: ["bob@hunter.cuny.edu"], classIds: ["class-hist210"] });
    const note = (as: string, text = "a note") => call(api(`/notebooks/${id}/notes`), { method: "POST", as, env, body: { body: text } });
    const aid = (as: string) => call(api(`/notebooks/${id}/artifacts`), { method: "POST", as, env, body: { kind: "summary" } });
    const count = async (as = ALICE) => call(api(`/notebooks/${id}/member-items`), { as, env });
    // Fills the store directly: `rows` notes or study aids by `author` (null: the owner's).
    const fill = (table: "notes" | "artifacts", author: string | null, rows: number) =>
      runInDurableObject(notebookStub(env, ALICE, id), (_instance, state) => {
        for (let i = 0; i < rows; i++) {
          if (table === "notes") state.storage.sql.exec("INSERT INTO notes (id, title, body, updated_at, author, shared) VALUES (?, 't', 'b', 0, ?, 0)", crypto.randomUUID(), author);
          else state.storage.sql.exec("INSERT INTO artifacts (id, kind, title, body, model, created_at, author, shared) VALUES (?, 'faq', 't', '{}', null, 0, ?, 0)", crypto.randomUUID(), author);
        }
      });
    return { env, id, note, aid, count, fill };
  }

  it("each member has their own limit; when one reaches it, everyone else still saves", async () => {
    const { note, aid, fill } = await notebook();
    const bob = await subjectHash(BOB);
    await fill("notes", bob, ITEM_LIMITS.note.member);
    const full = await note(BOB);
    expect(full.status).toBe(409);
    expect((await json(full)).error.message).toContain("of your own");
    expect((await note(CAROL)).status).toBe(201);
    expect((await note(ALICE)).status).toBe(201);

    await fill("artifacts", bob, ITEM_LIMITS.artifact.member);
    expect((await aid(BOB)).status).toBe(409);
    expect((await aid(CAROL)).status).toBe(201);
    expect((await aid(ALICE)).status).toBe(201);
  });

  it("members together have a ceiling, and the owner is never blocked by it", async () => {
    const { note, aid, fill } = await notebook();
    await fill("notes", "someone-else", ITEM_LIMITS.note.total - ITEM_LIMITS.note.owner);
    const full = await note(CAROL);
    expect(full.status).toBe(409);
    expect((await json(full)).error.message).toContain("Ask its owner");
    expect((await note(ALICE)).status).toBe(201);
    await fill("artifacts", "someone-else", ITEM_LIMITS.artifact.total - ITEM_LIMITS.artifact.owner);
    expect((await aid(CAROL)).status).toBe(409);
    expect((await aid(ALICE)).status).toBe(201);
    // The owner's own allowance stays theirs.
    await fill("notes", null, ITEM_LIMITS.note.owner);
    expect((await note(ALICE)).status).toBe(409);
  });

  it("the owner sees how many private items members made, never their content, and can delete them", async () => {
    const { env, id, note, aid, count } = await notebook();
    const shown = (await json(await note(BOB, "Bob shows this"))).note;
    await call(api(`/notebooks/${id}/notes/${shown.id}`), { method: "PATCH", as: BOB, env, body: { shared: true } });
    await note(BOB, "Bob's secret");
    await note(CAROL, "Carol's secret");
    await aid(BOB);
    const res = await count();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ private: { notes: 2, artifacts: 1 } });
    expect(text).not.toContain("secret");
    expect((await count(BOB)).status).toBe(403);
    expect((await call(api(`/notebooks/${id}/member-items`), { method: "DELETE", as: BOB, env })).status).toBe(403);
    const cleared = await call(api(`/notebooks/${id}/member-items`), { method: "DELETE", env });
    expect((await json(cleared)).deleted).toEqual({ notes: 2, artifacts: 1, evidence: 0 });
    expect((await json(await count())).private).toEqual({ notes: 0, artifacts: 0 });
    const bobs = (await json(await call(api(`/notebooks/${id}/notes`), { as: BOB, env }))).notes;
    expect(bobs.map((n: any) => n.body)).toEqual(["Bob shows this"]);
  });

  const sharesOf = async (env: Env, id: string) => (await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with as Array<{ id: string; label: string }>;
  const unshare = async (env: Env, id: string, label: string) => {
    const target = (await sharesOf(env, id)).find((s) => s.label.includes(label))!;
    return call(api(`/notebooks/${id}/shares/${target.id}`), { method: "DELETE", env });
  };
  const recorded = async (id: string, as: string) =>
    (await testEnv.DB.prepare("SELECT COUNT(*) AS c FROM share_authors WHERE notebook_id = ? AND author = ?").bind(id, await subjectHash(as)).first<{ c: number }>())!.c;

  it("removing a share keeps members' items while a class share, or a share nobody is recorded against, could still include them", async () => {
    const { env, id, note, count } = await notebook();
    await share(env, id, { emails: ["carol@bmcc.cuny.edu"] });
    await note(BOB, "Bob's");
    await note(CAROL, "Carol's");
    // The class share is still there: Bob might be in the class, so his note stays.
    expect((await unshare(env, id, "bob@")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(2);
    // Carol is recorded against her email share as well as the class: removing the class keeps hers.
    expect((await unshare(env, id, "HIST 210")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(2);
    // Her last share goes, and nothing else could include her: her note goes. Bob's stays for the owner to clear.
    expect((await unshare(env, id, "carol@")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(1);
  });

  it("removing an email share while a class share remains keeps an unrecorded member's items and access", async () => {
    const { env, id, note, count } = await notebook();
    await unshare(env, id, "HIST 210");
    await share(env, id, { emails: ["carol@bmcc.cuny.edu"] });
    await note(CAROL, "Carol's");
    // The class is shared again; Carol has not been back, so nothing records her against it.
    await share(env, id, { classIds: ["class-hist210"] });
    expect((await unshare(env, id, "carol@")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(1);
    expect((await call(api(`/notebooks/${id}/notes`), { as: CAROL, env })).status).toBe(200);
  });

  it("purges when it is certain: every other share is an email share recorded to someone else", async () => {
    const { env, id, note, count } = await notebook();
    await unshare(env, id, "HIST 210");
    await share(env, id, { emails: ["carol@bmcc.cuny.edu"] });
    await note(BOB, "Bob's");
    await note(CAROL, "Carol's");
    expect((await unshare(env, id, "bob@")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(1);
    expect(await recorded(id, BOB)).toBe(0);
    const carols = (await json(await call(api(`/notebooks/${id}/notes`), { as: CAROL, env }))).notes;
    expect(carols.map((n: any) => n.body)).toEqual(["Carol's"]);
  });

  it("a record of a share that no longer exists does not keep a removed member's items", async () => {
    const { env, id, note, count } = await notebook();
    await unshare(env, id, "HIST 210");
    await note(BOB, "Bob's");
    await testEnv.DB.prepare("INSERT INTO share_authors (notebook_id, share_id, author) VALUES (?, ?, ?)").bind(id, "gone-share", await subjectHash(BOB)).run();
    await unshare(env, id, "bob@");
    expect((await json(await count())).private.notes).toBe(0);
  });

  it("a purge that fails leaves the share and its records, and removing it again purges", async () => {
    const { env, id, note, count } = await notebook();
    await unshare(env, id, "HIST 210");
    await note(BOB, "Bob's");
    const failing = vi.spyOn(NotebookStore.prototype, "deleteAuthored").mockRejectedValueOnce(new Error("store unavailable"));
    try {
      expect((await unshare(env, id, "bob@")).status).toBeGreaterThanOrEqual(500);
    } finally {
      failing.mockRestore();
    }
    expect((await sharesOf(env, id)).some((s) => s.label.includes("bob@"))).toBe(true);
    expect(await recorded(id, BOB)).toBeGreaterThan(0);
    expect((await json(await count())).private.notes).toBe(1);
    expect((await unshare(env, id, "bob@")).status).toBe(204);
    expect((await json(await count())).private.notes).toBe(0);
    expect(await recorded(id, BOB)).toBe(0);
  });

  it("only the source's author or the owner steps its indexing job", async () => {
    const { env, id } = await notebook();
    const added = await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", as: BOB, env, body: { kind: "text", title: "Bob's letters", text: "Letters about the harbour. ".repeat(20) } }));
    const step = (as: string) => call(api(`/notebooks/${id}/jobs/${added.source.job.id}/step`), { method: "POST", as, env });
    expect((await step(CAROL)).status).toBe(403);
    expect((await step(BOB)).status).toBe(200);
    expect((await step(ALICE)).status).toBe(200);
  });

  it("a member with no recorded share (from before this release) keeps their items until the owner clears them", async () => {
    const { env, id, count, fill } = await notebook();
    await fill("notes", await subjectHash(BOB), 1);
    const shares = (await json(await call(api(`/notebooks/${id}/sharing`), { env }))).shared_with as Array<{ id: string; label: string }>;
    await call(api(`/notebooks/${id}/shares/${shares.find((s) => s.label.startsWith("bob@"))!.id}`), { method: "DELETE", env });
    expect((await json(await count())).private.notes).toBe(1);
    await call(api(`/notebooks/${id}/member-items`), { method: "DELETE", env });
    expect((await json(await count())).private.notes).toBe(0);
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
