// Local stand-in for Doorway around the real Worker (`npm run dev`, and the citation evaluation).
// It signs both identity legs with a throwaway test issuer, presents requests on the tools origin,
// and gives the Worker a GATEWAY binding that is either a scripted double (default) or a forwarder
// to a local proxy (GATEWAY_PROXY) that holds a personal Gateway key in its own memory, and an
// ADMISSION_SHARING stand-in: every test subject has the email <name>@example.cuny.edu, and alice
// teaches one class that bob is in.
import { createTestIdentityIssuer, TEST_SUBJECTS, type TestIdentityIssuer } from "@cuny-ai-lab/cail-identity/testing";
import { quotaSnapshotBody } from "@cuny-ai-lab/cail-client/testing";
import worker from "../../worker/src/index";
import type { Env } from "../../worker/src/env";
import type { AdmissionSharing } from "../../worker/src/sharing";
import { APP_AUDIENCE } from "../../worker/src/identity";
import { ORIGIN } from "../../worker/src/security";
import { notebookStub } from "../../worker/src/store/address";

export { NotebookStore } from "../../worker/src/store/NotebookStore";

interface DevEnv extends Env {
  GATEWAY_PROXY?: string;
  DEV_SUBJECT?: string;
}

let issuer: Promise<TestIdentityIssuer> | undefined;

async function devHandle(email: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dev-handle:${email.trim().toLowerCase()}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const DEV_PEOPLE = Object.entries(TEST_SUBJECTS).map(([name, subject]) => ({ name, subject, email: `${name}@example.cuny.edu` }));
const DEV_CLASS = { classId: "dev-class-hist210", title: "HIST 210 (local)", termLabel: "Spring 2027", studentCount: 1 };

const devAdmission: AdmissionSharing = {
  async sharingHandles({ emails }) {
    return {
      ok: true,
      results: await Promise.all(
        emails.map(async (email) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(email) ? { email: email.toLowerCase(), handle: await devHandle(email) } : { email, invalid: true as const })),
      ),
    };
  },
  async sharingProfile({ subject }) {
    const person = DEV_PEOPLE.find((p) => p.subject === subject);
    return { ok: true, handles: person ? [await devHandle(person.email)] : [], displayName: person ? person.name[0]!.toUpperCase() + person.name.slice(1) : null, classIds: person?.name === "bob" ? [DEV_CLASS.classId] : [] };
  },
  async sharingTaughtClasses({ subject }) {
    return { ok: true, classes: subject === TEST_SUBJECTS.alice ? [DEV_CLASS] : [] };
  },
  // No mail locally: the invitation link is printed to the dev server's console instead.
  async sendShareInvitation({ email, token, requestId }) {
    console.log(`[dev] invitation for ${email}: /notebook/join?code=${token}`);
    return { status: "accepted", requestId };
  },
  // No mail locally: only the fact of a warning is printed (no title, no subject).
  async sendRetentionWarning({ requestId }) {
    console.log("[dev] deletion warning accepted");
    return { status: "accepted", requestId };
  },
};

function vector(text: string): number[] {
  const v: number[] = Array.from({ length: 1024 }, () => 0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 2166136261;
    for (const ch of word) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619);
    const at = (h >>> 0) % 1024;
    v[at] = (v[at] ?? 0) + 1;
  }
  if (!v.some((x) => x !== 0)) v[0] = 1;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

const CATALOG = {
  object: "list",
  data: [
    { id: "dev-model", object: "model", name: "Local scripted model", task: "Text Generation", recommended: true, tier: "recommended", order: 1, status: "active", modality: "text", provider: "workers-ai", upstream_model: "dev", pricing_known: "catalog", streaming: true, sunset: null, capabilities: ["text-generation", "function-calling", "vision"], context_length: 131072, registry_url: null, pricing: { currency: "USD", unit: "million_tokens", input: 0, output: 0, basis: "standard" }, model_name: "dev", model_group: "dev" },
    { id: "whisper-large-v3-turbo", object: "model", name: "Whisper Large v3 Turbo", task: "Automatic Speech Recognition", recommended: true, tier: "recommended", order: 7, status: "active", modality: "text", provider: "workers-ai", upstream_model: "whisper-large-v3-turbo", pricing_known: "catalog", streaming: false, sunset: null, capabilities: ["automatic-speech-recognition"], context_length: null, registry_url: null, model_name: "whisper", model_group: "whisper" },
    { id: "bge-m3", object: "model", name: "BGE M3", task: "Text Embeddings", recommended: false, tier: "advanced", order: 11, status: "active", modality: "text", provider: "workers-ai", upstream_model: "bge-m3", pricing_known: "catalog", streaming: false, sunset: null, capabilities: ["text-embedding"], context_length: null, registry_url: null, pricing: { currency: "USD", unit: "million_tokens", input: 0, output: 0, basis: "standard" }, model_name: "bge-m3", model_group: "bge" },
  ],
};

/** A question containing "at length" gets a long answer, streamed over several seconds. */
const LONG = /\bat length\b/iu;
const lastUserText = (messages: Array<{ role?: unknown; content: unknown }>) => {
  const last = [...messages].reverse().find((m) => m.role === "user");
  return typeof last?.content === "string" ? last.content : "";
};

/**
 * The scripted speech model: one segment every 5 seconds of the part's audio, saying where it is.
 * A part whose audio is louder than silence anywhere is "speech"; pure silence gives no segments.
 */
function scriptedTranscription(input: { audio?: unknown }): Response {
  const binary = atob(typeof input.audio === "string" ? input.audio : "");
  const seconds = Math.max(0, (binary.length - 44) / 32000);
  let loud = false;
  for (let at = 44; at + 1 < binary.length && !loud; at += 64) loud = Math.abs((binary.charCodeAt(at) | (binary.charCodeAt(at + 1) << 8)) << 16 >> 16) > 300;
  const segments = [];
  if (loud) for (let start = 0; start < seconds; start += 5) segments.push({ start, end: Math.min(seconds, start + 5), text: `Liberty is to faction what air is to fire, said ${Math.floor(start)} seconds into this part.`, words: [] });
  return Response.json({ transcription_info: { language: "en", duration: seconds }, text: segments.map((s) => s.text).join(" "), segments, vtt: "" });
}

/** The scripted map step of a study aid: items from one source, each quoting the start of a passage it was given. */
function scriptedEvidence(prompt: string): Record<string, unknown> {
  const passages = [...prompt.matchAll(/<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/gu)].map((m) => ({ id: m[1] as string, quote: (m[2] as string).split(/\s+/u).slice(0, 8).join(" ") }));
  if (!passages.length) return {};
  const at = (i: number) => passages[Math.min(i, passages.length - 1)] as { id: string; quote: string };
  const cite = (i: number) => ({ citations: [at(i).id], quote: at(i).quote });
  if (prompt.includes("flashcards: a term"))
    return {
      cards: [
        { front: "Faction", back: "A number of citizens united by a common interest.", ...cite(0) },
        { front: "Republic", back: "Government in which a scheme of representation takes place.", ...cite(1) },
        { front: "Liberty", back: "What air is to fire, an aliment without which faction expires.", ...cite(0) },
      ],
    };
  if (prompt.includes("open discussion questions"))
    return {
      questions: [
        { question: "Is faction a danger to be cured or a condition to be managed?", draws_on: "Madison's two methods of curing faction.", ...cite(0) },
        { question: "Why might a large republic control faction better than a small one?", draws_on: "The argument for extending the sphere.", ...cite(0) },
      ],
    };
  if (prompt.includes("dated events")) return { events: [{ date_text: "1787", sort_key: "1787", event: "The Federalist No. 10 is published.", ...cite(0) }] };
  if (prompt.includes("multiple-choice"))
    return { questions: [0, 1].map((i) => ({ question: `Scripted question ${i + 1}?`, choices: ["One", "Two", "Three", "Four"], correct_index: i, explanation: "As the source says.", ...cite(i) })) };
  if (prompt.includes("key points this source makes")) return { points: [0, 1].map((i) => ({ text: `Scripted point ${i + 1}.`, ...cite(i) })) };
  if (prompt.includes("key terms with definitions"))
    return {
      key_terms: ["Faction", "Republic", "Liberty"].map((term, i) => ({ term, definition: `What the source calls ${term.toLowerCase()}.`, ...cite(i) })),
      concepts: [{ heading: "Curing faction", explanation: "Removing its causes or controlling its effects.", ...cite(0) }],
      review_questions: [{ question: "What are the two methods of curing faction?", answer: "Removing its causes, or controlling its effects.", ...cite(0) }],
    };
  return {
    items: [
      { question: "What is this notebook about?", answer: "Its sources.", ...cite(0) },
      { question: "Where does it say so?", answer: "In the passages cited.", ...cite(0) },
    ],
  };
}

/** The scripted reduce step: one item per candidate key, in order, keeping its question or text. */
function scriptedReduce(prompt: string): Record<string, unknown> {
  const lines = [...prompt.matchAll(/^(K\d+) \[S\d+\] (.*)$/gmu)].map((m) => ({ key: m[1] as string, fields: Object.fromEntries((m[2] as string).split(" | ").map((f) => [f.slice(0, f.indexOf(": ")), f.slice(f.indexOf(": ") + 2)])) as Record<string, string> }));
  if (prompt.includes("Write a summary of the sources")) return { title: "Scripted summary", overview: "What the sources say, scripted.", sections: [{ heading: "Points", points: lines.map((l) => ({ text: l.fields.text, keys: [l.key] })) }] };
  if (prompt.includes("frequently asked questions")) return { items: lines.map((l) => ({ question: l.fields.question, answer: l.fields.answer, keys: [l.key] })) };
  if (prompt.includes("central concepts")) return { concepts: lines.map((l) => ({ heading: l.fields.heading, explanation: l.fields.explanation, keys: [l.key] })) };
  return { groups: [{ heading: "Faction", questions: lines.map((l) => ({ question: l.fields.question, draws_on: l.fields.draws_on, keys: [l.key] })) }] };
}

/** The scripted Gateway: answers cite the first passages it was shown. */
async function scripted(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/v1/catalog") return Response.json(CATALOG);
  if (path === "/v1/quota") return Response.json(quotaSnapshotBody());
  if (path === "/v1/run") {
    const body = (await request.json()) as { model?: string; input?: { audio?: unknown } };
    // A slow model, as the real one is (about a tenth of the audio's length), shortened.
    await new Promise((r) => setTimeout(r, 400));
    return scriptedTranscription(body.input ?? {});
  }
  if (path === "/v1/embeddings") {
    const { input } = (await request.json()) as { input: string[] };
    return Response.json({ object: "list", model: "bge-m3", data: input.map((text, index) => ({ object: "embedding", index, embedding: vector(text) })) });
  }
  if (path === "/v1/chat/completions") {
    const body = (await request.json()) as { stream?: boolean; response_format?: unknown; messages: Array<{ role?: unknown; content: unknown }> };
    const prompt = body.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
    const ids = [...new Set([...prompt.matchAll(/<passage id="(S\d+\.\d+)"/gu)].map((m) => m[1] as string))].slice(0, 3);
    let content: string;
    if (body.response_format) {
      content = prompt.startsWith("You describe one source")
        ? JSON.stringify({ summary: "A local summary written by the scripted Gateway.", topics: ["one", "two", "three", "four", "five"], questions: ["What does this source argue?", "Which examples does it give?", "What does it leave open?"] })
        : prompt.startsWith("You fill in one row")
          ? JSON.stringify({ cells: (/<columns>\n([\s\S]*?)\n<\/columns>/u.exec(prompt)?.[1] ?? "").split("\n").map((_, i) => (i === 1 ? { text: "Not stated in this source.", citations: [] } : { text: `What this source says, scripted (column ${i + 1}).`, citations: ids.slice(0, 1) })) })
        : prompt.startsWith("You gather material from one source")
          ? JSON.stringify(scriptedEvidence(prompt))
          : prompt.startsWith("You turn candidate items")
            ? JSON.stringify(scriptedReduce(prompt))
            : JSON.stringify({});
      // A study aid takes a moment, as a real one does, so the card being written can be seen.
      if (!prompt.startsWith("You describe one source")) await new Promise((r) => setTimeout(r, 1500));
    } else if (ids.length && LONG.test(lastUserText(body.messages))) {
      // A long, slow answer for checking streaming by eye and in the end-to-end tests.
      content = Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1} of a long scripted answer, written slowly so that scrolling can be tried while it arrives [${ids[i % ids.length]}].`).join("\n\n");
    } else {
      content = ids.length ? `This is a scripted local answer. It cites the first passage [${ids[0]}].\n\nAnd another [${ids[1] ?? ids[0]}].` : "The sources do not say [no-source].";
    }
    const pause = ids.length && LONG.test(lastUserText(body.messages)) ? 25 : 30;
    if (!body.stream) return Response.json({ id: "dev", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] });
    const words = content.split(/(?<= )/u);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const enc = new TextEncoder();
        for (const word of words) {
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })}\n\n`));
          await new Promise((r) => setTimeout(r, pause));
        }
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
}

/** Real mode: forward to the local key-holding proxy. The test-issuer JWT is not sent on. */
function forwarder(base: string): Fetcher {
  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.delete("x-cail-identity-jwt");
      return fetch(`${base}${url.pathname}${url.search}`, { method: request.method, headers, body: request.body, signal: request.signal });
    },
  } as unknown as Fetcher;
}

async function evalSearch(env: DevEnv, params: URLSearchParams): Promise<Response> {
  const notebook = params.get("notebook") ?? "";
  const query = (params.get("q") ?? "").slice(0, 2000);
  const subject = env.DEV_SUBJECT || TEST_SUBJECTS.alice;
  let vector: number[] | null = null;
  const embedded = await fetch(`${env.GATEWAY_PROXY}/v1/embeddings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: env.EMBEDDING_MODEL, input: [query] }) });
  if (embedded.ok) vector = ((await embedded.json()) as { data: Array<{ embedding: number[] }> }).data[0]?.embedding ?? null;
  const stub = notebookStub(env, subject, notebook);
  // debug=1 adds the vector and keyword lists before fusion (scripts/eval/retrieval-variants.mjs).
  return Response.json(await stub.search({ query, vector, k: Number(params.get("k") ?? "12"), debug: params.get("debug") === "1" }));
}

export default {
  async fetch(request: Request, env: DevEnv, ctx: ExecutionContext): Promise<Response> {
    const iss = await (issuer ??= createTestIdentityIssuer());
    const local = new URL(request.url);
    // Local evaluation only (scripts/eval/all.mjs, real-Gateway mode): the hybrid search a chat turn
    // starts with, for one question, to measure retrieval apart from the model.
    if (env.GATEWAY_PROXY && local.pathname === "/__eval/search") return evalSearch(env, local.searchParams);
    const url = new URL(`${local.pathname}${local.search}`, ORIGIN);
    if (local.pathname === "/" || local.pathname === "/launch/notebook") return Response.redirect(`${local.origin}/notebook/`, 302);
    // Local only: a browser test may act as another test person with `x-dev-as: bob`. This stand-in
    // for Doorway is never deployed, and the header is dropped before the request reaches the Worker.
    const as = request.headers.get("x-dev-as");
    const subject = (as && as in TEST_SUBJECTS ? TEST_SUBJECTS[as as keyof typeof TEST_SUBJECTS] : null) || env.DEV_SUBJECT || TEST_SUBJECTS.alice;
    const headers = new Headers(request.headers);
    headers.delete("x-dev-as");
    headers.set("x-cail-identity-jwt", await iss.mintIdentityJwt({ audience: APP_AUDIENCE, subject }));
    headers.set("x-cail-gateway-identity-jwt", await iss.mintIdentityJwt({ audience: "cail:gateway", subject }));
    if (request.method !== "GET" && request.method !== "HEAD") headers.set("origin", ORIGIN);
    const forwarded = new Request(url, { method: request.method, headers, body: request.body, signal: request.signal, redirect: "manual" });
    const gateway = env.GATEWAY_PROXY ? forwarder(env.GATEWAY_PROXY) : ({ fetch: (i: RequestInfo | URL, init?: RequestInit) => scripted(new Request(i, init)) } as unknown as Fetcher);
    const response = await worker.fetch(forwarded, { ...env, GATEWAY: gateway, ADMISSION_SHARING: devAdmission, CAIL_IDENTITY_JWKS: iss.jwksJson, CAIL_IDENTITY_ISSUER: iss.issuer, CAIL_LOG_ENV: "development" }, ctx);
    const location = response.headers.get("location");
    if (location?.startsWith(ORIGIN)) {
      const out = new Response(response.body, response);
      out.headers.set("location", location.replace(ORIGIN, local.origin));
      return out;
    }
    return response;
  },
} satisfies ExportedHandler<DevEnv>;
