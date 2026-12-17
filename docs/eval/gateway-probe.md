# Gateway probe (plan task 0.3)

Run on 2026-12-17 at 18:39 UTC with `scripts/spikes/gateway-probe.mjs`, against the public Gateway
(`https://tools.ailab.gc.cuny.edu/v1/...`) with a personal Gateway key read from the environment
(`CAIL_API_KEY`, never printed or stored). Chat model: `deepseek-v4.1-flash-1214`, the catalog's first
recommended text model with function calling. The Worker itself never calls the public URL: in
production every call goes through the `GATEWAY` service binding (entrypoint `GatewayInternal`).

Every assumption the build plan makes about the Gateway held, so no fallback was needed.

| Check | What the plan assumes | Result |
|---|---|---|
| a1 | Non-streaming chat with `tools` returns a `tool_calls` reply | Pass: HTTP 200 in 1.9 s, `finish_reason: tool_calls`, tool `search` with JSON arguments; 395 prompt / 45 completion tokens; provider workers-ai |
| a2 | Streaming chat can carry tool-call deltas | Pass: 200, 7 chunks, 4 tool-call deltas, `finish_reason: tool_calls` (not used by the beta, which runs tool rounds non-streaming) |
| a3 | After a tool result, a streamed answer with `tool_choice: "none"` arrives as `text/event-stream` and cites the supplied IDs | Pass: 200 in 1.3 s, 24 chunks, cites `[S1.3]` and `[S1.4]` exactly as supplied |
| b | JSON mode (`response_format: {type: "json_object"}`) returns parseable JSON | Pass: 200 in 0.8 s, parseable, not wrapped in a code fence |
| c | `bge-m3` embeddings: 32 inputs per call, 1024 dimensions, cross-lingual | Pass: 32 vectors of 1024 dims in 1.9 s; cosine(English, Spanish paraphrase) = 0.964, cosine(English, unrelated) = 0.266. The response has no `usage` field (keys: `object`, `data`, `model`) |
| d | A vision model transcribes a scanned page | Pass for both candidates on a synthetic scanned page of Federalist No. 10 (`test/fixtures/scan-federalist-10.jpg`): `qwen3-vl-235b-a22b-instruct` word recall 1.0 in 5.4 s (bedrock-mantle); `gemma-4-26b-a4b-it` word recall 1.0 in 11.0 s (workers-ai) |

Consequences for the build:

- `OCR_MODELS` is `qwen3-vl-235b-a22b-instruct,gemma-4-26b-a4b-it`: the faster model first, the
  Workers AI model as the fallback when the first is not in the catalog.
- Embedding cost cannot be read from the response (`usage` is absent); estimate it from characters.
- Workers AI reasoning models need explicit `max_tokens` (default 256) and
  `chat_template_kwargs.enable_thinking: false`; `modelControls` (copied from Manuscript Desk) sets both.
