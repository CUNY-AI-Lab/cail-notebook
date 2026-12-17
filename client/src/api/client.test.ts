import { describe, expect, it, vi } from "vitest";
import { ApiError, createApi, RESTART_KEY, type StorageLike } from "./client";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const lost = (code = "authentication_required") =>
  new Response(JSON.stringify({ error: { code, message: "Sign in.", request_id: "r1", launch: "/launch/notebook" } }), { status: 401, headers: { "content-type": "application/json" } });

describe("api client: lost session", () => {
  it.each(["authentication_required", "invalid_credential", "session_invalid"])("a 401 %s with launch navigates exactly once, even when several requests fail together", async (code) => {
    const assign = vi.fn();
    const storage = memoryStorage();
    const api = createApi({ fetchImpl: async () => lost(code), location: { assign, href: "https://tools.ailab.gc.cuny.edu/notebook/" }, storage, now: () => 1_000_000 });
    const settled = vi.fn();
    for (let i = 0; i < 5; i++) api.get("/notebooks").then(settled, settled);
    await flush();
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/launch/notebook");
    expect(storage.data.get(RESTART_KEY)).toBe("1000000");
    // The page is leaving: nothing reports an error on the way out.
    expect(settled).not.toHaveBeenCalled();
  });

  it("a second burst within the guard window does not navigate again but asks for a sign-in link", async () => {
    const assign = vi.fn();
    const storage = memoryStorage();
    let now = 1_000_000;
    const first = createApi({ fetchImpl: async () => lost(), location: { assign, href: "x" }, storage, now: () => now });
    void first.get("/notebooks");
    await flush();
    expect(assign).toHaveBeenCalledTimes(1);

    // The sign-in came back to this page (a fresh load), and the session is still missing.
    now += 20_000;
    const onSignInRequired = vi.fn();
    const second = createApi({ fetchImpl: async () => lost(), location: { assign, href: "x" }, storage, now: () => now, onSignInRequired });
    const results = await Promise.allSettled([second.get("/notebooks"), second.get("/quota"), second.get("/models")]);
    expect(assign).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      const error = (result as PromiseRejectedResult).reason as ApiError;
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(401);
      expect(error.signInUrl).toBe("/launch/notebook");
    }
    expect(onSignInRequired).toHaveBeenCalledWith("/launch/notebook");

    // After the window has passed, one more automatic restart is allowed.
    now += 60_000;
    const third = createApi({ fetchImpl: async () => lost(), location: { assign, href: "x" }, storage, now: () => now });
    void third.get("/notebooks");
    await flush();
    expect(assign).toHaveBeenCalledTimes(2);
  });

  it("without sessionStorage it never navigates on its own", async () => {
    const assign = vi.fn();
    const api = createApi({ fetchImpl: async () => lost(), location: { assign, href: "x" }, storage: null });
    await expect(api.get("/notebooks")).rejects.toMatchObject({ status: 401, signInUrl: "/launch/notebook" });
    expect(assign).not.toHaveBeenCalled();
  });

  it("a launch path that is not a /launch/ path falls back to the notebook's", async () => {
    const assign = vi.fn();
    const response = new Response(JSON.stringify({ error: { code: "authentication_required", message: "x", request_id: "r", launch: "https://evil.example/" } }), { status: 401 });
    const api = createApi({ fetchImpl: async () => response, location: { assign, href: "x" }, storage: memoryStorage() });
    void api.get("/notebooks");
    await flush();
    expect(assign).toHaveBeenCalledWith("/launch/notebook");
  });

  it("a 401 without launch is an ordinary error", async () => {
    const assign = vi.fn();
    const response = new Response(JSON.stringify({ error: { code: "forbidden", message: "No.", request_id: "r" } }), { status: 401 });
    const api = createApi({ fetchImpl: async () => response, location: { assign, href: "x" }, storage: memoryStorage() });
    await expect(api.get("/x")).rejects.toMatchObject({ code: "forbidden", message: "No." });
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("api client: requests and errors", () => {
  it("sends same-origin JSON with a request ID", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ notebook: { id: "n" } }), { status: 201 }));
    const api = createApi({ fetchImpl, storage: memoryStorage() });
    await expect(api.post("/notebooks", { title: "T" })).resolves.toEqual({ notebook: { id: "n" } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/notebook/api/notebooks");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.body).toBe(JSON.stringify({ title: "T" }));
    const headers = init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-cail-request-id"]).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it("surfaces the envelope's message, code, request ID and retry hint", async () => {
    const response = new Response(JSON.stringify({ error: { code: "quota_exceeded", message: "You have used this month's allowance.", request_id: "req-9" } }), { status: 429, headers: { "x-should-retry": "false" } });
    const api = createApi({ fetchImpl: async () => response, storage: memoryStorage() });
    const error = (await api.get("/quota").catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("You have used this month's allowance.");
    expect(error.code).toBe("quota_exceeded");
    expect(error.status).toBe(429);
    expect(error.requestId).toBe("req-9");
    expect(error.retry).toBe(false);
  });

  it("an unreadable error body still gives a friendly message", async () => {
    const api = createApi({ fetchImpl: async () => new Response("<html>bad gateway</html>", { status: 502 }), storage: memoryStorage() });
    await expect(api.get("/x")).rejects.toMatchObject({ code: "service_unavailable", status: 502 });
  });

  it("a network failure is a friendly error; an abort stays an abort", async () => {
    const api = createApi({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); }, storage: memoryStorage() });
    await expect(api.get("/x")).rejects.toMatchObject({ code: "network_error" });
    const controller = new AbortController();
    controller.abort();
    const aborting = createApi({ fetchImpl: async () => { throw new DOMException("Aborted", "AbortError"); }, storage: memoryStorage() });
    await expect(aborting.get("/x", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("204 resolves to undefined", async () => {
    const api = createApi({ fetchImpl: async () => new Response(null, { status: 204 }), storage: memoryStorage() });
    await expect(api.del("/notebooks/x")).resolves.toBeUndefined();
  });

  it("an error event inside a stream goes through the same sign-in rule", async () => {
    const assign = vi.fn();
    const api = createApi({ fetchImpl: async () => new Response("{}"), location: { assign, href: "x" }, storage: memoryStorage() });
    void api.failWith(401, { code: "authentication_required", message: "x", request_id: "r", launch: "/launch/notebook" });
    await flush();
    expect(assign).toHaveBeenCalledTimes(1);
    await expect(api.failWith(502, { code: "upstream_error", message: "The model failed.", request_id: "r" })).rejects.toMatchObject({ message: "The model failed." });
  });
});
