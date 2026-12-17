// The ONLY place that turns (subject, notebookId) into a Durable Object stub. The subject is always
// the notebook OWNER's, read from the D1 row after the caller's access (owner or member) is checked.
import type { Env } from "../env";

export function notebookStub(env: Env, subject: string, notebookId: string) {
  return env.NOTEBOOKS.get(env.NOTEBOOKS.idFromName(`${subject}:${notebookId}`));
}

/** First 32 hex characters of SHA-256 over the subject: R2 keys never carry the raw subject. */
export async function subjectHash(subject: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export async function notebookPrefix(subject: string, notebookId: string): Promise<string> {
  return `u/${await subjectHash(subject)}/${notebookId}/`;
}

export async function originalKey(subject: string, notebookId: string, sourceId: string): Promise<string> {
  return `${await notebookPrefix(subject, notebookId)}${sourceId}/original`;
}
