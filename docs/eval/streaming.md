# Does Doorway pass server-sent events through unbuffered? (plan task 0.4)

Read on 2026-12-17 from a fresh clone of `CUNY-AI-Lab/cail-tools-admission` at `e310e3f`
(`apps/doorway/src/doorway.ts`, `forwardProductHttp`, around lines 3444–3492).

Finding: yes. For a bound product such as `/notebook`, Doorway forwards the request to the service
binding and answers with `new Response(upstream.body, { status, headers })`. The body is the
upstream stream itself: no `arrayBuffer()`/`text()` read, no HTMLRewriter, no compression step on
product paths. Each chunk the Worker writes reaches the browser as it is written.

What Doorway does change on the way out, and what that means here:

- It drops `content-encoding`, `content-length` and `transfer-encoding`, and every response header
  whose name starts with `x-cail-`. So the Worker's `x-cail-request-id` header does not reach the
  page; the request ID the page needs is in every JSON error body (`error.request_id`).
- It adds `x-content-type-options: nosniff`, `referrer-policy: same-origin`,
  `cache-control: private, no-store`, `vary: cookie`, and a renewed session cookie.
- `content-type: text/event-stream` passes through unchanged.

Request bodies are forwarded as a stream too; Doorway sets no size cap of its own on product paths,
so the Worker's own limits (JSON 6 MiB, OCR 4 MiB, PDF 50 MB, DOCX 20 MB) are the effective ones.

No fallback is needed: chat streams with server-sent events as planned. The real check is browser
acceptance A5 (a long answer appears progressively through `tools.ailab.gc.cuny.edu/notebook/`).
