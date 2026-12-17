// Phase 0 probe (task 0.3): does the CAIL Gateway do what CAIL Notebook's design assumes?
// Runs against the public Gateway with a personal key read from CAIL_API_KEY (never printed).
//   CAIL_API_KEY=... node scripts/spikes/gateway-probe.mjs
// Prints a JSON report of pass/fail per check, timings and token usage. No content is logged
// beyond what the checks need to judge (short model answers on fixed public-domain inputs).
import { readFileSync } from 'node:fs';

const BASE = 'https://tools.ailab.gc.cuny.edu/v1';
const KEY = process.env.CAIL_API_KEY?.trim();
if (!KEY) { console.error('Set CAIL_API_KEY.'); process.exit(1); }
const CHAT_MODEL = process.env.PROBE_MODEL || 'deepseek-v4.1-flash-1214';
const OCR_MODELS = (process.env.OCR_MODELS || 'qwen3-vl-235b-a22b-instruct,gemma-4-26b-a4b-it').split(',');
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'x-cail-app': 'notebook' };
const results = {};

async function post(path, body) {
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  return { response, started };
}
async function json(path, body) {
  const { response, started } = await post(path, body);
  const text = await response.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: response.status, data, ms: Date.now() - started, error: response.ok ? undefined : (data?.error?.code || text.slice(0, 200)) };
}

const tools = [
  { type: 'function', function: { name: 'search', description: 'Search the notebook sources for passages relevant to a query.', parameters: { type: 'object', properties: { query: { type: 'string' }, source_ids: { type: 'array', items: { type: 'string' } } }, required: ['query'] } } },
  { type: 'function', function: { name: 'read_passages', description: 'Read consecutive passages of one source.', parameters: { type: 'object', properties: { source_id: { type: 'string' }, from_seq: { type: 'integer' }, to_seq: { type: 'integer' } }, required: ['source_id', 'from_seq', 'to_seq'] } } },
];
const controls = { reasoning_effort: 'low', chat_template_kwargs: { enable_thinking: false }, max_tokens: 4000 };

// (a1) Non-streaming tool call, as the chat loop's tool rounds are.
{
  const r = await json('/chat/completions', { model: CHAT_MODEL, ...controls, tools, messages: [
    { role: 'system', content: 'You answer questions about a notebook of sources. Use the search tool to find passages before answering.' },
    { role: 'user', content: 'What does Madison say about faction in Federalist 10?' }] });
  const calls = r.data?.choices?.[0]?.message?.tool_calls ?? [];
  let args = null; try { args = JSON.parse(calls[0]?.function?.arguments); } catch {}
  results.a1_tool_call_nonstreaming = { pass: r.status === 200 && calls.length > 0 && typeof args?.query === 'string', status: r.status, ms: r.ms, tool: calls[0]?.function?.name, finish_reason: r.data?.choices?.[0]?.finish_reason, usage: r.data?.usage, error: r.error };
  // (a3) Answer after a tool result, streaming, with tool_choice none, citing passage IDs.
  if (calls.length) {
    const { response, started } = await post('/chat/completions', { model: CHAT_MODEL, ...controls, stream: true, tools, tool_choice: 'none', messages: [
      { role: 'system', content: 'You answer questions about a notebook of sources. End every factual sentence with the passage IDs it rests on in square brackets, like [S1.2].' },
      { role: 'user', content: 'What does Madison say about faction in Federalist 10?' },
      { role: 'assistant', content: '', tool_calls: [calls[0]] },
      { role: 'tool', tool_call_id: calls[0].id, content: '<passage id="S1.3">Among the numerous advantages promised by a well constructed Union, none deserves to be more accurately developed than its tendency to break and control the violence of faction.</passage>\n<passage id="S1.4">The instability, injustice, and confusion introduced into the public councils, have, in truth, been the mortal diseases under which popular governments have everywhere perished.</passage>' }] });
    const text = await response.text();
    const events = text.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: [DONE]').map(line => { try { return JSON.parse(line.slice(6)); } catch { return null; } }).filter(Boolean);
    const content = events.map(e => e.choices?.[0]?.delta?.content ?? '').join('');
    const usage = events.findLast(e => e.usage)?.usage;
    results.a3_stream_answer_after_tool = { pass: response.status === 200 && events.length > 1 && /\[S1\.[34]\]/.test(content), status: response.status, ms: Date.now() - started, chunks: events.length, cites: content.match(/\[S\d+\.\d+\]/g), content_type: response.headers.get('content-type'), usage, sample: content.slice(0, 300) };
  }
}
// (a2) Streaming with tools: tool calls arrive as deltas.
{
  const { response, started } = await post('/chat/completions', { model: CHAT_MODEL, ...controls, stream: true, tools, messages: [
    { role: 'system', content: 'Use the search tool to find passages before answering.' },
    { role: 'user', content: '¿Qué dice el texto sobre las facciones?' }] });
  const text = await response.text();
  const deltas = text.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: [DONE]').map(line => { try { return JSON.parse(line.slice(6)); } catch { return null; } }).filter(Boolean);
  const toolDeltas = deltas.flatMap(e => e.choices?.[0]?.delta?.tool_calls ?? []);
  results.a2_tool_call_streaming = { pass: response.status === 200 && toolDeltas.length > 0, status: response.status, ms: Date.now() - started, chunks: deltas.length, tool_deltas: toolDeltas.length, finish_reason: deltas.findLast(e => e.choices?.[0]?.finish_reason)?.choices?.[0]?.finish_reason };
}
// (b) JSON mode.
{
  const r = await json('/chat/completions', { model: CHAT_MODEL, ...controls, response_format: { type: 'json_object' }, messages: [
    { role: 'system', content: 'Reply with one JSON object only: {"summary": string, "topics": string[5]}.' },
    { role: 'user', content: 'Passage S1.1: Among the numerous advantages promised by a well constructed Union, none deserves to be more accurately developed than its tendency to break and control the violence of faction.' }] });
  const content = r.data?.choices?.[0]?.message?.content;
  let parsed = null; try { parsed = JSON.parse(content); } catch {}
  results.b_json_mode = { pass: r.status === 200 && typeof parsed?.summary === 'string' && Array.isArray(parsed?.topics), status: r.status, ms: r.ms, finish_reason: r.data?.choices?.[0]?.finish_reason, usage: r.data?.usage, fenced: typeof content === 'string' && content.trim().startsWith('```'), error: r.error };
}
// (c) Embeddings: bge-m3, 32 inputs, cross-lingual paraphrase closer than an unrelated sentence.
{
  const inputs = ['The violence of faction is the mortal disease of popular government.', 'La violencia de las facciones es la enfermedad mortal del gobierno popular.', 'Bake the bread at 220 degrees for forty minutes.'];
  while (inputs.length < 32) inputs.push(`Filler sentence number ${inputs.length} about rivers and mountains.`);
  const r = await json('/embeddings', { model: 'bge-m3', input: inputs });
  const vectors = (r.data?.data ?? []).map(row => row.embedding);
  const cos = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return d / Math.sqrt(na * nb); };
  const ok = vectors.length === 32 && vectors.every(v => v?.length === 1024);
  const enEs = ok ? cos(vectors[0], vectors[1]) : null, enOther = ok ? cos(vectors[0], vectors[2]) : null;
  results.c_embeddings = { pass: ok && enEs > enOther, status: r.status, ms: r.ms, count: vectors.length, dims: vectors[0]?.length, cos_en_es: enEs, cos_en_unrelated: enOther, usage: r.data?.usage, response_keys: r.data ? Object.keys(r.data) : null, error: r.error };
}
// (d) OCR of one scanned page per candidate model.
{
  const image = readFileSync(new URL('../../test/fixtures/scan-federalist-10.jpg', import.meta.url)).toString('base64');
  const truth = readFileSync(new URL('../../test/fixtures/scan-federalist-10.txt', import.meta.url), 'utf8');
  const words = s => s.toLowerCase().match(/[a-z]+/g) ?? [];
  for (const model of OCR_MODELS) {
    const r = await json('/chat/completions', { model, max_tokens: 3000, temperature: 0, messages: [
      { role: 'system', content: 'Transcribe all text on this page exactly, in reading order, as plain text. Keep paragraph breaks. Do not add commentary.' },
      { role: 'user', content: [{ type: 'text', text: 'Transcribe this page.' }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image}` } }] }] });
    const text = r.data?.choices?.[0]?.message?.content ?? '';
    const expected = words(truth), got = new Set(words(text));
    const recall = expected.filter(w => got.has(w)).length / expected.length;
    results[`d_ocr_${model}`] = { pass: r.status === 200 && recall > 0.95, status: r.status, ms: r.ms, word_recall: Number(recall.toFixed(3)), finish_reason: r.data?.choices?.[0]?.finish_reason, usage: r.data?.usage, error: r.error };
  }
}
console.log(JSON.stringify({ date: new Date().toISOString(), chat_model: CHAT_MODEL, results }, null, 2));
