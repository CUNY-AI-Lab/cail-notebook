import { describe, expect, it } from "vitest";
import { addSource, api, call, chatBodies, createNotebook, json, makeEnv } from "./helpers";
import { citeOutput, parseModelJson } from "../worker/src/artifacts/run";

const TEXT = `The Constitution was signed on September 17, 1787.\n\nThe Federalist No. 10 appeared on November 22, 1787.\n\nThe Bill of Rights was ratified on December 15, 1791.`;

async function setup(studioReply: (body: any) => string) {
  const env = await makeEnv({}, {
    chat: (body) => {
      const system = String(body.messages[0].content);
      if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "Dates.", topics: ["a", "b", "c", "d", "e"] }) };
      return { content: studioReply(body) };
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
});
