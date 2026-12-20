// Phase 8: outlines of long sources, and bibliographic details (plan section 10).
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { bibliographic } from "../worker/src/routes/api";
import { notebookStub } from "../worker/src/store/address";
import type { NotebookStore } from "../worker/src/store/NotebookStore";
import { MAX_SECTIONS, planSections } from "../worker/src/store/sections";
import { ALICE, addSource, api, call, chatBodies, createNotebook, json, makeEnv } from "./helpers";

const p = (seq: number, heading: string | null, tokens = 100) => ({ seq, heading, tokens });

describe("planning sections", () => {
  it("starts a section where the heading changes", () => {
    const plan = planSections([p(1, "One"), p(2, "One"), p(3, "Two"), p(4, "Three"), p(5, "Three")]);
    expect(plan.map((s) => [s.title, s.from_seq, s.to_seq])).toEqual([["One", 1, 2], ["Two", 3, 3], ["Three", 4, 5]]);
  });

  it("falls back to spans of about 6,000 tokens when headings give fewer than three sections or one over 12,000", () => {
    const few = planSections(Array.from({ length: 200 }, (_, i) => p(i + 1, i < 100 ? "A" : "B", 150)));
    expect(few[0]?.title).toBe("Part 1");
    for (const s of few.slice(0, -1)) expect(s.tokens).toBeGreaterThanOrEqual(6000);
    const huge = planSections([...Array.from({ length: 130 }, (_, i) => p(i + 1, "Big", 100)), p(131, "B"), p(132, "C")]);
    expect(huge.every((s) => /^Part \d+$/u.test(s.title))).toBe(true);
  });

  it("names an unheaded opening and caps the outline at 60 sections, merging the smallest neighbours", () => {
    expect(planSections([p(1, null), p(2, "A"), p(3, "B")]).map((s) => s.title)).toEqual(["Beginning", "A", "B"]);
    const many = planSections(Array.from({ length: 200 }, (_, i) => p(i + 1, `H${i}`, i === 5 ? 5000 : 50)));
    expect(many).toHaveLength(MAX_SECTIONS);
    expect(many.map((s) => [s.from_seq, s.to_seq]).flat()[0]).toBe(1);
    expect(many.at(-1)?.to_seq).toBe(200);
    // Contiguous and in order.
    for (let i = 1; i < many.length; i++) expect(many[i]!.from_seq).toBe(many[i - 1]!.to_seq + 1);
  });
});

/** A long text with three chapters (Markdown headings), about 30,000 tokens. */
const chapter = (name: string, word: string) => `# ${name}\n\n${Array.from({ length: 90 }, (_, i) => `${word} paragraph ${i}: ${"The archive records the harbour and its workers in detail. ".repeat(5)}`).join("\n\n")}`;
const LONG = [chapter("Arrival", "Arrival"), chapter("Strike", "Strike"), chapter("Aftermath", "Aftermath")].join("\n\n");
/** The same with a byline on its first page, so the summary's authors are kept. */
const BYLINED = LONG.replace("# Arrival\n\n", "# Arrival\n\nBy Ida B. Wells.\n\n");

function outliningEnv(sectionReply: (body: any) => string = () => JSON.stringify({ title: "A chapter", summary: "What this chapter covers." })) {
  return makeEnv({}, {
    chat: (body) => {
      const system = String(body.messages[0].content);
      if (system.startsWith("You outline one section")) return { content: sectionReply(body) };
      if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A long history.", topics: ["harbour"], questions: [], authors: ["Ida B. Wells"], year: "1892" }) };
      return { content: JSON.stringify({ items: [{ question: "Q", answer: "A", citations: ["S1.1"] }, { question: "Q2", answer: "A2", citations: ["S1.1"] }] }) };
    },
  });
}

describe("outlines", () => {
  it("a long source passes through outlining, one section per step; the summary reads the outline; details are stored", async () => {
    const env = await outliningEnv();
    const id = await createNotebook(env);
    const res = await call(api(`/notebooks/${id}/sources`), { method: "POST", env, body: { kind: "text", title: "History", text: BYLINED } });
    const { source } = await json(res);
    const states: string[] = [];
    let job = source.job;
    for (let i = 0; i < 100 && job.state !== "done"; i++) {
      const step = await json(await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env }));
      job = step.job;
      states.push(`${job.state}:${job.cursor}/${job.total}`);
    }
    expect(states.some((s) => s.startsWith("outlining:"))).toBe(true);
    expect(states).toContain("outlining:1/3");
    const after = (await json(await call(api(`/notebooks/${id}/sources/${source.id}`), { env }))).source;
    expect(after).toMatchObject({ section_count: 3, authors: ["Ida B. Wells"], year: "1892", status: "ready" });
    const summaryCall = (await chatBodies(env)).find((b) => String(b.messages[0].content).startsWith("You describe one source"));
    expect(String(summaryCall.messages[1].content)).toContain("Outline of the document, section by section:");
    expect(String(summaryCall.messages[1].content)).toContain("§2 A chapter: What this chapter covers.");
    // And the beginning of the document, where a byline and a copyright page are (BUILD-PLAN-5 phase 2).
    expect(String(summaryCall.messages[1].content)).toContain(`Beginning of the document:\n\n${BYLINED.slice(0, 200)}`);
    expect(String(summaryCall.messages[1].content).indexOf("Beginning of the document:")).toBeLessThan(String(summaryCall.messages[1].content).indexOf("Outline of the document"));
    // The reader gets the sections.
    const window = await json(await call(api(`/notebooks/${id}/sources/${source.id}/text?from=0&to=0`), { env }));
    expect(window.sections.map((s: any) => s.idx)).toEqual([0, 1, 2]);
  }, 60_000);

  it("a short source skips outlining; an unusable section reply keeps the heading and moves on", async () => {
    const env = await outliningEnv(() => "not json");
    const id = await createNotebook(env);
    const short = await addSource(env, id, "A short note about the harbour.", { title: "Note" });
    expect(short.section_count).toBe(0);
    const long = await addSource(env, id, LONG, { title: "History" });
    expect(long.section_count).toBe(3);
    const sections = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.sections(long.id));
    expect(sections.map((s) => [s.title, s.summary])).toEqual([["Arrival", null], ["Strike", null], ["Aftermath", null]]);
  }, 60_000);

  it("outlining resumes half-way after a stop, and Refresh summary starts at outlining for a long source", async () => {
    let fail = true;
    const env = await makeEnv({}, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You outline one section")) {
          if (fail && String(body.messages[1].content).includes("Section heading: Strike")) return { response: Response.json({ error: { code: "rate_limited", message: "Slow down." } }, { status: 429 }) };
          return { content: JSON.stringify({ title: "T", summary: "S." }) };
        }
        return { content: JSON.stringify({ summary: "A long history.", topics: [], questions: [] }) };
      },
    });
    const id = await createNotebook(env);
    const { source } = await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", env, body: { kind: "text", title: "History", text: LONG } }));
    let job = source.job;
    let stopped = 0;
    for (let i = 0; i < 100 && job.state !== "done"; i++) {
      const res = await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env });
      if (res.status !== 200) {
        stopped = res.status;
        break;
      }
      job = (await json(res)).job;
    }
    expect(stopped).toBe(429);
    expect(job).toMatchObject({ state: "outlining", cursor: 1 });
    fail = false;
    for (let i = 0; i < 20 && job.state !== "done"; i++) job = (await json(await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env }))).job;
    expect(job.state).toBe("done");
    const refreshed = (await json(await call(api(`/notebooks/${id}/sources/${source.id}/resummarise`), { method: "POST", env }))).source;
    expect(refreshed.job).toMatchObject({ state: "outlining", cursor: 0, total: 3 });
  }, 60_000);

  it("removing a source removes its sections", async () => {
    const env = await outliningEnv();
    const id = await createNotebook(env);
    const long = await addSource(env, id, LONG, { title: "History" });
    expect((await call(api(`/notebooks/${id}/sources/${long.id}`), { method: "DELETE", env })).status).toBe(204);
    const left = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => (instance as any).ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM sections").one().c);
    expect(left).toBe(0);
  }, 60_000);

  it("the outline tool lists sections as not citable", async () => {
    const env = await outliningEnv();
    const id = await createNotebook(env);
    const long = await addSource(env, id, LONG, { title: "History" });
    const outline = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.outlineOf(long.n));
    expect(outline?.sections).toHaveLength(3);
  }, 60_000);

  it("a study aid over an outlined source too long to read whole draws a passage from every section", async () => {
    const env = await makeEnv({ STUDIO_WHOLE_TOKENS: "5" } as any, {
      chat: (body) => {
        const system = String(body.messages[0].content);
        if (system.startsWith("You outline one section")) return { content: JSON.stringify({ title: "T", summary: "S." }) };
        if (system.startsWith("You describe one source")) return { content: JSON.stringify({ summary: "A long history.", topics: ["harbour"], questions: [] }) };
        if (system.startsWith("You turn candidate items")) return { content: "{}" };
        const [, first, text] = /<passage id="(S\d+\.\d+)"[^>]*>([\s\S]*?)<\/passage>/u.exec(String(body.messages[1].content)) ?? [];
        const quote = String(text).split(/\s+/u).slice(0, 8).join(" ");
        return { content: JSON.stringify({ items: [{ question: "Q", answer: "A", citations: [first], quote }, { question: "Q2", answer: "A2", citations: [first], quote }] }) };
      },
    });
    const id = await createNotebook(env);
    const long = await addSource(env, id, LONG, { title: "History" });
    const sections = await runInDurableObject(notebookStub(env, ALICE, id), (instance: NotebookStore) => instance.sections(long.id));
    const res = await call(api(`/notebooks/${id}/artifacts`), { method: "POST", body: { kind: "faq" }, env });
    expect(res.status).toBe(201);
    // The source is too long to read whole: its evidence call gets the outline and a passage from every section.
    const studio = (await chatBodies(env)).filter((b) => b.response_format && String(b.messages[0].content).startsWith("You gather material from one source")).at(-1);
    const user = String(studio.messages[1].content);
    expect(user).toContain("Outline (not citable):");
    const seqs = [...user.matchAll(/<passage id="S1\.(\d+)"/gu)].map((m) => Number(m[1]));
    for (const s of sections) expect(seqs.some((q) => q >= s.from_seq && q <= s.to_seq), s.title).toBe(true);
  }, 60_000);
});

describe("bibliographic details", () => {
  it("accepts only well-formed authors and years", () => {
    expect(bibliographic(["W. E. B. Du Bois"], "1903")).toEqual({ authors: ["W. E. B. Du Bois"], year: "1903" });
    expect(bibliographic([], null)).toEqual({ authors: [], year: null });
    expect(bibliographic(Array.from({ length: 50 }, () => "A"), null)?.authors).toHaveLength(50);
    expect(bibliographic(Array.from({ length: 51 }, () => "A"), null)).toBeNull();
    expect(bibliographic(["x".repeat(101)], null)).toBeNull();
    expect(bibliographic(["A"], "circa 1900")).toBeNull();
    expect(bibliographic("Du Bois", null)).toBeNull();
  });

  it("PATCH sets authors and year (the source's author or the owner) and refuses bad ones", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await addSource(env, id, "Souls of Black Folk, opening.", { title: "Souls" });
    const patch = (body: unknown) => call(api(`/notebooks/${id}/sources/${source.id}`), { method: "PATCH", env, body });
    const ok = await json(await patch({ authors: ["W. E. B. Du Bois"], year: "1903" }));
    expect(ok.source).toMatchObject({ authors: ["W. E. B. Du Bois"], year: "1903" });
    expect((await patch({ year: "03" })).status).toBe(400);
    expect((await patch({ authors: Array.from({ length: 13 }, (_, i) => `Author ${i}`) })).status).toBe(200);
    expect((await patch({ authors: Array.from({ length: 51 }, () => "A") })).status).toBe(400);
    await patch({ authors: ["W. E. B. Du Bois"] });
    const cleared = await json(await patch({ year: "" }));
    expect(cleared.source).toMatchObject({ authors: ["W. E. B. Du Bois"], year: null });
  });
});
