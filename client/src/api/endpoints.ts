// Typed wrappers for the routes in worker/src/routes/api.ts.
import type { Artifact, ArtifactKind, FindResult, JobState, Message, ModelsResponse, Note, NotebookSettings, NotebookSummary, ShareableClass, SharedWith, ShareSuggestion, SourceKind, SourceSummary, TextWindow, Thread } from "../../../shared/types";
import type { TranscribeResult } from "../../../shared/transcribe";
import { api } from "./client";

export interface Limits {
  notebooks: number;
  sources: number;
  retention_days: number;
  retention_warn_days: number;
  stored_bytes: number;
}

/** The Gateway quota snapshot (cail-client CailQuotaSnapshot); amounts are microdollars. */
export interface QuotaSnapshot {
  limit: number;
  estimated_used: number;
  estimated_remaining: number;
  used_percent: number;
  remaining_percent: number;
  window_seconds: number;
  calculated_at: number;
  unit?: string;
  currency?: string;
}

export interface NewSource {
  kind: Exclude<SourceKind, "url">;
  title: string;
  text: string;
  pages?: Array<[number, number, string]>;
  language?: string;
  origin?: string;
  /** The title was made from the file name: a better one found later may replace it. */
  title_auto?: boolean;
}

const nb = (id: string) => `/notebooks/${encodeURIComponent(id)}`;

/** What a study aid is asked for with. */
export interface StudyRequest {
  kind: ArtifactKind;
  model?: string;
  language?: string;
  focus?: string;
  sourceIds?: string[];
}

export const endpoints = {
  quota: (signal?: AbortSignal) => api.get<QuotaSnapshot>("/quota", signal ? { signal } : {}),
  models: () => api.get<ModelsResponse>("/models"),

  listNotebooks: () => api.get<{ notebooks: NotebookSummary[]; shared: NotebookSummary[]; limits: Limits }>("/notebooks"),
  createNotebook: (title: string) => api.post<{ notebook: NotebookSummary }>("/notebooks", { title }),
  getNotebook: (id: string) => api.get<{ notebook: NotebookSummary; sources: SourceSummary[]; threads: Thread[]; settings?: NotebookSettings; limits?: { sources: number } }>(nb(id)),
  renameNotebook: (id: string, title: string) => api.patch<{ notebook: NotebookSummary; settings: NotebookSettings }>(nb(id), { title }),
  startCopy: (id: string) => api.post<{ notebook: NotebookSummary; sources: Array<{ n: number; title: string }> }>(`${nb(id)}/copy`, {}),
  copyProgress: (id: string) => api.get<{ sources: Array<{ n: number; title: string }>; done: number[] }>(`${nb(id)}/copy`),
  copyStep: (id: string, n: number, part: number, signal?: AbortSignal) => api.post<{ n: number; part: number; parts: number; done: boolean }>(`${nb(id)}/copy/step`, { n, part }, signal ? { signal } : undefined),
  finishCopy: (id: string) => api.post<{ notebook: NotebookSummary }>(`${nb(id)}/copy/finish`, {}),
  updateSettings: (id: string, settings: Partial<NotebookSettings>) => api.patch<{ notebook: NotebookSummary; settings: NotebookSettings }>(nb(id), settings),
  deleteNotebook: (id: string) => api.del(nb(id)),
  keepNotebook: (id: string) => api.post<{ notebook: NotebookSummary }>(`${nb(id)}/keep`, {}),

  sharing: (id: string) => api.get<{ shared_with: SharedWith[]; available: boolean }>(`${nb(id)}/sharing`),
  sharingOptions: () => api.get<{ available: boolean; suggestions: ShareSuggestion[]; classes: ShareableClass[] }>("/sharing/options"),
  share: (id: string, body: { emails?: string; refs?: string[]; classIds?: string[] }) =>
    api.post<{ added: number; invalid: string[]; yourself: number; full: number; emailed: { sent: number; failed: number; rate_limited: number }; shared_with: SharedWith[] }>(`${nb(id)}/shares`, body),
  unshare: (id: string, sid: string) => api.del(`${nb(id)}/shares/${sid}`),
  memberItems: (id: string) => api.get<{ private: { notes: number; artifacts: number } }>(`${nb(id)}/member-items`),
  clearMemberItems: (id: string) => api.del(`${nb(id)}/member-items`),
  resend: (id: string, sid: string) => api.post<{ shared_with: SharedWith[] }>(`${nb(id)}/shares/${sid}/resend`, {}),
  redeemInvite: (token: string) => api.post<{ notebook: NotebookSummary }>("/invites/redeem", { token }),
  leaveNotebook: (id: string) => api.del(`${nb(id)}/membership`),

  listSources: (id: string) => api.get<{ sources: SourceSummary[] }>(`${nb(id)}/sources`),
  addSource: (id: string, source: NewSource) => api.post<{ source: SourceSummary }>(`${nb(id)}/sources`, source),
  updateSource: (id: string, sid: string, patch: { title?: string; included?: boolean; authors?: string[]; year?: string | null }) => api.patch<{ source: SourceSummary }>(`${nb(id)}/sources/${sid}`, patch),
  deleteSource: (id: string, sid: string) => api.del(`${nb(id)}/sources/${sid}`),
  find: (id: string, q: string, signal?: AbortSignal) => api.get<FindResult>(`${nb(id)}/find?q=${encodeURIComponent(q)}`, signal ? { signal } : {}),
  resummarise: (id: string, sid: string) => api.post<{ source: SourceSummary }>(`${nb(id)}/sources/${sid}/resummarise`, {}),
  /** The same delete, sent as the page goes away (it outlives the page; its answer is not read). */
  deleteSourceOnLeave: (id: string, sid: string) => void api.raw("DELETE", `${nb(id)}/sources/${sid}`, { keepalive: true }).catch(() => undefined),
  sourceText: (id: string, sid: string, query: { around?: number; from?: number; to?: number; at?: number }) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return api.get<TextWindow>(`${nb(id)}/sources/${sid}/text?${params.toString()}`);
  },
  identify: (id: string, sid: string, meta: { metadataTitle: string | null; metadataAuthor?: string | null }) =>
    api.post<{ source: SourceSummary }>(`${nb(id)}/sources/${encodeURIComponent(sid)}/identify`, { metadata_title: meta.metadataTitle, metadata_author: meta.metadataAuthor ?? null }),
  putOriginal: (id: string, sid: string, file: Blob, type: string) =>
    api.raw("PUT", `${nb(id)}/sources/${sid}/original`, { body: file, headers: { "content-type": type } }).then((r) => r.json() as Promise<{ source: SourceSummary }>),
  getOriginal: async (id: string, sid: string, signal?: AbortSignal) => (await api.raw("GET", `${nb(id)}/sources/${sid}/original`, signal ? { signal } : {})).arrayBuffer(),
  /** A web page becomes a source on the server; a PDF comes back to be read here like an upload. */
  fromUrl: async (id: string, url: string, signal?: AbortSignal): Promise<{ source: SourceSummary } | { pdf: ArrayBuffer; url: string }> => {
    const response = await api.raw("POST", `${nb(id)}/sources/from-url`, { body: JSON.stringify({ url }), headers: { "content-type": "application/json" }, ...(signal ? { signal } : {}) });
    if ((response.headers.get("content-type") ?? "").startsWith("application/pdf")) {
      return { pdf: await response.arrayBuffer(), url: response.headers.get("x-notebook-source-url") ?? url };
    }
    return (await response.json()) as { source: SourceSummary };
  },
  step: (id: string, jobId: string, cursor: number, signal?: AbortSignal) =>
    api.post<{ job: JobState; source: SourceSummary }>(`${nb(id)}/jobs/${jobId}/step`, { cursor }, signal ? { signal } : {}),
  ocr: (image: string, languageHint: string | undefined, signal?: AbortSignal) =>
    api.post<{ text: string; truncated: boolean; model: string }>("/ocr", { image, ...(languageHint ? { language_hint: languageHint } : {}) }, signal ? { signal } : {}),
  /** One part of a recording (16 kHz mono WAV) to timed segments, on the caller's allowance. */
  transcribe: async (part: Blob, languageHint: string | undefined, signal?: AbortSignal) =>
    (await (await api.raw("POST", `/transcribe${languageHint ? `?language=${encodeURIComponent(languageHint)}` : ""}`, { body: part, headers: { "content-type": "audio/wav" }, ...(signal ? { signal } : {}) })).json()) as TranscribeResult,

  listThreads: (id: string) => api.get<{ threads: Thread[] }>(`${nb(id)}/threads`),
  createThread: (id: string, title?: string) => api.post<{ thread: Thread }>(`${nb(id)}/threads`, title ? { title } : {}),
  renameThread: (id: string, tid: string, title: string) => api.patch<{ thread: Thread }>(`${nb(id)}/threads/${tid}`, { title }),
  deleteThread: (id: string, tid: string) => api.del(`${nb(id)}/threads/${tid}`),
  messages: (id: string, tid: string) => api.get<{ messages: Message[] }>(`${nb(id)}/threads/${tid}/messages`),
  /** Starts a chat turn; the caller reads the event stream. */
  ask: (id: string, tid: string, body: { content: string; model?: string; sourceIds?: string[] }, signal: AbortSignal) =>
    api.raw("POST", `${nb(id)}/threads/${tid}/messages`, { body: JSON.stringify(body), headers: { "content-type": "application/json", accept: "text/event-stream" }, signal }),

  listNotes: (id: string) => api.get<{ notes: Note[] }>(`${nb(id)}/notes`),
  createNote: (id: string, note: { title: string; body: string }) => api.post<{ note: Note }>(`${nb(id)}/notes`, note),
  updateNote: (id: string, nid: string, note: { title: string; body: string }) => api.patch<{ note: Note }>(`${nb(id)}/notes/${nid}`, note),
  shareNote: (id: string, nid: string, shared: boolean) => api.patch<{ note: Note }>(`${nb(id)}/notes/${nid}`, { shared }),
  deleteNote: (id: string, nid: string) => api.del(`${nb(id)}/notes/${nid}`),
  deleteNoteOnLeave: (id: string, nid: string) => void api.raw("DELETE", `${nb(id)}/notes/${nid}`, { keepalive: true }).catch(() => undefined),

  listArtifacts: (id: string) => api.get<{ artifacts: Artifact[] }>(`${nb(id)}/artifacts`),
  matrixRow: (id: string, aid: string, body: { source_id: string; model?: string; language?: string }, signal: AbortSignal) => api.post<{ artifact: Artifact }>(`${nb(id)}/artifacts/${aid}/rows`, body, { signal }),
  createArtifact: (id: string, body: { kind: ArtifactKind; model?: string; language?: string; focus?: string; sourceIds?: string[]; columns?: Array<{ label: string; ask: string }> }, signal: AbortSignal) =>
    api.post<{ artifact: Artifact }>(`${nb(id)}/artifacts`, body, { signal }),
  /** Which ticked sources a study aid still needs to read, and about what that costs. */
  evidencePlan: (id: string, body: StudyRequest, signal: AbortSignal) => api.post<{ sources: number; uncached: string[]; estimate_usd: number }>(`${nb(id)}/evidence/plan`, body, { signal }),
  /** Reads one source for a study aid (its evidence is kept for the next one). */
  readEvidence: (id: string, body: StudyRequest & { source_id: string }, signal: AbortSignal) =>
    api.post<{ source_id: string; cached: boolean; failed: boolean; candidates: number; dropped: number; moved: number }>(`${nb(id)}/evidence`, body, { signal }),
  shareArtifact: (id: string, aid: string, shared: boolean) => api.patch<{ artifact: Artifact }>(`${nb(id)}/artifacts/${aid}`, { shared }),
  deleteArtifact: (id: string, aid: string) => api.del(`${nb(id)}/artifacts/${aid}`),
};
