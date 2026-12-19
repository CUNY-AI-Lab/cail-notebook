// A local forwarder to the public CAIL Gateway for development and evaluation runs. It holds a
// personal Gateway key in this process's memory only (from CAIL_API_KEY), never prints or writes it,
// and adds it as the Authorization header on each forwarded request. Listens on 127.0.0.1 only.
import { createServer } from "node:http";
import { Readable } from "node:stream";

const UPSTREAM = "https://tools.ailab.gc.cuny.edu";
const ALLOWED = new Set(["/v1/catalog", "/v1/quota", "/v1/embeddings", "/v1/chat/completions", "/v1/run"]);

export function startGatewayProxy(key, { port = 0, onCall } = {}) {
  if (!key || !/^[\x21-\x7e]+$/.test(key)) throw new Error("CAIL_API_KEY is missing or malformed.");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!ALLOWED.has(url.pathname)) {
      res.writeHead(404).end();
      return;
    }
    const headers = new Headers();
    for (const name of ["content-type", "accept", "x-cail-app", "x-cail-request-id", "x-cail-session-id", "traceparent"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    headers.set("authorization", `Bearer ${key}`);
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    try {
      const upstream = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : Readable.toWeb(req),
        duplex: "half",
        signal: controller.signal,
      });
      onCall?.({ path: url.pathname, status: upstream.status });
      const out = {};
      upstream.headers.forEach((value, name) => {
        if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)) out[name] = value;
      });
      res.writeHead(upstream.status, out);
      if (upstream.body) for await (const chunk of upstream.body) res.write(chunk);
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "upstream_unavailable", message: "The local Gateway proxy could not reach the Gateway." } }));
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
