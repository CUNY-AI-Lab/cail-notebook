// POST /v1/embeddings through the binding. cail-client 6.4.0 has no embeddings method, so this uses
// its generic call(): the credential goes in x-cail-identity-jwt, x-cail-app is "notebook", one
// attempt, a 30-second deadline, a bounded body, Gateway errors parsed into CailError by the client.
import type { CailCredential } from "@cuny-ai-lab/cail-client";
import type { Env } from "../env";
import { AppError } from "../errors";
import { DIMENSIONS } from "../store/search";
import { correlation, gatewayClient } from "./client";

export const EMBED_BATCH = 32;
const DEADLINE_MS = 30_000;
const MAX_BYTES = 4 * 1024 * 1024;

const invalid = () => new AppError("invalid_model_response", "The embedding service returned a response this tool could not read. Try again.", 502, true);

/** Embeds up to 32 strings; returns one float vector per input, in input order. */
export async function embed(env: Env, model: string, inputs: string[], credential: CailCredential, signal: AbortSignal, requestId: string): Promise<number[][]> {
  if (inputs.length === 0) return [];
  if (inputs.length > EMBED_BATCH) throw new AppError("invalid_request", "Too many texts to embed at once.", 400);
  const response = await gatewayClient(env).call(
    "/v1/embeddings",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, input: inputs }) },
    credential,
    { signal: AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)]), correlation: correlation(requestId) },
  );
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_BYTES) {
    await response.body?.cancel();
    throw invalid();
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) throw invalid();
  let data: { data?: Array<{ embedding?: unknown; index?: unknown }> };
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid();
  }
  const rows = Array.isArray(data?.data) ? data.data : [];
  if (rows.length !== inputs.length) throw invalid();
  const vectors: number[][] = new Array(inputs.length);
  rows.forEach((row, position) => {
    const index = Number.isInteger(row.index) ? (row.index as number) : position;
    const vector = row.embedding;
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every((x) => typeof x === "number" && Number.isFinite(x))) throw invalid();
    if (index < 0 || index >= inputs.length) throw invalid();
    vectors[index] = vector as number[];
  });
  if (vectors.some((v) => !v)) throw invalid();
  return vectors;
}
