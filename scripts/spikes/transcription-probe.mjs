// Phase 12 gate: can the CAIL Gateway transcribe a short clip, and does it return timed segments?
// Runs against the public Gateway with a personal key read from CAIL_API_KEY (never printed).
//   CAIL_API_KEY=... node scripts/spikes/transcription-probe.mjs path/to/clip.wav
// PROBE_ROUTES=run_base64 limits the calls (audio_transcriptions, run_base64, run_base64_autodetect).
// The clip should be public-domain or synthetic speech (e.g. `say -o x.aiff "…"` then
// `afconvert -f WAVE -d LEI16@16000 -c 1 x.aiff x.wav`). Prints the shape of each response
// (keys, segment count, the first segments' times and a short text sample), timings and the
// allowance used, read from /v1/quota before and after.
import { readFileSync } from "node:fs";

const BASE = "https://tools.ailab.gc.cuny.edu/v1";
const KEY = process.env.CAIL_API_KEY?.trim();
if (!KEY) { console.error("Set CAIL_API_KEY."); process.exit(1); }
const MODEL = process.env.PROBE_MODEL || "whisper-large-v3-turbo";
const file = process.argv[2];
if (!file) { console.error("Give a WAV file."); process.exit(1); }
const audio = readFileSync(file);
const auth = { authorization: `Bearer ${KEY}`, "x-cail-app": "notebook" };
const results = {};
const ROUTES = new Set((process.env.PROBE_ROUTES || "audio_transcriptions,run_base64,run_base64_autodetect").split(","));

async function quota() {
  const response = await fetch(`${BASE}/quota`, { headers: auth });
  if (!response.ok) return { status: response.status };
  const data = await response.json();
  const numbers = {};
  const walk = (value, path) => {
    if (typeof value === "number") numbers[path] = value;
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
  };
  walk(data, "");
  return numbers;
}
function shape(data) {
  if (!data || typeof data !== "object") return data;
  const out = { keys: Object.keys(data) };
  const body = data.result && typeof data.result === "object" ? data.result : data;
  if (body !== data) out.result_keys = Object.keys(body);
  if (typeof body.text === "string") out.text_sample = body.text.slice(0, 160);
  if (Array.isArray(body.segments)) {
    out.segments = body.segments.length;
    out.segment_keys = body.segments[0] ? Object.keys(body.segments[0]) : [];
    out.first_segments = body.segments.slice(0, 3).map((s) => ({ start: s.start, end: s.end, text: String(s.text ?? "").slice(0, 60), words: Array.isArray(s.words) ? s.words.length : undefined }));
    out.last_end = body.segments.at(-1)?.end;
  }
  if (body.transcription_info) out.transcription_info = body.transcription_info;
  if (typeof body.vtt === "string") out.vtt_chars = body.vtt.length;
  if (body.word_count !== undefined) out.word_count = body.word_count;
  if (body.usage !== undefined) out.usage = body.usage;
  if (data.error) out.error = data.error;
  return out;
}
async function call(label, path, init) {
  const before = await quota();
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`, { method: "POST", ...init, signal: AbortSignal.timeout(180000) });
  const text = await response.text();
  const ms = Date.now() - started;
  let data = null; try { data = JSON.parse(text); } catch {}
  const after = await quota();
  const used = {};
  for (const [k, v] of Object.entries(after)) if (typeof before[k] === "number" && before[k] !== v) used[k] = Number((v - before[k]).toFixed(6));
  results[label] = { status: response.status, ms, content_type: response.headers.get("content-type"), body: data ? shape(data) : text.slice(0, 200), quota_change: used };
}

results.clip = { bytes: audio.byteLength, seconds_at_16k_mono_16bit: Number(((audio.byteLength - 44) / 32000).toFixed(2)) };
// (1) The OpenAI-shaped route: multipart, response_format json only.
if (ROUTES.has("audio_transcriptions")) {
  const form = new FormData();
  form.append("model", MODEL);
  form.append("file", new Blob([audio], { type: "audio/wav" }), "clip.wav");
  await call("audio_transcriptions", "/audio/transcriptions", { headers: auth, body: form });
}
// (2) /v1/run with Workers AI's own input shape: base64 audio, task, language, vad_filter.
if (ROUTES.has("run_base64")) await call("run_base64", "/run", {
  headers: { ...auth, "content-type": "application/json" },
  body: JSON.stringify({ model: MODEL, input: { audio: audio.toString("base64"), task: "transcribe", language: "en", vad_filter: true } }),
});
// (3) /v1/run without a language hint (auto-detect).
if (ROUTES.has("run_base64_autodetect")) await call("run_base64_autodetect", "/run", {
  headers: { ...auth, "content-type": "application/json" },
  body: JSON.stringify({ model: MODEL, input: { audio: audio.toString("base64") } }),
});
console.log(JSON.stringify({ date: new Date().toISOString(), model: MODEL, results }, null, 2));
