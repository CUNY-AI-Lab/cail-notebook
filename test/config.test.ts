/// <reference types="vite/client" />
// The deployed configuration, read as text (no file system in workerd).
import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";

const config = JSON.parse(raw.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*/g, (m: string, str?: string) => str ?? "").replace(/,(\s*[}\]])/g, "$1"));

describe("wrangler.jsonc as deployed", () => {
  it("points at the provisioned D1 and R2", () => {
    expect(raw).not.toMatch(/REPLACE_WITH|placeholder/iu);
    expect(config.d1_databases).toEqual([expect.objectContaining({ binding: "DB", database_name: "cail-notebook", database_id: "c83091e9-8df3-4e65-a2bb-5a02cff2f2b0", migrations_dir: "migrations" })]);
    expect(config.r2_buckets).toEqual([{ binding: "FILES", bucket_name: "cail-notebook-files" }]);
    expect(config.durable_objects.bindings).toEqual([{ name: "NOTEBOOKS", class_name: "NotebookStore" }]);
    expect(config.migrations[0]).toEqual({ tag: "v1", new_sqlite_classes: ["NotebookStore"] });
  });

  it("has no public URL, binds the Gateway's internal entrypoint, requires the JWKS secret", () => {
    expect(config.name).toBe("cail-notebook");
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.routes ?? config.route).toBeUndefined();
    expect(config.services).toEqual([
      { binding: "GATEWAY", service: "cail-model-api", entrypoint: "GatewayInternal" },
      { binding: "ADMISSION_SHARING", service: "cail-tools-admission", entrypoint: "AdmissionSharing" },
    ]);
    expect(config.secrets).toEqual({ required: ["CAIL_IDENTITY_JWKS"] });
    expect(config.vars.CAIL_IDENTITY_JWKS).toBeUndefined();
    expect(config.vars.CAIL_IDENTITY_ISSUER).toBe("https://tools.ailab.gc.cuny.edu/cail-sso");
    expect(config.compatibility_flags).toEqual(expect.arrayContaining(["nodejs_compat", "webcrypto_modern_algorithms"]));
    // Web-page sources are fetched with the global fetch: egress must be public addresses only, so a
    // public name that resolves to a private address cannot reach anything internal.
    expect(config.compatibility_flags).toContain("global_fetch_strictly_public");
    expect(config.triggers.crons).toEqual(["17 7 * * *"]);
    expect(config.account_id).toBe("452c33847cf5cb1e46f391fca32fd1b5");
    expect(config.observability?.logs?.invocation_logs ?? config.observability?.invocation_logs).toBe(false);
  });

  it("sends the deletion warning by email (turned on December 19, 2026)", () => {
    expect(config.vars.RETENTION_EMAIL).toBe("on");
  });

  it("keeps the plan's limits", () => {
    expect(config.vars).toMatchObject({ MAX_NOTEBOOKS: "25", MAX_SOURCES: "50", RETENTION_DAYS: "400", EMBEDDING_MODEL: "bge-m3" });
  });
});
