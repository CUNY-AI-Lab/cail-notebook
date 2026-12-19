// Phase 9: a table across sources (plan section 11).
import { describe, expect, it } from "vitest";
import { citeCells, matrixColumns } from "../worker/src/artifacts/matrix";
import { ALICE, addSource, api, call, chatBodies, createNotebook, json, makeEnv } from "./helpers";

const COLUMNS = [
  { label: "Method", ask: "How the study was done" },
  { label: "Findings", ask: "What it found" },
];

/** A scripted reply: the first cell cites the first passage shown; the second is not stated. */
const rowReply = (body: any, override?: (ids: string[]) => unknown) => {
  const ids = [...String(body.messages[1].content).matchAll(/<passage id="(S\d+\.\d+)"/gu)].map((m) => m[1]!);
  return { content: JSON.stringify(override ? override(ids) : { cells: [{ text: "A survey of dock workers.", citations: [ids[0]] }, { text: "Not stated in this source.", citations: [] }] }) };
};

async function setup(reply: (body: any) => { content: string } = (b) => rowReply(b)) {
  const env = await makeEnv({}, {
    chat: (body) => {
      const system = String(body.messages[0].content);
      if (system.startsWith("You fill in one row")) return reply(body);
      if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A study.", topics: ["docks"], questions: [] }) };
      return { content: "ok" };
    },
  });
  const id = await createNotebook(env);
  const a = await addSource(env, id, "The survey of dock workers was done in 1911. ".repeat(30), { title: "Survey" });
  const b = await addSource(env, id, "Interviews with families at the harbour in 1912. ".repeat(30), { title: "Interviews" });
  const create = (body: Record<string, unknown>, as = ALICE) => call(api(`/notebooks/${id}/artifacts`), { method: "POST", env, as, body: { kind: "matrix", ...body } });
  const row = (aid: string, source_id: string, as = ALICE) => call(api(`/notebooks/${id}/artifacts/${aid}/rows`), { method: "POST", env, as, body: { source_id } });
  return { env, id, a, b, create, row };
}

describe("tables across sources", () => {
  it("checks the columns", () => {
    expect(matrixColumns([{ label: "  Method ", ask: "How\n it was done" }])).toEqual([{ label: "Method", ask: "How it was done" }]);
    for (const bad of [[], Array.from({ length: 7 }, () => ({ label: "A" })), [{ label: "" }], [{ label: "x".repeat(61) }], [{ label: "A", ask: "x".repeat(201) }], "Method", [{ ask: "no label" }]])
      expect(() => matrixColumns(bad)).toThrow(/1 to 6 columns/u);
  });

  it("creates an empty table listing its sources at once, with no model call; refuses bad columns and over 30 sources", async () => {
    const { env, a, b, create } = await setup();
    const before = (await chatBodies(env)).length;
    const res = await create({ columns: COLUMNS, sourceIds: [a.id, b.id] });
    expect(res.status).toBe(201);
    const { artifact } = await json(res);
    expect(artifact).toMatchObject({ kind: "matrix", title: "Table", citations: [], body: { columns: COLUMNS, rows: [], pending: [a.id, b.id] } });
    expect((await chatBodies(env)).length).toBe(before);
    expect((await create({ columns: [] })).status).toBe(400);
    const many = await create({ columns: COLUMNS, sourceIds: Array.from({ length: 31 }, () => a.id) });
    // Duplicates collapse to the one source, so this is allowed; the 30-source limit is checked on real sources below.
    expect(many.status).toBe(201);
  });

  it("refuses more than 30 sources", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const ids: string[] = [];
    for (let i = 0; i < 31; i++) ids.push((await addSource(env, id, `Note ${i} about the harbour.`, { title: `N${i}` })).id);
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", env, body: { kind: "matrix", columns: COLUMNS, sourceIds: ids } });
    expect(res.status).toBe(400);
    expect((await json(res)).error.message).toBe("Tick 30 sources or fewer for a table.");
  }, 60_000);

  it("fills rows one source at a time, numbering citations across rows and keeping only supplied IDs", async () => {
    const { a, b, create, row, env } = await setup((body) => rowReply(body, (ids) => ({ cells: [{ text: "A survey.", citations: [ids[0], "S9.99"] }, { text: "Something uncited.", citations: ["S9.1"] }] })));
    const { artifact } = await json(await create({ columns: COLUMNS, sourceIds: [a.id, b.id] }));
    const first = (await json(await row(artifact.id, a.id))).artifact;
    expect(first.body.pending).toEqual([b.id]);
    expect(first.body.rows[0]).toMatchObject({ source_id: a.id, source_n: 1, status: "ok", cells: [{ text: "A survey.", citations: [1] }, { text: "Not stated in this source.", citations: [] }] });
    const second = (await json(await row(artifact.id, b.id))).artifact;
    expect(second.body.pending).toEqual([]);
    expect(second.body.rows[1]).toMatchObject({ source_id: b.id, source_n: 2, cells: [{ citations: [2] }, { citations: [] }] });
    expect(second.citations.map((c: any) => [c.marker, c.id])).toEqual([[1, "S1.1"], [2, "S2.1"]]);
    // The row's prompt carried the escaped columns and only that source's passages.
    const rowCalls = (await chatBodies(env)).filter((x) => String(x.messages[0].content).startsWith("You fill in one row"));
    expect(String(rowCalls[0].messages[0].content)).toContain("<columns>\n1. Method: How the study was done\n2. Findings: What it found\n</columns>");
    expect(String(rowCalls[0].messages[1].content)).not.toContain('id="S2.');
  });

  it("a long source is read through its best passages per column, not whole", async () => {
    const { env, id, create, row } = await setup();
    const long = await addSource(env, id, Array.from({ length: 3400 }, (_, i) => `Paragraph ${i} on the harbour, the docks and the strike committee's methods.`).join("\n\n"), { title: "Long report" });
    expect(long.token_estimate).toBeGreaterThan(60_000);
    const { artifact } = await json(await create({ columns: COLUMNS, sourceIds: [long.id] }));
    expect((await row(artifact.id, long.id)).status).toBe(200);
    const call1 = (await chatBodies(env)).filter((x) => String(x.messages[0].content).startsWith("You fill in one row")).at(-1);
    const shown = [...String(call1.messages[1].content).matchAll(/<passage id="/gu)].length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThanOrEqual(12);
  }, 120_000);

  it("an unusable reply makes a failed row; Retry replaces it", async () => {
    let broken = true;
    const { a, create, row } = await setup((body) => (broken ? { content: "not json" } : rowReply(body)));
    const { artifact } = await json(await create({ columns: COLUMNS, sourceIds: [a.id] }));
    const failed = (await json(await row(artifact.id, a.id))).artifact;
    expect(failed.body).toMatchObject({ pending: [], rows: [{ source_id: a.id, status: "failed", cells: [] }] });
    broken = false;
    const fixed = (await json(await row(artifact.id, a.id))).artifact;
    expect(fixed.body.rows).toHaveLength(1);
    expect(fixed.body.rows[0]).toMatchObject({ status: "ok" });
  });

  it("a busy Gateway is an error and the source stays to do", async () => {
    const { a, create, row } = await setup(() => ({ response: Response.json({ error: { code: "rate_limited", message: "Slow down." } }, { status: 429 }) }) as any);
    const { artifact } = await json(await create({ columns: COLUMNS, sourceIds: [a.id] }));
    expect((await row(artifact.id, a.id)).status).toBe(429);
  });

  it("only rows for the table's sources", async () => {
    const { a, b, create, row } = await setup();
    const { artifact } = await json(await create({ columns: COLUMNS, sourceIds: [a.id] }));
    expect((await row(artifact.id, b.id)).status).toBe(400);
  });

  it("keeps a cell's text only with a supplied citation", () => {
    const supplied = new Map([["S1.2", { id: "S1.2", source_id: "s", source_n: 1, source_title: "T", page: null, seq: 2 }]]);
    const out = citeCells([{ text: "Cited.", citations: ["[s1.2]"] }, { text: "Invented.", citations: ["S1.9"] }, { text: "", citations: [] }], 3, supplied);
    expect(out.cells.map((c) => [c.text, c.targets.map((t) => t.id)])).toEqual([["Cited.", ["S1.2"]], ["Not stated in this source.", []], ["Not stated in this source.", []]]);
    expect(() => citeCells([{ text: "One.", citations: [] }], 2, supplied)).toThrow();
  });
});
