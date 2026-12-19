// Sharing by CUNY email and by class, through Admission's AdmissionSharing entrypoint. The
// notebook never sees anyone's email but the ones an owner types, nor any Admission digest: a
// person is a sharing handle (an HMAC Admission derives from an email), a class is its class ID.
import type { Env } from "./env";
import { AppError } from "./errors";
import { subjectHash } from "./store/address";

export interface SharingProfile {
  handles: string[];
  classIds: string[];
  displayName: string | null;
}

export interface TaughtClass {
  classId: string;
  title: string;
  termLabel: string | null;
  studentCount: number;
}

type Failure = { ok: false; code: string; retryable: boolean };

/** The RPC surface of cail-tools-admission's AdmissionSharing entrypoint. */
export interface AdmissionSharing {
  sharingHandles(input: { emails: string[] }): Promise<{ ok: true; results: Array<{ email: string; handle: string } | { email: string; invalid: true }> } | Failure>;
  sharingProfile(input: { subject: string }): Promise<({ ok: true } & SharingProfile) | Failure>;
  sharingTaughtClasses(input: { subject: string }): Promise<{ ok: true; classes: TaughtClass[] } | Failure>;
  sendShareInvitation(input: { sharerSubject: string; email: string; token: string; requestId: string; notebookTitle: string; expiresAt: string }): Promise<InvitationResult>;
  /**
   * Emails a notebook's owner that it will be deleted (cail-tools-admission
   * packages/admission-contract/src/sharing.ts, RetentionWarningInput and RetentionWarningResult):
   * `subject` the owner's canonical CAIL subject; `notebookTitle` 1-200 characters; `deleteAfter` a
   * canonical UTC ISO timestamp from now to now + 90 days; `requestId` a UUID v4, the same on every
   * retry of one warning. Answers in the invitation's shape.
   */
  sendRetentionWarning(input: { subject: string; notebookTitle: string; deleteAfter: string; requestId: string }): Promise<InvitationResult>;
}

export type InvitationResult =
  | { status: "accepted"; requestId: string }
  | { status: "rejected"; code: "invalid" | "forbidden" | "unavailable" | "rate_limited"; retryable: boolean; requestId?: string; retryAfter?: number }
  | { status: "delivery_unknown"; requestId: string; retryable: false };

/** How long an emailed invitation works: long enough to request CAIL access and be approved. */
export const INVITE_DAYS = 30;

export const EMPTY_PROFILE: SharingProfile = { handles: [], classIds: [], displayName: null };
/** How long a person's handles and classes are trusted before Admission is asked again. */
export const PROFILE_TTL_MS = 5 * 60 * 1000;
/** How old a cached profile may be and still be used while Admission is briefly unreachable. */
export const PROFILE_GRACE_MS = 60 * 60 * 1000;
/** Most people and classes one notebook can be shared with, and emails per request. */
export const SHARE_LIMITS = { people: 100, classes: 10, emailsPerRequest: 50 } as const;

const HANDLE = /^[0-9a-f]{64}$/u;
const CLASS_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

const unavailable = () => new AppError("sharing_unavailable", "Sharing by email or class is not available right now. Try again in a minute.", 503, true);

export function sharingAvailable(env: Env): boolean {
  return env.ADMISSION_SHARING !== undefined;
}

function strings(value: unknown, test: RegExp, max: number): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string" && test.test(v)))].slice(0, max) : [];
}

/**
 * The person's handles and classes, from the D1 cache when fresh, else from Admission. If Admission
 * is briefly unreachable (a throw or a retryable failure), a cached profile up to an hour old is
 * used; a definite failure clears the cache. Otherwise the person gets no shared access (fail
 * closed), which never hides their own notebooks.
 */
export async function sharingProfile(env: Env, subject: string, now = Date.now()): Promise<SharingProfile> {
  if (!env.ADMISSION_SHARING) return EMPTY_PROFILE;
  const key = await subjectHash(subject);
  const cached = await env.DB.prepare("SELECT handles, class_ids, display_name, fetched_at FROM sharing_profiles WHERE subject_hash = ?")
    .bind(key)
    .first<{ handles: string; class_ids: string; display_name: string | null; fetched_at: number }>();
  const fromCache = (): SharingProfile | null =>
    cached && now - cached.fetched_at < PROFILE_GRACE_MS ? { handles: strings(JSON.parse(cached.handles), HANDLE, 50), classIds: strings(JSON.parse(cached.class_ids), CLASS_ID, 200), displayName: cached.display_name } : null;
  if (cached && now - cached.fetched_at < PROFILE_TTL_MS) return fromCache() ?? EMPTY_PROFILE;
  let fresh: SharingProfile;
  try {
    const result = await env.ADMISSION_SHARING.sharingProfile({ subject });
    if (!result.ok) {
      if (result.retryable) return fromCache() ?? EMPTY_PROFILE;
      await env.DB.prepare("DELETE FROM sharing_profiles WHERE subject_hash = ?").bind(key).run();
      return EMPTY_PROFILE;
    }
    fresh = {
      handles: strings(result.handles, HANDLE, 50),
      classIds: strings(result.classIds, CLASS_ID, 200),
      displayName: typeof result.displayName === "string" && result.displayName.trim() ? result.displayName.trim().slice(0, 120) : null,
    };
  } catch {
    return fromCache() ?? EMPTY_PROFILE;
  }
  await env.DB.prepare(
    `INSERT INTO sharing_profiles (subject_hash, handles, class_ids, display_name, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (subject_hash) DO UPDATE SET handles = ?2, class_ids = ?3, display_name = ?4, fetched_at = ?5`,
  )
    .bind(key, JSON.stringify(fresh.handles), JSON.stringify(fresh.classIds), fresh.displayName, now)
    .run();
  return fresh;
}

/** Turns typed addresses into handles. Admission does not look anyone up, so this says nothing about who has CAIL access. */
export async function handlesFor(env: Env, emails: string[]): Promise<{ valid: Array<{ email: string; handle: string }>; invalid: string[] }> {
  if (!env.ADMISSION_SHARING) throw unavailable();
  let result;
  try {
    result = await env.ADMISSION_SHARING.sharingHandles({ emails });
  } catch {
    throw unavailable();
  }
  if (!result.ok) {
    if (result.code === "invalid") throw new AppError("invalid_request", "Those email addresses could not be read.", 400);
    throw unavailable();
  }
  const valid: Array<{ email: string; handle: string }> = [];
  const invalid: string[] = [];
  for (const row of result.results) {
    if ("handle" in row && typeof row.handle === "string" && HANDLE.test(row.handle)) valid.push({ email: String(row.email).slice(0, 254), handle: row.handle });
    else invalid.push(String(row.email).slice(0, 254));
  }
  return { valid, invalid };
}

/** Classes the person teaches. `strict` turns an Admission failure into a 503 instead of an empty list. */
export async function taughtClasses(env: Env, subject: string, strict = false): Promise<TaughtClass[]> {
  if (!env.ADMISSION_SHARING) {
    if (strict) throw unavailable();
    return [];
  }
  let result;
  try {
    result = await env.ADMISSION_SHARING.sharingTaughtClasses({ subject });
  } catch {
    if (strict) throw unavailable();
    return [];
  }
  if (!result.ok) {
    if (strict) throw unavailable();
    return [];
  }
  return result.classes
    .filter((c) => typeof c.classId === "string" && CLASS_ID.test(c.classId) && typeof c.title === "string")
    .map((c) => ({ classId: c.classId, title: c.title.slice(0, 200), termLabel: typeof c.termLabel === "string" ? c.termLabel.slice(0, 80) : null, studentCount: Number.isSafeInteger(c.studentCount) ? c.studentCount : 0 }));
}

/** Asks Admission to email an invitation. Never throws: the share stands whether or not mail goes out. */
export async function sendInvitation(
  env: Env,
  input: { sharerSubject: string; email: string; token: string; requestId: string; notebookTitle: string; expiresAt: number },
): Promise<"sent" | "failed" | "unknown" | "rate_limited"> {
  if (!env.ADMISSION_SHARING) return "failed";
  try {
    const result = await env.ADMISSION_SHARING.sendShareInvitation({ ...input, notebookTitle: input.notebookTitle.slice(0, 200) || "Untitled notebook", expiresAt: new Date(input.expiresAt).toISOString() });
    if (result.status === "accepted") return "sent";
    if (result.status === "delivery_unknown") return "unknown";
    return result.code === "rate_limited" ? "rate_limited" : "failed";
  } catch {
    return "unknown";
  }
}

/** Splits pasted text into candidate addresses: commas, semicolons, spaces or new lines. */
export function splitEmails(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").join("\n") : typeof value === "string" ? value : "";
  return [...new Set(raw.split(/[\s,;]+/u).map((s) => s.replace(/^<|>$/gu, "").trim()).filter(Boolean))];
}
