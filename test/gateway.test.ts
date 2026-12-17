// The Gateway is reached only through the GATEWAY binding. A global fetch to the tools host from a
// same-zone Worker reaches the zone origin and answers 404; the double below does the same.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quotaExceededResponse } from "@cuny-ai-lab/cail-client/testing";
import { addSource, api, call, createNotebook, events, json, makeEnv } from "./helpers";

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
