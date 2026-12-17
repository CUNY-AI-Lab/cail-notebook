import { describe, expect, it } from "vitest";
import { addSource, api, call, chatBodies, createNotebook, events, json, makeEnv, type GatewayOptions } from "./helpers";
import { MAX_TOOL_ROUNDS } from "../worker/src/chat";
import type { Env } from "../worker/src/env";

const TEXT = `# On Faction

By a faction, I understand a number of citizens who are united by some common impulse of passion.

There are two methods of curing the mischiefs of faction: removing its causes, or controlling its effects.

The latent causes of faction are thus sown in the nature of man.`;

async function setup(gw: GatewayOptions, overrides: Partial<Env> = {}) {
  const env = await makeEnv(overrides, {
    ...gw,
    chat: async (body, n) => (body.response_format ? { content: JSON.stringify({ summary: "About faction.", topics: ["faction", "a", "b", "c", "d"] }) } : gw.chat ? gw.chat(body, n) : { content: "ok" }),
  });
  const id = await createNotebook(env);
  await addSource(env, id, TEXT, { title: "Federalist 10" });
  const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
  const ask = (content: string, extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
    call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content, ...extra }, env, ...(signal ? { signal } : {}) });
  return { env, id, thread, ask };
}

const answerBodies = async (env: Env) => (await chatBodies(env)).filter((b) => !b.response_format);

describe("chat", () => {
  it("whole-context: sends every passage, no tools, rewrites citations and stores the answer", async () => {
    const { env, id, thread, ask } = await setup({
      chat: () => ({ chunks: ["A faction is a group united by passion [S1", ".1]. ", "Invented [S7.7]. ", "\n\nThe sources do not discuss parties [no-source]."] }),
    });
    const res = await ask("What is a faction?");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const evs = await events(res);
    const kinds = evs.map((e) => e.event);
    expect(kinds).toContain("citations");
    expect(kinds.at(-1)).toBe("done");
    const text = evs.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    expect(text).toContain("[[cite:1]]");
    expect(text).toContain("[[nosource]]");
    expect(text).not.toContain("S7.7");
    const done = evs.at(-1)!.data;
    expect(done).toMatchObject({ mode: "whole", dropped_citations: 1 });

    const [body] = await answerBodies(env);
    expect(body.tools).toBeUndefined();
    expect(body.stream).toBe(true);
    expect(body.messages[0].content).toContain('<passage id="S1.1"');
    expect(body.max_tokens).toBeGreaterThan(256);

    const stored = await json(await call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { env }));
    expect(stored.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(stored.messages[1].citations[0]).toMatchObject({ marker: 1, id: "S1.1", source_title: "Federalist 10" });
  });

  it("history goes back to the model with IDs, not chips", async () => {
    const { env, ask } = await setup({ chat: () => ({ content: "Passion [S1.1]." }) });
    await (await ask("First?")).text();
    await (await ask("Second?")).text();
    const bodies = await answerBodies(env);
    const history = bodies[1].messages.map((m: any) => m.content).join("\n");
    expect(history).toContain("Passion [S1.1].");
    expect(history).not.toContain("[[cite:");
  });

  it("retrieval: a bounded tool loop, then a streamed answer with tool_choice none", async () => {
    const { env, ask } = await setup(
      {
        chat: (body) =>
          body.stream
            ? { chunks: ["Its causes are sown in human nature [S1.3]."] }
            : { tool_calls: [{ id: `c${body.messages.length}`, name: "search", arguments: JSON.stringify({ query: "causes of faction" }) }] },
      },
      { WHOLE_CONTEXT_TOKENS: "5" },
    );
    const evs = await events(await ask("Where do factions come from?"));
    expect(evs.at(-1)!.event).toBe("done");
    expect(evs.at(-1)!.data.mode).toBe("search");
    const bodies = await answerBodies(env);
    const rounds = bodies.filter((b) => !b.stream);
    expect(rounds).toHaveLength(MAX_TOOL_ROUNDS);
    expect(rounds[0].tools.map((t: any) => t.function.name)).toEqual(["search", "read_passages", "list_sources"]);
    const final = bodies.at(-1);
    expect(final.stream).toBe(true);
    expect(final.tool_choice).toBe("none");
    const toolResult = final.messages.find((m: any) => m.role === "tool");
    expect(toolResult.content).toContain('<passage id="S1.');
    expect(evs.some((e) => e.event === "status" && /Searching/u.test(e.data.text))).toBe(true);
  });

  it("retrieval: a citation of a passage never returned by a tool is dropped", async () => {
    const { ask } = await setup(
      {
        chat: (body, n) =>
          body.stream ? { chunks: ["Claim [S1.0]."] } : n <= 1 ? { tool_calls: [{ id: "c1", name: "read_passages", arguments: JSON.stringify({ source_id: "S1", from_seq: 2, to_seq: 3 }) }] } : { content: "" , tool_calls: [{ id: "c2", name: "list_sources", arguments: "{}" }] },
      },
      { WHOLE_CONTEXT_TOKENS: "5" },
    );
    const evs = await events(await ask("Question?"));
    const text = evs.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    expect(text).not.toContain("[[cite:");
    expect(evs.at(-1)!.data.dropped_citations).toBe(1);
  });

  it("retrieval: a follow-up keeps citations to passages cited earlier, with their text resupplied", async () => {
    // First turn: one search, then an answer citing S1.3. Follow-up: the model answers at once,
    // without a tool call, citing the same passage again (what the RF CUNY test showed).
    const { env, ask } = await setup(
      {
        chat: (body) => {
          const all = body.messages.map((m: any) => String(m.content ?? "")).join("\n");
          const followUp = body.messages.filter((m: any) => m.role === "user").length > 1;
          if (followUp) {
            // Cite the passage the earlier answer cited, without searching again.
            const earlier = /\[(S1\.\d+)\]/u.exec(all)?.[1] ?? "S1.9";
            return { content: `Again: sown in human nature [${earlier}].` };
          }
          const found = /<passage id="(S1\.\d+)"/u.exec(all)?.[1];
          return found ? { content: `Its causes are sown in human nature [${found}].` } : { tool_calls: [{ id: "c1", name: "search", arguments: JSON.stringify({ query: "causes of faction" }) }] };
        },
      },
      { WHOLE_CONTEXT_TOKENS: "5" },
    );
    const first = await events(await ask("Where do factions come from?"));
    expect(first.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toContain("[[cite:1]]");
    const second = await events(await ask("Say that again?"));
    const text = second.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    expect(text).toContain("[[cite:1]]");
    expect(second.at(-1)!.data.dropped_citations).toBe(0);
    expect(second.at(-1)!.data.sources_read).not.toMatch(/found no relevant passages/u);
    const followUpBody = (await answerBodies(env)).at(-1);
    expect(followUpBody.messages[0].content).toContain("Passages cited earlier in this conversation");
    expect(followUpBody.messages[0].content).toMatch(/Passages cited earlier in this conversation:\n<passage id="S1\.\d+"/u);
  });

  it("an empty answer cut off by length is model_output_limit", async () => {
    const { ask } = await setup({ chat: () => ({ chunks: [], finish_reason: "length" }) });
    const evs = await events(await ask("Question?"));
    expect(evs.at(-1)).toMatchObject({ event: "error", data: { error: { code: "model_output_limit" } } });
  });

  it("refuses a question when nothing is included", async () => {
    const { env, id, ask } = await setup({});
    const { sources } = await json(await call(api(`/notebooks/${id}/sources`), { env }));
    await call(api(`/notebooks/${id}/sources/${sources[0].id}`), { method: "PATCH", body: { included: false }, env });
    const evs = await events(await ask("Question?"));
    expect(evs.at(-1)).toMatchObject({ event: "error", data: { error: { code: "no_sources" } } });
  });

  it("a person's own model choice is used when the catalog offers it", async () => {
    const { env, ask } = await setup({ chat: () => ({ content: "Answer [S1.1]." }) });
    await (await ask("Q?", { model: "glm-5.3" })).text();
    await (await ask("Q?", { model: "bge-m3" })).text();
    const bodies = await answerBodies(env);
    expect(bodies[0].model).toBe("glm-5.3");
    expect(bodies[1].model).toBe("deepseek-v4.1-flash-1214");
  });

  it("cancelling the request aborts the Gateway call", async () => {
    let seen: AbortSignal | undefined;
    let started!: () => void;
    const streaming = new Promise<void>((resolve) => (started = resolve));
    const controller = new AbortController();
    const { env, ask } = await setup({});
    const gatewayFetch = env.GATEWAY!.fetch.bind(env.GATEWAY);
    env.GATEWAY = {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname === "/v1/chat/completions") {
          seen = request.signal;
          started();
          return Promise.resolve(new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } }));
        }
        return gatewayFetch(request);
      },
    } as Fetcher;
    const res = await ask("Q?", {}, controller.signal);
    const reading = res.text().catch(() => "");
    await streaming;
    controller.abort();
    await reading;
    expect(seen?.aborted).toBe(true);
  });

  it("validates the question", async () => {
    const { ask } = await setup({});
    expect((await ask("   ")).status).toBe(400);
    expect((await ask("x".repeat(8001))).status).toBe(400);
  });
});
