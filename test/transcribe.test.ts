// POST /api/transcribe: one part of a recording, one Gateway call, nothing stored (phase 12).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cailErrorEnvelope, cailErrorResponse } from "@cuny-ai-lab/cail-client/testing";
import { TRANSCRIBE } from "../shared/transcribe";
import { base64Of, readSegments, readWav, whisperLanguage } from "../worker/src/transcribe";
import { addSource, api, call, createNotebook, json, makeEnv, runCalls, wav } from "./helpers";
import { labelSeconds } from "../shared/transcribe";
import { CATALOG } from "./catalog.fixture";

const WHISPER_REPLY = {
  transcription_info: { language: "en", language_probability: 1, duration: 12, duration_after_vad: 12 },
  text: "Among the numerous advantages. The friend of popular governments.",
  word_count: 9,
  segments: [
    { start: 0, end: 4.62, text: " Among the numerous advantages.", temperature: 0, avg_logprob: -0.1, compression_ratio: 1.2, no_speech_prob: 0, words: [{ word: "Among", start: 0, end: 0.4 }], word_count: 4 },
    { start: 4.62, end: 9.12, text: " The friend of popular governments.", temperature: 0, avg_logprob: -0.1, compression_ratio: 1.2, no_speech_prob: 0, words: [], word_count: 5 },
  ],
  vtt: "WEBVTT\n\n00:00.000 --> 00:04.620\nAmong the numerous advantages.",
  usage: { neurons: 9 },
};

const send = (body: Uint8Array, env: Awaited<ReturnType<typeof makeEnv>>, query = "", headers: Record<string, string> = { "content-type": "audio/wav", "content-length": String(body.byteLength) }) =>
  call(api(`/transcribe${query}`), { method: "POST", body, env, headers });

describe("transcription", () => {
  it("sends one part to the speech model through /v1/run and returns only timed segments", async () => {
    const env = await makeEnv({}, { run: () => WHISPER_REPLY });
    const audio = wav(12);
    const res = await send(audio, env, "?language=en-US");
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      segments: [
        { start: 0, end: 4.62, text: "Among the numerous advantages." },
        { start: 4.62, end: 9.12, text: "The friend of popular governments." },
      ],
      language: "en",
      duration: 12,
      model: "whisper-large-v3-turbo",
    });
    const calls = runCalls(env);
    expect(calls).toHaveLength(1);
    const body = await calls[0]!.json<any>();
    expect(body.model).toBe("whisper-large-v3-turbo");
    expect(body.input).toEqual({ audio: base64Of(audio), task: "transcribe", vad_filter: true, language: "en" });
    // The call carries the caller's own Gateway identity: it spends their allowance.
    const token = calls[0]!.headers.get("x-cail-identity-jwt");
    expect(JSON.parse(atob(token!.split(".")[1]!.replace(/-/gu, "+").replace(/_/gu, "/"))).aud).toBe("cail:gateway");
    expect(calls[0]!.headers.get("x-cail-app")).toBe("notebook");
  });

  it("sends no language when none is given, and keeps a part with no speech", async () => {
    const env = await makeEnv({}, { run: () => ({ transcription_info: { language: "es" }, text: "", segments: [] }) });
    const res = await send(wav(3), env);
    expect(await json(res)).toEqual({ segments: [], language: "es", duration: 3, model: "whisper-large-v3-turbo" });
    expect((await runCalls(env)[0]!.json<any>()).input).not.toHaveProperty("language");
  });

  it("refuses anything but 16 kHz mono 16-bit WAV, before any model call", async () => {
    const env = await makeEnv({}, { run: () => WHISPER_REPLY });
    expect((await send(wav(2, { channels: 2 }), env)).status).toBe(415);
    expect((await send(wav(2, { rate: 44100 }), env)).status).toBe(415);
    expect((await send(wav(2, { bits: 8 }), env)).status).toBe(415);
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, ...new Array(400).fill(0)]);
    expect((await send(mp3, env)).status).toBe(415);
    expect((await send(wav(2), env, "", { "content-type": "audio/mpeg", "content-length": String(wav(2).byteLength) })).status).toBe(415);
    expect((await send(wav(2), env, "?language=not a language")).status).toBe(400);
    expect(runCalls(env)).toHaveLength(0);
  });

  it("caps a part at TRANSCRIBE.maxBytes, declared or streamed", async () => {
    const env = await makeEnv({}, { run: () => WHISPER_REPLY });
    const over = wav((TRANSCRIBE.maxBytes - 44) / 32000 + 1);
    expect(over.byteLength).toBeGreaterThan(TRANSCRIBE.maxBytes);
    const declared = await send(over, env);
    expect(declared.status).toBe(413);
    expect((await json(declared)).error.code).toBe("body_too_large");
    // A body longer than it claims is stopped while it streams.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(over);
        controller.close();
      },
    });
    const streamed = await call(api("/transcribe"), { method: "POST", body: stream, env, headers: { "content-type": "audio/wav", "content-length": "1000" } });
    expect(streamed.status).toBe(413);
    // The largest part the page sends fits.
    const largest = wav(TRANSCRIBE.partSeconds);
    expect(largest.byteLength).toBeLessThanOrEqual(TRANSCRIBE.maxBytes);
    expect((await send(largest, env)).status).toBe(200);
    expect(runCalls(env)).toHaveLength(1);
  });

  it("needs the upload's size", async () => {
    const env = await makeEnv({}, { run: () => WHISPER_REPLY });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(wav(1));
        controller.close();
      },
    });
    const res = await call(api("/transcribe"), { method: "POST", body: stream, env, headers: { "content-type": "audio/wav" } });
    expect(res.status).toBe(411);
    expect(runCalls(env)).toHaveLength(0);
  });

  it("makes one attempt: a quota or sign-in error from the Gateway stops it and is passed on", async () => {
    let calls = 0;
    const quota = await makeEnv({}, { run: () => { calls++; return cailErrorResponse(429, cailErrorEnvelope({ code: "quota_exceeded", message: "Over.", type: "rate_limit_error" }), { "x-should-retry": "false" }); } });
    const res = await send(wav(2), quota);
    expect(res.status).toBe(429);
    expect((await json(res)).error.code).toBe("quota_exceeded");
    expect(calls).toBe(1);
    const busy = await makeEnv({}, { run: () => { calls++; return cailErrorResponse(503, cailErrorEnvelope({ code: "upstream_unavailable", message: "Busy.", type: "server_error" }), { "x-should-retry": "true" }); } });
    calls = 0;
    expect((await send(wav(2), busy)).status).toBe(503);
    expect(calls).toBe(1);
  });

  it("answers 401 signed out and 403 from another origin, with no model call", async () => {
    const env = await makeEnv({}, { run: () => WHISPER_REPLY });
    const audio = wav(1);
    expect((await call(api("/transcribe"), { method: "POST", body: audio, env, as: null, headers: { "content-type": "audio/wav" } })).status).toBe(401);
    expect((await call(api("/transcribe"), { method: "POST", body: audio, env, origin: "https://evil.example", headers: { "content-type": "audio/wav" } })).status).toBe(403);
    expect(runCalls(env)).toHaveLength(0);
  });

  it("is 503 when no speech model is offered, and 502 for a reply without segments", async () => {
    const without = { ...CATALOG, data: CATALOG.data.filter((r) => !(r.capabilities as readonly string[]).includes("automatic-speech-recognition")) };
    const none = await makeEnv({}, { catalog: () => Response.json(without), run: () => WHISPER_REPLY });
    expect((await send(wav(1), none)).status).toBe(503);
    const odd = await makeEnv({}, { run: () => ({ text: "only text" }) });
    const res = await send(wav(1), odd);
    expect(res.status).toBe(502);
    expect((await json(res)).error.code).toBe("invalid_model_response");
  });
});

describe("a transcript's reader can go to a time", () => {
  it("opens the window at the section covering the time asked for", async () => {
    const env = await makeEnv();
    const id = await createNotebook(env);
    const blocks = ["[0:00] Opening remarks about the union.", "[1:00] Faction and its causes.", "[2:05] The republican remedy.", "[1:03:00] Questions from the floor."];
    let text = "";
    const pages: Array<[number, number, string]> = [];
    for (const block of blocks) {
      if (text) text += "\n\n";
      const start = text.length;
      text += block;
      pages.push([start, text.length, /^\[([^\]]+)\]/u.exec(block)![1]!]);
    }
    const source = await addSource(env, id, text, { kind: "transcript", pages });
    const at = async (seconds: number) => json(await call(api(`/notebooks/${id}/sources/${source.id}/text?at=${seconds}`), { env }));
    expect((await at(130)).from).toBe(2);
    expect((await at(60)).from).toBe(1);
    expect((await at(59)).from).toBe(0);
    expect((await at(4000)).from).toBe(3);
    expect((await at(130)).pages[0].label).toBe("2:05");
    expect((await call(api(`/notebooks/${id}/sources/${source.id}/text?at=-5`), { env })).status).toBe(400);
  });

  it("reads the labels transcripts have had", () => {
    expect(labelSeconds("12:34")).toBe(754);
    expect(labelSeconds("1:02:03")).toBe(3723);
    expect(labelSeconds("00:12:34")).toBe(754);
    expect(labelSeconds("iv")).toBeNull();
    expect(labelSeconds("12")).toBeNull();
  });
});

describe("transcription helpers", () => {
  it("reads the WAV header, skipping other chunks", () => {
    expect(readWav(wav(2.5))).toEqual({ seconds: 2.5 });
    const plain = wav(1);
    // A LIST chunk between fmt and data.
    const list = new Uint8Array([..."LIST"].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0, 1, 2, 3, 4]));
    const withList = new Uint8Array([...plain.subarray(0, 36), ...list, ...plain.subarray(36)]);
    expect(readWav(withList)).toEqual({ seconds: 1 });
    expect(readWav(new Uint8Array(10))).toBeNull();
    expect(readWav(wav(0))).toBeNull();
  });

  it("clamps segment times to the part, keeps them rising, and drops empty text", () => {
    const { segments } = readSegments({ segments: [{ start: 1, end: 3, text: " one " }, { start: 0.5, end: 2, text: "two" }, { start: 2, end: 99, text: "three" }, { start: 4, end: 5, text: "  " }, { start: -1, text: "bad" }] }, 10);
    expect(segments).toEqual([
      { start: 1, end: 3, text: "one" },
      { start: 1, end: 2, text: "two" },
      { start: 2, end: 10, text: "three" },
    ]);
    // Workers AI wrapped in {result} (an older passthrough shape) reads the same.
    expect(readSegments({ result: { segments: [{ start: 0, end: 1, text: "x" }] } }, 5).segments).toHaveLength(1);
  });

  it("sends Whisper a two- or three-letter language", () => {
    expect(whisperLanguage("zh-Hant")).toBe("zh");
    expect(whisperLanguage("EN")).toBe("en");
    expect(whisperLanguage(null)).toBeNull();
  });
});

describe("transcription logging", () => {
  let lines: string[] = [];
  beforeEach(() => {
    lines = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs counts only: seconds and segments, never the words or the audio", async () => {
    const env = await makeEnv({}, { run: () => ({ ...WHISPER_REPLY, segments: [{ start: 0, end: 2, text: "SPOKEN-SECRET-WORDS" }] }) });
    await send(wav(2), env, "?language=en");
    const text = lines.join("\n");
    expect(text).toContain("notebook.transcribe");
    expect(text).toContain("s2_g1");
    expect(text).toContain("/notebook/api/transcribe");
    expect(text).not.toContain("SPOKEN-SECRET-WORDS");
    expect(text).not.toContain(base64Of(wav(2)).slice(0, 40));
  });
});
