// One part of a recording to timed text, through the Gateway's /v1/run (the only Gateway route that
// returns segment times; see docs/eval/transcription.md). The audio is read, checked, sent once and
// dropped: it is never stored and never logged.
import { TRANSCRIBE, type TranscribedSegment } from "../../shared/transcribe";
import { AppError } from "./errors";

export const DEFAULT_TRANSCRIBE_MODELS = ["whisper-large-v3-turbo"];

export interface WavInfo {
  /** Seconds of audio. */
  seconds: number;
}

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

/**
 * Checks that `bytes` are a WAV file of 16 kHz mono 16-bit PCM, the only form the page sends, and
 * returns its length in seconds. Anything else is null.
 */
export function readWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.byteLength < 44 || ascii(bytes, 0) !== "RIFF" || ascii(bytes, 8) !== "WAVE") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  let format = false;
  while (at + 8 <= bytes.byteLength) {
    const id = ascii(bytes, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.byteLength) return null;
      const pcm = view.getUint16(body, true) === 1;
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      if (!pcm || channels !== 1 || rate !== TRANSCRIBE.sampleRate || bits !== 16) return null;
      format = true;
    } else if (id === "data") {
      if (!format) return null;
      const length = Math.min(size, bytes.byteLength - body);
      if (length < 2) return null;
      return { seconds: length / (TRANSCRIBE.sampleRate * 2) };
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** Base64 of the bytes, in slices so no single string argument list grows too long. */
export function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const SLICE = 0x8000;
  for (let at = 0; at < bytes.byteLength; at += SLICE) binary += String.fromCharCode(...bytes.subarray(at, at + SLICE));
  return btoa(binary);
}

/** Reads a request body as bytes, refusing more than `limit` (declared or streamed). */
export async function boundedBytes(request: Request, limit: number): Promise<Uint8Array> {
  const tooLarge = () => new AppError("body_too_large", `A part of a recording can be up to ${Math.floor(limit / (1024 * 1024))} MB.`, 413);
  const declared = Number(request.headers.get("content-length"));
  if (declared > limit) throw tooLarge();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** Whisper takes a two- or three-letter language; "zh-Hant" is sent as "zh". */
export function whisperLanguage(tag: string | null): string | null {
  if (!tag) return null;
  const primary = tag.split("-")[0]?.toLowerCase() ?? "";
  return /^[a-z]{2,3}$/u.test(primary) ? primary : null;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * The model's reply to the segments the page needs: start, end and text of each, in order, clamped
 * to the part's length. Words, captions and scores are dropped. A reply without a segment list is
 * an error; a list with no speech in it is not.
 */
export function readSegments(data: unknown, seconds: number): { segments: TranscribedSegment[]; language: string | null } {
  const body = data && typeof data === "object" && "result" in data && data.result && typeof data.result === "object" ? data.result : data;
  const record = (body && typeof body === "object" ? body : {}) as { segments?: unknown; transcription_info?: { language?: unknown } };
  if (!Array.isArray(record.segments)) throw new AppError("invalid_model_response", "The transcription service returned a response this tool could not read. Try again.", 502);
  const segments: TranscribedSegment[] = [];
  let last = 0;
  for (const raw of record.segments.slice(0, 5000)) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as { start?: unknown; end?: unknown; text?: unknown };
    const text = typeof s.text === "string" ? s.text.replace(/\s+/gu, " ").trim().slice(0, 4000) : "";
    if (!text || !finite(s.start)) continue;
    const start = Math.max(last, Math.min(seconds, s.start));
    const end = Math.max(start, Math.min(seconds, finite(s.end) ? s.end : start));
    segments.push({ start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, text });
    last = start;
  }
  const language = typeof record.transcription_info?.language === "string" && /^[a-z]{2,3}$/u.test(record.transcription_info.language) ? record.transcription_info.language : null;
  return { segments, language };
}
