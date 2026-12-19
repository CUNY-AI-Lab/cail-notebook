// Recordings to transcripts, in the browser (phase 12). A recording is decoded here with the
// browser's own decoder (decodeAudioData, as Media Tools' audio-convert.js does), downmixed to
// 16 kHz mono 16-bit PCM, cut into parts of at most four minutes at a quiet moment near each cut,
// and each part is sent as a small WAV to POST /api/transcribe, one at a time, on the person's own
// allowance. The recording itself is never uploaded whole or stored anywhere.
//
// Memory decides what can be read. decodeAudioData holds a whole file's decoded audio, several
// times over, at the file's own sample rate: an hour of stereo AAC peaked at about 5 GB in
// Chromium (docs/eval/transcription.md). So:
//   - WAV and MP3 are read a slice at a time (WAV is a header and raw samples; MP3 frames carry
//     their own sync), which keeps memory small whatever the length: up to four hours;
//   - every other format (M4A, MP4, MOV, WebM, Ogg, FLAC, AAC) is decoded whole, so it is limited
//     to 20 minutes (read from an MP4's header before decoding) or, when the length cannot be read
//     first, 32 MB, the cap Media Tools uses for the same reason.
import { TRANSCRIBE, type TranscribedSegment, type TranscribeResult } from "../../../shared/transcribe";
import type { Cue } from "./transcripts";

export const AUDIO_LIMITS = {
  /** Longest recording, any format. */
  maxSeconds: 4 * 3600,
  /** WAV and MP3, read a slice at a time. */
  streamedBytes: 1024 * 1024 * 1024,
  /** Other formats are decoded whole: at most this long… */
  wholeSeconds: 20 * 60,
  /** …and at most this large (a video's file is mostly picture, so it may be larger than its sound). */
  wholeBytes: 200 * 1024 * 1024,
  /** A whole-decoded file whose length cannot be read before decoding. */
  wholeUnknownBytes: 32 * 1024 * 1024,
} as const;

/** Measured: whisper-large-v3-turbo through the Gateway costs about $0.00051 a minute of audio. */
export const TRANSCRIBE_USD_PER_MINUTE = 0.00051;

const RATE = TRANSCRIBE.sampleRate;
/** Where a part may be cut: the quietest moment in its last 15 seconds. */
const CUT_WINDOW_SECONDS = 15;
/** About 30 seconds of a recording is decoded at a time. */
const SLICE_SECONDS = 30;
const MP3_SLICE_BYTES = 1024 * 1024;

export type AudioKind = "wav" | "mp3" | "mp4" | "other";

export class AudioError extends Error {
  override name = "AudioError";
}

export const DECODE_FAILED = "This recording could not be decoded in your browser. Save it as MP3 or WAV and try again.";
export const NO_SOUND = "This file has no sound to transcribe.";
export const TOO_LONG = "Recordings can be up to 4 hours long. Split this one into parts.";
export const WHOLE_TOO_LARGE =
  "This kind of recording is read whole in your browser, so it can be up to 20 minutes long (32 MB when its length cannot be read first). Save a longer recording as MP3 or WAV (Audacity or VLC can), which can be up to 4 hours.";

const KIND_BY_EXTENSION: Record<string, AudioKind> = {
  wav: "wav", wave: "wav", mp3: "mp3",
  m4a: "mp4", mp4: "mp4", m4v: "mp4", mov: "mp4",
  aac: "other", webm: "other", weba: "other", ogg: "other", oga: "other", opus: "other", flac: "other",
};
const KIND_BY_MIME: Record<string, AudioKind> = {
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/vnd.wave": "wav",
  "audio/mpeg": "mp3", "audio/mp3": "mp3",
  "audio/mp4": "mp4", "audio/m4a": "mp4", "audio/x-m4a": "mp4", "video/mp4": "mp4", "video/quicktime": "mp4", "video/x-m4v": "mp4",
  "audio/aac": "other", "audio/webm": "other", "video/webm": "other", "audio/ogg": "other", "audio/opus": "other", "audio/flac": "other", "audio/x-flac": "other",
};
export const AUDIO_ACCEPT = `${Object.keys(KIND_BY_EXTENSION).map((e) => `.${e}`).join(",")},audio/*,video/mp4,video/quicktime,video/webm`;

/** The kind of recording a file is, by its extension first and then its type; null if it is not one. */
export function audioKind(file: { name: string; type: string }): AudioKind | null {
  const ext = /\.([a-z0-9]+)$/iu.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return KIND_BY_EXTENSION[ext] ?? KIND_BY_MIME[file.type.toLowerCase()] ?? null;
}

export async function readRange(file: Blob, start: number, end: number): Promise<Uint8Array> {
  const part = file.slice(start, end);
  if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new AudioError("The file could not be read."));
    reader.readAsArrayBuffer(part);
  });
}

// ---- PCM, WAV ----

/** Channels averaged to one (the platform's downmix does the same for mono output). */
export function downmix(channels: Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const channel of channels) for (let i = 0; i < out.length; i++) out[i]! += (channel[i] ?? 0) / channels.length;
  return out;
}

export function toPcm16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm;
}

/** A 44-byte RIFF header and the samples: 16 kHz mono 16-bit, what POST /api/transcribe takes. */
export function encodeWav(pcm: Int16Array, rate = RATE): Blob {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const ascii = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  const bytes = pcm.length * 2;
  ascii(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, bytes, true);
  return new Blob([header, pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + bytes) as ArrayBuffer], { type: "audio/wav" });
}

export interface WavHeader {
  /** 1 integer PCM, 3 float, 0xfffe extensible. */
  format: number;
  channels: number;
  rate: number;
  bits: number;
  blockAlign: number;
  dataOffset: number;
  dataBytes: number;
}

const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

/** The format and the data chunk of a WAV file from its first bytes; null if it is not one. */
export function parseWavHeader(head: Uint8Array, fileSize: number): WavHeader | null {
  if (head.byteLength < 12 || tag(head, 0) !== "RIFF" || tag(head, 8) !== "WAVE") return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let fmt: Omit<WavHeader, "dataOffset" | "dataBytes"> | null = null;
  for (let at = 12; at + 8 <= head.byteLength; ) {
    const id = tag(head, at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt " && at + 24 <= head.byteLength) {
      let format = view.getUint16(at + 8, true);
      if (format === 0xfffe && at + 34 <= head.byteLength) format = view.getUint16(at + 32, true);
      fmt = { format, channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), blockAlign: view.getUint16(at + 20, true), bits: view.getUint16(at + 22, true) };
    } else if (id === "data") {
      if (!fmt || !fmt.channels || !fmt.rate || !fmt.blockAlign) return null;
      const dataOffset = at + 8;
      // A recorder that never went back to fill in the size writes 0 or 0xffffffff.
      const declared = size === 0 || size === 0xffffffff ? fileSize - dataOffset : size;
      const dataBytes = Math.min(declared, fileSize - dataOffset);
      return { ...fmt, dataOffset, dataBytes: dataBytes - (dataBytes % fmt.blockAlign) };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

// ---- MP3 ----

const MP3_BITRATES = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export interface Mp3Frame {
  length: number;
  samples: number;
  rate: number;
  bitrate: number;
  mono: boolean;
  v1: boolean;
}

/** The MPEG audio layer III frame header at `at`, or null. */
export function mp3Frame(b: Uint8Array, at: number): Mp3Frame | null {
  if (at + 4 > b.byteLength || b[at] !== 0xff || ((b[at + 1] ?? 0) & 0xe0) !== 0xe0) return null;
  const version = ((b[at + 1] ?? 0) >> 3) & 3;
  const layer = ((b[at + 1] ?? 0) >> 1) & 3;
  if (version === 1 || layer !== 1) return null;
  const rateIndex = ((b[at + 2] ?? 0) >> 2) & 3;
  const bitrateIndex = (b[at + 2] ?? 0) >> 4;
  if (rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return null;
  const v1 = version === 3;
  const bitrate = (v1 ? MP3_BITRATES.v1 : MP3_BITRATES.v2)[bitrateIndex]! * 1000;
  const rate = MP3_RATES[version]![rateIndex]!;
  const samples = v1 ? 1152 : 576;
  const padding = ((b[at + 2] ?? 0) >> 1) & 1;
  return { length: Math.floor(((samples / 8) * bitrate) / rate) + padding, samples, rate, bitrate, mono: (b[at + 3] ?? 0) >> 6 === 3, v1 };
}

/** The first offset at or after `from` where a frame starts and the next one follows it (or the bytes end). -1 if none. */
export function mp3SyncFrom(b: Uint8Array, from: number): number {
  for (let at = Math.max(0, from); at + 4 <= b.byteLength; at++) {
    const frame = mp3Frame(b, at);
    if (!frame) continue;
    const next = at + frame.length;
    if (next === b.byteLength || (next + 4 <= b.byteLength && mp3Frame(b, next))) return at;
  }
  return -1;
}

/** The length of an ID3v2 tag at the start, or 0. */
export function id3Length(b: Uint8Array): number {
  if (tag(b, 0).slice(0, 3) !== "ID3" || b.byteLength < 10) return 0;
  const size = (((b[6] ?? 0) & 0x7f) << 21) | (((b[7] ?? 0) & 0x7f) << 14) | (((b[8] ?? 0) & 0x7f) << 7) | ((b[9] ?? 0) & 0x7f);
  return 10 + size + (((b[5] ?? 0) & 0x10) !== 0 ? 10 : 0);
}

/** An MP3's length from its first frame: exact from a Xing/Info or VBRI header, else from the bit rate. */
export function mp3Seconds(head: Uint8Array, fileSize: number): number | null {
  const first = mp3SyncFrom(head, id3Length(head));
  if (first < 0) return null;
  const frame = mp3Frame(head, first)!;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const side = frame.v1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const xing = first + 4 + side;
  if ((tag(head, xing) === "Xing" || tag(head, xing) === "Info") && xing + 12 <= head.byteLength && (view.getUint32(xing + 4) & 1) !== 0) {
    return (view.getUint32(xing + 8) * frame.samples) / frame.rate;
  }
  const vbri = first + 36;
  if (tag(head, vbri) === "VBRI" && vbri + 18 <= head.byteLength) return (view.getUint32(vbri + 14) * frame.samples) / frame.rate;
  return ((fileSize - first) * 8) / frame.bitrate;
}

// ---- MP4 / QuickTime ----

/** The movie's length from the mvhd box, reading only box headers and the moov box. Null if not found. */
export async function mp4Seconds(read: (start: number, end: number) => Promise<Uint8Array>, size: number): Promise<number | null> {
  for (let at = 0, boxes = 0; at + 8 <= size && boxes < 1000; boxes++) {
    const head = await read(at, Math.min(size, at + 16));
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let length = view.getUint32(0);
    let headerLength = 8;
    if (length === 1 && head.byteLength >= 16) {
      length = Number(view.getBigUint64(8));
      headerLength = 16;
    } else if (length === 0) length = size - at;
    if (length < headerLength) return null;
    if (tag(head, 4) === "moov") {
      const moov = await read(at + headerLength, Math.min(size, at + length, at + headerLength + 32 * 1024 * 1024));
      const mv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
      for (let inner = 0; inner + 8 <= moov.byteLength; ) {
        const childLength = mv.getUint32(inner);
        if (tag(moov, inner + 4) === "mvhd") {
          const body = inner + 8;
          const version = moov[body] ?? 0;
          if (version === 1 && body + 32 <= moov.byteLength) return Number(mv.getBigUint64(body + 24)) / (mv.getUint32(body + 20) || 1);
          if (body + 20 <= moov.byteLength) return mv.getUint32(body + 16) / (mv.getUint32(body + 12) || 1);
          return null;
        }
        if (childLength < 8) return null;
        inner += childLength;
      }
      return null;
    }
    at += length;
  }
  return null;
}

// ---- Decoding ----

/** Decodes a file's bytes to 16 kHz mono samples. */
export type Decoder = (bytes: ArrayBuffer) => Promise<Float32Array>;

export const browserDecoder: Decoder = async (bytes) => {
  const Offline = globalThis.OfflineAudioContext as typeof OfflineAudioContext | undefined;
  if (!Offline) throw new AudioError("This browser cannot read recordings.");
  // decodeAudioData resamples to its context's rate, so the result is already 16 kHz.
  const context = new Offline(1, 1, RATE);
  let buffer: AudioBuffer;
  try {
    buffer = await context.decodeAudioData(bytes);
  } catch {
    throw new AudioError(DECODE_FAILED);
  }
  return downmix(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)));
};

/** 16 kHz mono 16-bit samples, a slice at a time; null when there are no more. */
export interface PcmSource {
  next(signal?: AbortSignal): Promise<Int16Array | null>;
}

/** A WAV file: its samples as they are when already 16 kHz mono 16-bit, else decoded a slice at a time. */
export function wavSource(file: Blob, header: WavHeader, decode: Decoder): PcmSource {
  const direct = header.format === 1 && header.channels === 1 && header.rate === RATE && header.bits === 16;
  const sliceBytes = Math.max(header.blockAlign, header.blockAlign * header.rate * SLICE_SECONDS);
  let at = 0;
  let prefix: Uint8Array | null = null;
  return {
    async next(signal) {
      signal?.throwIfAborted();
      if (at >= header.dataBytes) return null;
      const length = Math.min(sliceBytes, header.dataBytes - at);
      const bytes = await readRange(file, header.dataOffset + at, header.dataOffset + at + length);
      at += length;
      if (direct) return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2)).slice();
      // The file's own header, with the sizes changed to this slice's.
      prefix ??= await readRange(file, 0, header.dataOffset);
      const slice = new Uint8Array(prefix.byteLength + bytes.byteLength);
      slice.set(prefix);
      slice.set(bytes, prefix.byteLength);
      const view = new DataView(slice.buffer);
      view.setUint32(4, slice.byteLength - 8, true);
      view.setUint32(header.dataOffset - 4, bytes.byteLength, true);
      return toPcm16(await decode(slice.buffer));
    },
  };
}

/** An MP3 file, decoded about a megabyte at a time from `start` (after any ID3 tag), each slice cut where a frame starts. */
export function mp3Source(file: Blob, decode: Decoder, start = 0): PcmSource {
  let at = start;
  return {
    async next(signal) {
      signal?.throwIfAborted();
      if (at >= file.size) return null;
      const bytes = await readRange(file, at, Math.min(file.size, at + MP3_SLICE_BYTES + 8192));
      let end = bytes.byteLength;
      if (at + bytes.byteLength < file.size) {
        const cut = mp3SyncFrom(bytes, MP3_SLICE_BYTES);
        if (cut > 0) end = cut;
      }
      at += end;
      if (mp3SyncFrom(bytes.subarray(0, end), 0) < 0) return new Int16Array(0);
      return toPcm16(await decode(bytes.slice(0, end).buffer));
    },
  };
}

/** Samples already decoded, handed out a slice at a time. */
export function memorySource(pcm: Int16Array): PcmSource {
  let at = 0;
  return {
    async next() {
      if (at >= pcm.length) return null;
      const slice = pcm.subarray(at, at + RATE * SLICE_SECONDS);
      at += slice.length;
      return slice;
    },
  };
}

// ---- Parts ----

/** The sample to cut at: the middle of the quietest tenth of a second in [from, to). */
export function quietCut(pcm: Int16Array, from: number, to: number): number {
  const frame = RATE / 10;
  const start = Math.max(0, Math.min(from, pcm.length));
  const end = Math.max(start, Math.min(to, pcm.length));
  let best = end;
  let quietest = Infinity;
  for (let at = start; at + frame <= end; at += frame) {
    let sum = 0;
    for (let i = at; i < at + frame; i++) sum += Math.abs(pcm[i] ?? 0);
    if (sum < quietest) {
      quietest = sum;
      best = at + frame / 2;
    }
  }
  return Math.max(1, best);
}

export interface Part {
  /** Seconds from the start of the recording. */
  start: number;
  pcm: Int16Array;
}

/** Cuts a recording's samples into parts of at most TRANSCRIBE.partSeconds, at quiet moments. */
export class PartCutter {
  private buffer = new Int16Array(0);
  private consumed = 0;
  private ended = false;
  constructor(
    private source: PcmSource,
    private partSamples = TRANSCRIBE.partSeconds * RATE,
    private windowSamples = CUT_WINDOW_SECONDS * RATE,
  ) {}

  async next(signal?: AbortSignal): Promise<Part | null> {
    // One sample more than a part is needed to know a cut is needed at all.
    while (!this.ended && this.buffer.length <= this.partSamples) {
      const chunk = await this.source.next(signal);
      if (!chunk) this.ended = true;
      else if (chunk.length) {
        const grown = new Int16Array(this.buffer.length + chunk.length);
        grown.set(this.buffer);
        grown.set(chunk, this.buffer.length);
        this.buffer = grown;
      }
    }
    if (!this.buffer.length) return null;
    const cut = this.buffer.length <= this.partSamples ? this.buffer.length : quietCut(this.buffer, this.partSamples - this.windowSamples, this.partSamples);
    const part = { start: this.consumed / RATE, pcm: this.buffer.slice(0, cut) };
    this.buffer = this.buffer.slice(cut);
    this.consumed += cut;
    return part;
  }
}

/** What transcribing `seconds` of audio takes: parts (about), allowance in dollars, minutes of waiting (about). */
export function estimate(seconds: number): { parts: number; dollars: number; minutes: number } {
  const parts = Math.max(1, Math.ceil(seconds / (TRANSCRIBE.partSeconds - CUT_WINDOW_SECONDS / 2)));
  return { parts, dollars: (seconds / 60) * TRANSCRIBE_USD_PER_MINUTE, minutes: Math.max(1, Math.round((parts * 1.5 + seconds * 0.12) / 60)) };
}

/** "1 h 12 min", "4 min 30 s", "45 s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return s % 60 && m < 10 ? `${m} min ${s % 60} s` : `${m} min`;
  return `${s} s`;
}

/** "less than $0.01" or "about $0.04". */
export function formatCost(dollars: number): string {
  if (dollars < 0.01) return "less than $0.01";
  return `about $${(Math.ceil(dollars * 100) / 100).toFixed(2)}`;
}

/** A recording ready to transcribe. */
export interface OpenedRecording {
  kind: AudioKind;
  /** Its length, exact or estimated from its header (MP3 without a VBR header). */
  seconds: number;
  source: PcmSource;
}

/**
 * Checks a recording against the limits and prepares to read it. WAV and MP3 are only inspected
 * here; other formats are decoded now (they have to be read whole), which `onDecoding` announces.
 */
export async function openRecording(file: File, options: { decode?: Decoder; onDecoding?: () => void; signal?: AbortSignal } = {}): Promise<OpenedRecording> {
  const decode = options.decode ?? browserDecoder;
  const kind = audioKind(file);
  if (!kind) throw new AudioError("This kind of recording cannot be read.");
  if (file.size === 0) throw new AudioError(NO_SOUND);
  const read = (start: number, end: number) => readRange(file, start, end);
  if (kind === "wav" || kind === "mp3") {
    if (file.size > AUDIO_LIMITS.streamedBytes) throw new AudioError(TOO_LONG);
    const head = await read(0, Math.min(file.size, 1024 * 1024));
    if (kind === "wav") {
      const header = parseWavHeader(head, file.size);
      if (!header) throw new AudioError(DECODE_FAILED);
      const seconds = header.dataBytes / (header.blockAlign * header.rate);
      if (seconds <= 0) throw new AudioError(NO_SOUND);
      if (seconds > AUDIO_LIMITS.maxSeconds) throw new AudioError(TOO_LONG);
      return { kind, seconds, source: wavSource(file, header, decode) };
    }
    const seconds = mp3Seconds(head, file.size);
    if (seconds === null) throw new AudioError(DECODE_FAILED);
    if (seconds > AUDIO_LIMITS.maxSeconds) throw new AudioError(TOO_LONG);
    return { kind, seconds, source: mp3Source(file, decode, id3Length(head)) };
  }
  const known = kind === "mp4" ? await mp4Seconds(read, file.size).catch(() => null) : null;
  if (known !== null ? known > AUDIO_LIMITS.wholeSeconds || file.size > AUDIO_LIMITS.wholeBytes : file.size > AUDIO_LIMITS.wholeUnknownBytes) throw new AudioError(WHOLE_TOO_LARGE);
  options.onDecoding?.();
  options.signal?.throwIfAborted();
  const all = await read(0, file.size);
  const samples = await decode(all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength) as ArrayBuffer);
  options.signal?.throwIfAborted();
  const seconds = samples.length / RATE;
  if (!samples.length) throw new AudioError(NO_SOUND);
  if (seconds > AUDIO_LIMITS.wholeSeconds) throw new AudioError(WHOLE_TOO_LARGE);
  return { kind, seconds, source: memorySource(toPcm16(samples)) };
}

/**
 * The transcription of one recording, part by part. A part that fails stays pending, so `run`
 * called again (Retry) sends that part again and goes on from there; the parts already done are kept.
 */
export class RecordingTranscription {
  readonly cues: Cue[] = [];
  language: string | null = null;
  done = 0;
  private pending: Part | null = null;
  private cutter: PartCutter;

  constructor(source: PcmSource) {
    this.cutter = new PartCutter(source);
  }

  async run(send: (wav: Blob, signal: AbortSignal) => Promise<Pick<TranscribeResult, "segments" | "language">>, onPart: (done: number) => void, signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      this.pending ??= await this.cutter.next(signal);
      const part = this.pending;
      if (!part) return;
      const result = await send(encodeWav(part.pcm), signal);
      this.cues.push(...shift(result.segments, part.start));
      this.language ??= result.language;
      this.pending = null;
      this.done++;
      onPart(this.done);
    }
  }
}

/** A part's segments on the recording's clock. */
export function shift(segments: TranscribedSegment[], start: number): Cue[] {
  return segments.map((s) => ({ start: start + s.start, end: start + s.end, text: s.text }));
}
