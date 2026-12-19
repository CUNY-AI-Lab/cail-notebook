import { describe, expect, it, vi } from "vitest";
import { TRANSCRIBE } from "../../../shared/transcribe";
import {
  AUDIO_LIMITS,
  audioKind,
  downmix,
  encodeWav,
  estimate,
  formatCost,
  formatDuration,
  id3Length,
  memorySource,
  mp3Frame,
  mp3Seconds,
  mp3Source,
  mp3SyncFrom,
  mp4Seconds,
  NO_SOUND,
  openRecording,
  parseWavHeader,
  PartCutter,
  quietCut,
  readRange,
  RecordingTranscription,
  toPcm16,
  TOO_LONG,
  wavSource,
  WHOLE_TOO_LARGE,
  type Decoder,
} from "./audio";

const RATE = 16000;
const bytesOf = (blob: Blob) => readRange(blob, 0, blob.size);

/** A tone, with silence over [quietFrom, quietTo) seconds. */
function tone(seconds: number, quiet: Array<[number, number]> = []): Int16Array {
  const pcm = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < pcm.length; i++) {
    const t = i / RATE;
    pcm[i] = quiet.some(([a, b]) => t >= a && t < b) ? 0 : Math.round(Math.sin(i / 3) * 8000);
  }
  return pcm;
}

/** MPEG-1 layer III frames at 128 kb/s, 44.1 kHz: 417 bytes each. */
function mp3Frames(count: number, mono = false): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(count * 417);
  for (let f = 0; f < count; f++) out.set([0xff, 0xfb, 0x90, mono ? 0xc4 : 0x44], f * 417);
  return out;
}

const fakeDecoder = (seconds: number): Decoder => vi.fn(async () => new Float32Array(Math.round(seconds * RATE)).fill(0.25));

describe("recording kinds", () => {
  it("knows recordings by extension, then by type", () => {
    expect(audioKind({ name: "talk.MP3", type: "" })).toBe("mp3");
    expect(audioKind({ name: "memo.m4a", type: "" })).toBe("mp4");
    expect(audioKind({ name: "lecture.mov", type: "" })).toBe("mp4");
    expect(audioKind({ name: "a.wav", type: "" })).toBe("wav");
    expect(audioKind({ name: "clip", type: "video/webm" })).toBe("other");
    expect(audioKind({ name: "notes.txt", type: "text/plain" })).toBeNull();
  });
});

describe("PCM and WAV", () => {
  it("downmixes, converts to 16-bit and writes a header the Worker reads back", async () => {
    expect(Array.from(downmix([new Float32Array([1, 0]), new Float32Array([0, -1])]))).toEqual([0.5, -0.5]);
    expect(Array.from(toPcm16(new Float32Array([0, 1, -1, 2])))).toEqual([0, 32767, -32768, 32767]);
    const pcm = tone(2);
    const wav = await bytesOf(encodeWav(pcm));
    expect(wav.byteLength).toBe(44 + pcm.length * 2);
    expect(parseWavHeader(wav, wav.byteLength)).toEqual({ format: 1, channels: 1, rate: RATE, bits: 16, blockAlign: 2, dataOffset: 44, dataBytes: pcm.length * 2 });
    // A recorder that never filled in the data size: the rest of the file is the data.
    const open = wav.slice();
    new DataView(open.buffer).setUint32(40, 0xffffffff, true);
    expect(parseWavHeader(open, open.byteLength)?.dataBytes).toBe(pcm.length * 2);
    expect(parseWavHeader(new Uint8Array(20), 20)).toBeNull();
  });

  it("reads a 16 kHz mono WAV's samples directly, a slice at a time, with no decoding", async () => {
    const pcm = tone(70);
    const blob = encodeWav(pcm);
    const head = await bytesOf(blob.slice(0, 64));
    const decode = vi.fn();
    const source = wavSource(blob, parseWavHeader(head, blob.size)!, decode);
    const read: number[] = [];
    for (let chunk = await source.next(); chunk; chunk = await source.next()) read.push(chunk.length);
    expect(read).toEqual([30 * RATE, 30 * RATE, 10 * RATE]);
    expect(decode).not.toHaveBeenCalled();
  });

  it("decodes any other WAV a slice at a time, each slice with the file's own header resized", async () => {
    // 44.1 kHz stereo: 30 s slices of 176,400 bytes a second.
    const seconds = 40;
    const data = seconds * 44100 * 4;
    const head = new Uint8Array(44);
    const v = new DataView(head.buffer);
    [..."RIFF"].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    v.setUint32(4, 36 + data, true);
    [..."WAVEfmt "].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, 44100, true);
    v.setUint32(28, 44100 * 4, true);
    v.setUint16(32, 4, true);
    v.setUint16(34, 16, true);
    [..."data"].forEach((c, i) => v.setUint8(36 + i, c.charCodeAt(0)));
    v.setUint32(40, data, true);
    const blob = new Blob([head, new Uint8Array(data)]);
    const sizes: number[] = [];
    const decode: Decoder = async (bytes) => {
      const b = new Uint8Array(bytes);
      const header = parseWavHeader(b, b.byteLength)!;
      sizes.push(header.dataBytes);
      return new Float32Array((header.dataBytes / 4 / 44100) * RATE);
    };
    const source = wavSource(blob, parseWavHeader(head, blob.size)!, decode);
    let total = 0;
    for (let chunk = await source.next(); chunk; chunk = await source.next()) total += chunk.length;
    expect(sizes).toEqual([30 * 44100 * 4, 10 * 44100 * 4]);
    expect(total).toBe(seconds * RATE);
  });
});

describe("MP3", () => {
  it("finds frames and their sync, skipping an ID3 tag", () => {
    const frames = mp3Frames(5);
    expect(mp3Frame(frames, 0)).toMatchObject({ length: 417, samples: 1152, rate: 44100, bitrate: 128000 });
    expect(mp3Frame(frames, 1)).toBeNull();
    // A stray 0xff in the data is not a sync unless a frame follows.
    const noisy = new Uint8Array([0xff, 0xfb, 0x90, 0x44, 1, 2, 3, ...frames]);
    expect(mp3SyncFrom(noisy, 0)).toBe(7);
    expect(mp3SyncFrom(frames, 418)).toBe(834);
    const tag = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 1, 0]);
    expect(id3Length(tag)).toBe(10 + 128);
  });

  it("reads the length from the bit rate, or exactly from a Xing header", () => {
    const frames = mp3Frames(100);
    expect(mp3Seconds(frames, frames.byteLength)).toBeCloseTo((100 * 417 * 8) / 128000, 3);
    const xing = mp3Frames(3);
    const at = 4 + 32;
    [..."Xing"].forEach((c, i) => (xing[at + i] = c.charCodeAt(0)));
    new DataView(xing.buffer).setUint32(at + 4, 1);
    new DataView(xing.buffer).setUint32(at + 8, 50_000);
    expect(mp3Seconds(xing, 10_000_000)).toBeCloseTo((50_000 * 1152) / 44100, 3);
  });

  it("decodes about a megabyte at a time, each slice starting on a frame", async () => {
    const frames = mp3Frames(6000); // 2.5 MB
    const starts: boolean[] = [];
    const decode: Decoder = async (bytes) => {
      starts.push(mp3Frame(new Uint8Array(bytes), 0) !== null);
      return new Float32Array(RATE);
    };
    const source = mp3Source(new Blob([frames]), decode);
    let slices = 0;
    for (let chunk = await source.next(); chunk; chunk = await source.next()) slices++;
    expect(slices).toBe(3);
    expect(starts).toEqual([true, true, true]);
  });
});

describe("MP4", () => {
  const box = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(8 + body.byteLength);
    new DataView(out.buffer).setUint32(0, out.byteLength);
    [...type].forEach((c, i) => (out[4 + i] = c.charCodeAt(0)));
    out.set(body, 8);
    return out;
  };
  const mvhd = (timescale: number, duration: number) => {
    const body = new Uint8Array(100);
    const v = new DataView(body.buffer);
    v.setUint32(12, timescale);
    v.setUint32(16, duration);
    return box("mvhd", body);
  };
  const read = (bytes: Uint8Array) => async (start: number, end: number) => bytes.slice(start, end);

  it("reads the movie's length from mvhd, wherever moov is", async () => {
    const ftyp = box("ftyp", new Uint8Array(16));
    const mdat = box("mdat", new Uint8Array(5000));
    const moov = box("moov", new Uint8Array([...box("udta", new Uint8Array(4)), ...mvhd(600, 600 * 1500)]));
    const atEnd = new Uint8Array([...ftyp, ...mdat, ...moov]);
    expect(await mp4Seconds(read(atEnd), atEnd.byteLength)).toBe(1500);
    const atStart = new Uint8Array([...ftyp, ...moov, ...mdat]);
    expect(await mp4Seconds(read(atStart), atStart.byteLength)).toBe(1500);
    expect(await mp4Seconds(read(ftyp), ftyp.byteLength)).toBeNull();
  });
});

describe("parts", () => {
  it("cuts at the quietest moment in the window", () => {
    const pcm = tone(20, [[12, 12.5]]);
    const cut = quietCut(pcm, 10 * RATE, 15 * RATE);
    expect(cut / RATE).toBeGreaterThanOrEqual(12);
    expect(cut / RATE).toBeLessThan(12.5);
  });

  it("cuts a recording into parts of at most four minutes that cover every sample, at pauses", async () => {
    const pcm = tone(600, [[232, 233], [470, 471]]);
    const cutter = new PartCutter(memorySource(pcm));
    const parts = [];
    for (let part = await cutter.next(); part; part = await cutter.next()) parts.push(part);
    expect(parts.map((p) => p.pcm.length).reduce((a, b) => a + b, 0)).toBe(pcm.length);
    for (const part of parts) expect(part.pcm.length).toBeLessThanOrEqual(TRANSCRIBE.partSeconds * RATE);
    expect(parts[0]!.start).toBe(0);
    expect(parts[1]!.start).toBeGreaterThanOrEqual(232);
    expect(parts[1]!.start).toBeLessThan(233);
    expect(parts[2]!.start).toBeGreaterThanOrEqual(470);
    // Each part, as WAV, fits the Worker's one size cap.
    expect(encodeWav(parts[0]!.pcm).size).toBeLessThanOrEqual(TRANSCRIBE.maxBytes);
  });

  it("estimates parts, cost and waiting, and says them plainly", () => {
    expect(estimate(3600)).toMatchObject({ parts: 16 });
    expect(estimate(3600).dollars).toBeCloseTo(0.0306, 4);
    expect(formatCost(0.0306)).toBe("about $0.04");
    expect(formatCost(0.004)).toBe("less than $0.01");
    expect(formatDuration(4320)).toBe("1 h 12 min");
    expect(formatDuration(270)).toBe("4 min 30 s");
    expect(formatDuration(45)).toBe("45 s");
  });
});

describe("opening a recording", () => {
  it("inspects WAV and MP3 without decoding them", async () => {
    const decode = vi.fn();
    const wav = new File([encodeWav(tone(3))], "a.wav", { type: "audio/wav" });
    expect(await openRecording(wav, { decode })).toMatchObject({ kind: "wav", seconds: 3 });
    const mp3 = new File([mp3Frames(200)], "a.mp3", { type: "audio/mpeg" });
    expect((await openRecording(mp3, { decode })).seconds).toBeCloseTo(5.2, 1);
    expect(decode).not.toHaveBeenCalled();
  });

  it("refuses recordings over four hours, and silent or empty files", async () => {
    const xing = mp3Frames(3);
    [..."Xing"].forEach((c, i) => (xing[36 + i] = c.charCodeAt(0)));
    new DataView(xing.buffer).setUint32(40, 1);
    new DataView(xing.buffer).setUint32(44, Math.ceil(((AUDIO_LIMITS.maxSeconds + 60) * 44100) / 1152));
    await expect(openRecording(new File([xing], "long.mp3"))).rejects.toThrow(TOO_LONG);
    await expect(openRecording(new File([], "empty.wav"))).rejects.toThrow(NO_SOUND);
  });

  it("decodes other formats whole, within 20 minutes or 32 MB when the length is unknown", async () => {
    const decode = fakeDecoder(90);
    const opened = await openRecording(new File([new Uint8Array(1000)], "memo.webm"), { decode });
    expect(opened).toMatchObject({ kind: "other", seconds: 90 });
    const big = new File([new Uint8Array(AUDIO_LIMITS.wholeUnknownBytes + 1)], "big.ogg");
    const refused = fakeDecoder(1);
    await expect(openRecording(big, { decode: refused })).rejects.toThrow(WHOLE_TOO_LARGE);
    expect(refused).not.toHaveBeenCalled();
    // Decoded and found too long after all.
    await expect(openRecording(new File([new Uint8Array(10)], "x.flac"), { decode: fakeDecoder(AUDIO_LIMITS.wholeSeconds + 5) })).rejects.toThrow(WHOLE_TOO_LARGE);
  });
});

describe("transcribing a recording", () => {
  const segmentsFor = (wav: Blob) => [{ start: 1, end: 2, text: `part of ${Math.round((wav.size - 44) / 32000)} s` }];

  it("sends the parts in order, one at a time, and puts every segment on the recording's clock", async () => {
    const job = new RecordingTranscription(memorySource(tone(500, [[235, 236]])));
    const sent: number[] = [];
    let inFlight = 0;
    await job.run(async (wav) => {
      inFlight++;
      expect(inFlight).toBe(1);
      sent.push(wav.size);
      await Promise.resolve();
      inFlight--;
      return { segments: segmentsFor(wav), language: "en" };
    }, () => undefined, new AbortController().signal);
    expect(sent).toHaveLength(3);
    // The second cut falls at the pause; with no pause in the third window, at its first tenth of a second.
    expect(job.cues.map((c) => Math.floor(c.start))).toEqual([1, 236, 471]);
    expect(job.language).toBe("en");
  });

  it("resumes at the part that failed, keeping the parts already done", async () => {
    const job = new RecordingTranscription(memorySource(tone(600)));
    let calls = 0;
    const send = async (wav: Blob) => {
      calls++;
      if (calls === 2) throw Object.assign(new Error("You have used this month's allowance."), { code: "quota_exceeded", status: 429 });
      return { segments: segmentsFor(wav), language: null };
    };
    await expect(job.run(send, () => undefined, new AbortController().signal)).rejects.toThrow(/allowance/u);
    expect(job.done).toBe(1);
    const progress: number[] = [];
    await job.run(send, (done) => progress.push(done), new AbortController().signal);
    expect(progress).toEqual([2, 3]);
    expect(calls).toBe(4);
    expect(job.cues).toHaveLength(3);
    expect(job.cues[1]!.start).toBeGreaterThan(job.cues[0]!.start);
  });

  it("stops when cancelled", async () => {
    const job = new RecordingTranscription(memorySource(tone(600)));
    const controller = new AbortController();
    await expect(job.run(async (wav) => {
      controller.abort();
      return { segments: segmentsFor(wav), language: null };
    }, () => undefined, controller.signal)).rejects.toThrow();
    expect(job.done).toBe(1);
  });
});
