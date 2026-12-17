import { describe, expect, it } from "vitest";
import { ALICE, BOB, api, call, issuer, json, legs, makeEnv, ORIGIN } from "./helpers";
import { APP_AUDIENCE } from "../worker/src/identity";

describe("identity and the request boundary", () => {
  it("answers 404 on any origin but the canonical one", async () => {
    const res = await call(`https://cail-notebook.example.workers.dev${api("/session")}`);
    expect(res.status).toBe(404);
  });

  it("401 authentication_required with the launch path when no identity is sent", async () => {
    const res = await call(api("/session"), { as: null });
    expect(res.status).toBe(401);
    const body = await json(res);
    expect(body.error.code).toBe("authentication_required");
    expect(body.error.launch).toBe("/launch/notebook");
    expect(body.error.request_id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(res.headers.get("x-cail-request-id")).toBe(body.error.request_id);
  });

  it("401 invalid_credential for forged, mis-audienced or mismatched legs", async () => {
    const forged = await call(api("/session"), { as: null, headers: { "x-cail-identity-jwt": "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.", "x-cail-gateway-identity-jwt": "x.y.z" } });
    expect(forged.status).toBe(401);
    expect((await json(forged)).error.code).toBe("invalid_credential");

    const iss = await issuer();
    const wrongAudience = await call(api("/session"), {
      as: null,
      headers: { "x-cail-identity-jwt": await iss.mintIdentityJwt({ audience: "cail:manuscript", subject: ALICE }), "x-cail-gateway-identity-jwt": await iss.mintIdentityJwt({ audience: "cail:gateway", subject: ALICE }) },
    });
    expect(wrongAudience.status).toBe(401);

    const mismatched = await call(api("/session"), { as: null, headers: await legs(ALICE, BOB) });
    expect(mismatched.status).toBe(401);

    const appOnly = await call(api("/session"), { as: null, headers: { "x-cail-identity-jwt": await iss.mintIdentityJwt({ audience: APP_AUDIENCE, subject: ALICE }) } });
    expect(appOnly.status).toBe(401);
  });

  it("503 identity_unavailable when the verifier key set is missing", async () => {
    const env = await makeEnv({ CAIL_IDENTITY_JWKS: undefined });
    const res = await call(api("/session"), { env });
    expect(res.status).toBe(503);
    expect((await json(res)).error.code).toBe("identity_unavailable");
  });

  it("accepts both legs for the same subject", async () => {
    const res = await call(api("/session"));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ authenticated: true });
  });

  it("403 invalid_origin on writes without the tools origin", async () => {
    const env = await makeEnv();
    for (const origin of [null, "https://evil.example"]) {
      const res = await call(api("/notebooks"), { method: "POST", body: { title: "x" }, origin, env });
      expect(res.status).toBe(403);
      expect((await json(res)).error.code).toBe("invalid_origin");
    }
  });

  it("redirects the bare mount to the folder and serves the page with CSP", async () => {
    const env = await makeEnv();
    const bare = await call("/notebook", { env });
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe(`${ORIGIN}/notebook/`);
    const page = await call("/notebook/", { env });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");
    const deep = await call("/notebook/n/0190", { env });
    expect(await deep.text()).toContain("CAIL Notebook");
  });

  it("an unknown API path is a JSON 404", async () => {
    const res = await call(api("/nope"));
    expect(res.status).toBe(404);
    expect((await json(res)).error.code).toBe("not_found");
  });
});
