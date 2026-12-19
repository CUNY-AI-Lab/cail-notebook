// Deletion and the 400-day retention sweep (plan section 2.9). A notebook is deleted in this order:
// R2 originals under its prefix, then the Durable Object's storage, then the D1 row, so a failure
// part-way leaves the row in place and the next sweep finishes the job.
import type { Env } from "./env";
import { deleteNotebookRow, expiredNotebooks, notebooksToWarn, pruneSharingProfiles, setWarning } from "./index-db";
import { DAY_MS, limits } from "./limits";
import { logger, errorType } from "./logging";
import { notebookPrefix, notebookStub } from "./store/address";

export async function deleteR2Prefix(bucket: R2Bucket, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) {
      await bucket.delete(keys);
      deleted += keys.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}

export async function deleteNotebook(env: Env, subject: string, id: string): Promise<void> {
  await deleteR2Prefix(env.FILES, await notebookPrefix(subject, id));
  await notebookStub(env, subject, id).destroy();
  await deleteNotebookRow(env.DB, subject, id);
}

/** The cron sweep: each expired notebook is deleted on its own, so one failure does not stop the rest. */
export async function sweep(env: Env, now = Date.now()): Promise<{ deleted: number; failed: number }> {
  const started = Date.now();
  let deleted = 0;
  let failed = 0;
  for (const row of await expiredNotebooks(env.DB, now, 200)) {
    try {
      await deleteNotebook(env, row.owner_subject, row.id);
      deleted++;
    } catch (error) {
      failed++;
      logger(env).emit("notebook.retention.failed", { error_type: errorType(error) });
    }
  }
  try {
    await pruneSharingProfiles(env.DB, now);
  } catch (error) {
    failed++;
    logger(env).emit("notebook.retention.failed", { error_type: errorType(error) });
  }
  logger(env).emit("notebook.retention.sweep", { error_type: `d${deleted}_f${failed}`, duration_ms: Date.now() - started });
  // The warning by email is separate: whatever happens to it, the deletions above are done.
  try {
    await warnByEmail(env, now);
  } catch (error) {
    logger(env).emit("notebook.retention.failed", { error_type: errorType(error) });
  }
  return { deleted, failed };
}

/** Admission accepts a deletion date up to 90 days ahead. */
const WARN_AHEAD_MAX_MS = 90 * DAY_MS;
/** When Admission says to wait but not how long. */
const DEFAULT_RETRY_MS = 60 * 60 * 1000;

/**
 * The deletion warning by email (phase 13), behind RETENTION_EMAIL ("off" by default). Up to 100
 * notebooks a day, each warned once per deletion date: only "accepted" counts as warned; a final
 * refusal, or not knowing whether it was sent, stops it for that date; a request to wait, or a
 * failure to reach Admission, leaves it for later with the same request ID. Logs counts only.
 */
export async function warnByEmail(env: Env, now = Date.now()): Promise<{ warned: number; later: number; stopped: number } | null> {
  if (env.RETENTION_EMAIL !== "on" || !env.ADMISSION_SHARING) return null;
  const warnMs = Math.min(limits(env).retentionWarnDays * DAY_MS, WARN_AHEAD_MAX_MS);
  let warned = 0;
  let later = 0;
  let stopped = 0;
  for (const row of await notebooksToWarn(env.DB, now, warnMs, 100)) {
    // The request ID is stored before the call, so a retry after a crash sends the same one.
    const requestId = row.warning_request_id ?? crypto.randomUUID();
    if (!row.warning_request_id) await setWarning(env.DB, row.id, row.delete_after, { requestId });
    let result: Awaited<ReturnType<NonNullable<Env["ADMISSION_SHARING"]>["sendRetentionWarning"]>>;
    try {
      result = await env.ADMISSION_SHARING.sendRetentionWarning({
        subject: row.owner_subject,
        notebookTitle: row.title.slice(0, 200) || "Untitled notebook",
        deleteAfter: new Date(row.delete_after).toISOString(),
        requestId,
      });
    } catch {
      // Admission could not be reached: tomorrow's sweep tries again, with the same request ID.
      later++;
      continue;
    }
    if (result?.status === "accepted") {
      await setWarning(env.DB, row.id, row.delete_after, { warnedAt: now, retryAt: null });
      warned++;
    } else if (result?.status === "rejected" && (result.code === "rate_limited" || (result.code === "unavailable" && result.retryable))) {
      const wait = typeof result.retryAfter === "number" && result.retryAfter > 0 ? result.retryAfter * 1000 : DEFAULT_RETRY_MS;
      await setWarning(env.DB, row.id, row.delete_after, { retryAt: now + wait });
      later++;
    } else {
      // invalid, forbidden, unavailable and not retryable, delivery_unknown (never resent), or an answer this code cannot read.
      await setWarning(env.DB, row.id, row.delete_after, { stoppedAt: now });
      stopped++;
    }
  }
  logger(env).emit("notebook.retention.warn", { error_type: `w${warned}_l${later}_s${stopped}` });
  return { warned, later, stopped };
}
