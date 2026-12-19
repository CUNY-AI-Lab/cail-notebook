// Test harness: real CAIL identity (a test issuer signs both legs), real D1, R2 and Durable Objects
// from the Workers runtime, and a stand-in for the GATEWAY service binding only.
import { env as testEnv } from "cloudflare:workers";
import { createTestIdentityIssuer, TEST_SUBJECTS, type TestIdentityIssuer } from "@cuny-ai-lab/cail-identity/testing";
import { quotaSnapshotBody } from "@cuny-ai-lab/cail-client/testing";
import worker from "../worker/src/index";
import type { Env } from "../worker/src/env";
import { resetCatalogCache } from "../worker/src/gateway/client";
import { APP_AUDIENCE } from "../worker/src/identity";
import { CATALOG } from "./catalog.fixture";

export const ORIGIN = "https://tools.ailab.gc.cuny.edu";
export const ALICE = TEST_SUBJECTS.alice;
export const BOB = TEST_SUBJECTS.bob;
export const api = (path: string) => `/notebook/api${path}`;

let issuerPromise: Promise<TestIdentityIssuer> | undefined;
export const issuer = () => (issuerPromise ??= createTestIdentityIssuer());

export interface FakeFetcher extends Fetcher {
  calls: Request[];
}
export function fakeFetcher(handler: (r: Request) => Response | Promise<Response>): FakeFetcher {
  const calls: Request[] = [];
  return {
    calls,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push(request.clone());
      return handler(request);
    },
  } as unknown as FakeFetcher;
}

/** A deterministic bag-of-words embedding: texts sharing words are close. */
export function fakeVector(text: string): number[] {
  const v: number[] = Array.from({ length: 1024 }, () => 0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 2166136261;
    for (const ch of word) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
    const at = (h >>> 0) % 1024;
    v[at] = (v[at] ?? 0) + 1;
  }
  if (!v.some((x) => x !== 0)) v[0] = 1;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

export type ChatHandler = (body: any, call: number) => ChatReply | Promise<ChatReply>;
export interface ChatReply {
  content?: string;
  tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  finish_reason?: string;
  /** For streamed calls: the content split into these chunks. */
  chunks?: string[];
  response?: Response;
}
export interface GatewayOptions {
  chat?: ChatHandler;
  embeddings?: (inputs: string[]) => Response | number[][] | Promise<Response | number[][]>;
  catalog?: () => Response;
  quota?: () => Response;
  /** POST /v1/run: a reply body (sent as JSON) or a Response. */
  run?: (body: any) => unknown | Response | Promise<unknown | Response>;
}

function sse(chunks: string[], finish = "stop"): Response {
  const lines = chunks.map((text) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
  lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`, "data: [DONE]\n\n");
  return new Response(lines.join(""), { headers: { "content-type": "text/event-stream" } });
}

export function gateway(opts: GatewayOptions = {}): FakeFetcher {
  let chatCount = 0;
  return fakeFetcher(async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/v1/catalog") return opts.catalog ? opts.catalog() : Response.json(CATALOG);
    if (path === "/v1/quota") return opts.quota ? opts.quota() : Response.json(quotaSnapshotBody());
    if (path === "/v1/embeddings") {
      const body = (await request.json()) as { input: string[] };
      const result = opts.embeddings ? await opts.embeddings(body.input) : body.input.map(fakeVector);
      if (result instanceof Response) return result;
      return Response.json({ object: "list", model: "bge-m3", data: result.map((embedding, index) => ({ object: "embedding", index, embedding })) });
    }
    if (path === "/v1/chat/completions") {
      const body = (await request.json()) as any;
      const reply = opts.chat ? await opts.chat(body, chatCount++) : body.response_format ? { content: JSON.stringify({ summary: "A short description of the source.", topics: ["one", "two", "three", "four", "five"] }) } : { content: "ok" };
      if (reply.response) return reply.response;
      if (body.stream) return sse(reply.chunks ?? [reply.content ?? ""], reply.finish_reason ?? "stop");
      const message: Record<string, unknown> = { role: "assistant", content: reply.content ?? "" };
      if (reply.tool_calls?.length) message.tool_calls = reply.tool_calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }));
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message, finish_reason: reply.finish_reason ?? (reply.tool_calls?.length ? "tool_calls" : "stop") }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    if (path === "/v1/run" && opts.run) {
      const reply = await opts.run(await request.json());
      return reply instanceof Response ? reply : Response.json(reply);
    }
    return new Response(`unexpected path ${path}`, { status: 500 });
  });
}

export const ASSETS = () =>
  fakeFetcher((r) => {
    const path = new URL(r.url).pathname;
    if (path === "/" || path === "/index.html") return new Response("<!doctype html><title>CAIL Notebook</title>", { headers: { "content-type": "text/html" } });
    if (path === "/assets/app.js") return new Response("void 0", { headers: { "content-type": "text/javascript" } });
    return new Response("<!doctype html><title>CAIL Notebook</title>", { headers: { "content-type": "text/html" } });
  });

export async function makeEnv(overrides: Partial<Env> = {}, gw: GatewayOptions = {}): Promise<Env> {
  const iss = await issuer();
  const env: Env = {
    ASSETS: ASSETS(),
    GATEWAY: gateway(gw),
    DB: testEnv.DB,
    FILES: testEnv.FILES,
    NOTEBOOKS: testEnv.NOTEBOOKS,
    CAIL_IDENTITY_JWKS: iss.jwksJson,
    CAIL_IDENTITY_ISSUER: iss.issuer,
    CAIL_LOG_ENV: "test",
    ...overrides,
  };
  resetCatalogCache(env);
  return env;
}

export async function legs(subject: string = ALICE, gatewaySubject: string = subject): Promise<Record<string, string>> {
  const iss = await issuer();
  return {
    "x-cail-identity-jwt": await iss.mintIdentityJwt({ audience: APP_AUDIENCE, subject }),
    "x-cail-gateway-identity-jwt": await iss.mintIdentityJwt({ audience: "cail:gateway", subject: gatewaySubject }),
  };
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  /** Subject to sign in as; null sends no identity. Default ALICE. */
  as?: string | null;
  headers?: Record<string, string>;
  /** Origin header on writes. Default: the canonical origin; null sends none. */
  origin?: string | null;
  env?: Env;
  signal?: AbortSignal;
}

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;

export async function call(path: string, opts: CallOptions = {}): Promise<Response> {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = { ...(opts.as === null ? {} : await legs(opts.as ?? ALICE)), ...opts.headers };
  const origin = opts.origin === undefined ? ORIGIN : opts.origin;
  if (origin !== null && method !== "GET" && method !== "HEAD") headers.origin = origin;
  let body: BodyInit | undefined;
  if (opts.body instanceof Uint8Array || opts.body instanceof ReadableStream) {
    body = opts.body as BodyInit;
  } else if (opts.body !== undefined) {
    headers["content-type"] ??= "application/json";
    body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  }
  const request = new Request(path.startsWith("http") ? path : `${ORIGIN}${path}`, { method, headers, body, ...(opts.signal ? { signal: opts.signal } : {}) });
  return worker.fetch(request, opts.env ?? (await makeEnv()), ctx);
}

export async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export async function createNotebook(env: Env, as = ALICE, title = "Notebook"): Promise<string> {
  const res = await call(api("/notebooks"), { method: "POST", body: { title }, as, env });
  if (res.status !== 201) throw new Error(`createNotebook ${res.status} ${await res.text()}`);
  return (await json(res)).notebook.id;
}

/** Adds a text source and runs its indexing job to the end. */
export async function addSource(env: Env, notebook: string, text: string, opts: { as?: string; title?: string; pages?: unknown; kind?: string; language?: string } = {}) {
  const as = opts.as ?? ALICE;
  const res = await call(api(`/notebooks/${notebook}/sources`), { method: "POST", as, env, body: { kind: opts.kind ?? "text", title: opts.title ?? "Source", text, ...(opts.pages ? { pages: opts.pages } : {}), ...(opts.language ? { language: opts.language } : {}) } });
  if (res.status !== 201) throw new Error(`addSource ${res.status} ${await res.text()}`);
  const { source } = await json(res);
  for (let i = 0; i < 200; i++) {
    const step = await call(api(`/notebooks/${notebook}/jobs/${source.job.id}/step`), { method: "POST", as, env });
    if (step.status !== 200) throw new Error(`step ${step.status} ${await step.text()}`);
    const { job } = await json(step);
    if (job.state === "done") return (await json(await call(api(`/notebooks/${notebook}/sources/${source.id}`), { as, env }))).source;
  }
  throw new Error("indexing never finished");
}

/** Parses a text/event-stream body into events. */
export async function events(response: Response): Promise<Array<{ event: string; data: any }>> {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const event = /^event: (.*)$/mu.exec(block)?.[1] ?? "message";
      const data = /^data: (.*)$/mu.exec(block)?.[1] ?? "null";
      return { event, data: JSON.parse(data) };
    });
}

export const runCalls = (env: Env) => (env.GATEWAY as FakeFetcher).calls.filter((r) => new URL(r.url).pathname === "/v1/run");

/** A WAV file of `seconds` of silence in the given format (default: 16 kHz mono 16-bit, what the page sends). */
export function wav(seconds: number, format: { rate?: number; channels?: number; bits?: number } = {}): Uint8Array {
  const rate = format.rate ?? 16000;
  const channels = format.channels ?? 1;
  const bits = format.bits ?? 16;
  const data = Math.round(seconds * rate) * channels * (bits / 8);
  const out = new Uint8Array(44 + data);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * (bits / 8), true);
  view.setUint16(32, channels * (bits / 8), true);
  view.setUint16(34, bits, true);
  ascii(36, "data");
  view.setUint32(40, data, true);
  return out;
}

export const chatCalls = (env: Env) => (env.GATEWAY as FakeFetcher).calls.filter((r) => new URL(r.url).pathname === "/v1/chat/completions");
export async function chatBodies(env: Env): Promise<any[]> {
  return Promise.all(chatCalls(env).map((r) => r.clone().json()));
}
