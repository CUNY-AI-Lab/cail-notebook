// Judges a finished run's chat citations again with the current judge (scripts/eval/lib.mjs), from
// the claim and passage text the run stored, and rewrites its metrics and Markdown summary. Only the
// Gateway proxy starts; no Worker. CAIL_API_KEY as for eval:all.
//   node scripts/eval/rejudge.mjs --in <run.json> [--judge glm-5.3]
import { readFileSync, writeFileSync } from "node:fs";
import { startGatewayProxy } from "../dev/gateway-proxy.mjs";
import { arg, chatMetrics, judgeSupport, report } from "./lib.mjs";

const input = arg("--in");
const judge = arg("--judge", "glm-5.3");
const key = process.env.CAIL_API_KEY?.trim();
if (!input || !key) throw new Error("--in <run.json> and CAIL_API_KEY are required");
const run = JSON.parse(readFileSync(input, "utf8"));
const calls = [];
const proxy = await startGatewayProxy(key, { onCall: (c) => calls.push(c) });
const price = new Map((await (await fetch(`${proxy.url}/v1/catalog`)).json()).data.map((m) => [m.id, m.pricing]));
const before = Date.now();
let judged = 0;
for (const chat of Object.values(run.chat)) {
  for (const answers of Object.values(chat.sets)) {
    const queue = answers.flatMap((a) => a.citations.filter((c) => !c.keyed));
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let c = queue.shift(); c; c = queue.shift()) {
          c.support = await judgeSupport(proxy.url, judge, c.claim, c.passage);
          c.supported = c.support === null ? null : c.support !== "none";
          judged++;
        }
      }),
    );
  }
  const sets = chat.sets;
  const names = Object.keys(sets);
  const stress = names.filter((n) => !n.startsWith("public-")).flatMap((n) => sets[n]);
  const pub = names.filter((n) => n.startsWith("public-")).flatMap((n) => sets[n]);
  chat.metrics = { all: chatMetrics(Object.values(sets).flat()), stress: chatMetrics(stress), public: chatMetrics(pub), ...Object.fromEntries(names.map((n) => [n, chatMetrics(sets[n])])) };
}
const usd = calls.reduce((sum, c) => {
  const p = price.get(c.model);
  return p && c.usage ? sum + ((c.usage.prompt_tokens ?? 0) * p.input + (c.usage.completion_tokens ?? 0) * p.output) / 1e6 : sum;
}, 0);
run.rejudged = { judge, citations: judged, usd_from_usage: usd, calls: calls.length, at: new Date().toISOString(), seconds: Math.round((Date.now() - before) / 1000) };
const out = input.replace(/\.json$/u, "-rejudged");
writeFileSync(`${out}.json`, JSON.stringify(run, null, 2));
writeFileSync(`${out}.md`, report(run));
proxy.server.close();
process.stdout.write(`${judged} citations judged again, $${usd.toFixed(3)} by usage; ${out}.md\n`);
