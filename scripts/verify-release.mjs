// Release checks, in two parts (after Manuscript Desk's scripts/verify-release.mjs).
// verifyConfig: wrangler.jsonc keeps this Worker private and binding-only, with the bindings the
// code expects. It returns a list of problems, empty when the config is good.
// verifyDeployed: a read-only control-plane readback, after `wrangler deploy`, of what Cloudflare
// now serves as cail-notebook. It needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and RELEASE_SHA,
// and does not claim the Doorway binding was exercised: runtime and member acceptance are separate.
// Run directly, it checks ./wrangler.jsonc (or the path given); with --deployed it then reads back.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const WORKER = "cail-notebook";
const ACCOUNT = "452c33847cf5cb1e46f391fca32fd1b5";
const ISSUER = "https://tools.ailab.gc.cuny.edu/cail-sso";
const COMPATIBILITY_DATE = "2026-12-01";
const FLAGS = ["nodejs_compat", "webcrypto_modern_algorithms", "global_fetch_strictly_public"];
const D1_ID = "c83091e9-8df3-4e65-a2bb-5a02cff2f2b0";
const BUCKET = "cail-notebook-files";
const CRON = "17 7 * * *";

/** JSONC: drop // and /* *\/ comments outside strings, then trailing commas. */
export function parseJsonc(text) {
  const stripped = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string ?? "");
  return JSON.parse(stripped.replace(/,(\s*[}\]])/g, "$1"));
}

const ALLOWED_KEYS = new Set([
  "$schema", "name", "account_id", "main", "compatibility_date", "compatibility_flags", "workers_dev", "preview_urls", "observability",
  "version_metadata", "assets", "services", "d1_databases", "r2_buckets", "durable_objects", "migrations", "triggers", "secrets", "vars",
]);

export function verifyConfig(text) {
  const problems = [];
  let config;
  try {
    config = parseJsonc(text);
  } catch (error) {
    return [`wrangler.jsonc does not parse: ${error.message}`];
  }
  const expect = (ok, problem) => { if (!ok) problems.push(problem); };
  for (const key of Object.keys(config)) expect(ALLOWED_KEYS.has(key), `unexpected top-level setting "${key}": extend the release check before adding it`);
  const vars = config.vars ?? {};
  expect(config.name === WORKER, `name must be "${WORKER}"`);
  expect(config.account_id === ACCOUNT, "account_id must be the CUNY AI Lab account");
  expect(config.main === "worker/src/index.ts", 'main must be "worker/src/index.ts"');
  expect(config.compatibility_date === COMPATIBILITY_DATE, `compatibility_date must be "${COMPATIBILITY_DATE}"`);
  expect(JSON.stringify(config.compatibility_flags) === JSON.stringify(FLAGS), `compatibility_flags must be exactly ${JSON.stringify(FLAGS)}`);
  // Absent means true to wrangler, so both must be written out as false. No routes either.
  expect(config.workers_dev === false, "workers_dev must be false");
  expect(config.preview_urls === false, "preview_urls must be false");
  expect(!("routes" in config) && !("route" in config), "the Worker must have no route: Doorway is its only ingress");
  expect(config.observability?.logs?.invocation_logs === false, "invocation logs must be off (request URLs carry notebook IDs)");
  const assets = config.assets ?? {};
  expect(assets.directory === "./client/dist" && assets.binding === "ASSETS" && assets.run_worker_first === true, "assets must serve ./client/dist through ASSETS with run_worker_first true");
  expect(config.version_metadata?.binding === "CF_VERSION_METADATA", "version_metadata must bind CF_VERSION_METADATA");
  // Same-zone global fetch() to the Gateway URL reaches the zone origin (404); only this binding reaches it.
  // Sharing reaches Admission only through its named AdmissionSharing entrypoint.
  expect(
    JSON.stringify(config.services) ===
      JSON.stringify([
        { binding: "GATEWAY", service: "cail-model-api", entrypoint: "GatewayInternal" },
        { binding: "ADMISSION_SHARING", service: "cail-tools-admission", entrypoint: "AdmissionSharing" },
      ]),
    "services must be exactly GATEWAY -> cail-model-api (GatewayInternal) and ADMISSION_SHARING -> cail-tools-admission (AdmissionSharing)",
  );
  const d1 = config.d1_databases ?? [];
  expect(d1.length === 1 && d1[0].binding === "DB" && d1[0].database_name === "cail-notebook" && d1[0].database_id === D1_ID && d1[0].migrations_dir === "migrations", "d1_databases must be DB -> cail-notebook with the provisioned id");
  expect(JSON.stringify(config.r2_buckets) === JSON.stringify([{ binding: "FILES", bucket_name: BUCKET }]), `r2_buckets must be exactly FILES -> ${BUCKET}`);
  expect(JSON.stringify(config.durable_objects?.bindings) === JSON.stringify([{ name: "NOTEBOOKS", class_name: "NotebookStore" }]), "durable_objects must bind NOTEBOOKS -> NotebookStore");
  expect(Array.isArray(config.migrations) && config.migrations[0]?.tag === "v1" && JSON.stringify(config.migrations[0]?.new_sqlite_classes) === '["NotebookStore"]', "the first Durable Object migration must be v1 creating SQLite class NotebookStore");
  expect(JSON.stringify(config.triggers?.crons) === JSON.stringify([CRON]), `triggers.crons must be ["${CRON}"]`);
  expect(JSON.stringify(config.secrets?.required) === '["CAIL_IDENTITY_JWKS"]', "secrets.required must be [\"CAIL_IDENTITY_JWKS\"]");
  expect(vars.CAIL_IDENTITY_ISSUER === ISSUER, `CAIL_IDENTITY_ISSUER must be "${ISSUER}"`);
  expect(!("CAIL_IDENTITY_JWKS" in vars), "CAIL_IDENTITY_JWKS must be a secret, not a var");
  for (const [name, value] of Object.entries(vars)) expect(typeof value === "string", `var ${name} must be a string`);
  return problems;
}

/**
 * Every ID in CHAT_MODELS_VERIFIED must appear in the newest docs/eval/release-*.md on a
 * `<!-- verified-models: id@date -->` line, which the eval harness writes only for a model that
 * passed every chat gate of the run (BUILD-PLAN-5 phase 3). `releases` is [{ name, text }].
 */
export function verifyModels(text, releases) {
  let vars;
  try {
    vars = parseJsonc(text).vars ?? {};
  } catch (error) {
    return [`wrangler.jsonc does not parse: ${error.message}`];
  }
  const ids = String(vars.CHAT_MODELS_VERIFIED ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  if (!ids.length) return ["CHAT_MODELS_VERIFIED must list at least one model"];
  const newest = [...releases].filter((r) => /^release-\d{4}-\d{2}-\d{2}[\w-]*\.md$/u.test(r.name)).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))[0];
  if (!newest) return ["no docs/eval/release-*.md to verify CHAT_MODELS_VERIFIED against"];
  const listed = new Set(
    [...newest.text.matchAll(/<!--\s*verified-models:\s*([^>]*?)\s*-->/gu)].flatMap((m) => m[1].split(/[\s,]+/u)).map((entry) => entry.split("@")[0]).filter(Boolean),
  );
  return ids.filter((id) => !listed.has(id)).map((id) => `${id} is in CHAT_MODELS_VERIFIED but has no passing chat table (verified-models line) in ${newest.name}`);
}

export async function verifyDeployed({ account, token, sha, fetchImpl = fetch }) {
  assert(account && token && /^[0-9a-f]{40}$/.test(sha || ""), "Release verification environment is incomplete");
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/scripts/${WORKER}`;
  async function read(path) {
    const response = await fetchImpl(`${base}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
    assert(response.ok, `Cloudflare readback of ${path} failed (${response.status})`);
    const body = await response.json();
    assert(body.success, `Cloudflare readback of ${path} was unsuccessful`);
    return body.result;
  }
  const { deployments } = await read("/deployments");
  const latest = deployments[0];
  assert(latest?.versions.length === 1 && latest.versions[0].percentage === 100, "Latest deployment must serve one version at 100%");
  const version = await read(`/versions/${latest.versions[0].version_id}`);
  const bindings = version.resources.bindings;
  const has = (predicate, message) => assert(bindings.some(predicate), message);
  assert(version.id === latest.versions[0].version_id, "Version readback differs from deployment");
  assert(version.annotations?.["workers/tag"] === sha && version.annotations?.["workers/message"] === `commit ${sha}`, "Deployed version metadata is not the requested commit");
  has((b) => b.name === "CF_VERSION_METADATA" && b.type === "version_metadata", "Platform version metadata binding is absent");
  has((b) => b.name === "CAIL_IDENTITY_JWKS" && b.type === "secret_text", "Pinned verifier secret is absent");
  has((b) => b.name === "CAIL_IDENTITY_ISSUER" && b.text === ISSUER, "Issuer differs from canonical issuer");
  has((b) => b.name === "ASSETS" && b.type === "assets", "Assets binding is absent");
  has((b) => b.name === "GATEWAY" && b.type === "service" && b.service === "cail-model-api" && b.entrypoint === "GatewayInternal", "GATEWAY service binding to cail-model-api (GatewayInternal) is absent");
  has((b) => b.name === "ADMISSION_SHARING" && b.type === "service" && b.service === "cail-tools-admission" && b.entrypoint === "AdmissionSharing", "ADMISSION_SHARING service binding to cail-tools-admission (AdmissionSharing) is absent");
  has((b) => b.name === "DB" && b.type === "d1" && (b.id === D1_ID || b.database_id === D1_ID), "D1 binding to cail-notebook is absent");
  has((b) => b.name === "FILES" && b.type === "r2_bucket" && b.bucket_name === BUCKET, "R2 binding is absent");
  has((b) => b.name === "NOTEBOOKS" && b.type === "durable_object_namespace" && b.class_name === "NotebookStore", "Durable Object binding is absent");
  assert(version.resources.script_runtime.compatibility_date === COMPATIBILITY_DATE, "Unexpected runtime compatibility date");
  assert(JSON.stringify([...(version.resources.script_runtime.compatibility_flags ?? [])].sort()) === JSON.stringify([...FLAGS].sort()), "Unexpected runtime compatibility flags");
  const subdomain = await read("/subdomain");
  assert(subdomain.enabled === false && subdomain.previews_enabled === false, "Worker must have workers.dev and previews disabled");
  const schedules = await read("/schedules");
  assert(JSON.stringify((schedules.schedules ?? []).map((s) => s.cron)) === JSON.stringify([CRON]), "Retention cron is not scheduled");
  // A second read detects another deployment during verification.
  assert((await read("/deployments")).deployments[0].id === latest.id, "Deployment changed during verification");
  return { version: version.id };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const deployed = process.argv.includes("--deployed");
  const path = process.argv.slice(2).find((argument) => argument !== "--deployed") ?? "wrangler.jsonc";
  const text = readFileSync(path, "utf8");
  const evalDir = join(dirname(path), "docs", "eval");
  const releases = readdirSync(evalDir).filter((name) => name.startsWith("release-")).map((name) => ({ name, text: readFileSync(join(evalDir, name), "utf8") }));
  const problems = [...verifyConfig(text), ...verifyModels(text, releases)];
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
  console.log(`${path} passes the release check.`);
  if (deployed) {
    const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, RELEASE_SHA: sha } = process.env;
    const { version } = await verifyDeployed({ account, token, sha });
    console.log(`Private Worker control-plane readback passed: commit ${sha}, version ${version}, 100% traffic. Runtime and member acceptance remain pending.`);
  }
}
