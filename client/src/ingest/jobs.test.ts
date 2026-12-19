import { describe, expect, it, vi } from "vitest";
import type { JobState, SourceSummary } from "../../../shared/types";
import { JobQueue, runJob, type StepFn } from "./jobs";

const job = (cursor: number, state: JobState["state"] = "embedding"): JobState => ({ id: "job-1", source_id: "src-1", state, cursor, total: 300 });
const source = (j: JobState | null, status: SourceSummary["status"] = "indexing"): SourceSummary => ({
  id: "src-1", n: 1, kind: "text", title: "T", origin: null, language: null, page_count: 0, char_count: 10, token_estimate: 3,
  status, status_detail: null, included: true, has_original: false, original_type: null, summary: null, topics: [], questions: [], authors: [], year: null, section_count: 0, job: j, created_at: 0, mine: true,
});

/** A fake server: 96 passages a step, then a summarising step. */
function server(start: number): { step: StepFn; calls: number[] } {
  let state = job(start);
  const calls: number[] = [];
  const step: StepFn = async (_nb, _jid, cursor) => {
    calls.push(cursor);
    if (cursor !== state.cursor) return { job: state, source: source(state) };
    if (state.state === "embedding") state = state.cursor + 96 >= state.total ? job(state.total, "summarising") : job(state.cursor + 96);
    else state = job(state.total, "done");
    return { job: state, source: source(state, state.state === "done" ? "ready" : "indexing") };
  };
  return { step, calls };
}

describe("indexing step loop", () => {
  it("resumes after a reload from the job's cursor, not from zero", async () => {
    const fake = server(192);
    const updates: SourceSummary[] = [];
    const done = await runJob("nb", source(job(192)), (s) => updates.push(s), { step: fake.step });
    expect(fake.calls).toEqual([192, 288, 300]);
    expect(done.status).toBe("ready");
    expect(updates.map((s) => s.job?.state)).toEqual(["embedding", "summarising", "done"]);
  });

  it("runs a fresh job to the end", async () => {
    const fake = server(0);
    await runJob("nb", source(job(0)), () => undefined, { step: fake.step });
    expect(fake.calls).toEqual([0, 96, 192, 288, 300]);
  });

  it("waits when another tab moved the job, then continues from the server's cursor", async () => {
    const fake = server(96);
    const sleep = vi.fn(async () => undefined);
    await runJob("nb", source(job(0)), () => undefined, { step: fake.step, sleep });
    expect(fake.calls).toEqual([0, 96, 192, 288, 300]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("the queue runs jobs one at a time and records failures", async () => {
    const step = vi.fn<StepFn>(async () => {
      throw Object.assign(new Error("You have used this month's allowance."), { status: 429 });
    });
    const events: Array<string | null> = [];
    const queue = new JobQueue("nb", (e) => events.push(e.active), step);
    queue.enqueue(source(job(0)));
    queue.enqueue(source(job(0)));
    await vi.waitFor(() => expect(queue.errors.get("src-1")).toBe("You have used this month's allowance."));
    expect(step).toHaveBeenCalledTimes(1);
    expect(events).toContain("src-1");
  });

  it("runs queued jobs in the order they were added, and reports each step's progress", async () => {
    const order: string[] = [];
    const progress: Array<[string, number, number]> = [];
    const step: StepFn = async (_nb, jobId, cursor) => {
      order.push(`${jobId}@${cursor}`);
      const next = cursor + 150;
      const j: JobState = { id: jobId, source_id: jobId.replace("job", "src"), state: next >= 300 ? "done" : "embedding", cursor: Math.min(next, 300), total: 300 };
      return { job: j, source: { ...source(j, j.state === "done" ? "ready" : "indexing"), id: j.source_id } };
    };
    const at = (id: string): SourceSummary => ({ ...source({ id: `job-${id}`, source_id: `src-${id}`, state: "embedding", cursor: 0, total: 300 }), id: `src-${id}` });
    const queue = new JobQueue("nb", (e) => {
      if (e.source?.job) progress.push([e.source.id, e.source.job.cursor, e.source.job.total]);
    }, step);
    queue.enqueue(at("a"));
    queue.enqueue(at("b"));
    queue.enqueue(at("c"));
    await vi.waitFor(() => expect(order.length).toBe(6));
    expect(order).toEqual(["job-a@0", "job-a@150", "job-b@0", "job-b@150", "job-c@0", "job-c@150"]);
    expect(progress.filter(([id]) => id === "src-b")).toEqual([["src-b", 150, 300], ["src-b", 300, 300]]);
  });
});
