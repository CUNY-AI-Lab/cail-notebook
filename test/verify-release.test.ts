/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";
// @ts-expect-error -- plain ESM script without types
import { verifyConfig, verifyDeployed } from "../scripts/verify-release.mjs";

const mutate = (from: string, to: string) => {
  expect(raw).toContain(from);
  return raw.replace(from, to);
};

describe("release check", () => {
  it("passes the committed config", () => {
    expect(verifyConfig(raw)).toEqual([]);
  });

  it("fails each unsafe change", () => {
    const cases: Array<[string, string]> = [
      ['"workers_dev": false', '"workers_dev": true'],
      ['"preview_urls": false', '"preview_urls": true'],
      ['"entrypoint": "GatewayInternal"', '"entrypoint": "Other"'],
      ['"bucket_name": "cail-notebook-files"', '"bucket_name": "other"'],
      ['"invocation_logs": false', '"invocation_logs": true'],
      ['"17 7 * * *"', '"0 0 * * *"'],
      ['"CAIL_IDENTITY_ISSUER": "https://tools.ailab.gc.cuny.edu/cail-sso"', '"CAIL_IDENTITY_ISSUER": "https://evil.example"'],
    ];
    for (const [from, to] of cases) expect(verifyConfig(mutate(from, to)).length, to).toBeGreaterThan(0);
    expect(verifyConfig(raw.replace('"name": "cail-notebook",', '"name": "cail-notebook", "routes": ["x/*"],')).length).toBeGreaterThan(0);
  });

  it("reads back a deployment", async () => {
    const sha = "a".repeat(40);
    const version = {
      id: "v1",
      annotations: { "workers/tag": sha, "workers/message": `commit ${sha}` },
      resources: {
        script_runtime: { compatibility_date: "2026-12-01", compatibility_flags: ["webcrypto_modern_algorithms", "global_fetch_strictly_public", "nodejs_compat"] },
        bindings: [
          { name: "CF_VERSION_METADATA", type: "version_metadata" },
          { name: "CAIL_IDENTITY_JWKS", type: "secret_text" },
          { name: "CAIL_IDENTITY_ISSUER", type: "plain_text", text: "https://tools.ailab.gc.cuny.edu/cail-sso" },
          { name: "ASSETS", type: "assets" },
          { name: "GATEWAY", type: "service", service: "cail-model-api", entrypoint: "GatewayInternal" },
          { name: "ADMISSION_SHARING", type: "service", service: "cail-tools-admission", entrypoint: "AdmissionSharing" },
          { name: "DB", type: "d1", id: "c83091e9-8df3-4e65-a2bb-5a02cff2f2b0" },
          { name: "FILES", type: "r2_bucket", bucket_name: "cail-notebook-files" },
          { name: "NOTEBOOKS", type: "durable_object_namespace", class_name: "NotebookStore" },
        ],
      },
    };
    const results: Record<string, unknown> = {
      "/deployments": { deployments: [{ id: "d1", versions: [{ version_id: "v1", percentage: 100 }] }] },
      "/versions/v1": version,
      "/subdomain": { enabled: false, previews_enabled: false },
      "/schedules": { schedules: [{ cron: "17 7 * * *" }] },
    };
    const fetchImpl = async (url: string) => Response.json({ success: true, result: results[url.split("/cail-notebook")[1]!] });
    expect(await verifyDeployed({ account: "x", token: "t", sha, fetchImpl })).toEqual({ version: "v1" });
    results["/subdomain"] = { enabled: true, previews_enabled: false };
    await expect(verifyDeployed({ account: "x", token: "t", sha, fetchImpl })).rejects.toThrow(/workers.dev/u);
  });
});
