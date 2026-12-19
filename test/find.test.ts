// Phase 6: "Find in sources" (plan section 8.1). Exact words, no model call.
import { runInDurableObject } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { matchRanges, snippetFor } from "../worker/src/store/find";
import { notebookStub } from "../worker/src/store/address";
import type { NotebookStore } from "../worker/src/store/NotebookStore";
import { ALICE, BOB, addSource, api, call, chatCalls, createNotebook, json, makeEnv } from "./helpers";

const MADISON = `By a faction, I understand a number of citizens who are united by some common impulse of passion.

There are two methods of curing the mischiefs of faction: removing its causes, or controlling its effects.

The latent causes of faction are thus sown in the nature of man.`;
const CHECKS = "Ambition must be made to counteract ambition. Café liberté: the interest of the man must be connected with the rights of the place.";

async function setup() {
  const env = await makeEnv();
  const id = await createNotebook(env);
  const madison = await addSource(env, id, MADISON, { title: "Federalist 10" });
  const checks = await addSource(env, id, CHECKS, { title: "Federalist 51" });
  const find = async (q: string, as = ALICE) => call(api(`/notebooks/${id}/find?q=${encodeURIComponent(q)}`), { as, env });
  return { env, id, madison, checks, find };
}

describe("find in sources", () => {
  it("finds passages with every word, then falls back to any; snippets mark the words", async () => {
    const { env, find } = await setup();
    const before = chatCalls(env).length;
    const all = await json(await find("faction causes"));
    expect(all.matched).toBe("all");
    expect(all.hits.length).toBeGreaterThan(0);
    for (const hit of all.hits) {
      expect(hit).toMatchObject({ source_n: 1, source_title: "Federalist 10" });
      const marked = hit.marks.map(([from, to]: [number, number]) => hit.snippet.slice(from, to).toLowerCase());
      expect(marked).toEqual(expect.arrayContaining(["faction", "causes"]));
    }
    const any = await json(await find("faction ambition"));
    expect(any.matched).toBe("any");
    expect(new Set(any.hits.map((h: any) => h.source_n))).toEqual(new Set([1, 2]));
    expect(any.total).toBe(any.hits.length);
    // No model is asked.
    expect(chatCalls(env).length).toBe(before);
  });

  it("folds case and accents, as the index does", async () => {
    const { find } = await setup();
    const { hits } = await json(await find("CAFE liberte"));
    expect(hits).toHaveLength(1);
    expect(hits[0].marks.map(([f, t]: [number, number]) => hits[0].snippet.slice(f, t))).toEqual(["Café", "liberté"]);
  });

  it("includes unticked sources and leaves failed ones out", async () => {
    const { env, id, madison, checks, find } = await setup();
    await call(api(`/notebooks/${id}/sources/${madison.id}`), { method: "PATCH", env, body: { included: false } });
    expect((await json(await find("faction"))).hits.length).toBeGreaterThan(0);
    await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.failSource(checks.id, "test"));
    expect((await json(await find("ambition"))).hits).toEqual([]);
  });

  it("quotes and FTS operators in the query are only words", async () => {
    const { find } = await setup();
    for (const q of ['"faction', "faction OR NEAR(", "faction*", "-faction", "faction AND NOT man", "{col}: faction"]) {
      const res = await find(q);
      expect(res.status, q).toBe(200);
    }
    expect((await json(await find("NOT"))).hits).toEqual([]);
  });

  it("refuses an empty or over-long query; a member can find", async () => {
    const { env, id, find } = await setup();
    expect((await find("")).status).toBe(400);
    expect((await find("x".repeat(201))).status).toBe(400);
    expect((await find("faction", BOB)).status).toBe(404);
    await testEnv.DB.prepare("INSERT INTO notebook_members (id, notebook_id, member_subject, label, joined_at) VALUES (?, ?, ?, 'Bob', ?)").bind(crypto.randomUUID(), id, BOB, Date.now()).run();
    expect((await json(await find("faction", BOB))).hits.length).toBeGreaterThan(0);
    void env;
  });

  it("cuts a snippet around the first match and keeps the marks on the words", () => {
    const long = `${"Preamble words go here. ".repeat(20)}The faction met. ${"More words after. ".repeat(20)}`;
    const { snippet, marks } = snippetFor(long, ["faction"]);
    expect(snippet.length).toBeLessThanOrEqual(202);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(marks).toHaveLength(1);
    expect(snippet.slice(marks[0]![0], marks[0]![1])).toBe("faction");
    expect(matchRanges("factions faction", ["faction"])).toEqual([[9, 16]]);
  });
});
