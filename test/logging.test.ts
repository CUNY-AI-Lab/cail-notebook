// Operational events carry no question, source text, title, URL, subject or token (plan 2.10).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cailErrorEnvelope, cailErrorResponse } from "@cuny-ai-lab/cail-client/testing";
import { ALICE, addSource, api, call, createNotebook, events as sse, json, legs, makeEnv } from "./helpers";

let lines: string[] = [];
beforeEach(() => {
  lines = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("<html><body><p>secret page</p></body></html>", { headers: { "content-type": "text/html" } }));
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());
const all = () => lines.join("\n");

describe("operational logging", () => {
  it("never carries content, titles, subjects or credentials", async () => {
    const SECRET = ["QUESTION-SECRET-WORDS", "SOURCE-SECRET-TEXT", "TITLE-SECRET", "PROVIDER-SECRET-BODY", "https://secret.example.org/path"];
    let fail = false;
    const env = await makeEnv({}, {
      chat: (body) => {
        if (fail) return { response: cailErrorResponse(503, cailErrorEnvelope({ code: "upstream_unavailable", message: "PROVIDER-SECRET-BODY", type: "server_error" }), { "x-should-retry": "true" }) };
        if (body.response_format) return { content: JSON.stringify({ summary: "SOURCE-SECRET-TEXT", topics: ["a", "b", "c", "d", "e"] }) };
        return { chunks: ["Answer about SOURCE-SECRET-TEXT [S1.1]."] };
      },
    });
    const id = await createNotebook(env, ALICE, "TITLE-SECRET");
    await addSource(env, id, "SOURCE-SECRET-TEXT is discussed here at some length. ".repeat(10), { title: "TITLE-SECRET" });
    const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
    await sse(await call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content: "QUESTION-SECRET-WORDS?" }, env }));
    fail = true;
    await sse(await call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content: "QUESTION-SECRET-WORDS again?" }, env }));
    await call(api(`/notebooks/${id}/sources/from-url`), { method: "POST", body: { url: "https://secret.example.org/path" }, env });
    const headers = await legs(ALICE);
    await call(api("/session"), { as: null, headers: { "x-cail-identity-jwt": "garbage.token.value", "x-cail-gateway-identity-jwt": headers["x-cail-gateway-identity-jwt"]! } });

    const text = all();
    expect(text).toContain("notebook.request.completed");
    expect(text).toContain("notebook.chat.turn");
    expect(text).toContain("notebook.chat.counts");
    expect(text).toContain("/notebook/api/notebooks/{id}/threads/{tid}/messages");
    expect(text).toContain("upstream_unavailable");
    expect(text).not.toContain("event_contract_error");
    for (const secret of [...SECRET, ALICE, id, headers["x-cail-identity-jwt"]!.slice(0, 40)]) expect(text, secret).not.toContain(secret);
  });
});
