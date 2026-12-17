import { AppError } from "./errors";

export const ORIGIN = "https://tools.ailab.gc.cuny.edu";
export const MOUNT = "/notebook";
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** Doorway forwards with the canonical origin; anything else reached this Worker some other way. */
export function isCanonicalOrigin(url: URL): boolean {
  return url.origin === ORIGIN;
}

/** Browser writes must come from the tools origin (CSRF). */
export function assertWriteOrigin(request: Request): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  if (request.headers.get("origin") !== ORIGIN) throw new AppError("invalid_origin", "Reload this tool from the CUNY AI Lab tools page.", 403);
}

export function baseHeaders(headers: Headers): void {
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
}
