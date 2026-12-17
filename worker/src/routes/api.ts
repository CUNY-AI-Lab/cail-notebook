// The API under /notebook/api (plan section 3, "API surface"). Every notebook route checks in D1
// first that the caller owns the notebook or that it is shared with them, then addresses the
// owner's Durable Object: anyone else gets a 404, never a 403. Conversations are private to the
// person who started them; renaming, deleting and sharing are the owner's alone.
import { Hono, type Context } from "hono";
import { ARTIFACT_KINDS, SOURCE_KINDS, type ArtifactKind, type JobState, type SourceKind } from "../../../shared/types";
import { makeArtifact } from "../artifacts/run";
import { eventStream, runTurn, validQuestion } from "../chat";
import type { Env } from "../env";
import { AppError } from "../errors";
import { fetchSource } from "../fetch-url";
import { catalog, chatModels, chatOnce, firstAvailable, gatewayClient, modelControls, resolveChatModel } from "../gateway/client";
import { EMBED_BATCH, embed } from "../gateway/embeddings";
import { cleanTitle, json, readJson, viaStore, type JsonObject } from "../http";
import type { Caller } from "../identity";
import { isId } from "../ids";
import { accessibleNotebook, createInvite, createNotebook, deleteExpiredInvites, deleteNotebookRow, INVITE_TOKEN, leaveNotebook, listInvites, listMembers, listNotebooks, listSharedNotebooks, newInviteToken, redeemInvite, releaseUpload, removeMember, renameNotebook, reserveUpload, revokeInvite, setCounts, SHARING_LIMITS, touchNotebook } from "../index-db";
import { limits as limitsOf, type Limits } from "../limits";
import { logChatTurn, logger } from "../logging";
import { validPages, type PageRange } from "../passages";
import { sourceSummaryMessages } from "../prompts/chat";
import { deleteNotebook } from "../retention";
import { notebookStub, originalKey, subjectHash } from "../store/address";
import type { AuthoredKind } from "../store/NotebookStore";
import { quantise } from "../store/search";

export interface Vars {
  caller: Caller;
  requestId: string;
  signal: AbortSignal;
}
type Ctx = Context<{ Bindings: Env; Variables: Vars }>;

const MAX_URL_CHARS = 2048;
const OCR_OUTPUT_TOKENS = 4000;
const SUMMARY_INPUT_TOKENS = 6000;
const DEFAULT_OCR_MODELS = ["qwen3-vl-235b-a22b-instruct", "gemma-4-26b-a4b-it"];
const ORIGINAL_TYPES: Record<string, "pdf" | "docx"> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

const notFound = () => new AppError("not_found", "Not found.", 404);

const ownerOnly = () => new AppError("owner_only", "Only the notebook's owner can do that.", 403);

/**
 * The notebook named in the path, if the caller may use it. `subject` is the OWNER's (it addresses
 * the Durable Object, R2 and storage limit); `viewer` scopes conversations to the caller.
 */
async function owned(c: Ctx, options: { ownerOnly?: boolean } = {}) {
  const id = c.req.param("id");
  if (!isId(id)) throw notFound();
  const caller = c.get("caller").subject;
  const access = await accessibleNotebook(c.env.DB, caller, id);
  if (!access) throw notFound();
  if (options.ownerOnly && access.role !== "owner") throw ownerOnly();
  const subject = access.ownerSubject;
  const viewer = { author: await subjectHash(caller), owner: access.role === "owner" };
  return { notebook: access.notebook, stub: notebookStub(c.env, subject, id), subject, role: access.role, viewer };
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

/** Notes who added an item when a member adds it (the owner's items carry no author). */
async function stamp(access: Access, kind: AuthoredKind, id: string): Promise<void> {
  if (access.role !== "owner") await access.stub.markAuthor(kind, id, access.viewer.author);
}

async function reread(c: Ctx, id: string) {
  const access = await accessibleNotebook(c.env.DB, c.get("caller").subject, id);
  if (!access) throw notFound();
  return access.notebook;
}

async function refreshCounts(c: Ctx, subject: string, id: string, stub: ReturnType<typeof notebookStub>) {
  await setCounts(c.env.DB, subject, id, await stub.stats());
}

function sourceId(c: Ctx, name = "sid"): string {
  const id = c.req.param(name);
  if (!isId(id)) throw notFound();
  return id;
}

function optionalSourceIds(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 50 || !value.every((v) => typeof v === "string" && isId(v))) throw new AppError("invalid_request", "The list of sources could not be read.", 400);
  return value as string[];
}

function optionalLanguage(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/u.test(value)) throw new AppError("invalid_request", "The language could not be read.", 400);
  return value;
}

function ocrModels(env: Env): string[] {
  const configured = (env.OCR_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return configured.length ? configured : DEFAULT_OCR_MODELS;
}

const embeddingModelOf = (env: Env) => env.EMBEDDING_MODEL || "bge-m3";

export function apiRoutes(): Hono<{ Bindings: Env; Variables: Vars }> {
  const api = new Hono<{ Bindings: Env; Variables: Vars }>();

  api.get("/session", (c) => json({ authenticated: true }));

  api.get("/quota", async (c) => json(await gatewayClient(c.env).getQuota(c.get("caller").gatewayCredential, { signal: c.get("signal") })));

  api.get("/models", async (c) => {
    const { rows } = await catalog(c.env);
    const models = chatModels(rows).map((row) => ({ id: row.id, name: row.name, recommended: row.recommended, context_length: row.context_length ?? null }));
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
    const l = limitsOf(c.env);
    const { subject } = c.get("caller");
    const [notebooks, shared] = await Promise.all([listNotebooks(c.env.DB, subject), listSharedNotebooks(c.env.DB, subject)]);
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
    const { notebook, stub, viewer } = await owned(c);
    const [sources, threads] = await Promise.all([stub.listSources(), stub.listThreads(viewer)]);
    return json({ notebook, sources, threads });
  });

  api.patch("/notebooks/:id", async (c) => {
    const { subject, notebook } = await owned(c, { ownerOnly: true });
    const body = await readJson(c.req.raw, 64 * 1024);
    await renameNotebook(c.env.DB, subject, notebook.id, cleanTitle(body.title, 200));
    await touchNotebook(c.env.DB, subject, notebook.id, limitsOf(c.env).retentionDays);
    return json({ notebook: await reread(c, notebook.id) });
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

  // ---- Sharing ----

  api.get("/notebooks/:id/sharing", async (c) => {
    const { notebook } = await owned(c, { ownerOnly: true });
    const [members, invites] = await Promise.all([listMembers(c.env.DB, notebook.id), listInvites(c.env.DB, notebook.id)]);
    return json({ members, invites, limits: SHARING_LIMITS });
  });

  api.post("/notebooks/:id/invites", async (c) => {
    const { subject, notebook } = await owned(c, { ownerOnly: true });
    const body = await readJson(c.req.raw, 16 * 1024);
    const label = cleanTitle(body.label, 80, "");
    if (!label) throw new AppError("invalid_request", "Say who the invitation is for, so you can tell people apart later.", 400);
    const token = newInviteToken();
    const now = Date.now();
    await deleteExpiredInvites(c.env.DB, now);
    const invite = await createInvite(c.env.DB, { ownerSubject: subject, notebookId: notebook.id, label, token, now });
    if (!invite) throw new AppError("limit_reached", `A notebook can be shared with ${SHARING_LIMITS.members} people and have ${SHARING_LIMITS.invites} unused invitations. Remove one to make room.`, 409);
    return json({ invite, token }, 201);
  });

  api.delete("/notebooks/:id/invites/:iid", async (c) => {
    const { notebook } = await owned(c, { ownerOnly: true });
    if (!(await revokeInvite(c.env.DB, notebook.id, sourceId(c, "iid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  api.delete("/notebooks/:id/members/:mid", async (c) => {
    const { notebook } = await owned(c, { ownerOnly: true });
    if (!(await removeMember(c.env.DB, notebook.id, sourceId(c, "mid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  /** A member leaves a notebook shared with them (the owner deletes instead). */
  api.delete("/notebooks/:id/membership", async (c) => {
    const { notebook, role } = await owned(c);
    if (role === "owner") throw new AppError("invalid_request", "You own this notebook. Delete it instead of leaving.", 400);
    await leaveNotebook(c.env.DB, notebook.id, c.get("caller").subject);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  api.post("/invites/redeem", async (c) => {
    const body = await readJson(c.req.raw, 4096);
    const token = typeof body.token === "string" ? body.token : "";
    const gone = () => new AppError("invite_invalid", "This invitation link has already been used, was withdrawn, or has expired. Ask for a new one.", 404);
    if (!INVITE_TOKEN.test(token)) throw gone();
    const result = await redeemInvite(c.env.DB, token, c.get("caller").subject);
    if (!result.ok && result.reason === "full") throw new AppError("limit_reached", `This notebook is already shared with ${SHARING_LIMITS.members} people.`, 409);
    if (!result.ok) throw gone();
    return json({ notebook: await reread(c, result.notebookId) });
  });

  // ---- Sources ----

  api.get("/notebooks/:id/sources", async (c) => {
    const { stub } = await owned(c);
    return json({ sources: await stub.listSources() });
  });

  api.post("/notebooks/:id/sources", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const body = await readJson(c.req.raw, l.jsonBytes);
    const source = await addSourceFrom(c, l, stub, body);
    await stamp(access, "source", source.id);
    await refreshCounts(c, subject, notebook.id, stub);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ source }, 201);
  });

  api.post("/notebooks/:id/sources/from-url", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const body = await readJson(c.req.raw, 16 * 1024);
    if (typeof body.url !== "string" || !body.url.trim() || body.url.length > MAX_URL_CHARS) throw new AppError("invalid_request", "Give a web address.", 400);
    const fetched = await fetchSource(body.url, fetch, c.get("signal"));
    if (fetched.kind === "pdf") {
      // The page reads PDFs itself (pdf.js), as for uploads.
      return new Response(fetched.body, { status: 200, headers: { "content-type": "application/pdf", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-notebook-source-url": fetched.url } });
    }
    const source = await viaStore(stub.addSource({ kind: "url", title: cleanTitle(fetched.title, 300, fetched.url), origin: fetched.url, language: fetched.language, text: fetched.text, pages: [] }, { sources: l.sources, passages: l.passages, sourceChars: l.sourceChars }));
    await stamp(access, "source", source.id);
    await refreshCounts(c, subject, notebook.id, stub);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ source }, 201);
  });

  api.get("/notebooks/:id/sources/:sid", async (c) => {
    const { stub } = await owned(c);
    return json({ source: await viaStore(stub.getSource(sourceId(c))) });
  });

  api.patch("/notebooks/:id/sources/:sid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChange(access, "source", sourceId(c));
    const body = await readJson(c.req.raw, 16 * 1024);
    const patch: { title?: string; included?: boolean } = {};
    if (body.title !== undefined) patch.title = cleanTitle(body.title, 300);
    if (body.included !== undefined) {
      if (typeof body.included !== "boolean") throw new AppError("invalid_request", "included must be true or false.", 400);
      patch.included = body.included;
    }
    return json({ source: await viaStore(stub.updateSource(sourceId(c), patch)) });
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
    return json(await viaStore(stub.textWindow(sourceId(c), { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}), ...(around !== undefined ? { around } : {}) })));
  });

  api.put("/notebooks/:id/sources/:sid/original", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub, role } = access;
    const sid = sourceId(c);
    await mayChange(access, "source", sid);
    const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const kind = ORIGINAL_TYPES[type];
    if (!kind) throw new AppError("invalid_request", "Only PDF and Word (.docx) originals are kept.", 415);
    const length = Number(c.req.header("content-length"));
    if (!Number.isSafeInteger(length) || length <= 0) throw new AppError("length_required", "The upload must declare its size.", 411);
    if (length > (kind === "pdf" ? l.pdfBytes : l.docxBytes)) throw new AppError("body_too_large", kind === "pdf" ? "PDFs can be up to 50 MB." : "Word files can be up to 20 MB.", 413);
    await viaStore(stub.getSource(sid));
    const body = c.req.raw.body;
    if (!body) throw new AppError("invalid_request", "The upload was empty.", 400);
    // Hold the bytes first (atomically, in D1) so concurrent uploads cannot together pass the limit.
    const reservation = crypto.randomUUID();
    const reserved = await reserveUpload(c.env.DB, { id: reservation, subject, notebookId: notebook.id, bytes: length, limit: l.storedBytes, now: Date.now() });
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
        source = await viaStore(stub.setOriginal(sid, key, length, type));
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
    const { subject, notebook, stub } = await owned(c);
    const jobId = sourceId(c, "jid");
    const body = c.req.header("content-type")?.startsWith("application/json") ? await readJson(c.req.raw, 4096) : {};
    const credential = c.get("caller").gatewayCredential;
    const signal = c.get("signal");
    const requestId = c.get("requestId");
    let job: JobState = await viaStore(stub.job(jobId));
    if (typeof body.cursor === "number" && body.cursor !== job.cursor) return json({ job, source: await viaStore(stub.getSource(job.source_id)) });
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
    } else if (job.state === "summarising") {
      const { title, text } = await viaStore(stub.summaryInput(jobId, SUMMARY_INPUT_TOKENS));
      let summary: string | null = null;
      let topics: string[] = [];
      const model = await resolveChatModel(c.env, undefined);
      try {
        const reply = await chatOnce(c.env, { model: model.id, temperature: 0.2, response_format: { type: "json_object" }, messages: sourceSummaryMessages(title, text), ...modelControls(model, 600) }, credential, signal, requestId);
        const parsed = JSON.parse(reply.content.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as { summary?: unknown; topics?: unknown };
        if (typeof parsed.summary === "string") summary = parsed.summary.trim().slice(0, 2000) || null;
        if (Array.isArray(parsed.topics)) topics = parsed.topics.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 80)).filter(Boolean).slice(0, 5);
      } catch (error) {
        // Sign-in, allowance and cancellation stop here (the job stays resumable); a summary the
        // model could not write does not keep the source from being used.
        const status = error instanceof AppError ? error.status : (error as { status?: number })?.status;
        if (status === 401 || status === 403 || status === 429 || signal.aborted || (error as { code?: string })?.code === "quota_exceeded") throw error;
      }
      await viaStore(stub.finishJob(jobId, summary, topics));
      job = await viaStore(stub.job(jobId));
      await refreshCounts(c, subject, notebook.id, stub);
    }
    logger(c.env).emit("notebook.index.step", { request_id: requestId, duration_ms: Date.now() - started, error_type: `p${embedded}_d${job.state === "done" ? 1 : 0}` });
    return json({ job, source: await viaStore(stub.getSource(job.source_id)) });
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

  // ---- Threads and chat ----

  api.get("/notebooks/:id/threads", async (c) => {
    const { stub, viewer } = await owned(c);
    return json({ threads: await stub.listThreads(viewer) });
  });

  api.post("/notebooks/:id/threads", async (c) => {
    const { stub, viewer } = await owned(c);
    const body = await readJson(c.req.raw, 16 * 1024);
    return json({ thread: await stub.createThread(cleanTitle(body.title, 200, "New conversation"), viewer) }, 201);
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
    const { subject, notebook, stub, viewer } = await owned(c);
    const tid = sourceId(c, "tid");
    if (!(await stub.hasThread(tid, viewer))) throw notFound();
    const body = await readJson(c.req.raw, 64 * 1024);
    const content = validQuestion(body.content);
    const sourceIds = optionalSourceIds(body.sourceIds);
    const model = await resolveChatModel(c.env, typeof body.model === "string" ? body.model : undefined);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    const requestId = c.get("requestId");
    const started = Date.now();
    const env = c.env;
    return eventStream(async (send) => {
      const outcome = await runTurn(
        { env, stub, credential: c.get("caller").gatewayCredential, threadId: tid, content, model, ...(sourceIds ? { sourceIds } : {}), requestId, signal: c.get("signal"), wholeContextTokens: l.wholeContextTokens, embeddingModel: (await stub.embeddingModel()) ?? embeddingModelOf(env) },
        send,
      );
      const status = outcome.status === "ok" ? 200 : outcome.status === "cancelled" ? 499 : 502;
      logChatTurn(env, requestId, Date.now() - started, status, outcome.code, `w${outcome.whole ? 1 : 0}_r${outcome.rounds}_c${outcome.citations}_x${outcome.dropped}_u${outcome.uncited}`);
    });
  });

  // ---- Notes ----

  const noteBody = (body: JsonObject) => {
    if (typeof body.body !== "string" || body.body.length > 100_000) throw new AppError("invalid_request", "A note is text of up to 100,000 characters.", 400);
    return { title: cleanTitle(body.title, 200, body.body.trim().split("\n")[0]?.slice(0, 80) || "Note"), body: body.body };
  };

  api.get("/notebooks/:id/notes", async (c) => {
    const { stub } = await owned(c);
    return json({ notes: await stub.listNotes() });
  });

  api.post("/notebooks/:id/notes", async (c) => {
    const access = await owned(c);
    const note = await viaStore(access.stub.saveNote(noteBody(await readJson(c.req.raw, 256 * 1024))));
    await stamp(access, "note", note.id);
    return json({ note }, 201);
  });

  api.patch("/notebooks/:id/notes/:nid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    const id = sourceId(c, "nid");
    await mayChange(access, "note", id);
    return json({ note: await viaStore(stub.saveNote({ id, ...noteBody(await readJson(c.req.raw, 256 * 1024)) })) });
  });

  api.delete("/notebooks/:id/notes/:nid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChange(access, "note", sourceId(c, "nid"));
    if (!(await stub.deleteNote(sourceId(c, "nid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  // ---- Studio ----

  api.get("/notebooks/:id/artifacts", async (c) => {
    const { stub } = await owned(c);
    return json({ artifacts: await stub.listArtifacts() });
  });

  api.post("/notebooks/:id/artifacts", async (c) => {
    const l = limitsOf(c.env);
    const access = await owned(c);
    const { subject, notebook, stub } = access;
    const body = await readJson(c.req.raw, 16 * 1024);
    if (typeof body.kind !== "string" || !ARTIFACT_KINDS.includes(body.kind as ArtifactKind)) throw new AppError("invalid_request", "Choose a summary, study guide, FAQ, timeline or quiz.", 400);
    const sourceIds = optionalSourceIds(body.sourceIds);
    const model = await resolveChatModel(c.env, typeof body.model === "string" ? body.model : undefined);
    const made = await makeArtifact({
      env: c.env,
      stub,
      credential: c.get("caller").gatewayCredential,
      kind: body.kind as ArtifactKind,
      ...(sourceIds ? { sourceIds } : {}),
      language: optionalLanguage(body.language),
      model,
      requestId: c.get("requestId"),
      signal: c.get("signal"),
      wholeTokens: l.studioWholeTokens,
      embeddingModel: (await stub.embeddingModel()) ?? embeddingModelOf(c.env),
    });
    const { dropped: _dropped, ...artifact } = made;
    const saved = await viaStore(stub.addArtifact(artifact));
    await stamp(access, "artifact", (saved as { id: string }).id);
    await touchNotebook(c.env.DB, subject, notebook.id, l.retentionDays);
    return json({ artifact: saved }, 201);
  });

  api.delete("/notebooks/:id/artifacts/:aid", async (c) => {
    const access = await owned(c);
    const { stub } = access;
    await mayChange(access, "artifact", sourceId(c, "aid"));
    if (!(await stub.deleteArtifact(sourceId(c, "aid")))) throw notFound();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });

  return api;
}

async function addSourceFrom(c: Ctx, l: Limits, stub: ReturnType<typeof notebookStub>, body: JsonObject) {
  const kind = body.kind;
  if (typeof kind !== "string" || !SOURCE_KINDS.includes(kind as SourceKind) || kind === "url") throw new AppError("invalid_request", "Choose what kind of source this is.", 400);
  if (typeof body.text !== "string" || !body.text.trim()) throw new AppError("source_empty", "This source has no text to read.", 400);
  if (body.text.length > l.sourceChars) throw new AppError("source_too_long", "This source is longer than the 1.5 million characters one source can hold. Split it into parts.", 413);
  const pages = body.pages === undefined ? [] : body.pages;
  if (!validPages(pages, body.text.length)) throw new AppError("invalid_request", "The page map of this source could not be read.", 400);
  const origin = body.origin === undefined || body.origin === null ? null : cleanTitle(body.origin, 500);
  const title = cleanTitle(body.title, 300, origin ?? "Untitled source");
  return viaStore(stub.addSource({ kind: kind as SourceKind, title, origin, language: optionalLanguage(body.language), text: body.text, pages: pages as PageRange[] }, { sources: l.sources, passages: l.passages, sourceChars: l.sourceChars }));
}
