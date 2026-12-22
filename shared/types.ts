// API shapes shared by the Worker and the client. JSON only.

export type SourceKind = "pdf" | "docx" | "text" | "url" | "transcript" | "pptx" | "image";
export const SOURCE_KINDS: readonly SourceKind[] = ["pdf", "docx", "text", "url", "transcript", "pptx", "image"];
export type SourceStatus = "received" | "ocr" | "indexing" | "ready" | "failed";
export type JobStateName = "embedding" | "outlining" | "summarising" | "done";

export interface JobState {
  id: string;
  source_id: string;
  state: JobStateName;
  cursor: number;
  total: number;
}

export interface SourceSummary {
  id: string;
  /** Stable 1-based number, shown as S<n>; never reused in a notebook. */
  n: number;
  kind: SourceKind;
  title: string;
  origin: string | null;
  language: string | null;
  page_count: number;
  char_count: number;
  token_estimate: number;
  status: SourceStatus;
  status_detail: string | null;
  included: boolean;
  has_original: boolean;
  original_type: string | null;
  summary: string | null;
  topics: string[];
  /** Up to three questions the source can answer, written with its summary (none for older sources). */
  questions: string[];
  /** Authors as the source states them, or as someone entered them (at most 10). */
  authors: string[];
  /** A four-digit year, or null. */
  year: string | null;
  /** The DOI the source was identified by (Crossref), or null. */
  doi?: string | null;
  /** Sections in the source's outline (0 when it has none: shorter sources). */
  section_count: number;
  job: JobState | null;
  created_at: number;
  /** True when the viewer added this source (for the owner: the sources they added themselves). */
  mine: boolean;
}

export interface NotebookSummary {
  id: string;
  title: string;
  source_count: number;
  passage_count: number;
  stored_bytes: number;
  created_at: number;
  last_active_at: number;
  delete_after: number;
  /** "owner" for the caller's own notebooks; "member" for one shared with them. */
  role: NotebookRole;
  /** People and classes the notebook is shared with (not counting the owner). */
  member_count: number;
  /** Who shared it, for a notebook shared with the caller (null for their own, or if unknown). */
  owner_name: string | null;
  /** True while this notebook is a copy still being filled from the one it copies. */
  copying?: boolean;
}

export type NotebookRole = "owner" | "member";

/** The owner's choices for the people a notebook is shared with. */
export type AnswerMode = "standard" | "tutor";

/** The owner's choices for a notebook: everyone with access can read them. */
export interface NotebookSettings {
  members_can_add: boolean;
  /** Plain text shown above an empty conversation ("Start here"); never sent to a model. */
  description: string | null;
  answer_mode: AnswerMode;
  /** The owner's instructions for answers (plain text); null when none. */
  instructions: string | null;
  /** Whether people with access may make their own copy of the sources. */
  allow_copies: boolean;
}

/** Someone or some class a notebook is shared with, as its owner sees them. */
export interface SharedWith {
  id: string;
  /** "person": by email; "class": a class the owner teaches; "link": joined by an older invitation link. */
  kind: "person" | "class" | "link";
  /** The email the owner typed, the class title, or the name given to an older link. */
  label: string;
  since: number;
  /** Someone has opened the notebook from this share's emailed invitation (always true for "link"). */
  joined: boolean;
  /** The emailed invitation, while nobody has used it: "sending", "sent", "failed", "unknown" (may have gone), or null. */
  invitation: "sending" | "sent" | "failed" | "unknown" | null;
  invitation_expires_at: number | null;
}

/** A suggestion in the Share dialog: someone the owner shared with before, or who shared with them. */
export interface ShareSuggestion {
  ref: string;
  label: string;
  detail: string | null;
}

export interface ShareableClass {
  id: string;
  title: string;
  term: string | null;
  student_count: number;
}

export interface Citation {
  /** The chip number shown in the answer. */
  marker: number;
  /** Passage ID, e.g. "S3.41". */
  id: string;
  source_id: string;
  source_n: number;
  source_title: string;
  page: string | null;
  seq: number;
}

export interface Thread {
  id: string;
  title: string;
  created_at: number;
}

/**
 * Why an answer ends early: the person stopped it, the model reached its length limit, or the
 * connection to the model was lost. What had been written is kept and labelled.
 */
export type AnswerCut = "stopped" | "length" | "dropped";

export interface Message {
  id: string;
  thread_id: string;
  role: "user" | "assistant";
  /** Assistant content carries [[cite:n]] chips and [[nosource]] marks. */
  content: string;
  citations: Citation[];
  model: string | null;
  sources_used: string | null;
  /** Set on an answer that ends early; absent or null on a whole one. */
  cut?: AnswerCut | null;
  created_at: number;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  updated_at: number;
  /** True when the viewer wrote it. */
  mine: boolean;
  /** True when everyone with access sees it; false when only its author does. */
  shared: boolean;
}

export type ArtifactKind = "summary" | "study_guide" | "faq" | "timeline" | "quiz" | "flashcards" | "discussion" | "matrix";
export const ARTIFACT_KINDS: readonly ArtifactKind[] = ["summary", "study_guide", "faq", "timeline", "quiz", "flashcards", "discussion", "matrix"];
/** The study aids made in one model call (a table is filled in row by row). */
export type StudyKind = Exclude<ArtifactKind, "matrix">;

/** A table across sources: the person's columns, a cited row per source, and the sources still to do. */
export interface MatrixBody {
  columns: Array<{ label: string; ask: string }>;
  rows: Array<{ source_id: string; source_n: number; status: "ok" | "failed"; cells: Array<{ text: string; citations: number[] }> }>;
  pending: string[];
}

export const MATRIX_LIMITS = { columns: 6, label: 60, ask: 200, sources: 30 } as const;
export const NOT_STATED = "Not stated in this source.";

export interface Artifact {
  id: string;
  kind: ArtifactKind;
  title: string;
  /** Validated JSON for the kind; every leaf item carries `citations` (chip numbers). */
  body: unknown;
  citations: Citation[];
  model: string | null;
  /**
   * "sources" when each source was read on its own and the results put together (BUILD-PLAN-4 phase 3);
   * on older study aids, "whole" when every passage was read at once, "summaries" when summaries plus
   * searched passages were.
   */
  mode: "whole" | "summaries" | "sources";
  created_at: number;
  /** True when the viewer made it. */
  mine: boolean;
  /** True when everyone with access sees it; false when only its author does. */
  shared: boolean;
  /** The source numbers its kept citations come from (absent on study aids made before this was kept). */
  sources_used?: number[];
  /** How many sources it was made from (the ticked ones). */
  sources_offered?: number;
  /** The numbers of those sources it did not cite. */
  sources_unused?: number[];
  /** The person's focus for it, if they gave one. */
  focus?: string | null;
  /** Items the model wrote without a usable citation, left out of the output. */
  items_dropped?: number;
  /** Per-source evidence behind it: candidate items kept, dropped because their quote was not in the source, and re-cited to the passage holding the quote. */
  evidence?: { candidates: number; dropped: number; moved: number };
}

/** One passage found by "Find in sources": a snippet with the matched words' offsets in it. */
export interface FindHit {
  source_id: string;
  source_n: number;
  source_title: string;
  seq: number;
  page: string | null;
  snippet: string;
  marks: Array<[number, number]>;
}

export interface FindResult {
  hits: FindHit[];
  /** Passages that matched, beyond the ones returned. */
  total: number;
  /** "all": every word matched; "any": no passage had them all, so passages with any of them. */
  matched: "all" | "any";
}

/** One section of a long source's outline. */
export interface Section {
  idx: number;
  title: string;
  from_seq: number;
  to_seq: number;
  summary: string | null;
}

export interface TextWindow {
  source_id: string;
  page_count: number;
  from: number;
  to: number;
  pages: Array<{ index: number; label: string | null; start: number; end: number }>;
  offset: number;
  text: string;
  passages: Array<{ seq: number; start: number; end: number }>;
  /** The source's outline, when it has one (for the reader's Sections list). */
  sections?: Array<{ idx: number; title: string; from_seq: number }>;
}

export interface ModelOption {
  id: string;
  name: string;
  recommended: boolean;
  context_length: number | null;
}

export interface ModelsResponse {
  models: ModelOption[];
  default: string | null;
}

/** SSE events of a chat turn. */
export type ChatEvent =
  | { event: "status"; data: { text: string } }
  | { event: "delta"; data: { text: string } }
  | { event: "citations"; data: { citations: Citation[] } }
  | { event: "done"; data: { message_id: string; user_message_id: string; uncited_count: number; dropped_citations: number; mode: "whole" | "search"; sources_read: string; cut: AnswerCut | null } }
  | { event: "error"; data: { error: { code: string; message: string; request_id: string; launch?: string } } };
