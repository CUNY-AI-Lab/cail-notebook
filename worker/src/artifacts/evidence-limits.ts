// Bounds of one source's stored evidence, shared by the map step (evidence.ts) and the store, which
// enforces them (BUILD-PLAN-5 phase 1, after review).

/** The most output tokens one evidence call may write. */
export const EVIDENCE_MAX_OUTPUT_TOKENS = 4_000;
/**
 * The largest evidence body stored: the call's output at 16 bytes a token (four characters of up
 * to four UTF-8 bytes each). A larger body is not stored at all, never cut.
 */
export const EVIDENCE_BODY_MAX_BYTES = EVIDENCE_MAX_OUTPUT_TOKENS * 16;
/** Shared rows (no focus, or the owner's focus) one source keeps; the least recently used go first. */
export const EVIDENCE_ROWS_PER_SOURCE = 30;
/** Rows one member's focuses may keep per source; their own least recently used go first. */
export const EVIDENCE_ROWS_PER_AUTHOR = 5;
