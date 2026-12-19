// Deletion and the 400-day retention sweep (plan section 2.9). A notebook is deleted in this order:
// R2 originals under its prefix, then the Durable Object's storage, then the D1 row, so a failure
// part-way leaves the row in place and the next sweep finishes the job.
import type { Env } from "./env";
import { deleteNotebookRow, expiredNotebooks, pruneSharingProfiles } from "./index-db";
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
  return { deleted, failed };
}
