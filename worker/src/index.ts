// CAIL Notebook Worker. Reached only through Doorway's NOTEBOOK service binding at
// https://tools.ailab.gc.cuny.edu/notebook/ (no route, no workers.dev). Order of checks on every
// request: canonical origin, then the readiness probe, then both identity legs, then the browser
// origin on writes, then the route.
import { Hono } from "hono";
import type { Env } from "./env";
import { AppError, errorResponse, errorShape, requestIdFrom } from "./errors";
import { authenticate } from "./identity";
import { errorType, httpMethod, logRequest, routeTemplate } from "./logging";
import { readiness } from "./readiness";
import { sweep } from "./retention";
import { apiRoutes, type Vars } from "./routes/api";
import { assertWriteOrigin, CONTENT_SECURITY_POLICY, isCanonicalOrigin, MOUNT } from "./security";

export { NotebookStore } from "./store/NotebookStore";

/** Longest a request may run (a chat turn with planned searches and a long streamed answer). */
export const DEADLINE_MS = 5 * 60 * 1000;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();
// What the outer handler verified, handed to the routes for this request only.
const verified = new WeakMap<Request, Vars>();

app.use("*", async (c, next) => {
  const started = Date.now();
  const vars = verified.get(c.req.raw);
  if (!vars) throw new AppError("authentication_required", "Sign in with CUNY to continue.", 401);
  c.set("caller", vars.caller);
  c.set("requestId", vars.requestId);
  c.set("signal", vars.signal);
  await next();
  const status = c.res.status;
  const code = status >= 400 ? (c.res.headers.get("x-notebook-error") ?? null) : null;
  c.res.headers.delete("x-notebook-error");
  c.res.headers.set("x-cail-request-id", c.get("requestId"));
  const bytes = Number(c.req.header("content-length"));
  logRequest(
    c.env,
    { request_id: c.get("requestId"), route: routeTemplate(c.req.routePath), http_method: httpMethod(c.req.method), status, duration_ms: Date.now() - started, ...(bytes > 0 ? { req_bytes: bytes } : {}) },
    code,
  );
});

app.route(`${MOUNT}/api`, apiRoutes());

app.all(`${MOUNT}/api/*`, () => {
  throw new AppError("not_found", "Not found.", 404);
});

app.get(`${MOUNT}/*`, async (c) => {
  if (!c.env.ASSETS) throw new AppError("not_found", "Not found.", 404);
  const url = new URL(c.req.url);
  url.pathname = url.pathname.slice(MOUNT.length) || "/";
  const asset = await c.env.ASSETS.fetch(new Request(url, { method: c.req.method }));
  const response = new Response(asset.body, asset);
  response.headers.set("cache-control", "no-store");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
  return response;
});

app.all("*", () => {
  throw new AppError("not_found", "Not found.", 404);
});

app.onError((error, c) => {
  const response = errorResponse(error, c.get("requestId") ?? crypto.randomUUID());
  response.headers.set("x-notebook-error", errorShape(error).code);
  if (!(error instanceof AppError) && errorShape(error).code === "service_unavailable") response.headers.set("x-notebook-error", errorType(error));
  return response;
});

export async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (!isCanonicalOrigin(url)) return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  const requestId = requestIdFrom(request.headers);
  try {
    if (url.pathname === `${MOUNT}/health` && (request.method === "GET" || request.method === "HEAD")) {
      const response = await readiness(env);
      response.headers.set("x-cail-request-id", requestId);
      return response;
    }
    const caller = await authenticate(request, env);
    assertWriteOrigin(request);
    if (url.pathname === MOUNT && (request.method === "GET" || request.method === "HEAD")) {
      url.pathname = `${MOUNT}/`;
      return new Response(null, { status: 308, headers: { location: url.href, "cache-control": "no-store" } });
    }
    if (!url.pathname.startsWith(`${MOUNT}/`)) throw new AppError("not_found", "Not found.", 404);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(DEADLINE_MS)]);
    verified.set(request, { caller, requestId, signal });
    return await app.fetch(request, env, ctx);
  } catch (error) {
    const response = errorResponse(error, requestId);
    logRequest(env, { request_id: requestId, route: "/notebook", http_method: httpMethod(request.method), status: response.status, duration_ms: 0 }, errorShape(error).code);
    return response;
  }
}

export default {
  fetch: handle,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sweep(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
