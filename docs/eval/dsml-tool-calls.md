# DeepSeek tool calls arrive as DSML text: report draft

Status: draft for the owners to file with Cloudflare (Workers AI / AI Gateway). Not filed. Nothing here
changes the Gateway.

## What happens

Asked for a chat completion with `tools` through the CAIL Gateway (OpenAI-compatible, Cloudflare AI Gateway
in front of Workers AI), `deepseek-v4.1-flash-1214` sometimes returns its tool call as text in
`choices[0].message.content` (or in streamed `delta.content`), in DeepSeek's own markup, instead of as a
structured `tool_calls` array. `finish_reason` is then `stop`, not `tool_calls`.

The markup seen in the stress test of December 19, 2026 (3 of 4 retrieval answers) looks like this, with
fullwidth bars (U+FF5C) and variants with one or two bars:

```
<｜DSML｜function_calls>
<｜DSML｜invoke name="search">
<｜DSML｜parameter name="query" string="true">latent causes of faction</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜function_calls>
```

Variants seen or tested: `tool_calls`, ` calls` and `toolcalls` wrappers; no wrapper; parameters without
`string=`; a JSON body; a self-closing `invoke`; an unclosed `parameter`. It also appeared in the answer
request sent with `tool_choice: "none"`.

## Expected

Either a structured `tool_calls` array with `finish_reason: "tool_calls"`, or (with `tool_choice: "none"`)
plain prose. The provider's chat template should parse DeepSeek's tool markup into the OpenAI shape, as the
vLLM and SGLang DeepSeek tool parsers do.

## Minimal reproduction (to be run by an owner with a Gateway key)

```bash
curl -s "$GATEWAY/v1/chat/completions" \
  -H "authorization: Bearer $CAIL_API_KEY" -H "content-type: application/json" \
  -d '{"model":"deepseek-v4.1-flash-1214","temperature":0,
       "messages":[{"role":"system","content":"Use the search tool before answering."},
                   {"role":"user","content":"Where do factions come from, according to Madison?"}],
       "tools":[{"type":"function","function":{"name":"search","description":"Search the sources.",
         "parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}}]}' \
  | jq '.choices[0] | {finish_reason, tool_calls: .message.tool_calls, content: .message.content}'
```

Repeat 20 times, and again with `"stream": true` and with `"tool_choice": "none"` after one tool round. The
report should give the count of replies whose `content` contains `DSML` and the AI Gateway log IDs of two of
them (log payloads are off, so the IDs and timings are what Cloudflare can look up).

## What the notebook does now

Since BUILD-PLAN-4 phase 1 the notebook sends no `tools` at all: it searches in code, asks the model for a
JSON search plan, and sends the answer request with the passages in the person's message and no tool
vocabulary. The markup guard stays on the answer stream and counts trips (`m` in the turn log slug). The
bug therefore no longer reaches readers, but other CAIL apps that send `tools` to this model still meet it.
