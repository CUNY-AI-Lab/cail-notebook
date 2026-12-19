// The Gateway is reached only through the GATEWAY binding. A global fetch to the tools host from a
// same-zone Worker reaches the zone origin and answers 404; the double below does the same.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quotaExceededResponse } from "@cuny-ai-lab/cail-client/testing";
import { addSource, api, call, createNotebook, events, json, makeEnv } from "./helpers";
import { CATALOG } from "./catalog.fixture";
import { EVIDENCE_SCHEMAS, jsonFormat, PLAN_SCHEMA, REDUCE_SCHEMAS } from "../worker/src/gateway/formats";

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("zone origin", { status: 404 }));
});
afterEach(() => vi.restoreAllMocks());

describe("gateway binding and readiness", () => {
  it("health is ready through the binding, without identity", async () => {
    const env = await makeEnv({ CF_VERSION_METADATA: { id: "v-1", tag: "abc123", timestamp: "" } });
    const res = await call("/notebook/health", { as: null, env });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ status: "ready", version_id: "v-1", tag: "abc123" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("health is 503 when the binding's catalog read fails or the binding is missing", async () => {
    const broken = await makeEnv({}, { catalog: () => new Response("nope", { status: 500 }) });
    expect((await call("/notebook/health", { as: null, env: broken })).status).toBe(503);
    const unbound = await makeEnv({ GATEWAY: undefined });
    const res = await call("/notebook/health", { as: null, env: unbound });
    expect(res.status).toBe(503);
    expect((await json(res)).error.code).toBe("gateway_unavailable");
  });

  it("health is 503 when assets or identity configuration are missing", async () => {
    expect((await call("/notebook/health", { as: null, env: await makeEnv({ ASSETS: undefined }) })).status).toBe(503);
    expect((await call("/notebook/health", { as: null, env: await makeEnv({ CAIL_IDENTITY_JWKS: "{}" }) })).status).toBe(503);
  });

  it("every model call goes through the binding with the person's gateway leg", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    await addSource(env, id, "Some words about faction and passion. ".repeat(10));
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
    await events(await call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content: "What?" }, env }));
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const calls = (env.GATEWAY as unknown as { calls: Request[] }).calls.filter((r) => new URL(r.url).pathname !== "/v1/catalog");
    expect(calls.length).toBeGreaterThan(0);
    for (const r of calls) {
      // cail-client sends the person's Gateway leg as x-cail-identity-jwt (audience cail:gateway).
      const token = r.headers.get("x-cail-identity-jwt");
      expect(token).toBeTruthy();
      const claims = JSON.parse(atob(token!.split(".")[1]!.replace(/-/gu, "+").replace(/_/gu, "/")));
      expect(claims.aud).toBe("cail:gateway");
      expect(r.headers.get("x-cail-app")).toBe("notebook");
    }
  });

  it("quota_exceeded passes through as non-retryable", async () => {
    const env = await makeEnv({}, { chat: () => ({ response: quotaExceededResponse() }) });
    const id = await createNotebook(env);
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    // No sources yet: the studio refuses before any model call.
    expect(res.status).toBe(409);
    const ocr = await call(api("/ocr"), { method: "POST", body: { image: "aGVsbG8=" }, env });
    expect(ocr.status).toBe(429);
    const body = await json(ocr);
    expect(body.error.code).toBe("quota_exceeded");
    expect(ocr.headers.get("x-should-retry")).toBe("false");
  });
});

describe("only verified models are offered", () => {
  it("/api/models lists only verified IDs the catalog offers, by default the DeepSeek model alone", async () => {
    const ids = async (env: Awaited<ReturnType<typeof makeEnv>>) => (await json(await call(api("/models"), { env }))).models.map((m: { id: string }) => m.id);
    expect(await ids(await makeEnv())).toEqual(["deepseek-v4.1-flash-1214"]);
    expect(await ids(await makeEnv({ CHAT_MODELS_VERIFIED: "glm-5.3, deepseek-v4.1-flash-1214,retired-model" }))).toEqual(["glm-5.3", "deepseek-v4.1-flash-1214"]);
  });

  it("with no verified model active, the Gateway's top pick answers and the event is logged without content", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
    const env = await makeEnv({ CHAT_MODELS_VERIFIED: "retired-model" });
    const body = await json(await call(api("/models"), { env }));
    expect(body.models).toEqual([]);
    expect(body.default).toBe("deepseek-v4.1-flash-1214");
    const logged = lines.join("\n");
    expect(logged).toMatch(/notebook\.model\.unverified_default/u);
    expect(logged).not.toContain("retired-model");
  });
});

describe("the reply format follows the catalog row", () => {
  it("jsonFormat: the schema for a model that offers structured output, JSON mode otherwise", () => {
    expect(jsonFormat({ capabilities: ["text-generation", "structured-output"] }, "plan", PLAN_SCHEMA)).toEqual({ type: "json_schema", json_schema: { name: "plan", strict: false, schema: PLAN_SCHEMA } });
    expect(jsonFormat({ capabilities: ["text-generation", "function-calling"] }, "plan", PLAN_SCHEMA)).toEqual({ type: "json_object" });
    expect(jsonFormat(undefined, "plan", PLAN_SCHEMA)).toEqual({ type: "json_object" });
    // Every evidence and reduce schema names the fields its prompt asks for.
    expect(Object.keys((EVIDENCE_SCHEMAS.flashcards as any).properties.cards.items.properties)).toEqual(["front", "back", "citations", "quote"]);
    expect(Object.keys((REDUCE_SCHEMAS.faq as any).properties.items.items.properties)).toEqual(["question", "answer", "keys"]);
  });

  it("a source summary, a study aid's evidence and its reduce call each send the format the chosen model offers", async () => {
    // The catalog's default stays JSON mode; a second model offers structured output.
    const structured = { ...CATALOG.data.find((r) => r.id === "deepseek-v4.1-flash-1214")!, id: "gpt-oss-120b", recommended: false, tier: "advanced", capabilities: ["text-generation", "function-calling", "structured-output"] };
    const catalog = { ...CATALOG, data: [...CATALOG.data, structured] };
    const env = await makeEnv({ CHAT_MODELS_VERIFIED: "deepseek-v4.1-flash-1214,gpt-oss-120b" }, {
      catalog: () => Response.json(catalog),
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "S.", topics: ["a"] }) };
        if (system.startsWith("You gather material")) {
          const [, id, text] = /<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/u.exec(String(body.messages[1].content)) ?? [];
          const quote = String(text).split(/\s+/u).slice(0, 6).join(" ");
          return { content: JSON.stringify({ items: [{ question: "Q1", answer: "A", citations: [id], quote }, { question: "Q2", answer: "A", citations: [id], quote }] }) };
        }
        if (system.startsWith("You turn candidate items")) return { content: JSON.stringify({ items: [{ question: "Q", answer: "A", keys: ["K1"] }, { question: "Q2", answer: "A", keys: ["K2"] }] }) };
        if (body.response_format) return { content: JSON.stringify({ enough: true }) };
        return { content: "An answer [S1.1]." };
      },
    });
    const id = await createNotebook(env);
    await addSource(env, id, "Some words about faction and passion. ".repeat(10));
    for (const model of ["gpt-oss-120b", undefined]) {
      const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq", ...(model ? { model } : {}) }, env });
      expect(res.status).toBe(201);
    }
    const bodies = await Promise.all((env.GATEWAY as unknown as { calls: Request[] }).calls.filter((r) => new URL(r.url).pathname === "/v1/chat/completions").map((r) => r.clone().json() as Promise<any>));
    const formats = (model: string, prefix: string) => bodies.filter((b) => b.model === model && String(b.messages[0].content).startsWith(prefix)).map((b) => b.response_format.type);
    expect(formats("gpt-oss-120b", "You gather material")).toEqual(["json_schema"]);
    expect(formats("gpt-oss-120b", "You turn candidate items")).toEqual(["json_schema"]);
    expect(bodies.find((b) => b.model === "gpt-oss-120b" && b.response_format.type === "json_schema").response_format.json_schema.schema).toEqual(EVIDENCE_SCHEMAS.faq);
    expect(formats("deepseek-v4.1-flash-1214", "You gather material")).toEqual(["json_object"]);
    expect(formats("deepseek-v4.1-flash-1214", "You describe one source")).toEqual(["json_object"]);
  });
});
