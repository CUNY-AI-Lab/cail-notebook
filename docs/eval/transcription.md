# Transcription probe (phase 12 gates)

Run on 2026-12-19 between 05:08 and 05:12 UTC with `scripts/spikes/transcription-probe.mjs`, against
the public Gateway (`https://tools.ailab.gc.cuny.edu/v1/...`) with a personal Gateway key read from
the environment (`CAIL_API_KEY`, never printed or stored). The Worker never calls the public URL:
in production the same request goes through the `GATEWAY` service binding (`GatewayInternal`),
which serves exactly the public routes. The clips were synthetic speech (macOS `say`, Federalist
No. 10 and No. 51 text), converted with `afconvert -f WAVE -d LEI16@16000 -c 1` to 16 kHz mono
16-bit WAV, the format the browser produces.

## 1. Gateway gate: passes, with timed segments

| Call | Clip | Result |
|---|---|---|
| `POST /v1/audio/transcriptions` (multipart, `response_format` json) | 28 s, 0.9 MB | 200 in 4.8 s. Body is `{text}` only: no segments, no times. The route accepts only `response_format=json` (the Gateway's `transcription.ts` normalises the Workers AI reply to `{text}`). |
| `POST /v1/run` `{model: "whisper-large-v3-turbo", input: {audio: <base64>, task: "transcribe", language: "en", vad_filter: true}}` | 28 s | 200 in 1.6 s. Workers AI's own reply, passed through: `transcription_info` (`language`, `language_probability`, `duration`, `duration_after_vad`), `text`, `word_count`, `segments`, `vtt`, `usage`. 6 segments, each `{start, end, text, temperature, avg_logprob, compression_ratio, no_speech_prob, words[], word_count}`; times in seconds (0–4.62, 4.62–9.12, 9.38–13.86, …, last end 27.62). |
| same, no `language`, no `vad_filter` | 28 s | 200 in 2.7 s. Same shape; language detected as `en` (probability 1). |
| `/v1/run` with `vad_filter: true` | 4 min 0 s, 7.68 MB (10.2 MB as base64) | 200 in 27.2 s. 45 segments, last end 239.98 s, 630 words. `usage.neurons` 186.5. |
| `/v1/run`, 2 s of speech, 20 s of silence, 3 s of speech, with and without `vad_filter` | 25 s | Both 200 in about 2.7 s. With VAD, `duration_after_vad` is 5.6 s but the second segment still starts at 21.61 s: **times stay on the original clock**, so VAD can be used. Without VAD and without a language hint the text came back in lower case without punctuation; with both it was punctuated. |

Consequences for the build:

- Notebook uses `POST /v1/run` (the `run()` call of `@cuny-ai-lab/cail-client`), not
  `/v1/audio/transcriptions`, because only `/v1/run` returns segment times. Citations can therefore
  carry the time a passage was spoken.
- Input: `{audio: base64 WAV, task: "transcribe", vad_filter: true, language?}`. The Gateway's
  `/v1/run` JSON body limit is 16 MiB, so a segment of 8 MiB of WAV (11.2 MB as base64) fits; the
  Notebook caps one segment at 8 MiB (`TRANSCRIBE_MAX_BYTES`) and the browser cuts recordings into
  parts of at most 4 minutes (7.68 MB), at a quiet moment near each cut.
- Only `start`, `end` and `text` of each segment are kept; `words`, `vtt` and the scores are dropped.

## 2. Cost and time

- `usage.neurons` was 186.5 for 240 s of audio. At Workers AI's $0.011 per 1,000 neurons that is
  $0.00205, i.e. **about $0.00051 per minute of audio**. An hour-long lecture costs about $0.03 of a
  person's allowance.
- The Gateway catalog row for the model has no `pricing` field, so the browser's estimate uses that
  constant (`TRANSCRIBE_USD_PER_MINUTE` in `client/src/ingest/audio.ts`).
- `/v1/quota`'s `estimated_used` did not change within seconds of these calls; it lags (the quota
  chip already says so). The probe could not read the charge from the quota.
- Latency: about 0.11 s per second of audio for a 4-minute part (27 s), plus about 1.5 s per call.
  An hour-long recording is 15 parts, sent one at a time: about 7 minutes.

## 3. Conversion gate: passes without a new dependency

Media Tools (`apps/media-tools/frontend/js/audio-convert.js`) decodes with the browser's own
`AudioContext.decodeAudioData`, downmixes and resamples with an `OfflineAudioContext` to 16 kHz
mono, converts to 16-bit PCM and writes either MP3 through lamejs (a CDN script, optional) or WAV
through a 40-line encoder. No ffmpeg.wasm or other WebAssembly. Notebook ports the decode and the
WAV path only (no lamejs), so the phase adds no runtime dependency. Notebook decodes into a 16 kHz
context directly, which keeps the decoded audio a third the size Media Tools holds at 48 kHz.

## Reproduce

```bash
say -o clip.aiff "Some public-domain text."
afconvert -f WAVE -d LEI16@16000 -c 1 clip.aiff clip.wav
CAIL_API_KEY=... node scripts/spikes/transcription-probe.mjs clip.wav
# PROBE_ROUTES=run_base64 limits it to one call.
```

Every call is charged to the key's owner (a few hundredths of a cent for a short clip).
