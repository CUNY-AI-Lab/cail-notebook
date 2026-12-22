import { describe, expect, it } from "vitest";
import { addSource, api, call, chatBodies, createNotebook, events, fakeVector, json, makeEnv, type GatewayOptions } from "./helpers";
import { firstQuery, MAX_PLANS, parsePlan } from "../worker/src/chat";
import { CATALOG } from "./catalog.fixture";
import type { Env } from "../worker/src/env";
import { limits, wholeContextLimit } from "../worker/src/limits";

/** Forces retrieval mode: nothing is small enough to read whole, whatever the model. */
const RETRIEVAL: Partial<Env> = { WHOLE_CONTEXT_TOKENS: "5", WHOLE_CONTEXT_CAP: "5" };

const TEXT = `# On Faction

By a faction, I understand a number of citizens who are united by some common impulse of passion.

There are two methods of curing the mischiefs of faction: removing its causes, or controlling its effects.

The latent causes of faction are thus sown in the nature of man.`;

async function setup(gw: GatewayOptions, overrides: Partial<Env> = {}) {
  const env = await makeEnv(overrides, {
    ...gw,
    chat: async (body, n) =>
      String(body.messages[0]?.content).startsWith("You describe one source")
        ? { content: JSON.stringify({ summary: "About faction.", topics: ["faction", "a", "b", "c", "d"] }) }
        : gw.chat
          ? gw.chat(body, n)
          : isPlan(body)
            ? { content: '{"enough": true}' }
            : { content: "ok" },
  });
  const id = await createNotebook(env);
  await addSource(env, id, TEXT, { title: "Federalist 10" });
  const thread = (await json(await call(api(`/notebooks/${id}/threads`), { method: "POST", body: {}, env }))).thread;
  const ask = (content: string, extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
    call(api(`/notebooks/${id}/threads/${thread.id}/messages`), { method: "POST", body: { content, ...extra }, env, ...(signal ? { signal } : {}) });
  return { env, id, thread, ask };
}

/** A planning call (JSON mode, the planner's prompt). */
const isPlan = (body: any) => Boolean(body.response_format) && String(body.messages[0]?.content).startsWith("You plan the searches");
const answerBodies = async (env: Env) => (await chatBodies(env)).filter((b) => !b.response_format);
const planBodies = async (env: Env) => (await chatBodies(env)).filter(isPlan);
const textOf = (evs: Array<{ event: string; data: any }>) => evs.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
const noToolVocabulary = (body: any) => {
  expect(body.tools).toBeUndefined();
  expect(body.tool_choice).toBeUndefined();
  expect(body.messages.some((m: any) => m.role === "tool" || m.tool_calls)).toBe(false);
};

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

  it("retrieval: searched in code, planned in JSON, answered from a request with no tool vocabulary", async () => {
    let plans = 0;
    const { env, ask } = await setup(
      {
        chat: (body) => {
          if (isPlan(body)) return { content: ++plans === 1 ? JSON.stringify({ enough: false, queries: ["latent causes of faction"], sources: ["S1"], read: [{ source: "S1", from: 1, to: 2 }], outline: [] }) : '{"enough": true}' };
          return { chunks: [`Its causes are sown in human nature [${/<passage id="(S1\.\d+)"/u.exec(body.messages.at(-1).content)?.[1]}].`] };
        },
      },
      RETRIEVAL,
    );
    const evs = await events(await ask("Where do factions come from?"));
    expect(evs.at(-1)!.event).toBe("done");
    expect(evs.at(-1)!.data.mode).toBe("search");
    expect(textOf(evs)).toContain("[[cite:");
    const plansSent = await planBodies(env);
    expect(plansSent).toHaveLength(MAX_PLANS);
    for (const plan of plansSent) {
      expect(plan.response_format).toEqual({ type: "json_object" });
      noToolVocabulary(plan);
    }
    // The first plan already sees what the search for the question found.
    expect(plansSent[0].messages[1].content).toContain('<passage id="S1.');
    expect(plansSent[1].messages[1].content).toContain('Searches made: "Where do factions come from?"; "latent causes of faction"');
    const [final] = await answerBodies(env);
    expect(final.stream).toBe(true);
    noToolVocabulary(final);
    const question = final.messages.at(-1);
    expect(question.role).toBe("user");
    expect(question.content).toMatch(/^Passages found in the sources for this question:\n<result/u);
    expect(question.content).toMatch(/Question: Where do factions come from\?$/u);
    expect(final.messages[0].content).not.toMatch(/search:|read_passages|tool/u);
    expect(evs.some((e) => e.event === "status" && e.data.text === "Searching for “latent causes of faction”")).toBe(true);
  });

  it("retrieval: a plan of garbage, of tool markup, or of nothing still gives a cited answer", async () => {
    const dsml = '<\uFF5CDSML\uFF5C calls><\uFF5CDSML\uFF5C invoke name="search"><\uFF5CDSML\uFF5C parameter name="query" string="true">x</\uFF5CDSML\uFF5C parameter></\uFF5CDSML\uFF5C invoke></\uFF5CDSML\uFF5C calls>';
    for (const reply of ["not json at all {", dsml, "", '{"enough": "maybe", "queries": "one"}']) {
      const { env, ask } = await setup(
        {
          chat: (body) => {
            if (isPlan(body)) return { content: reply };
            const found = /<passage id="(S1\.\d+)"/u.exec(body.messages.at(-1).content)?.[1];
            return { chunks: [`Sown in human nature [${found}].`] };
          },
        },
        RETRIEVAL,
      );
      const evs = await events(await ask("What are the latent causes of faction?"));
      expect(evs.at(-1)!.event, JSON.stringify(reply)).toBe("done");
      expect(textOf(evs)).toContain("[[cite:1]]");
      expect(JSON.stringify(evs)).not.toMatch(/DSML/u);
      expect(await planBodies(env)).toHaveLength(1);
    }
  });

  it("retrieval: a follow-up is searched with the question before it", async () => {
    const { env, ask } = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { chunks: ["Passion [S1.1]."] }) }, RETRIEVAL);
    await (await ask("What is a faction?")).text();
    await (await ask("And who is united by it?")).text();
    const embedded = (await Promise.all((env.GATEWAY as any).calls.filter((r: Request) => new URL(r.url).pathname === "/v1/embeddings").map((r: Request) => r.clone().json()))).flatMap((b: any) => b.input as string[]);
    expect(embedded).toContain("What is a faction? And who is united by it?");
    expect(firstQuery("Next?", [])).toBe("Next?");
    // The planner sees the conversation, so its queries can name what a follow-up refers to.
    const plan = (await planBodies(env)).at(-1);
    expect(plan.messages[1].content).toContain("Conversation so far (most recent last):\nPerson: What is a faction?\nAssistant: Passion [S1.1].");
  });

  it("plans are read tolerantly and bounded", () => {
    expect(parsePlan('```json\n{"enough": false, "queries": ["a", "b", "c", "d", "e"], "read": [{"source": "S2", "from": "4", "to": 9}]}\n```')).toMatchObject({ enough: false, queries: ["a", "b", "c", "d"], read: [{ source: "S2", from: 4, to: 9 }] });
    expect(parsePlan("").enough).toBe(true);
    expect(parsePlan("[1, 2]").enough).toBe(true);
  });

  it("final answer: markup instead of an answer is asked again plainly; markup after prose is dropped", async () => {
    const dsml = '<\uFF5CDSML\uFF5C calls><\uFF5CDSML\uFF5C invoke name="search"><\uFF5CDSML\uFF5C parameter name="query" string="true">more</\uFF5CDSML\uFF5C parameter></\uFF5CDSML\uFF5C invoke></\uFF5CDSML\uFF5C calls>';
    const only = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : body.stream ? { chunks: ["\n\n<", "\uFF5CDS", dsml.slice(4)] } : { content: "From passion and interest [S1.3]." }) }, RETRIEVAL);
    const evs = await events(await only.ask("Where do factions come from?"));
    expect(evs.at(-1)!.event).toBe("done");
    expect(textOf(evs)).not.toMatch(/DSML|\uFF5C/u);
    const retry = (await answerBodies(only.env)).at(-1);
    noToolVocabulary(retry);
    expect(retry.stream).toBeFalsy();
    expect(retry.messages.at(-1).content).toContain("You cannot search");

    const tail = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { chunks: ["Sown in human nature [S1.3]. ", dsml] }) }, RETRIEVAL);
    const out = await events(await tail.ask("Where do factions come from?"));
    expect(textOf(out)).toContain("human nature");
    expect(textOf(out)).not.toMatch(/DSML/u);
    expect(await answerBodies(tail.env)).toHaveLength(1);
  });

  it("final answer: nothing but markup twice is an honest error, not markup", async () => {
    const dsml = '<\uFF5CDSML\uFF5C calls><\uFF5CDSML\uFF5C invoke name="search"></\uFF5CDSML\uFF5C invoke></\uFF5CDSML\uFF5C calls>';
    const { ask } = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : body.stream ? { chunks: [dsml] } : { content: dsml }) }, RETRIEVAL);
    const evs = await events(await ask("Where do factions come from?"));
    expect(evs.at(-1)!.event).toBe("error");
    expect(JSON.stringify(evs)).not.toMatch(/DSML/u);
  });

  it("retrieval: the footer names the source read", async () => {
    const { ask } = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { chunks: ["Sown in human nature [S1.3]."] }) }, RETRIEVAL);
    const evs = await events(await ask("What are the latent causes of faction?"));
    expect(evs.some((e) => e.event === "status" && e.data.text === "Searching your sources")).toBe(true);
    expect(evs.at(-1)!.data.sources_read).toBe("Searched the source; read passages from S1");
  });

  it("retrieval: when no search finds anything, the footer says so and counts the searches", async () => {
    let plans = 0;
    const { ask } = await setup(
      {
        // Meaning search is down, and no keyword matches: every search comes back empty.
        embeddings: (inputs) => (inputs.length === 1 && /zebra/iu.test(inputs[0]!) ? new Response("down", { status: 500 }) : inputs.map(fakeVector)),
        chat: (body) => (isPlan(body) ? { content: ++plans === 1 ? '{"enough": false, "queries": ["zebra stripes"]}' : '{"enough": true}' } : { content: "The sources do not mention zebras. [no-source]" }),
      },
      RETRIEVAL,
    );
    const evs = await events(await ask("Zebra?"));
    expect(evs.at(-1)!.data.sources_read).toBe("Searched the sources 2 times; nothing matched");
  });

  it("retrieval: one empty search is reported once", async () => {
    const { ask } = await setup(
      {
        embeddings: (inputs) => (inputs.length === 1 && /zebra/iu.test(inputs[0]!) ? new Response("down", { status: 500 }) : inputs.map(fakeVector)),
        chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { content: "The sources do not mention zebras. [no-source]" }),
      },
      RETRIEVAL,
    );
    const evs = await events(await ask("Zebra?"));
    expect(evs.at(-1)!.data.sources_read).toBe("Searched the sources once; nothing matched");
  });

  it("the whole-read limit follows the model's context window, between the floor and the cap", () => {
    const l = { wholeContextTokens: 60_000, wholeContextCap: 200_000 };
    expect(wholeContextLimit(l, null)).toBe(60_000);
    expect(wholeContextLimit(l, undefined)).toBe(60_000);
    expect(wholeContextLimit(l, 100_000)).toBe(60_000);
    expect(wholeContextLimit(l, 256_000)).toBe(128_000);
    expect(wholeContextLimit(l, 400_000)).toBe(200_000);
    expect(wholeContextLimit(l, 1_048_576)).toBe(200_000);
    expect(wholeContextLimit({ wholeContextTokens: 60_000, wholeContextCap: 150_000 }, 400_000)).toBe(150_000);
    // The default, from the release harness: whole reads stop at 60,000 tokens for every model.
    expect(wholeContextLimit(limits({} as Env), 1_048_576)).toBe(60_000);
  });

  it("a model with a large context window reads more sources whole than the floor allows", async () => {
    // The floor alone would force retrieval; the default model's 1M window lifts the limit to the cap.
    const { env, ask } = await setup({ chat: () => ({ content: "Passion [S1.1]." }) }, { WHOLE_CONTEXT_TOKENS: "5" });
    const evs = await events(await ask("What is a faction?"));
    expect(evs.at(-1)!.data.mode).toBe("whole");
    const [body] = await answerBodies(env);
    expect(body.tools).toBeUndefined();
  });

  it("retrieval: a citation of a passage never found is dropped", async () => {
    const { ask } = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { chunks: ["Claim [S1.0]."] }) }, RETRIEVAL);
    const evs = await events(await ask("Question?"));
    expect(textOf(evs)).not.toContain("[[cite:");
    expect(evs.at(-1)!.data.dropped_citations).toBe(1);
  });

  it("retrieval: a follow-up keeps citations to passages cited earlier, with their text resupplied", async () => {
    const { env, ask } = await setup(
      {
        chat: (body) => {
          if (isPlan(body)) return { content: '{"enough": true}' };
          const all = body.messages.map((m: any) => String(m.content ?? "")).join("\n");
          const followUp = body.messages.filter((m: any) => m.role === "user").length > 1;
          if (followUp) return { content: `Again: sown in human nature [${/\[(S1\.\d+)\]/u.exec(all)?.[1] ?? "S1.9"}].` };
          return { content: `Its causes are sown in human nature [${/<passage id="(S1\.\d+)"/u.exec(all)?.[1]}].` };
        },
      },
      RETRIEVAL,
    );
    const first = await events(await ask("Where do factions come from?"));
    expect(textOf(first)).toContain("[[cite:1]]");
    const second = await events(await ask("Say that again?"));
    expect(textOf(second)).toContain("[[cite:1]]");
    expect(second.at(-1)!.data.dropped_citations).toBe(0);
    const followUpBody = (await answerBodies(env)).at(-1);
    expect(followUpBody.messages[0].content).toMatch(/Passages cited earlier in this conversation:\n<passage id="S1\.\d+"/u);
  });

  it("any text-generation model may answer; function calling is not required", async () => {
    const catalog = structuredClone(CATALOG) as any;
    const gemma = catalog.data.find((r: any) => r.id === "gemma-4-26b-a4b-it");
    gemma.capabilities = ["text-generation"];
    const { env, ask } = await setup({ catalog: () => Response.json(catalog), chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { chunks: ["Passion [S1.1]."] }) }, { ...RETRIEVAL, CHAT_MODELS_VERIFIED: "gemma-4-26b-a4b-it" });
    await (await ask("Q?", { model: "gemma-4-26b-a4b-it" })).text();
    expect((await answerBodies(env))[0].model).toBe("gemma-4-26b-a4b-it");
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

  it("a person's own model choice is used when it is verified and the catalog offers it", async () => {
    const { env, ask } = await setup({ chat: () => ({ content: "Answer [S1.1]." }) }, { CHAT_MODELS_VERIFIED: "deepseek-v4.1-flash-1214,glm-5.3,bge-m3" });
    await (await ask("Q?", { model: "glm-5.3" })).text();
    await (await ask("Q?", { model: "bge-m3" })).text();
    const bodies = await answerBodies(env);
    expect(bodies[0].model).toBe("glm-5.3");
    expect(bodies[1].model).toBe("deepseek-v4.1-flash-1214");
  });

  it("a model not on the verified list is answered by the default", async () => {
    const { env, id, ask } = await setup({ chat: () => ({ content: "Answer [S1.1]." }) });
    await (await ask("Q?", { model: "glm-5.3" })).text();
    expect((await answerBodies(env))[0].model).toBe("deepseek-v4.1-flash-1214");
    // Alice's notebook limit is shared across this file.
    expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).ok).toBe(true);
  });

  it("the citing reminder ends the last user message, once, for a listed model only", async () => {
    const reminder = /Reminder: end each sentence and each list item that states something from the sources with its own passage ID\. A citation at the end of a paragraph does not cover the sentences before it\.$/u;
    for (const extra of [{}, RETRIEVAL]) {
      const { env, id, ask } = await setup({ chat: (body) => (isPlan(body) ? { content: '{"enough": true}' } : { content: "Answer [S1.1]." }) }, { ...extra, CHAT_MODELS_VERIFIED: "deepseek-v4.1-flash-1214,glm-5.3", CITING_REMINDER_MODELS: "glm-5.3" });
      await (await ask("Q?", { model: "glm-5.3" })).text();
      await (await ask("Q?")).text();
      const [listed, plain] = await answerBodies(env);
      const users = (body: any) => body.messages.filter((m: any) => m.role === "user").map((m: any) => String(m.content));
      expect(users(listed!).at(-1)).toMatch(reminder);
      expect(users(listed!).join("\n").match(/Reminder: end each sentence/gu)).toHaveLength(1);
      expect(String(listed!.messages[0].content)).not.toMatch(/Reminder: end each sentence/u);
      expect(users(plain!).join("\n")).not.toMatch(/Reminder: end each sentence/u);
      expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).ok).toBe(true);
    }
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

describe("answers that end early", () => {
  const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`;
  const stream = (body: BodyInit) => ({ response: new Response(body, { headers: { "content-type": "text/event-stream" } }) });
  const messagesOf = async (env: Env, id: string, tid: string) => (await json(await call(api(`/notebooks/${id}/threads/${tid}/messages`), { env }))).messages;
  // Alice's notebook limit is shared across this file: each of these removes its own.
  const remove = async (env: Env, id: string) => expect((await call(api(`/notebooks/${id}`), { method: "DELETE", env })).ok).toBe(true);

  it("a stream that ends without finishing is kept and marked dropped", async () => {
    const { env, id, thread, ask } = await setup({ chat: () => stream(delta("Half an answer [S1.1]")) });
    expect((await events(await ask("Q?"))).at(-1)).toMatchObject({ event: "done", data: { cut: "dropped" } });
    expect((await messagesOf(env, id, thread.id)).at(-1)).toMatchObject({ role: "assistant", content: "Half an answer [[cite:1]]", cut: "dropped" });
    await remove(env, id);
  });

  it("an error in the middle of an answer keeps what was written", async () => {
    const { env, id, thread, ask } = await setup({ chat: () => stream(`${delta("Some text. ")}data: ${JSON.stringify({ error: { code: "x", message: "y" } })}\n\n`) });
    expect((await events(await ask("Q?"))).at(-1)).toMatchObject({ event: "done", data: { cut: "dropped" } });
    expect((await messagesOf(env, id, thread.id)).at(-1)).toMatchObject({ content: "Some text. ", cut: "dropped" });
    await remove(env, id);
  });

  it("an answer that reaches the length limit is marked; whole ones are not", async () => {
    const replies = [{ chunks: ["Stops mid"], finish_reason: "length" }, { chunks: ["Whole."] }, stream(`${delta("Whole.")}data: [DONE]`)];
    let n = 0;
    const { env, id, thread, ask } = await setup({ chat: () => replies[n++]! });
    for (const cut of ["length", null, null]) expect((await events(await ask(`Q${n}?`))).at(-1)).toMatchObject({ event: "done", data: { cut } });
    expect((await messagesOf(env, id, thread.id)).filter((m: any) => m.role === "assistant").map((m: any) => m.cut)).toEqual(["length", null, null]);
    await remove(env, id);
  });

  it("stopping keeps what was written, marked stopped", async () => {
    const { env, id, thread, ask } = await setup({ chat: () => stream(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(delta("Useful text. "))) })) });
    const controller = new AbortController();
    const reader = (await ask("Q?", {}, controller.signal)).body!.getReader();
    let seen = "";
    for (let i = 0; i < 20 && !seen.includes("Useful"); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    expect(seen).toContain("Useful");
    controller.abort();
    // The page is no longer reading; the turn must not wait for it.
    await reader.cancel().catch(() => undefined);
    let last: any;
    for (let i = 0; i < 20 && last?.role !== "assistant"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      last = (await messagesOf(env, id, thread.id)).at(-1);
    }
    expect(last).toMatchObject({ role: "assistant", content: "Useful text. ", cut: "stopped" });
    await remove(env, id);
  });

  it("asking a failed question again stores it once and shows it to the model once", async () => {
    let n = 0;
    const { env, id, thread, ask } = await setup({ chat: () => (n++ === 0 ? { response: new Response("x", { status: 500 }) } : { content: "Fine." }) });
    expect((await events(await ask("Same?"))).at(-1)!.event).toBe("error");
    await (await ask("Same?")).text();
    expect((await messagesOf(env, id, thread.id)).map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect((await answerBodies(env)).at(-1).messages.map((m: any) => m.role)).toEqual(["system", "user"]);
    await remove(env, id);
  });

  it("a conversation keeps a name its author gives it", async () => {
    const { env, id, thread, ask } = await setup({});
    const path = api(`/notebooks/${id}/threads/${thread.id}`);
    expect((await json(await call(path, { method: "PATCH", body: { title: "Week 5" }, env }))).thread).toMatchObject({ id: thread.id, title: "Week 5" });
    await (await ask("Q?")).text();
    expect((await json(await call(api(`/notebooks/${id}/threads`), { env }))).threads[0].title).toBe("Week 5");
    expect((await call(path, { method: "PATCH", body: { title: " " }, env })).status).toBe(400);
    await remove(env, id);
  });
});
