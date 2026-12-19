import { describe, expect, it } from "vitest";
import { addSource, api, call, chatBodies, createNotebook, json, makeEnv } from "./helpers";
import { BALANCED_TOKENS, citeOutput, parseModelJson, pruneUncited, readOutput, STUDIO_SEARCH_TOKENS, topicQueries } from "../worker/src/artifacts/run";
import { estimateTokens } from "../worker/src/passages";

const TEXT = `The Constitution was signed on September 17, 1787.\n\nThe Federalist No. 10 appeared on November 22, 1787.\n\nThe Bill of Rights was ratified on December 15, 1791.`;

async function setup(studioReply: (body: any) => string, finish?: string) {
  const env = await makeEnv({}, {
    chat: (body) => {
      const system = String(body.messages[0].content);
      if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "Dates.", topics: ["a", "b", "c", "d", "e"] }) };
      return { content: studioReply(body), ...(finish ? { finish_reason: finish } : {}) };
    },
  });
  const id = await createNotebook(env);
  await addSource(env, id, TEXT, { title: "Dates" });
  return { env, id };
}

describe("studio", () => {
  it("makes a timeline in JSON mode, keeps supplied citations and saves it", async () => {
    const { env, id } = await setup(() =>
      JSON.stringify({ events: [
        { date_text: "September 17, 1787", sort_key: "1787-09-17", event: "Constitution signed", citations: ["S1.1"] },
        { date_text: "November 22, 1787", sort_key: "1787-11-22", event: "Federalist 10", citations: ["S1.1", "S9.9"] },
        { date_text: "1791", sort_key: "1791", event: "Bill of Rights", citations: ["S1.1"] },
      ] }),
    );
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "timeline" }, env });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact).toMatchObject({ kind: "timeline", title: "Timeline", mode: "whole" });
    expect(artifact.body.events[0].citations).toEqual([1]);
    expect(artifact.body.events[1].citations).toEqual([1]);
    expect(artifact.citations[0]).toMatchObject({ marker: 1, id: "S1.1" });
    const studio = (await chatBodies(env)).find((b) => String(b.messages[0].content).includes("timeline"));
    expect(studio.response_format).toEqual({ type: "json_object" });
    const listed = await json(await call(api(`/notebooks/${id}/artifacts`), { env }));
    expect(listed.artifacts).toHaveLength(1);
    expect((await call(api(`/notebooks/${id}/artifacts/${artifact.id}`), { method: "DELETE", env })).status).toBe(204);
  });

  it("rejects output that is not the schema, or mostly uncited, with 502 invalid_model_response", async () => {
    const bad = await setup(() => "not json at all");
    const r1 = await call(api(`/notebooks/${bad.id}/artifacts`), { method: "POST", body: { kind: "faq" }, env: bad.env });
    expect(r1.status).toBe(502);
    expect((await json(r1)).error.code).toBe("invalid_model_response");
    expect(r1.headers.get("x-should-retry")).toBe("false");

    const uncited = await setup(() => JSON.stringify({ items: [
      { question: "Q1", answer: "A1", citations: [] },
      { question: "Q2", answer: "A2", citations: ["S5.5"] },
      { question: "Q3", answer: "A3", citations: ["S1.1"] },
    ] }));
    const r2 = await call(api(`/notebooks/${uncited.id}/artifacts`), { method: "POST", body: { kind: "faq" }, env: uncited.env });
    expect(r2.status).toBe(502);
  });

  it("rejects an unknown kind", async () => {
    const { env, id } = await setup(() => "{}");
    expect((await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "podcast" }, env })).status).toBe(400);
  });

  it("parses fenced JSON and validates quiz answers", () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    const supplied = new Map([["S1.1", { id: "S1.1", source_id: "s", source_n: 1, source_title: "t", page: null, seq: 1 }]]);
    const { citations } = citeOutput({ items: [{ citations: ["s1.1"] }, { citations: ["[S1.1]"] }] }, supplied);
    expect(citations).toHaveLength(1);
  });

  it("a reply cut off mid-item keeps the items that were complete", async () => {
    const item = (n: number) => `{"question": "Q${n}", "answer": "A${n}", "citations": ["S1.1"]}`;
    const cut = `{"items": [${item(1)}, ${item(2)}, ${item(3)}, ${item(4)}, {"question": "Q5", "answ`;
    const { env, id } = await setup(() => cut, "length");
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.body.items.map((i: any) => i.question)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    // Too little left before the cut: the honest "ran out of room" error, not a broken output.
    const short = await setup(() => `{"items": [${item(1)}, {"question": "Q2", "ans`, "length");
    const r2 = await call(api(`/notebooks/${short.id}/artifacts`), { method: "POST", body: { kind: "faq" }, env: short.env });
    expect(r2.status).toBe(502);
    expect((await json(r2)).error.code).toBe("model_output_limit");
  });

  it("drops uncited items and keeps the rest when enough remain, saying how many went", async () => {
    const items = [1, 2, 3, 4, 5].map((n) => ({ question: `Q${n}`, answer: `A${n}`, citations: n === 2 ? [] : n === 4 ? ["S9.9"] : ["S1.1"] }));
    const { env, id } = await setup(() => JSON.stringify({ items }));
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.body.items.map((i: any) => i.question)).toEqual(["Q1", "Q3", "Q5"]);
    expect(artifact.items_dropped).toBe(2);
    const listed = (await json(await call(api(`/notebooks/${id}/artifacts`), { env }))).artifacts[0];
    expect(listed.items_dropped).toBe(2);
  });

  it("prunes empty groups with their uncited items, never the root", () => {
    const body = { title: "T", overview: "O", sections: [{ heading: "A", points: [{ text: "x", citations: [] }] }, { heading: "B", points: [{ text: "y", citations: [1] }, { text: "z", citations: [] }] }] };
    expect(pruneUncited(body)).toBe(2);
    expect(body.sections).toEqual([{ heading: "B", points: [{ text: "y", citations: [1] }] }]);
    const empty = { items: [{ citations: [] }] };
    expect(pruneUncited(empty)).toBe(1);
    expect(empty).toEqual({ items: [] });
  });

  it("repairs the usual faults in model JSON", () => {
    expect(parseModelJson('<think>plan</think>\n{"a": [1, 2,], }')).toEqual({ a: [1, 2] });
    expect(parseModelJson('Here it is:\n```json\n{"a": "line one\nline two"}\n```\nDone.')).toEqual({ a: "line one\nline two" });
    expect(parseModelJson('{"a": 1} trailing words')).toEqual({ a: 1 });
    expect(() => parseModelJson("no json")).toThrow();
    // A cut-off reply: closed at its last complete item, and only items the schema accepts survive.
    const out = readOutput("flashcards", '{"cards": [{"front": "F1", "back": "B1", "citations": ["S1.1"]}, {"front": "F2", "back": "B2", "citations": ["S1.1"]}, {"front": "F3", "ba', true);
    expect(out.cut).toBe(true);
    expect((out.value as any).cards).toHaveLength(2);
  });

  it("names every kind when the kind is unknown", async () => {
    const { env, id } = await setup(() => "{}");
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "podcast" }, env });
    expect((await json(res)).error.message).toContain("flashcards, discussion questions or a table");
  });
});

/** The passage IDs supplied to the model in a studio call's user message. */
const supplied = (body: any) => [...String(body.messages[1].content).matchAll(/<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/gu)].map((m) => ({ id: m[1]!, text: m[2]! }));
const studioCall = async (env: any) => (await chatBodies(env)).filter((b) => b.response_format && !String(b.messages[0].content).startsWith("You describe one source")).at(-1);

describe("studio coverage and focus", () => {
  it("over many sources that would fit whole, every source is supplied, no one source crowds out the rest, and the prompt asks for spread", async () => {
    const env = await makeEnv({}, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A letter.", topics: ["harbour"] }) };
        const first = supplied(body)[0]?.id ?? "S1.1";
        return { content: JSON.stringify({ items: [{ question: "Q", answer: "A", citations: [first] }, { question: "Q2", answer: "A2", citations: [first] }] }) };
      },
    });
    const id = await createNotebook(env);
    // One long report (about 50,000 tokens) and fourteen short letters: everything fits whole.
    const paragraph = (i: number) => `Section ${i} of the harbour commission report on wages, piers and the strike of 1910. `.repeat(6);
    await addSource(env, id, Array.from({ length: 400 }, (_, i) => paragraph(i)).join("\n\n"), { title: "Report" });
    for (let n = 2; n <= 15; n++) await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday.`, { title: `Letter ${n}` });
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    expect((await json(res)).artifact.mode).toBe("summaries");
    const body = await studioCall(env);
    const passages = supplied(body);
    const tokensOf = (n: number) => passages.filter((p) => p.id.startsWith(`S${n}.`)).reduce((sum, p) => sum + estimateTokens(p.text), 0);
    for (let n = 1; n <= 15; n++) expect(tokensOf(n), `S${n}`).toBeGreaterThan(0);
    expect(tokensOf(1)).toBeLessThanOrEqual(Math.floor((3 * BALANCED_TOKENS) / 15));
    expect(String(body.messages[0].content)).toContain("The passages come from 15 sources. Spread the items across them");
  }, 120_000);

  it("read whole, an output that loses its citations is tried once more with the balanced plan", async () => {
    let studio = 0;
    const env = await makeEnv({}, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A letter.", topics: ["harbour", "strike"] }) };
        studio++;
        const first = supplied(body)[0]?.id ?? "S1.1";
        // The first answer cites passages that were never supplied, as a model lost in a long context does.
        return { content: JSON.stringify({ items: [1, 2].map((k) => ({ question: `Q${k}`, answer: "A", citations: [studio === 1 ? "S99.1" : first] })) }) };
      },
    });
    const id = await createNotebook(env);
    await addSource(env, id, "The dockers met on a Tuesday.\n\nWages were cut in the spring.", { title: "Letter" });
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    expect((await json(res)).artifact.mode).toBe("summaries");
    expect(studio).toBe(2);
  });

  it("over forty sources too long to read whole, every source supplies a passage and the budget holds", async () => {
    const env = await makeEnv({ STUDIO_WHOLE_TOKENS: "5" } as any, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A letter.", topics: ["harbour", "strike"] }) };
        const first = supplied(body)[0]?.id ?? "S1.1";
        return { content: JSON.stringify({ items: [{ question: "Q", answer: "A", citations: [first] }, { question: "Q2", answer: "A2", citations: [first] }] }) };
      },
    });
    const id = await createNotebook(env);
    for (let n = 1; n <= 40; n++) {
      await addSource(env, id, `Letter ${n} from the harbour office.\n\nThe dockers of pier ${n} met on a Tuesday.\n\nWages at pier ${n} were cut in the spring.`, { title: `Letter ${n}` });
    }
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact.mode).toBe("summaries");
    expect(artifact.sources_offered).toBe(40);
    const passages = supplied(await studioCall(env));
    const sourcesSeen = new Set(passages.map((p) => Number(p.id.slice(1).split(".")[0])));
    for (let n = 1; n <= 40; n++) expect(sourcesSeen.has(n)).toBe(true);
    expect(passages.reduce((sum, p) => sum + estimateTokens(p.text), 0)).toBeLessThanOrEqual(STUDIO_SEARCH_TOKENS);
    // In source, then passage, order.
    const keys = passages.map((p) => p.id.slice(1).split(".").map(Number) as [number, number]);
    expect([...keys].sort((a, b) => a[0] - b[0] || a[1] - b[1])).toEqual(keys);
  }, 120_000);

  it("draws topics from the sources in turn", () => {
    const src = (n: number, topics: string[]) => ({ id: `s${n}`, n, title: "", language: null, summary: null, topics, token_estimate: 1, status: "ready", sections: 0 });
    expect(topicQueries([src(2, ["b1", "b2"]), src(1, ["a1", "A1", "a2"])], 3)).toEqual(["a1", "b1", "b2"]);
  });

  it("a focus reaches the prompt escaped, is refused over 300 characters, and is kept with what the study aid drew on", async () => {
    const env = await makeEnv({}, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "Dates.", topics: ["a"] }) };
        const ids = supplied(body).map((p) => p.id);
        const one = ids.find((x) => x.startsWith("S1.")) ?? "S1.1";
        const two = ids.find((x) => x.startsWith("S2.")) ?? "S2.1";
        return { content: JSON.stringify({ items: [{ question: "Q1", answer: "A1", citations: [one] }, { question: "Q2", answer: "A2", citations: [two] }] }) };
      },
    });
    const id = await createNotebook(env);
    await addSource(env, id, TEXT, { title: "Dates" });
    await addSource(env, id, "The Federalist was written by Hamilton, Madison and Jay.", { title: "Authors" });
    await addSource(env, id, "A third source nobody cites.", { title: "Unused" });
    const tooLong = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq", focus: "x".repeat(301) }, env });
    expect(tooLong.status).toBe(400);
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq", focus: "  week 5 <b>readings</b> " }, env });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    const system = String((await studioCall(env)).messages[0].content);
    expect(system).toContain("<focus>week 5 ‹b›readings‹/b›</focus>");
    expect(system.indexOf("<focus>")).toBeLessThan(system.indexOf("Rules:"));
    expect(artifact).toMatchObject({ sources_used: [1, 2], sources_offered: 3, sources_unused: [3], focus: "week 5 <b>readings</b>" });
    const listed = (await json(await call(api(`/notebooks/${id}/artifacts`), { env }))).artifacts[0];
    expect(listed).toMatchObject({ sources_used: [1, 2], sources_offered: 3, focus: "week 5 <b>readings</b>" });
    expect(listed.body._meta).toBeUndefined();
  });

  it("makes flashcards and discussion questions, and refuses them under-cited", async () => {
    const cards = (cited: boolean) => JSON.stringify({ cards: ["Signed?", "Federalist 10?", "Bill of Rights?"].map((front) => ({ front, back: "1787", citations: cited ? ["S1.1"] : [] })) });
    const good = await setup(() => cards(true));
    const made = await json(await call(api(`/notebooks/${good.id}/artifacts`), { method: "POST", body: { kind: "flashcards" }, env: good.env }));
    expect(made.artifact).toMatchObject({ kind: "flashcards", title: "Flashcards" });
    expect(made.artifact.body.cards[0].citations).toEqual([1]);
    const bad = await setup(() => cards(false));
    expect((await call(api(`/notebooks/${bad.id}/artifacts`), { method: "POST", body: { kind: "flashcards" }, env: bad.env })).status).toBe(502);

    const discussion = (cited: boolean) => JSON.stringify({ groups: [{ heading: "Founding", questions: ["Why ratify?", "Why then?"].map((question) => ({ question, draws_on: "The dates of signing.", citations: cited ? ["S1.1"] : [] })) }] });
    const d = await setup(() => discussion(true));
    const dm = await json(await call(api(`/notebooks/${d.id}/artifacts`), { method: "POST", body: { kind: "discussion" }, env: d.env }));
    expect(dm.artifact).toMatchObject({ kind: "discussion", title: "Discussion questions" });
    const dbad = await setup(() => discussion(false));
    expect((await call(api(`/notebooks/${dbad.id}/artifacts`), { method: "POST", body: { kind: "discussion" }, env: dbad.env })).status).toBe(502);
  });
});
