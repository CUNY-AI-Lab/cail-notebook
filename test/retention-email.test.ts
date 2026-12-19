// Phase 13: the deletion warning by email, sent through Admission's AdmissionSharing entrypoint
// by the daily sweep, behind RETENTION_EMAIL.
import { env as testEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../worker/src/env";
import { DAY_MS } from "../worker/src/limits";
import { sweep, warnByEmail } from "../worker/src/retention";
import type { AdmissionSharing, InvitationResult } from "../worker/src/sharing";
import { ALICE, api, call, createNotebook, json, makeEnv } from "./helpers";

type Warning = Parameters<AdmissionSharing["sendRetentionWarning"]>[0];
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** An Admission that answers each warning with the next scripted result (the last one repeats). */
function admission(results: Array<InvitationResult | "throw">) {
  const sent: Warning[] = [];
  const service = {
    async sharingHandles() {
      return { ok: true as const, results: [] };
    },
    async sharingProfile() {
      return { ok: true as const, handles: [], classIds: [], displayName: null };
    },
    async sharingTaughtClasses() {
      return { ok: true as const, classes: [] };
    },
    async sendShareInvitation(input: { requestId: string }) {
      return { status: "accepted" as const, requestId: input.requestId };
    },
    async sendRetentionWarning(input: Warning) {
      sent.push(input);
      const next = results.length > 1 ? results.shift()! : results[0]!;
      if (next === "throw") throw new Error("Admission is down");
      return next;
    },
  } satisfies AdmissionSharing;
  return { service, sent };
}

async function setup(results: Array<InvitationResult | "throw">, vars: Partial<Env> = { RETENTION_EMAIL: "on" }) {
  const fake = admission(results);
  const env = await makeEnv({ ADMISSION_SHARING: fake.service, ...vars } as Partial<Env>);
  const title = `Warn me ${crypto.randomUUID()}`;
  const id = await createNotebook(env, ALICE, title);
  const now = Date.now();
  const deleteAfter = now + 10 * DAY_MS;
  await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(deleteAfter, id).run();
  // Other tests share this D1: count only this notebook's warnings.
  const mine = () => fake.sent.filter((w) => w.notebookTitle === title);
  const row = () => testEnv.DB.prepare("SELECT warned_at, warning_request_id, warning_retry_at, warning_stopped_at FROM notebooks WHERE id = ?").bind(id).first<{ warned_at: number | null; warning_request_id: string | null; warning_retry_at: number | null; warning_stopped_at: number | null }>();
  return { env, id, title, now, deleteAfter, mine, row };
}

const accepted = (): InvitationResult => ({ status: "accepted", requestId: crypto.randomUUID() });

describe("deletion warning by email", () => {
  it("is off by default: the sweep sends nothing", async () => {
    const { env, mine, now, row } = await setup([accepted()], {});
    expect(env.RETENTION_EMAIL).toBeUndefined();
    expect(await warnByEmail(env, now)).toBeNull();
    await sweep(env, now);
    expect(mine()).toHaveLength(0);
    expect((await row())?.warned_at).toBeNull();
    const off = await setup([accepted()], { RETENTION_EMAIL: "off" });
    await sweep(off.env, off.now);
    expect(off.mine()).toHaveLength(0);
  });

  it("warns once, with the owner's subject, the title, the deletion date and a UUID v4", async () => {
    const { env, now, deleteAfter, title, mine, row } = await setup([accepted()]);
    await sweep(env, now);
    expect(mine()).toHaveLength(1);
    const [warning] = mine();
    expect(warning).toEqual({ subject: ALICE, notebookTitle: title, deleteAfter: new Date(deleteAfter).toISOString(), requestId: expect.stringMatching(UUID4) });
    expect((await row())?.warned_at).toBe(now);
    await sweep(env, now + DAY_MS);
    expect(mine()).toHaveLength(1);
  });

  it("does not warn a notebook outside the warning window, nor one already past its date", async () => {
    const { env, id, now, mine } = await setup([accepted()]);
    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(now + 31 * DAY_MS, id).run();
    await warnByEmail(env, now);
    expect(mine()).toHaveLength(0);
    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(now - 1, id).run();
    await warnByEmail(env, now);
    expect(mine()).toHaveLength(0);
  });

  it("is cleared by use and by Keep, so the next deletion date is warned again", async () => {
    const { env, id, now, mine, row } = await setup([accepted()]);
    await warnByEmail(env, now);
    expect((await row())?.warned_at).toBe(now);
    const first = mine()[0]!.requestId;
    // Using the notebook (here, changing how it answers) moves its date and forgets the warning.
    expect((await call(api(`/notebooks/${id}`), { method: "PATCH", body: { answer_mode: "tutor" }, env })).status).toBe(200);
    expect(await row()).toEqual({ warned_at: null, warning_request_id: null, warning_retry_at: null, warning_stopped_at: null });
    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(now + 5 * DAY_MS, id).run();
    await warnByEmail(env, now);
    expect(mine()).toHaveLength(2);
    expect(mine()[1]!.requestId).not.toBe(first);
    expect((await json(await call(api(`/notebooks/${id}/keep`), { method: "POST", env }))).notebook.delete_after).toBeGreaterThan(now + 399 * DAY_MS);
    expect((await row())?.warned_at).toBeNull();
  });

  it("an Admission failure leaves it for the next day, with the same request ID", async () => {
    const { env, now, mine, row } = await setup(["throw", accepted()]);
    await sweep(env, now);
    expect((await row())?.warned_at).toBeNull();
    await sweep(env, now + DAY_MS);
    expect(mine()).toHaveLength(2);
    expect(mine()[1]!.requestId).toBe(mine()[0]!.requestId);
    expect((await row())?.warned_at).toBe(now + DAY_MS);
  });

  it("rate_limited waits retryAfter, then retries with the same request ID", async () => {
    const { env, now, mine, row } = await setup([{ status: "rejected", code: "rate_limited", retryable: true, retryAfter: 600 }, accepted()]);
    await warnByEmail(env, now);
    expect((await row())?.warning_retry_at).toBe(now + 600_000);
    await warnByEmail(env, now + 599_000);
    expect(mine()).toHaveLength(1);
    await warnByEmail(env, now + 600_000);
    expect(mine()).toHaveLength(2);
    expect(mine()[1]!.requestId).toBe(mine()[0]!.requestId);
    expect((await row())?.warned_at).toBe(now + 600_000);
  });

  it("unavailable is retried only when retryable", async () => {
    const later = await setup([{ status: "rejected", code: "unavailable", retryable: true }, accepted()]);
    await warnByEmail(later.env, later.now);
    expect((await later.row())?.warned_at).toBeNull();
    await warnByEmail(later.env, later.now + DAY_MS);
    expect(later.mine()).toHaveLength(2);
    expect(later.mine()[1]!.requestId).toBe(later.mine()[0]!.requestId);
    expect((await later.row())?.warned_at).toBe(later.now + DAY_MS);

    const final = await setup([{ status: "rejected", code: "unavailable", retryable: false }, accepted()]);
    await warnByEmail(final.env, final.now);
    await warnByEmail(final.env, final.now + DAY_MS);
    expect(final.mine()).toHaveLength(1);
    const r = await final.row();
    expect(r?.warned_at).toBeNull();
    expect(r?.warning_stopped_at).toBe(final.now);
  });

  it("invalid and forbidden are final; delivery_unknown is never resent; none of them counts as warned", async () => {
    for (const result of [
      { status: "rejected", code: "invalid", retryable: false },
      { status: "rejected", code: "forbidden", retryable: false },
      { status: "delivery_unknown", requestId: crypto.randomUUID(), retryable: false },
    ] as InvitationResult[]) {
      const { env, now, mine, row } = await setup([result, accepted()]);
      await warnByEmail(env, now);
      await warnByEmail(env, now + DAY_MS);
      await warnByEmail(env, now + 2 * DAY_MS);
      expect(mine()).toHaveLength(1);
      expect((await row())?.warned_at).toBeNull();
    }
  });

  it("the deletion sweep is unaffected when Admission is down", async () => {
    const { env, id, now, mine } = await setup(["throw"]);
    const expired = await createNotebook(env, ALICE, "expired");
    await testEnv.DB.prepare("UPDATE notebooks SET delete_after = ? WHERE id = ?").bind(now - 1000, expired).run();
    const result = await sweep(env, now);
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect((await call(api(`/notebooks/${expired}`), { env })).status).toBe(404);
    expect((await call(api(`/notebooks/${id}`), { env })).status).toBe(200);
    expect(mine()).toHaveLength(1);
  });

  it("migration 0008 adds the warning columns, empty for every notebook", async () => {
    const names = testEnv.TEST_MIGRATIONS.map((m) => m.name);
    expect(names.indexOf("0008_retention_warning.sql")).toBe(names.indexOf("0007_copies.sql") + 1);
    const columns = (await testEnv.DB.prepare("PRAGMA table_info(notebooks)").all<{ name: string; notnull: number; dflt_value: string | null }>()).results;
    for (const name of ["warned_at", "warning_request_id", "warning_retry_at", "warning_stopped_at"]) {
      const column = columns.find((c) => c.name === name);
      expect(column, name).toBeDefined();
      expect(column?.notnull).toBe(0);
      expect(column?.dflt_value).toBeNull();
    }
  });
});
