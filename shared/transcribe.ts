// Recordings to transcripts (phase 12): the shapes and limits the Worker and the page share.
// The browser decodes a recording, cuts it into parts and sends each part as 16 kHz mono 16-bit
// WAV to POST /api/transcribe, one part a call. The audio is never stored.

export const TRANSCRIBE = {
  /** The one size cap: the most a single part may weigh, in bytes of WAV (header included). */
  maxBytes: 8 * 1024 * 1024,
  sampleRate: 16_000,
  /** The longest part the page sends: 4 minutes is 7.68 MB of WAV, under the cap. */
  partSeconds: 240,
} as const;

export interface TranscribedSegment {
  /** Seconds from the start of the part. */
  start: number;
  end: number;
  text: string;
}

export interface TranscribeResult {
  segments: TranscribedSegment[];
  /** The language the model heard (ISO 639-1), when it said. */
  language: string | null;
  /** Seconds of audio in the part. */
  duration: number;
  model: string;
}

/** A transcript page label ("12:34", "1:02:03" or "00:12:34") in seconds; null for anything else. */
export function labelSeconds(label: string | null | undefined): number | null {
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})$/u.exec(label?.trim() ?? "");
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}
