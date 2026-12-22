// The API under /notebook/api (plan section 3, "API surface"). Every notebook route checks in D1
// first that the caller owns the notebook or that it is shared with them, then addresses the
// owner's Durable Object: anyone else gets a 404, never a 403. Conversations are private to the
// person who started them; renaming, deleting and sharing are the owner's alone.
import { Hono, type Context } from "hono";
import { ARTIFACT_KINDS, MATRIX_LIMITS, SOURCE_KINDS, type ArtifactKind, type JobState, type MatrixBody, type ShareSuggestion, type SourceKind, type StudyKind } from "../../../shared/types";
import { matrixColumns, matrixRow } from "../artifacts/matrix";
import { evidenceCost, evidenceFor, evidenceKey } from "../artifacts/evidence";
import { makeArtifact, type StudioInput } from "../artifacts/run";
import { FOCUS_MAX } from "../prompts/studio";
import { eventStream, runTurn, validQuestion } from "../chat";
import type { Env } from "../env";
import { AppError, errorShape } from "../errors";
import { fetchSource } from "../fetch-url";
import { boundedJson, catalog, chatModels, chatOnce, correlation, DEFAULT_VERIFIED_MODELS, firstAvailable, gatewayClient, modelControls, modelList, resolveChatModel } from "../gateway/client";
import { jsonFormat, SECTION_SUMMARY_SCHEMA, SOURCE_SUMMARY_SCHEMA } from "../gateway/formats";
import { EMBED_BATCH, embed } from "../gateway/embeddings";
import { cleanTitle, json, readJson, storeError, viaStore, type JsonObject } from "../http";
import type { Caller } from "../identity";
import { isId } from "../ids";
import { accessibleNotebook, addShares, contacts, copiedFrom, createNotebook, setCopiedFrom, usedBytes, originalBytes, evidenceBytes, deleteNotebookRow, hasShares, leaveNotebook, listNotebooks, listSharedNotebooks, notebooksWithEvidence, listSharedWith, rememberContacts, releaseUpload, forgetShareAuthor, recordShareAuthor, removeShare, sharePurgePlan, renameNotebook, setNotebookSettings, sharedWithClasses, type NotebookSettings, INVITE_TOKEN, newInviteToken, personShare, putInvitation, redeemInvitation, setDelivery, tokenHash, reserveUpload, setCounts, setOwnerIdentity, sharersWithMe, touchNotebook } from "../index-db";
import { handlesFor, INVITE_DAYS, sendInvitation, SHARE_LIMITS, sharingAvailable, sharingProfile, splitEmails, taughtClasses, type SharingProfile } from "../sharing";
import { ADMIN_LIMITS, limits as limitsOf, limitsFor, type Limits, DAY_MS, wholeContextLimit } from "../limits";
import { logChatTurn, logger } from "../logging";
import { validPages, type PageRange } from "../passages";
import { sectionSummaryMessages, sourceSummaryMessages } from "../prompts/chat";
import { bestYear, bylineAuthors, fileNameDetails, firstHeading, frontMatter, issueYear, jstorCover, metadataAuthors, printedTitle, stripChapterNumber } from "../bibliography";
import { cleanDoi, doiFromName, doiInText, lookupDoi, MAX_AUTHORS, TITLE_FROM } from "../crossref";
import { deleteNotebook } from "../retention";
import { notebookStub, originalKey, subjectHash } from "../store/address";
import { NEW_THREAD, type AuthoredKind, type ThreadViewer } from "../store/NotebookStore";
import { quantise } from "../store/search";
import { TRANSCRIBE } from "../../../shared/transcribe";
import { base64Of, boundedBytes, DEFAULT_TRANSCRIBE_MODELS, readSegments, readWav, whisperLanguage } from "../transcribe";

export interface Vars {
  caller: Caller;
  requestId: string;
  signal: AbortSignal;
}
type Ctx = Context<{ Bindings: Env; Variables: Vars }>;

const MAX_URL_CHARS = 2048;
const DESCRIPTION_MAX = 500;
const INSTRUCTIONS_MAX = 1000;
const OCR_OUTPUT_TOKENS = 4000;
const SUMMARY_INPUT_TOKENS = 6000;
const DEFAULT_OCR_MODELS = ["qwen3-vl-235b-a22b-instruct", "gemma-4-26b-a4b-it"];
// What an original may be, by the source kind it belongs to. A slide deck's original is not kept.
const ORIGINAL_TYPES: Record<string, "pdf" | "docx" | "image"> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "image/jpeg": "image",
};

const notFound = () => new AppError("not_found", "Not found.", 404);

const ownerOnly = () => new AppError("owner_only", "Only the notebook's owner can do that.", 403);

/**
 * The notebook named in the path, if the caller may use it. `subject` is the OWNER's (it addresses
 * the Durable Object, R2 and storage limit); `viewer` scopes conversations to the caller.
 */
async function owned(c: Ctx, options: { ownerOnly?: boolean } = {}) {
  return ownedId(c, c.req.param("id"), options);
}

/** The same access check for a notebook named some other way (the one a copy is filled from). */
async function ownedId(c: Ctx, id: string | undefined | null, options: { ownerOnly?: boolean } = {}) {
  if (!id || !isId(id)) throw notFound();
  const caller = c.get("caller").subject;
  // Owners and link members are found without Admission; only a notebook with email or class
  // shares asks for the caller's handles and classes.
  let access = await accessibleNotebook(c.env.DB, caller, id);
  let profile: SharingProfile | null = null;
  if (!access && (await hasShares(c.env.DB, id))) access = await accessibleNotebook(c.env.DB, caller, id, (profile = await sharingProfile(c.env, caller)));
  if (!access) throw notFound();
  if (options.ownerOnly && access.role !== "owner") throw ownerOnly();
  const subject = access.ownerSubject;
  const viewer = { author: await subjectHash(caller), owner: access.role === "owner" };
  // Every request from a member records which shares give them access (INSERT OR IGNORE), so
  // removing a share can tell whose private items may go. A link member's other shares are not
  // looked up (that would ask Admission on every request); the purge treats them as unknown.
  if (access.role === "member") await recordShareAuthor(c.env.DB, id, caller, viewer.author, profile);
  return { notebook: access.notebook, stub: notebookStub(c.env, subject, id), subject, role: access.role, viewer, settings: access.settings };
}

type Access = Awaited<ReturnType<typeof owned>>;


/**
 * Members may change or delete only what they added; the owner may change anything. Something that
 * does not exist is a 404 either way.
 */
async function mayChange(access: Access, kind: AuthoredKind, id: string): Promise<void> {
  const author = await access.stub.authorOf(kind, id);
  if (author === undefined) throw notFound();
  if (access.role === "owner") return;
  if (author !== access.viewer.author) throw new AppError("owner_only", "Only the notebook's owner, or the person who added it, can change or delete this.", 403);
}

/**
 * Notes and study aids: their author may edit, delete and show or hide them; the owner may also
 * delete (not edit) one shown to everyone. Anything else, including an item the caller cannot see,
 * is a 404, so a private item's existence is not revealed.
 */
async function mayChangeItem(access: Access, kind: "note" | "artifact", id: string, action: "edit" | "delete"): Promise<void> {
  const item = await access.stub.itemAccess(kind, id, access.viewer);
  if (!item) throw notFound();
  if (item.mine) return;
  if (action === "delete" && access.role === "owner" && item.shared) return;
  throw notFound();
}

/** The owner may always copy a notebook; a member only while the owner allows it. */
function mayCopy(access: Access): void {
  if (access.role !== "owner" && !access.settings.allow_copies) throw new AppError("owner_only", "The owner has turned off copying for this notebook.", 403);
}

/**
 * The notebook a copy is filled from, through the same access check as any notebook route: a 404
 * once the caller has lost access, a 403 once the owner has turned copying off.
 */
async function copyOrigin(c: Ctx, subject: string, id: string) {
  const fromId = await copiedFrom(c.env.DB, subject, id);
  if (!fromId) throw new AppError("invalid_request", "This notebook is not a copy in progress.", 409);
  const from = await ownedId(c, fromId);
  mayCopy(from);
  return from;
}

/** Members add sources only while the owner allows it; the owner always may. */
function mayAddSources(access: Access): void {
  if (access.role !== "owner" && !access.settings.members_can_add) throw new AppError("owner_only", "The owner has turned off adding sources to this notebook.", 403);
}

/** Plain text the owner writes for the notebook: at most `max` characters; empty clears it (null). */
function ownerText(value: unknown, max: number, what: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new AppError("invalid_request", `${what} must be text.`, 400);
  const text = value.replace(/\r\n?/gu, "\n").trim();
  if (text.length > max) throw new AppError("invalid_request", `Keep the ${what.toLowerCase()} under ${max.toLocaleString("en-US")} characters.`, 400);
  return text || null;
}

function optionalShared(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new AppError("invalid_request", "shared must be true or false.", 400);
  return value;
}

/** Makes a fresh invitation link for a person share and asks Admission to email it. */
async function invite(c: Ctx, notebook: { id: string; title: string }, ownerSubject: string, shareId: string, email: string, now: number) {
  const token = newInviteToken();
  const hash = await tokenHash(token);
  const expiresAt = now + INVITE_DAYS * DAY_MS;
  await putInvitation(c.env.DB, shareId, notebook.id, hash, now, expiresAt);
  const outcome = await sendInvitation(c.env, { sharerSubject: ownerSubject, email, token, requestId: crypto.randomUUID(), notebookTitle: notebook.title, expiresAt });
  await setDelivery(c.env.DB, shareId, hash, outcome === "rate_limited" ? "failed" : outcome);
  return outcome;
}

async function reread(c: Ctx, id: string) {
  const caller = c.get("caller").subject;
  const access = (await accessibleNotebook(c.env.DB, caller, id)) ?? (await accessibleNotebook(c.env.DB, caller, id, await sharingProfile(c.env, caller)));
  if (!access) throw notFound();
  return access.notebook;
}

async function refreshCounts(c: Ctx, subject: string, id: string, stub: ReturnType<typeof notebookStub>) {
  await setCounts(c.env.DB, subject, id, await stub.stats());
}

/**
 * Frees study-aid evidence until `need` more bytes fit the owner's limit, members' focused rows
 * before shared ones, least recently used first, and only the bytes needed. Evidence is a cache and
 * counts toward storage, but never keeps an original out. Nothing is freed when the bytes could not
 * fit anyway: when the owner's originals alone leave no room, or, with `only` (a member's upload,
 * which may touch only the notebook it goes to), when that notebook's evidence is too little.
 * Returns whether the bytes fit now.
 */
async function makeRoom(c: Ctx, subject: string, need: number, limit: number, only?: string): Promise<boolean> {
  const now = Date.now();
  let short = (await usedBytes(c.env.DB, subject, now)) + need - limit;
  if (short <= 0) return true;
  if ((await originalBytes(c.env.DB, subject, now)) + need > limit) return false;
  if (only !== undefined && (await evidenceBytes(c.env.DB, subject, only)) < short) return false;
  const ids = only !== undefined ? [only] : await notebooksWithEvidence(c.env.DB, subject);
  // Every notebook asked is recounted afterwards, freed or not, so a count left stale by a
  // concurrent request cannot keep refusing uploads; one store that cannot be reached is skipped.
  const asked = new Set<string>();
  for (const membersOnly of [true, false]) {
    for (const id of ids) {
      if (short <= 0) break;
      asked.add(id);
      try {
        short -= await viaStore(notebookStub(c.env, subject, id).trimEvidence(short, membersOnly));
      } catch {
        // Skipped: its evidence stays, and another notebook may free enough.
      }
    }
  }
  for (const id of asked) {
    try {
      await refreshCounts(c, subject, id, notebookStub(c.env, subject, id));
    } catch {
      // Recounted by its next write.
    }
  }
  return (await usedBytes(c.env.DB, subject, Date.now())) + need <= limit;
}

function sourceId(c: Ctx, name = "sid"): string {
  const id = c.req.param(name);
  if (!isId(id)) throw notFound();
  return id;
}

/** Ticked source IDs: at most as many as the largest notebook holds (an admin's); the store ignores IDs not in this notebook. */
function optionalSourceIds(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > ADMIN_LIMITS.sources || !value.every((v) => typeof v === "string" && isId(v))) throw new AppError("invalid_request", "The list of sources could not be read.", 400);
  return value as string[];
}

function optionalLanguage(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/u.test(value)) throw new AppError("invalid_request", "The language could not be read.", 400);
  return value;
}

/** A person's focus for a study aid: optional, plain text, at most FOCUS_MAX characters. */
function studyKind(value: unknown): StudyKind {
  if (typeof value !== "string" || value === "matrix" || !ARTIFACT_KINDS.includes(value as ArtifactKind)) throw new AppError("invalid_request", "Choose a summary, study guide, FAQ, timeline, quiz, flashcards or discussion questions.", 400);
  return value as StudyKind;
}

function optionalFocus(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new AppError("invalid_request", "The focus could not be read.", 400);
  const focus = value.replace(/\s+/gu, " ").trim();
  if (focus.length > FOCUS_MAX) throw new AppError("invalid_request", `Keep the focus under ${FOCUS_MAX} characters.`, 400);
  return focus || null;
}

/** What a study aid, or one source's evidence for it, is made with. */
async function studioInput(c: Ctx, access: Pick<Access, "stub" | "viewer">, body: JsonObject, kind: StudyKind, sourceIds: string[] | undefined): Promise<StudioInput> {
  const { stub, viewer } = access;
  return {
    env: c.env,
    stub,
    credential: c.get("caller").gatewayCredential,
    kind,
    ...(sourceIds ? { sourceIds } : {}),
    language: optionalLanguage(body.language),
    focus: optionalFocus(body.focus),
    author: await subjectHash(c.get("caller").subject),
    viewer,
    model: await resolveChatModel(c.env, typeof body.model === "string" ? body.model : undefined),
    requestId: c.get("requestId"),
    signal: c.get("signal"),
    wholeTokens: limitsOf(c.env).studioWholeTokens,
    embeddingModel: (await stub.embeddingModel()) ?? embeddingModelOf(c.env),
  };
}

function ocrModels(env: Env): string[] {
  const configured = (env.OCR_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return configured.length ? configured : DEFAULT_OCR_MODELS;
}

function transcribeModels(env: Env): string[] {
  const configured = (env.TRANSCRIBE_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return configured.length ? configured : DEFAULT_TRANSCRIBE_MODELS;
}

const embeddingModelOf = (env: Env) => env.EMBEDDING_MODEL || "bge-m3";

export function apiRoutes(): Hono<{ Bindings: Env; Variables: Vars }> {
  const api = new Hono<{ Bindings: Env; Variables: Vars }>();

  api.get("/session", (c) => json({ authenticated: true }));

  api.get("/quota", async (c) => json(await gatewayClient(c.env).getQuota(c.get("caller").gatewayCredential, { signal: c.get("signal") })));

  api.get("/models", async (c) => {
    const { rows } = await catalog(c.env);
    const models = chatModels(rows, modelList(c.env.CHAT_MODELS_VERIFIED, DEFAULT_VERIFIED_MODELS)).map((row) => ({ id: row.id, name: row.name, recommended: row.recommended, context_length: row.context_length ?? null }));
    let fallback: string | null = null;
    try {
      fallback = (await resolveChatModel(c.env, undefined)).id;
    } catch {
      fallback = null;
    }
    return json({ models, default: fallback });
  });

  // ---- Notebooks ----

  api.get("/notebooks", async (c) => {
    const { subject } = c.get("caller");
    const l = limitsFor(c.env, subject);
    const [notebooks, shared] = await Promise.all([listNotebooks(c.env.DB, subject), sharingProfile(c.env, subject).then((profile) => listSharedNotebooks(c.env.DB, subject, profile))]);
    return json({ notebooks, shared, limits: { notebooks: l.notebooks, sources: l.sources, retention_days: l.retentionDays, retention_warn_days: l.retentionWarnDays, stored_bytes: l.storedBytes } });
  });

  api.post("/notebooks", async (c) => {
    const l = limitsOf(c.env);
    const body = await readJson(c.req.raw, 64 * 1024);
    const title = cleanTitle(body.title, 200, "Untitled notebook");
    const { subject } = c.get("caller");
    const notebook = await createNotebook(c.env.DB, subject, title, l.notebooks, l.retentionDays);
    if (!notebook) throw new AppError("limit_reached", `You can keep ${l.notebooks} notebooks. Delete one to start another.`, 409);
    try {
      await notebookStub(c.env, subject, notebook.id).init(subject, embeddingModelOf(c.env));
    } catch (error) {
      await deleteNotebookRow(c.env.DB, subject, notebook.id);
      throw error;
    }
    return json({ notebook }, 201);
  });

  api.get("/notebooks/:id", async (c) => {
    const access = await owned(c);
    const { notebook, stub, viewer, settings, subject } = access;
    const [sources, threads] = await Promise.all([stub.listSources(viewer), stub.listThreads(viewer)]);
    return json({ notebook, sources, threads, settings, limits: { sources: limitsFor(c.env, subject).sources } });
  });

  /** The owner sees how many private notes and study aids members have made (never what they say). */
  api.get("/notebooks/:id/member-items", async (c) => {
    const { stub } = await owned(c, { ownerOnly: true });
    return json({ private: await stub.memberPrivateItems() });
  });

  /** The owner deletes members' private notes and study aids, for example to free their limits. */
  api.delete("/notebooks/:id/member-items", async (c) => {
    const { stub, subject, notebook } = await owned(c, { ownerOnly: true });
    const deleted = await stub.deleteMemberPrivateItems();
    await refreshCounts(c, subject, notebook.id, stub);
    return json({ deleted });
  });

  /** The owner renames the notebook or changes its settings; each field is optional. */
  api.patch("/notebooks/:id", async (c) => {
    const { subject, notebook } = await owned(c, { ownerOnly: true });
    const body = await readJson(c.req.raw, 64 * 1024);
    if (body.title !== undefined) await renameNotebook(c.env.DB, subject, notebook.id, cleanTitle(body.title, 200));
    const settings: Partial<NotebookSettings> = {};
    if (body.members_can_add !== undefined) {
      if (typeof body.members_can_add !== "boolean") throw new AppError("invalid_request", "members_can_add must be true or false.", 400);
      settings.members_can_add = body.members_can_add;
    }
    if (body.description !== undefined) settings.description = ownerText(body.description, DESCRIPTION_MAX, "Description");
    if (body.instructions !== undefined) settings.instructions = ownerText(body.instructions, INSTRUCTIONS_MAX, "Instructions");
    if (body.answer_mode !== undefined) {
      if (body.answer_mode !== "standard" && body.answer_mode !== "tutor") throw new AppError("invalid_request", "answer_mode must be standard or tutor.", 400);
      settings.answer_mode = body.answer_mode;
    }
    if (body.allow_copies !== undefined) {
      if (typeof body.allow_copies !== "boolean") throw new AppError("invalid_request", "allow_copies must be true or false.", 400);
      settings.allow_copies = body.allow_copies;
    }
    await setNotebookSettings(c.env.DB, subject, notebook.id, settings);
    await touchNotebook(c.env.DB, subject, notebook.id, limitsOf(c.env).retentionDays);
    const access = await accessibleNotebook(c.env.DB, subject, notebook.id);
    if (!access) throw notFound();
    return json({ notebook: access.notebook, settings: access.settings });
  });

  api.delete("/notebooks/:id", async (c) => {
    const { subject, notebook } = await owned(c, { ownerOnly: true });
    await deleteNotebook(c.env, subject, notebook.id);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  api.post("/notebooks/:id/keep", async (c) => {
    const { subject, notebook } = await owned(c);
    await touchNotebook(c.env.DB, subject, notebook.id, limitsOf(c.env).retentionDays);
    return json({ notebook: await reread(c, notebook.id) });
  });

  // ---- Copies (phase 11) ----

  /**
   * Starts a personal copy: a new notebook of the caller's, titled "Copy of …", to be filled with
   * the ready sources' text and index one part at a time. The owner may always copy; a member only
   * while the owner allows it. No model call.
   */
  api.post("/notebooks/:id/copy", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    mayCopy(access);
    const caller = c.get("caller").subject;
    const sources = (await access.stub.listSources(access.viewer)).filter((s) => s.status === "ready");
    if (!sources.length) throw new AppError("no_sources", "This notebook has no ready sources to copy.", 409);
    // A copy counts its text and vectors against the copier's storage once each source is copied;
    // the text alone must already fit what is left.
    const text = sources.reduce((sum, s) => sum + s.char_count, 0);
    if (!(await makeRoom(c, caller, text, l.storedBytes))) throw new AppError("limit_reached", "There is not enough room left in your 500 MB for a copy of these sources.", 409);
    const notebook = await createNotebook(c.env.DB, caller, cleanTitle(`Copy of ${access.notebook.title}`, 200), l.notebooks, l.retentionDays);
    if (!notebook) throw new AppError("limit_reached", `You can keep ${l.notebooks} notebooks. Delete one to make a copy.`, 409);
    try {
      await setCopiedFrom(c.env.DB, caller, notebook.id, access.notebook.id);
      await notebookStub(c.env, caller, notebook.id).init(caller, (await access.stub.embeddingModel()) ?? embeddingModelOf(c.env));
    } catch (error) {
      await deleteNotebookRow(c.env.DB, caller, notebook.id);
      throw error;
    }
    logger(c.env).emit("notebook.copy", { request_id: c.get("requestId"), error_type: `started_s${sources.length}` });
    return json({ notebook: { ...notebook, copying: true }, sources: sources.map((s) => ({ n: s.n, title: s.title })) }, 201);
  });

  /** What a copy in progress still needs: the original's ready sources, and those already copied. */
  api.get("/notebooks/:id/copy", async (c) => {
    const { subject, notebook, stub } = await owned(c, { ownerOnly: true });
    const from = await copyOrigin(c, subject, notebook.id);
    const sources = (await from.stub.listSources(from.viewer)).filter((s) => s.status === "ready").map((s) => ({ n: s.n, title: s.title }));
    return json({ sources, done: await stub.copiedNumbers() });
  });

  /** Copies one part of one source into the copy, checking again that the caller may still copy. */
  api.post("/notebooks/:id/copy/step", async (c) => {
    const { subject, notebook, stub } = await owned(c, { ownerOnly: true });
    const body = await readJson(c.req.raw, 1024);
    const n = body.n;
    const part = body.part;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || typeof part !== "number" || !Number.isInteger(part) || part < 0) throw new AppError("invalid_request", "Say which source and part to copy.", 400);
    const from = await copyOrigin(c, subject, notebook.id);
    const exported = await from.stub.exportSource(n, part);
    if (!exported) throw new AppError("source_gone", "This source is no longer in the original notebook.", 404);
    const { done } = await viaStore(stub.importSource(exported));
    return json({ n, part, parts: exported.parts, done });
  });

  /** Ends a copy: it becomes an ordinary notebook, and its counts are brought up to date. */
  api.post("/notebooks/:id/copy/finish", async (c) => {
    const { subject, notebook, stub } = await owned(c, { ownerOnly: true });
    if (!(await copiedFrom(c.env.DB, subject, notebook.id))) throw new AppError("invalid_request", "This notebook is not a copy in progress.", 409);
    const removed = await stub.finishCopy();
    await setCopiedFrom(c.env.DB, subject, notebook.id, null);
    await refreshCounts(c, subject, notebook.id, stub);
    await touchNotebook(c.env.DB, subject, notebook.id, limitsOf(c.env).retentionDays);
    logger(c.env).emit("notebook.copy", { request_id: c.get("requestId"), error_type: `finished_r${removed}` });
    return json({ notebook: await reread(c, notebook.id) });
  });

  // ---- Sharing ----

  api.get("/notebooks/:id/sharing", async (c) => {
    const { notebook } = await owned(c, { ownerOnly: true });
    return json({ shared_with: await listSharedWith(c.env.DB, notebook.id), limits: SHARE_LIMITS, available: sharingAvailable(c.env) });
  });

  /** What the Share dialog offers: people shared with before, people who shared with you, and classes you teach. */
  api.get("/sharing/options", async (c) => {
    const { subject } = c.get("caller");
    if (!sharingAvailable(c.env)) return json({ available: false, suggestions: [], classes: [] });
    const profile = await sharingProfile(c.env, subject);
    const [mine, sharers, classes] = await Promise.all([contacts(c.env.DB, subject), sharersWithMe(c.env.DB, subject, profile), taughtClasses(c.env, subject)]);
    const seen = new Set<string>(profile.handles);
    const suggestions: ShareSuggestion[] = [];
    for (const contact of mine) {
      if (seen.has(contact.handle)) continue;
      seen.add(contact.handle);
      suggestions.push({ ref: `c:${contact.handle}`, label: contact.email, detail: null });
    }
    for (const sharer of sharers) {
      if (seen.has(sharer.ownerHandle)) continue;
      seen.add(sharer.ownerHandle);
      suggestions.push({ ref: `n:${sharer.notebookId}`, label: sharer.ownerName ?? "The person who shared a notebook with you", detail: `shared “${sharer.title}” with you` });
    }
    return json({ available: true, suggestions, classes: classes.map((k) => ({ id: k.classId, title: k.title, term: k.termLabel, student_count: k.studentCount })) });
  });

  /**
   * Shares with people by email (typed or pasted), by suggestion, or with classes the owner teaches.
   * The answer is the same whether or not someone has CAIL access yet: they see the notebook once
   * they sign in with that email.
   */
  api.post("/notebooks/:id/shares", async (c) => {
    const { notebook, subject } = await owned(c, { ownerOnly: true });
    if (!sharingAvailable(c.env)) throw new AppError("sharing_unavailable", "Sharing by email or class is not available right now. Try again in a minute.", 503, true);
    const body = await readJson(c.req.raw, 64 * 1024);
    const emails = splitEmails(body.emails);
    if (emails.length > SHARE_LIMITS.emailsPerRequest) throw new AppError("invalid_request", `Add up to ${SHARE_LIMITS.emailsPerRequest} addresses at a time.`, 400);
    const refs = Array.isArray(body.refs) ? body.refs.filter((r): r is string => typeof r === "string").slice(0, 50) : [];
    const classIds = Array.isArray(body.classIds) ? body.classIds.filter((r): r is string => typeof r === "string").slice(0, SHARE_LIMITS.classes) : [];
    if (!emails.length && !refs.length && !classIds.length) throw new AppError("invalid_request", "Add at least one email address or class.", 400);

    const profile = await sharingProfile(c.env, subject);
    const own = new Set(profile.handles);
    // `email` is set for people the owner named by address; those get an emailed invitation.
    const people: Array<{ target: string; label: string; email?: string }> = [];
    const remembered: Array<{ handle: string; email: string }> = [];
    let invalid: string[] = [];
    let yourself = 0;
    // Only CUNY addresses: CUNY Login is the only way in, so anything else is a typo or a personal address.
    const cuny = emails.filter((e) => /@(?:[a-z0-9-]+\.)*cuny\.edu$/iu.test(e.replace(/^mailto:/iu, "").trim()));
    invalid = emails.filter((e) => !cuny.includes(e));
    if (cuny.length) {
      const resolved = await handlesFor(c.env, cuny);
      invalid = [...invalid, ...resolved.invalid];
      for (const { email, handle } of resolved.valid) {
        if (own.has(handle)) yourself++;
        else {
          people.push({ target: handle, label: email, email });
          remembered.push({ handle, email });
        }
      }
    }
    if (refs.length) {
      const known = new Map<string, { target: string; label: string; email?: string }>((await contacts(c.env.DB, subject)).map((k) => [`c:${k.handle}`, { target: k.handle, label: k.email, email: k.email }]));
      for (const sharer of await sharersWithMe(c.env.DB, subject, profile)) known.set(`n:${sharer.notebookId}`, { target: sharer.ownerHandle, label: sharer.ownerName ?? "Shared back" });
      for (const ref of refs) {
        const entry = known.get(ref);
        if (!entry) throw new AppError("invalid_request", "One of the suggestions is no longer available. Reopen Share and try again.", 400);
        if (own.has(entry.target)) yourself++;
        else people.push(entry);
      }
    }
    let classes: Array<{ target: string; label: string }> = [];
    if (classIds.length) {
      const taught = new Map((await taughtClasses(c.env, subject, true)).map((k) => [k.classId, k]));
      classes = classIds.map((id) => {
        const k = taught.get(id);
        if (!k) throw new AppError("invalid_request", "You can share only with classes you teach.", 400);
        return { target: k.classId, label: k.termLabel ? `${k.title} (${k.termLabel})` : k.title };
      });
    }
    const now = Date.now();
    const personResult = await addShares(c.env.DB, notebook.id, "person", people, SHARE_LIMITS.people, now);
    const classResult = await addShares(c.env.DB, notebook.id, "class", classes, SHARE_LIMITS.classes, now);
    await rememberContacts(c.env.DB, subject, remembered, now);
    await setOwnerIdentity(c.env.DB, notebook.id, subject, profile);
    // Everyone named by address gets an invitation email, whether or not they have CAIL access, and
    // again when the owner shares with them again (until they have joined).
    const mail = { sent: 0, failed: 0, rate_limited: 0 };
    for (const [index, person] of people.entries()) {
      const shareId = personResult[index]?.id;
      if (!person.email || !shareId) continue;
      const outcome = await invite(c, notebook, subject, shareId, person.email, now);
      if (outcome === "sent" || outcome === "unknown") mail.sent++;
      else if (outcome === "rate_limited") mail.rate_limited++;
      else if (outcome === "failed") mail.failed++;
    }
    const all = [...personResult, ...classResult];
    return json({
      added: all.filter((r) => r.added).length,
      invalid,
      yourself,
      full: all.filter((r) => r.id === null).length,
      emailed: mail,
      shared_with: await listSharedWith(c.env.DB, notebook.id),
    });
  });

  /** Sends a person's invitation email again, with a fresh link. */
  api.post("/notebooks/:id/shares/:sid/resend", async (c) => {
    const { notebook, subject } = await owned(c, { ownerOnly: true });
    const share = await personShare(c.env.DB, notebook.id, sourceId(c, "sid"));
    if (!share) throw notFound();
    if (share.joined) throw new AppError("invalid_request", "This person has already opened the notebook.", 400);
    if (!share.label.includes("@")) throw new AppError("invalid_request", "This person was added without an email address, so there is nothing to resend.", 400);
    const outcome = await invite(c, notebook, subject, share.id, share.label, Date.now());
    if (outcome === "rate_limited") throw new AppError("rate_limited", "Too many invitations were sent recently. Try again later.", 429, true);
    if (outcome === "failed") throw new AppError("sharing_unavailable", "The invitation email could not be sent. Try again in a minute.", 503, true);
    return json({ shared_with: await listSharedWith(c.env.DB, notebook.id) });
  });

  /** Opens a notebook from an emailed invitation. */
  api.post("/invites/redeem", async (c) => {
    const body = await readJson(c.req.raw, 4096);
    const token = typeof body.token === "string" ? body.token : "";
    const gone = () => new AppError("invite_invalid", "This invitation has already been used, was withdrawn, or has expired. Ask the person who shared it to send it again.", 404);
    if (!INVITE_TOKEN.test(token)) throw gone();
    const caller = c.get("caller").subject;
    const result = await redeemInvitation(c.env.DB, token, caller, await sharingProfile(c.env, caller));
    if (!result.ok) throw gone();
    return json({ notebook: await reread(c, result.notebookId) });
  });

  /** Stops sharing with one person, class or older link member. */
  api.delete("/notebooks/:id/shares/:sid", async (c) => {
    const { notebook, stub, subject } = await owned(c, { ownerOnly: true });
    const shareId = sourceId(c, "sid");
    const plan = await sharePurgePlan(c.env.DB, notebook.id, shareId);
    if (!plan.exists) throw notFound();
    // Members certain to lose access with this share: their private items and conversations go
    // first, so a failure leaves the share (and its records) to be removed again. Anyone who might
    // keep access another way keeps theirs until the owner clears members' private items.
    for (const author of plan.authors) await stub.deleteAuthored(author);
    if (plan.authors.length) await refreshCounts(c, subject, notebook.id, stub);
    if (!(await removeShare(c.env.DB, notebook.id, shareId))) throw notFound();
    for (const author of plan.authors) await forgetShareAuthor(c.env.DB, notebook.id, author);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  /** Someone leaves a notebook shared with them (the owner deletes instead). */
  api.delete("/notebooks/:id/membership", async (c) => {
    const { notebook, role, stub, viewer, subject } = await owned(c);
    if (role === "owner") throw new AppError("invalid_request", "You own this notebook. Delete it instead of leaving.", 400);
    const caller = c.get("caller").subject;
    const profile = await sharingProfile(c.env, caller);
    // Shared with a class the person is in: leaving would not remove it, so change nothing.
    if (await sharedWithClasses(c.env.DB, notebook.id, profile.classIds)) {
      throw new AppError("shared_with_class", "You have this notebook through a class you are in. Ask its owner to stop sharing it with the class.", 409);
    }
    await leaveNotebook(c.env.DB, notebook.id, caller, profile);
    // Their private notes, private study aids, conversations and focused evidence go with them.
    await stub.deleteAuthored(viewer.author);
    await refreshCounts(c, subject, notebook.id, stub);
    await forgetShareAuthor(c.env.DB, notebook.id, viewer.author);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  // ---- Sources ----

  api.get("/notebooks/:id/sources", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ sources: await stub.listSources(viewer) });
  });

  api.post("/notebooks/:id/sources", async (c) => {
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const l = limitsFor(c.env, subject);
    mayAddSources(access);
    const body = await readJson(c.req.raw, l.jsonBytes);
    const source = await addSourceFrom(c, l, stub, body, access.viewer);
    await refreshCounts(c, subject, notebook.id, stub);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ source }, 201);
  });

  api.post("/notebooks/:id/sources/from-url", async (c) => {
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const l = limitsFor(c.env, subject);
    mayAddSources(access);
    const body = await readJson(c.req.raw, 16 * 1024);
    if (typeof body.url !== "string" || !body.url.trim() || body.url.length > MAX_URL_CHARS) throw new AppError("invalid_request", "Give a web address.", 400);
    const fetched = await fetchSource(body.url, fetch, c.get("signal"));
    if (fetched.kind === "pdf") {
      // The page reads PDFs itself (pdf.js), as for uploads.
      return new Response(fetched.body, { status: 200, headers: { "content-type": "application/pdf", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-notebook-source-url": fetched.url } });
    }
    const source = await withinSources(l, stub.addSource({ kind: "url", title: cleanTitle(fetched.title, 300, fetched.url), origin: fetched.url, language: fetched.language, text: fetched.text, pages: [] }, { sources: l.sources, passages: l.passages, sourceChars: l.sourceChars }, access.viewer));
    await refreshCounts(c, subject, notebook.id, stub);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ source }, 201);
  });

  // Identifies a source just added: by its DOI (in its file name or first two pages) through Crossref,
  // and by what its first pages print (an issue line, a JSTOR cover, a book's copyright page) and its
  // PDF metadata, the Author field kept only when the page prints those names (bibliography.ts).
  // Changes the title only while it is still automatic; authors and year fill only what is empty.
  api.post("/notebooks/:id/sources/:sid/identify", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChange(access, "source", sourceId(c));
    const body = await readJson(c.req.raw, 8 * 1024);
    const started = Date.now();
    const known = await viaStore(stub.identity(sourceId(c)));
    let found = "none";
    if (known.title_auto > 0 && !known.doi) {
      const doi = doiFromName(known.title) ?? doiInText(known.head);
      const work = doi ? await lookupDoi(doi, { mailto: c.env.CROSSREF_MAILTO, signal: c.get("signal") }) : null;
      const cover = jstorCover(known.head);
      const book = frontMatter(known.front);
      // A Title field the first pages do not print is a template's leftover, not this document's.
      const fieldTitle = typeof body.metadata_title === "string" ? statedTitle(body.metadata_title) : null;
      const metaTitle = fieldTitle && printedTitle(fieldTitle, known.head) ? fieldTitle : null;
      const metaAuthors = typeof body.metadata_author === "string" ? metadataAuthors(body.metadata_author, known.front) : null;
      const authors = work?.authors.length ? work.authors : cover?.authors.length ? cover.authors : metaAuthors?.length ? metaAuthors : (book?.authors ?? []);
      const year = bestYear({ crossrefPrint: work?.yearPrint, issue: issueYear(known.head), jstor: cover?.year, copyright: book?.year, crossrefOther: work?.yearOther });
      // Without a printed metadata title, the first heading the page marked (a how-to guide's title).
      const heading = !work && !metaTitle ? firstHeading(known.head) : null;
      const title = work ? work.title : metaTitle ? stripChapterNumber(metaTitle) : heading;
      // A title taken earlier from metadata the pages do not print may be replaced at the same rank.
      const stale = known.title_auto === TITLE_FROM.metadata && !printedTitle(known.title, known.head);
      found = work ? "crossref" : cover ? "cover" : book?.year || book?.authors.length ? "front" : metaTitle || metaAuthors ? "metadata" : heading ? "heading" : year ? "issue" : "none";
      if (title || authors.length || year || work)
        await viaStore(stub.identify(sourceId(c), { title, from: work ? TITLE_FROM.crossref : TITLE_FROM.metadata, stale, authors, year, doi: work?.doi ?? null }));
    }
    logger(c.env).emit("notebook.source.identify", { request_id: c.get("requestId"), duration_ms: Date.now() - started, error_type: found });
    return json({ source: await viaStore(stub.getSource(sourceId(c), access.viewer)) });
  });

  api.get("/notebooks/:id/sources/:sid", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ source: await viaStore(stub.getSource(sourceId(c), viewer)) });
  });

  api.patch("/notebooks/:id/sources/:sid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChange(access, "source", sourceId(c));
    const body = await readJson(c.req.raw, 16 * 1024);
    const patch: { title?: string; included?: boolean; authors?: string[]; year?: string | null } = {};
    if (body.title !== undefined) patch.title = cleanTitle(body.title, 300);
    if (body.authors !== undefined || body.year !== undefined) {
      const details = bibliographic(body.authors ?? [], body.year === "" ? null : body.year ?? null);
      if (!details) throw new AppError("invalid_request", "Give up to 50 authors of up to 100 characters each, and a four-digit year or none.", 400);
      if (body.authors !== undefined) patch.authors = details.authors;
      if (body.year !== undefined) patch.year = details.year;
    }
    if (body.included !== undefined) {
      if (typeof body.included !== "boolean") throw new AppError("invalid_request", "included must be true or false.", 400);
      patch.included = body.included;
    }
    return json({ source: await viaStore(stub.updateSource(sourceId(c), patch, access.viewer)) });
  });

  // Exact words across the sources, no model call. Does not move the retention clock.
  api.get("/notebooks/:id/find", async (c) => {
    const started = Date.now();
    const { stub } = await owned(c);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1 || q.length > 200) throw new AppError("invalid_request", "Type between 1 and 200 characters to find.", 400);
    const result = await viaStore(stub.find({ query: q }));
    logger(c.env).emit("notebook.find", { request_id: c.get("requestId"), duration_ms: Date.now() - started, error_type: `h${result.total}_a${result.matched === "all" ? 1 : 0}` });
    return json(result);
  });

  // Writes the summary, topics and suggested questions again (sources added before questions existed
  // have none). The page drives the job with the same step loop as indexing.
  api.post("/notebooks/:id/sources/:sid/resummarise", async (c) => {
    const access = await owned(c);
    await mayChange(access, "source", sourceId(c));
    return json({ source: await viaStore(access.stub.resummarise(sourceId(c), access.viewer)) });
  });

  api.delete("/notebooks/:id/sources/:sid", async (c) => {
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    await mayChange(access, "source", sourceId(c));
    const { r2_key } = await viaStore(stub.deleteSource(sourceId(c)));
    if (r2_key) await c.env.FILES.delete(r2_key);
    await refreshCounts(c, subject, notebook.id, stub);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  api.get("/notebooks/:id/sources/:sid/text", async (c) => {
    const { stub } = await owned(c);
    const int = (name: string) => {
      const value = c.req.query(name);
      if (value === undefined || value === "") return undefined;
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 0) throw new AppError("invalid_request", `${name} must be a whole number.`, 400);
      return n;
    };
    const from = int("from");
    const to = int("to");
    const around = int("around");
    // "at": seconds into a transcript; the window opens at the section that covers that time.
    const at = int("at");
    return json(await viaStore(stub.textWindow(sourceId(c), { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}), ...(around !== undefined ? { around } : {}), ...(at !== undefined ? { at } : {}) })));
  });

  api.put("/notebooks/:id/sources/:sid/original", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub, role } = access;
    const sid = sourceId(c);
    mayAddSources(access);
    await mayChange(access, "source", sid);
    const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const kind = ORIGINAL_TYPES[type];
    if (!kind) throw new AppError("invalid_request", "Only PDF, Word (.docx) and scaled image originals are kept.", 415);
    const length = Number(c.req.header("content-length"));
    if (!Number.isSafeInteger(length) || length <= 0) throw new AppError("length_required", "The upload must declare its size.", 411);
    const max = kind === "pdf" ? l.pdfBytes : kind === "docx" ? l.docxBytes : l.ocrBytes;
    if (length > max) throw new AppError("body_too_large", kind === "pdf" ? "PDFs can be up to 50 MB." : kind === "docx" ? "Word files can be up to 20 MB." : "The scaled image is too large to keep.", 413);
    const target = await viaStore(stub.getSource(sid));
    // An image is kept only as the original of an image source.
    if ((kind === "image") !== (target.kind === "image")) throw new AppError("invalid_request", "This original does not match the kind of source.", 415);
    const body = c.req.raw.body;
    if (!body) throw new AppError("invalid_request", "The upload was empty.", 400);
    // Hold the bytes first (atomically, in D1) so concurrent uploads cannot together pass the limit.
    const reservation = crypto.randomUUID();
    let reserved = await reserveUpload(c.env.DB, { id: reservation, subject, notebookId: notebook.id, bytes: length, limit: l.storedBytes, now: Date.now() });
    // Short of room: evidence gives way, and the upload is refused only if originals alone fill it.
    // The owner may free evidence in any notebook of theirs; a member only in this one.
    if (!reserved && (await makeRoom(c, subject, length, l.storedBytes, role === "owner" ? undefined : notebook.id))) reserved = await reserveUpload(c.env.DB, { id: reservation, subject, notebookId: notebook.id, bytes: length, limit: l.storedBytes, now: Date.now() });
    if (!reserved) throw new AppError("limit_reached", role === "owner" ? "Your stored files have reached 500 MB. Delete a notebook or source to make room." : "The notebook owner's stored files have reached 500 MB, so nothing more can be added.", 409);
    const key = await originalKey(subject, notebook.id, sid);
    let source: Awaited<ReturnType<typeof stub.setOriginal>>;
    try {
      // R2 needs a declared length: the stream is passed through a FixedLengthStream of that length,
      // which also refuses a body longer or shorter than declared.
      const fixed = new FixedLengthStream(length);
      const piping = body.pipeTo(fixed.writable);
      try {
        await Promise.all([c.env.FILES.put(key, fixed.readable, { httpMetadata: { contentType: type } }), piping]);
        source = await viaStore(stub.setOriginal(sid, key, length, type, access.viewer));
      } catch (error) {
        await c.env.FILES.delete(key).catch(() => undefined);
        if (error instanceof AppError) throw error;
        throw new AppError("invalid_request", "The upload did not arrive whole. Try again.", 400);
      }
      await refreshCounts(c, subject, notebook.id, stub);
    } finally {
      // Released only after the stored bytes are counted, so the upload is never uncounted.
      await releaseUpload(c.env.DB, reservation, Date.now());
    }
    return json({ source }, 201);
  });

  api.get("/notebooks/:id/sources/:sid/original", async (c) => {
    const { stub } = await owned(c);
    const original = await viaStore(stub.original(sourceId(c)));
    if (!original) throw notFound();
    const object = await c.env.FILES.get(original.r2_key);
    if (!object) throw notFound();
    return new Response(object.body, {
      headers: { "content-type": original.type, "content-length": String(object.size), "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-disposition": "inline" },
    });
  });

  // ---- Indexing ----

  api.post("/notebooks/:id/jobs/:jid/step", async (c) => {
    const started = Date.now();
    const access = await owned(c);
    const { subject, notebook, stub, viewer } = access;
    const jobId = sourceId(c, "jid");
    const body = c.req.header("content-type")?.startsWith("application/json") ? await readJson(c.req.raw, 4096) : {};
    const credential = c.get("caller").gatewayCredential;
    const signal = c.get("signal");
    const requestId = c.get("requestId");
    let job: JobState = await viaStore(stub.job(jobId));
    // Only the person who added the source, or the owner, drives its indexing (on their allowance).
    await mayChange(access, "source", job.source_id);
    if (typeof body.cursor === "number" && body.cursor !== job.cursor) return json({ job, source: await viaStore(stub.getSource(job.source_id, viewer)) });
    let embedded = 0;
    if (job.state === "embedding") {
      const batch = await viaStore(stub.nextBatch(jobId));
      job = batch.job;
      if (batch.passages.length) {
        const model = (await stub.embeddingModel()) ?? embeddingModelOf(c.env);
        const groups: Array<typeof batch.passages> = [];
        for (let at = 0; at < batch.passages.length; at += EMBED_BATCH) groups.push(batch.passages.slice(at, at + EMBED_BATCH));
        const vectors = await Promise.all(groups.map((group) => embed(c.env, model, group.map((p) => p.text), credential, signal, requestId)));
        const rows = groups.flatMap((group, g) => group.map((p, i) => ({ id: p.id, vector: new Uint8Array(quantise(vectors[g]?.[i] ?? []).buffer) })));
        job = await viaStore(stub.storeVectors(jobId, job.cursor, rows));
        embedded = rows.length;
      }
    } else if (job.state === "outlining") {
      const section = await viaStore(stub.sectionInput(jobId));
      let title: string | null = null;
      let summary: string | null = null;
      if (section) {
        const model = await resolveChatModel(c.env, undefined);
        try {
          const reply = await chatOnce(c.env, { model: model.id, temperature: 0.2, response_format: jsonFormat(model, "section_outline", SECTION_SUMMARY_SCHEMA), messages: sectionSummaryMessages(section.title, section.heading, section.text), ...modelControls(model, 400) }, credential, signal, requestId);
          const parsed = JSON.parse(reply.content.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as { title?: unknown; summary?: unknown };
          if (typeof parsed.title === "string") title = parsed.title.replace(/\s+/gu, " ").trim().slice(0, 200) || null;
          if (typeof parsed.summary === "string") summary = wordsAtMost(parsed.summary, 80) || null;
        } catch (error) {
          // As the summary step: sign-in, allowance and cancel stop (the job resumes here later);
          // a reply that cannot be used keeps the heading and moves on.
          const status = error instanceof AppError ? error.status : (error as { status?: number })?.status;
          if (status === 401 || status === 403 || status === 429 || signal.aborted || (error as { code?: string })?.code === "quota_exceeded") throw error;
        }
      }
      job = await viaStore(stub.storeSection(jobId, job.cursor, title, summary));
    } else if (job.state === "summarising") {
      const { title, text, outlined, beginning } = await viaStore(stub.summaryInput(jobId, SUMMARY_INPUT_TOKENS));
      let summary: string | null = null;
      let topics: string[] = [];
      let questions: string[] = [];
      let details: { authors: string[]; year: string | null } = { authors: [], year: null };
      let stated: { title: string | null; doi: string | null } = { title: null, doi: null };
      const model = await resolveChatModel(c.env, undefined);
      try {
        const reply = await chatOnce(c.env, { model: model.id, temperature: 0.2, response_format: jsonFormat(model, "source_summary", SOURCE_SUMMARY_SCHEMA), messages: sourceSummaryMessages(title, text, outlined, beginning), ...modelControls(model, 800) }, credential, signal, requestId);
        const parsed = JSON.parse(reply.content.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as { summary?: unknown; topics?: unknown; questions?: unknown; authors?: unknown; year?: unknown; title?: unknown; doi?: unknown };
        details = bibliographic(parsed.authors, parsed.year) ?? details;
        stated = { title: typeof parsed.title === "string" ? statedTitle(parsed.title) : null, doi: typeof parsed.doi === "string" ? cleanDoi(parsed.doi) : null };
        if (typeof parsed.summary === "string") summary = parsed.summary.trim().slice(0, 2000) || null;
        if (Array.isArray(parsed.topics)) topics = parsed.topics.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 80)).filter(Boolean).slice(0, 5);
        if (Array.isArray(parsed.questions)) questions = parsed.questions.filter((q): q is string => typeof q === "string").map((q) => q.replace(/\s+/gu, " ").trim()).filter((q) => q && q.length <= 160).slice(0, 3);
      } catch (error) {
        // Sign-in, allowance and cancellation stop here (the job stays resumable); a summary the
        // model could not write does not keep the source from being used.
        const status = error instanceof AppError ? error.status : (error as { status?: number })?.status;
        if (status === 401 || status === 403 || status === 429 || signal.aborted || (error as { code?: string })?.code === "quota_exceeded") throw error;
      }
      // What the model read is kept only where the document prints it: authors in the byline, the
      // title in its first pages (not echoed from a stale metadata title in the prompt).
      const known = await viaStore(stub.identity(job.source_id));
      details = { ...details, authors: bylineAuthors(details.authors, known.byline) };
      if (stated.title && !printedTitle(stated.title, known.head)) stated = { ...stated, title: null };
      await viaStore(stub.finishJob(jobId, summary, topics, questions, details));
      // The title and DOI the document states: a DOI not yet looked up goes to Crossref; else the stated title.
      if (stated.title || stated.doi) {
        const work = stated.doi && !known.doi && known.title_auto > 0 ? await lookupDoi(stated.doi, { mailto: c.env.CROSSREF_MAILTO, signal }) : null;
        if (work) await viaStore(stub.identify(job.source_id, { title: work.title, from: TITLE_FROM.crossref, authors: work.authors, year: bestYear({ crossrefPrint: work.yearPrint, issue: issueYear(known.head), crossrefOther: work.yearOther }), doi: work.doi }));
        else if (stated.title) await viaStore(stub.identify(job.source_id, { title: stripChapterNumber(stated.title), from: TITLE_FROM.document }));
      }
      // Last, a file name in Zotero's "Author - YYYY - Title" form fills what is still empty.
      const named = await viaStore(stub.identity(job.source_id));
      const fromName = named.file_name ? fileNameDetails(named.file_name) : null;
      if (fromName && (!named.authors.length || !named.year)) await viaStore(stub.identify(job.source_id, { from: 0, authors: fromName.surnames, year: fromName.year }));
      job = await viaStore(stub.job(jobId));
      await refreshCounts(c, subject, notebook.id, stub);
    }
    logger(c.env).emit("notebook.index.step", { request_id: requestId, duration_ms: Date.now() - started, error_type: `p${embedded}_d${job.state === "done" ? 1 : 0}` });
    return json({ job, source: await viaStore(stub.getSource(job.source_id, viewer)) });
  });

  // ---- OCR ----

  api.post("/ocr", async (c) => {
    const l = limitsOf(c.env);
    const body = await readJson(c.req.raw, l.ocrBytes);
    if (typeof body.image !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(body.image)) throw new AppError("invalid_request", "Send the page as a base64 JPEG.", 400);
    const language = optionalLanguage(body.language_hint);
    const row = await firstAvailable(c.env, ocrModels(c.env), ["vision"]);
    if (!row) throw new AppError("model_unavailable", "No model that can read scanned pages is available right now.", 503);
    const prompt = `Transcribe all text on this page exactly, in reading order, as plain text. Keep paragraph breaks and headings on their own lines. Do not translate, summarise or add commentary.${language ? ` The page is probably in ${language}.` : ""} If the page has no text, reply with nothing.`;
    const payload = {
      model: row.id,
      temperature: 0,
      messages: [
        { role: "system", content: prompt },
        { role: "user", content: [{ type: "text", text: "Transcribe this page." }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${body.image}` } }] },
      ],
      ...modelControls(row, OCR_OUTPUT_TOKENS),
    };
    let reply;
    try {
      reply = await chatOnce(c.env, payload, c.get("caller").gatewayCredential, c.get("signal"), c.get("requestId"));
    } catch (error) {
      if (error instanceof AppError && error.code === "invalid_model_response" && /empty/u.test(error.message)) return json({ text: "", truncated: false, model: row.id });
      throw error;
    }
    return json({ text: reply.content, truncated: reply.finish_reason === "length", model: row.id });
  });

  // ---- Transcription ----

  // One part of a recording (16 kHz mono 16-bit WAV, at most TRANSCRIBE.maxBytes), sent once to a
  // speech model through the Gateway on the caller's allowance. The audio is not stored; the reply
  // is its timed segments. The page sends a recording's parts in order and builds the source.
  api.post("/transcribe", async (c) => {
    const started = Date.now();
    const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (type !== "audio/wav") throw new AppError("invalid_request", "Send the recording as 16 kHz mono WAV.", 415);
    const length = Number(c.req.header("content-length"));
    if (!Number.isSafeInteger(length) || length <= 0) throw new AppError("length_required", "The upload must declare its size.", 411);
    const audio = await boundedBytes(c.req.raw, TRANSCRIBE.maxBytes);
    const wav = readWav(audio);
    if (!wav) throw new AppError("invalid_request", "Send the recording as 16 kHz mono 16-bit WAV.", 415);
    const language = whisperLanguage(optionalLanguage(c.req.query("language")));
    const row = await firstAvailable(c.env, transcribeModels(c.env), ["automatic-speech-recognition"]);
    if (!row) throw new AppError("model_unavailable", "No model that can transcribe recordings is available right now.", 503);
    const requestId = c.get("requestId");
    const input = { audio: base64Of(audio), task: "transcribe", vad_filter: true, ...(language ? { language } : {}) };
    const response = await gatewayClient(c.env).run({ model: row.id, input }, c.get("caller").gatewayCredential, { signal: c.get("signal"), correlation: correlation(requestId) });
    const { segments, language: heard } = readSegments(await boundedJson(response), wav.seconds);
    logger(c.env).emit("notebook.transcribe", { request_id: requestId, duration_ms: Date.now() - started, error_type: `s${Math.round(wav.seconds)}_g${segments.length}` });
    return json({ segments, language: heard, duration: Math.round(wav.seconds * 100) / 100, model: row.id });
  });

  // ---- Threads and chat ----

  api.get("/notebooks/:id/threads", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ threads: await stub.listThreads(viewer) });
  });

  api.post("/notebooks/:id/threads", async (c) => {
    const { stub, viewer } = await owned(c);
    const body = await readJson(c.req.raw, 16 * 1024);
    return json({ thread: await stub.createThread(cleanTitle(body.title, 200, NEW_THREAD), viewer) }, 201);
  });

  /** Renames a conversation: its author's alone, as everything about a conversation is. */
  api.patch("/notebooks/:id/threads/:tid", async (c) => {
    const { stub, viewer } = await owned(c);
    const tid = sourceId(c, "tid");
    if (!(await stub.hasThread(tid, viewer))) throw notFound();
    const body = await readJson(c.req.raw, 16 * 1024);
    return json({ thread: await viaStore(stub.renameThread(tid, cleanTitle(body.title, 200))) });
  });

  api.delete("/notebooks/:id/threads/:tid", async (c) => {
    const { stub, viewer } = await owned(c);
    const tid = sourceId(c, "tid");
    if (!(await stub.hasThread(tid, viewer))) throw notFound();
    await stub.deleteThread(tid);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  api.get("/notebooks/:id/threads/:tid/messages", async (c) => {
    const { stub, viewer } = await owned(c);
    const tid = sourceId(c, "tid");
    if (!(await stub.hasThread(tid, viewer))) throw notFound();
    return json({ messages: await stub.messages(tid) });
  });

  api.post("/notebooks/:id/threads/:tid/messages", async (c) => {
    const l = limitsOf(c.env);
    const { subject, notebook, stub, viewer, settings } = await owned(c);
    const tid = sourceId(c, "tid");
    if (!(await stub.hasThread(tid, viewer))) throw notFound();
    const body = await readJson(c.req.raw, 64 * 1024);
    const content = validQuestion(body.content);
    const style = { mode: settings.answer_mode, instructions: settings.instructions };
    const sourceIds = optionalSourceIds(body.sourceIds);
    const model = await resolveChatModel(c.env, typeof body.model === "string" ? body.model : undefined);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    const requestId = c.get("requestId");
    const started = Date.now();
    const env = c.env;
    return eventStream(async (send) => {
      const outcome = await runTurn(
        { env, stub, credential: c.get("caller").gatewayCredential, threadId: tid, content, model, ...(sourceIds ? { sourceIds } : {}), requestId, signal: c.get("signal"), wholeContextTokens: wholeContextLimit(l, model.context_length), embeddingModel: (await stub.embeddingModel()) ?? embeddingModelOf(env), style },
        send,
      );
      const status = outcome.status === "ok" ? 200 : outcome.status === "cancelled" ? 499 : 502;
      logChatTurn(env, requestId, Date.now() - started, status, outcome.code, `w${outcome.whole ? 1 : 0}_r${outcome.rounds}_m${outcome.markup}_c${outcome.citations}_x${outcome.dropped}_u${outcome.uncited}_s${outcome.searches}_h${outcome.hits}_t${style.mode === "tutor" ? 1 : 0}_i${style.instructions ? 1 : 0}`);
    }, (work) => c.executionCtx.waitUntil(work));
  });

  // ---- Notes ----

  const noteBody = (body: JsonObject) => {
    if (typeof body.body !== "string" || body.body.length > 100_000) throw new AppError("invalid_request", "A note is text of up to 100,000 characters.", 400);
    return { title: cleanTitle(body.title, 200, body.body.trim().split("\n")[0]?.slice(0, 80) || "Note"), body: body.body };
  };

  api.get("/notebooks/:id/notes", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ notes: await stub.listNotes(viewer) });
  });

  api.post("/notebooks/:id/notes", async (c) => {
    const access = await owned(c);
    const { stub, viewer } = access;
    const note = await viaStore(stub.saveNote(noteBody(await readJson(c.req.raw, 256 * 1024)), viewer));
    return json({ note }, 201);
  });

  /** The author edits a note, or shows it to everyone (`shared`), or both. */
  api.patch("/notebooks/:id/notes/:nid", async (c) => {
    const access = await owned(c);
    const { stub, viewer } = access;
    const id = sourceId(c, "nid");
    await mayChangeItem(access, "note", id, "edit");
    const body = await readJson(c.req.raw, 256 * 1024);
    const shared = optionalShared(body.shared);
    if (body.body === undefined && shared === undefined) throw new AppError("invalid_request", "Nothing to change.", 400);
    if (body.body !== undefined) await viaStore(stub.saveNote({ id, ...noteBody(body) }, viewer));
    if (shared !== undefined) await stub.setShared("note", id, shared);
    return json({ note: await viaStore(stub.getNote(id, viewer)) });
  });

  api.delete("/notebooks/:id/notes/:nid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChangeItem(access, "note", sourceId(c, "nid"), "delete");
    if (!(await stub.deleteNote(sourceId(c, "nid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  // ---- Studio ----

  api.get("/notebooks/:id/artifacts", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ artifacts: await stub.listArtifacts(viewer) });
  });

  api.post("/notebooks/:id/artifacts", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const body = await readJson(c.req.raw, 16 * 1024);
    if (typeof body.kind !== "string" || !ARTIFACT_KINDS.includes(body.kind as ArtifactKind))
      throw new AppError("invalid_request", "Choose a summary, study guide, FAQ, timeline, quiz, flashcards, discussion questions or a table.", 400);
    const sourceIds = optionalSourceIds(body.sourceIds);
    // A table starts empty, listing its sources; the page then asks for one row at a time.
    if (body.kind === "matrix") {
      const columns = matrixColumns(body.columns);
      const sources = (await stub.sourcesForModel(sourceIds)).filter((s) => s.status === "ready");
      if (sources.length === 0) throw new AppError("no_sources", "Add a source, or include one, first.", 409);
      if (sources.length > MATRIX_LIMITS.sources) throw new AppError("too_many_sources", `Tick ${MATRIX_LIMITS.sources} sources or fewer for a table.`, 400);
      const table: MatrixBody = { columns, rows: [], pending: sources.map((s) => s.id) };
      const saved = await viaStore(stub.addArtifact({ kind: "matrix", title: "Table", body: table, citations: [], model: null, mode: "whole" }, access.viewer));
      await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
      return json({ artifact: saved }, 201);
    }
    // Sources read for it store evidence, which counts toward storage, even when the study aid then fails.
    let saved;
    try {
      const made = await makeArtifact(await studioInput(c, access, body, body.kind as StudyKind, sourceIds));
      const { dropped: _dropped, ...artifact } = made;
      saved = await viaStore(stub.addArtifact(artifact, access.viewer));
    } finally {
      await refreshCounts(c, subject, notebook.id, stub).catch(() => undefined);
    }
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ artifact: saved }, 201);
  });

  /**
   * Before a study aid: which of the ticked sources still need reading for it, and about what that
   * costs. The page reads them through POST …/evidence, a few at a time, then asks for the study aid.
   */
  api.post("/notebooks/:id/evidence/plan", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    const body = await readJson(c.req.raw, 16 * 1024);
    const kind = studyKind(body.kind);
    const input = await studioInput(c, access, body, kind, optionalSourceIds(body.sourceIds));
    const sources = (await stub.sourcesForModel(input.sourceIds)).filter((s) => s.status === "ready");
    const key = await evidenceKey(input, sources.length);
    const cached = new Set(await stub.evidenceCached(sources.map((s) => s.id), key));
    const uncached = sources.filter((s) => !cached.has(s.id));
    return json({ sources: sources.length, uncached: uncached.map((s) => s.id), estimate_usd: Math.round(evidenceCost(uncached, input.model) * 1000) / 1000 });
  });

  /** Reads one source for a study aid and keeps what it gave (a source already read gives its stored evidence). */
  api.post("/notebooks/:id/evidence", async (c) => {
    const started = Date.now();
    const access = await owned(c);
    const { stub, subject, notebook } = access;
    const body = await readJson(c.req.raw, 16 * 1024);
    const kind = studyKind(body.kind);
    const sid = typeof body.source_id === "string" && isId(body.source_id) ? body.source_id : null;
    const input = await studioInput(c, access, body, kind, optionalSourceIds(body.sourceIds));
    const sources = (await stub.sourcesForModel(input.sourceIds)).filter((s) => s.status === "ready");
    const source = sources.find((s) => s.id === sid);
    if (!source) throw new AppError("invalid_request", "That source is not ticked, or not ready.", 400);
    let result: Awaited<ReturnType<typeof evidenceFor>>;
    try {
      result = await evidenceFor(input, source, sources.length);
    } catch (error) {
      // A reply the model got wrong leaves this source out of the study aid; anything else (quota, a cancel) is an error.
      if (errorShape(error).code !== "invalid_model_response") throw error;
      await refreshCounts(c, subject, notebook.id, stub);
      logger(c.env).emit("notebook.evidence", { request_id: c.get("requestId"), duration_ms: Date.now() - started, error_type: "failed" });
      return json({ source_id: source.id, cached: false, failed: true, candidates: 0, dropped: 0, moved: 0 });
    }
    const { evidence, cached } = result;
    // Evidence counts toward the notebook's storage (never refused for room: it is capped per source).
    if (!cached) await refreshCounts(c, subject, notebook.id, stub);
    logger(c.env).emit("notebook.evidence", { request_id: c.get("requestId"), duration_ms: Date.now() - started, error_type: `${cached ? "cached" : "made"}_c${evidence.candidates.length}_d${evidence.dropped}_m${evidence.moved}` });
    return json({ source_id: source.id, cached, failed: false, candidates: evidence.candidates.length, dropped: evidence.dropped, moved: evidence.moved });
  });

  /**
   * One row of a table: its author asks for each source in turn. An output the model got wrong
   * becomes a failed row (Retry asks again); anything else (quota, a busy Gateway, a cancel) is an
   * error and the source stays to do.
   */
  api.post("/notebooks/:id/artifacts/:aid/rows", async (c) => {
    const started = Date.now();
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const id = sourceId(c, "aid");
    const item = await stub.itemAccess("artifact", id, access.viewer);
    if (!item?.mine) throw notFound();
    const artifact = (await viaStore(stub.getArtifact(id, access.viewer))) as { kind: ArtifactKind; body: unknown };
    if (artifact.kind !== "matrix") throw new AppError("invalid_request", "Only a table has rows.", 400);
    const body = await readJson(c.req.raw, 4096);
    const table = artifact.body as MatrixBody;
    const source = typeof body.source_id === "string" && isId(body.source_id) ? body.source_id : null;
    if (!source || !(table.pending.includes(source) || table.rows.some((r) => r.source_id === source))) throw new AppError("invalid_request", "That source is not in this table.", 400);
    const model = await resolveChatModel(c.env, typeof body.model === "string" ? body.model : undefined);
    let row: Parameters<typeof stub.appendMatrixRow>[3];
    try {
      row = {
        status: "ok",
        ...(await matrixRow({
          env: c.env,
          stub,
          credential: c.get("caller").gatewayCredential,
          sourceId: source,
          columns: table.columns,
          language: optionalLanguage(body.language),
          model,
          requestId: c.get("requestId"),
          signal: c.get("signal"),
          embeddingModel: (await stub.embeddingModel()) ?? embeddingModelOf(c.env),
        })),
      };
    } catch (error) {
      if (errorShape(error).code !== "invalid_model_response") throw error;
      row = { status: "failed", cells: [] };
    }
    const saved = await viaStore(stub.appendMatrixRow(id, access.viewer, source, row));
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    logger(c.env).emit("notebook.matrix_row", { request_id: c.get("requestId"), duration_ms: Date.now() - started, error_type: row.status === "ok" ? `ok_c${row.cells.length}` : "failed" });
    return json({ artifact: saved });
  });

  /** The author shows a study aid to everyone, or makes it private again. */
  api.patch("/notebooks/:id/artifacts/:aid", async (c) => {
    const access = await owned(c);
    const id = sourceId(c, "aid");
    await mayChangeItem(access, "artifact", id, "edit");
    const shared = optionalShared((await readJson(c.req.raw, 4096)).shared);
    if (shared === undefined) throw new AppError("invalid_request", "Nothing to change.", 400);
    await access.stub.setShared("artifact", id, shared);
    return json({ artifact: await viaStore(access.stub.getArtifact(id, access.viewer)) });
  });

  api.delete("/notebooks/:id/artifacts/:aid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChangeItem(access, "artifact", sourceId(c, "aid"), "delete");
    if (!(await stub.deleteArtifact(sourceId(c, "aid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  return api;
}

/** A store call that adds a source; when the notebook is full, the error gives its own limit. */
async function withinSources<T>(l: Limits, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof Error && error.message === "too_many_sources") throw new AppError("limit_reached", `A notebook can hold ${l.sources} sources. Remove one to add another.`, 409);
    throw storeError(error);
  }
}

async function addSourceFrom(c: Ctx, l: Limits, stub: ReturnType<typeof notebookStub>, body: JsonObject, viewer: ThreadViewer) {
  const kind = body.kind;
  if (typeof kind !== "string" || !SOURCE_KINDS.includes(kind as SourceKind) || kind === "url") throw new AppError("invalid_request", "Choose what kind of source this is.", 400);
  if (typeof body.text !== "string" || !body.text.trim()) throw new AppError("source_empty", "This source has no text to read.", 400);
  if (body.text.length > l.sourceChars) throw new AppError("source_too_long", "This source is longer than the 1.5 million characters one source can hold. Split it into parts.", 413);
  const pages = body.pages === undefined ? [] : body.pages;
  if (!validPages(pages, body.text.length)) throw new AppError("invalid_request", "The page map of this source could not be read.", 400);
  const origin = body.origin === undefined || body.origin === null ? null : cleanTitle(body.origin, 500);
  const title = cleanTitle(body.title, 300, origin ?? "Untitled source");
  // A title the page made from the file name may be replaced by a better one (identify, the summary step).
  const titleAuto = body.title_auto === true ? TITLE_FROM.fileName : TITLE_FROM.person;
  return withinSources(l, stub.addSource({ kind: kind as SourceKind, title, origin, language: optionalLanguage(body.language), text: body.text, pages: pages as PageRange[], title_auto: titleAuto }, { sources: l.sources, passages: l.passages, sourceChars: l.sourceChars }, viewer));
}

/** A title a document or its metadata states, cleaned; null when empty, too long or a file name or DOI. */
function statedTitle(value: string): string | null {
  const title = value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (title.length < 4 || title.length > 300 || !/\p{L}{2}/u.test(title) || doiFromName(title) || /\.(pdf|docx?)$/iu.test(title)) return null;
  return title;
}

/** At most `max` words, whitespace collapsed. */
function wordsAtMost(text: string, max: number): string {
  const words = text.replace(/\s+/gu, " ").trim().split(" ").filter(Boolean);
  return words.slice(0, max).join(" ");
}

/**
 * Authors and year when well-formed: at most MAX_AUTHORS (50) names of 1–100 characters, and a
 * four-digit year or null. Anything else is not stored (null).
 */
export function bibliographic(authors: unknown, year: unknown): { authors: string[]; year: string | null } | null {
  if (authors !== undefined && !Array.isArray(authors)) return null;
  const names = (authors ?? []) as unknown[];
  if (names.length > MAX_AUTHORS || names.some((a) => typeof a !== "string" || !a.trim() || a.trim().length > 100 || /[\u0000-\u001f]/u.test(a))) return null;
  if (year !== undefined && year !== null && (typeof year !== "string" || !/^\d{4}$/u.test(year.trim()))) return null;
  return { authors: (names as string[]).map((a) => a.replace(/\s+/gu, " ").trim()), year: typeof year === "string" ? year.trim() : null };
}
