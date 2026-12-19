// The indexing step loop. State lives on the server, so a job left running when the page closed
// resumes from its cursor the next time the notebook opens. One job runs at a time per notebook
// (each step makes up to three Gateway calls).
import type { JobState, SourceSummary } from "../../../shared/types";
import { endpoints } from "../api/endpoints";
import { isAbort, messageOf } from "../api/client";

export type StepFn = (notebookId: string, jobId: string, cursor: number, signal?: AbortSignal) => Promise<{ job: JobState; source: SourceSummary }>;

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

export function needsIndexing(source: SourceSummary): boolean {
  // A ready source has a job while its summary is being written again ("Refresh summary").
  return (source.status === "indexing" || source.status === "ready") && source.job !== null && source.job.state !== "done";
}

/** Steps a source's job until it is done, reporting the source after every step. */
export async function runJob(
  notebookId: string,
  source: SourceSummary,
  onUpdate: (source: SourceSummary) => void,
  options: { signal?: AbortSignal; step?: StepFn; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
): Promise<SourceSummary> {
  const step = options.step ?? endpoints.step;
  const sleep = options.sleep ?? wait;
  let job = source.job;
  let current = source;
  let stalls = 0;
  while (job && job.state !== "done") {
    options.signal?.throwIfAborted();
    const result = await step(notebookId, job.id, job.cursor, options.signal);
    current = result.source;
    onUpdate(current);
    const moved = result.job.cursor !== job.cursor || result.job.state !== job.state;
    job = result.job;
    if (current.status === "failed") break;
    if (moved) stalls = 0;
    else {
      // Another tab may be stepping the same job; give it room, and give up after a while.
      stalls++;
      if (stalls > 30) throw new Error("Indexing has stopped moving. Try again in a few minutes.");
      await sleep(Math.min(4000, 400 * stalls), options.signal);
    }
  }
  return current;
}

export type JobListener = (event: { source?: SourceSummary; errors: Map<string, string>; active: string | null }) => void;

/** Runs queued jobs one after another and remembers which failed, so they can be retried. */
export class JobQueue {
  private queue: SourceSummary[] = [];
  private queued = new Set<string>();
  private running: string | null = null;
  private controller = new AbortController();
  readonly errors = new Map<string, string>();

  constructor(private notebookId: string, private listener: JobListener, private step?: StepFn) {}

  enqueue(source: SourceSummary): void {
    if (!needsIndexing(source) || this.queued.has(source.id) || this.running === source.id) return;
    this.errors.delete(source.id);
    this.queued.add(source.id);
    this.queue.push(source);
    this.emit();
    void this.pump();
  }

  get active(): string | null {
    return this.running;
  }

  stop(): void {
    this.controller.abort();
    this.queue = [];
    this.queued.clear();
  }

  private emit(source?: SourceSummary) {
    this.listener({ ...(source ? { source } : {}), errors: this.errors, active: this.running });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const next = this.queue.shift();
    if (!next) return;
    this.queued.delete(next.id);
    this.running = next.id;
    this.emit();
    try {
      await runJob(this.notebookId, next, (source) => this.emit(source), { signal: this.controller.signal, ...(this.step ? { step: this.step } : {}) });
    } catch (error) {
      if (!isAbort(error) && !this.controller.signal.aborted) this.errors.set(next.id, messageOf(error));
    } finally {
      this.running = null;
      if (!this.controller.signal.aborted) this.emit();
    }
    if (!this.controller.signal.aborted) void this.pump();
  }
}
