// The human check of the judge (BUILD-PLAN-5 phase 0A): a one-page local tool, no dependencies.
//
//   node scripts/eval/agreement-page.mjs --in <run.json> [--in <run2.json>] [--in-b <run.json>] --out <human.json> [--seed 5]
//   node scripts/eval/agreement-page.mjs --out <human.json> --report
//
// The first form builds the seeded sample (or resumes the one in --out) and serves one page on
// 127.0.0.1 at a random port. The page shows one item at a time, never the judge's verdict, and
// writes each answer to --out at once. --in-b runs are read for part B (sentences) only.
// --report prints the agreement from --out.
// --in and --out quote copyrighted passages: keep them outside the repository. Only the aggregate
// goes into docs/eval/.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { agreementReport, buildSample, nextItem, pageHtml, recordAnswer, reportText, undoAnswer } from "./agreement.mjs";

const args = process.argv.slice(2);
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const one = (name, fallback) => all(name)[0] ?? fallback;
const out = one("--out");
if (!out) throw new Error("--out <human.json> is required");

let state;
if (existsSync(out)) state = JSON.parse(readFileSync(out, "utf8"));
else {
  const inputs = all("--in");
  if (!inputs.length) throw new Error("--in <run.json> is required for a new sample");
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const sample = buildSample(inputs.map(read), Number(one("--seed", "5")), all("--in-b").map(read));
  state = { seed: sample.seed, inputs, inputs_b: all("--in-b"), available: sample.available, items: sample.items, answers: {}, order: [], created: new Date().toISOString() };
  writeFileSync(out, JSON.stringify(state, null, 1));
}
const save = () => writeFileSync(out, JSON.stringify(state, null, 1));

if (args.includes("--report")) {
  process.stdout.write(reportText(agreementReport(state.items, state.answers)));
  process.exit(0);
}

const body = async (req) => JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString("utf8") || "{}");
const server = createServer(async (req, res) => {
  const send = (status, value, type = "application/json") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(type === "application/json" ? JSON.stringify(value) : value);
  };
  try {
    if (req.method === "GET" && req.url === "/") return send(200, pageHtml(), "text/html; charset=utf-8");
    if (req.method === "GET" && req.url === "/api/next") {
      const item = nextItem(state);
      return send(200, item ? { done: false, item } : { done: true, report: reportText(agreementReport(state.items, state.answers)) });
    }
    if (req.method === "POST" && req.url === "/api/answer") {
      const { id, value } = await body(req);
      if (!recordAnswer(state, id, value)) return send(400, { error: "bad answer" });
      save();
      return send(200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/api/undo") {
      undoAnswer(state);
      save();
      return send(200, { ok: true });
    }
    send(404, { error: "not found" });
  } catch {
    send(400, { error: "bad request" });
  }
});
server.listen(0, "127.0.0.1", () => {
  const answered = Object.keys(state.answers).length;
  process.stdout.write(`Judge check: http://127.0.0.1:${server.address().port}/  (${answered}/${state.items.length} answered; saving to ${out})\n`);
});
