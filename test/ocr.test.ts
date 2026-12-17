import { describe, expect, it } from "vitest";
import { api, call, chatBodies, json, makeEnv } from "./helpers";
import { CATALOG } from "./catalog.fixture";

describe("OCR", () => {
  it("sends the page image to the first configured vision model and returns plain text", async () => {
    const env = await makeEnv({}, { chat: () => ({ content: "FEDERALIST No. 10\n\nAmong the numerous advantages" }) });
    const res = await call(api("/ocr"), { method: "POST", body: { image: btoa("fake jpeg bytes"), language_hint: "en" }, env });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ text: "FEDERALIST No. 10\n\nAmong the numerous advantages", truncated: false, model: "qwen3-vl-235b-a22b-instruct" });
    const [body] = await chatBodies(env);
    expect(body.messages[1].content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/u);
    expect(body.messages[0].content).toContain("probably in en");
  });

  it("falls back to the next model when the first is not offered", async () => {
    const without = { ...CATALOG, data: CATALOG.data.filter((r) => r.id !== "qwen3-vl-235b-a22b-instruct") };
    const env = await makeEnv({}, { catalog: () => Response.json(without), chat: () => ({ content: "text" }) });
    expect((await json(await call(api("/ocr"), { method: "POST", body: { image: "aGk=" }, env }))).model).toBe("gemma-4-26b-a4b-it");
  });

  it("flags a transcription cut off by length, and treats an empty reply as a blank page", async () => {
    const cut = await makeEnv({}, { chat: () => ({ content: "partial", finish_reason: "length" }) });
    expect((await json(await call(api("/ocr"), { method: "POST", body: { image: "aGk=" }, env: cut }))).truncated).toBe(true);
    const blank = await makeEnv({}, { chat: () => ({ content: "" }) });
    expect((await json(await call(api("/ocr"), { method: "POST", body: { image: "aGk=" }, env: blank }))).text).toBe("");
  });

  it("refuses non-base64 and oversized images", async () => {
    const env = await makeEnv({ MAX_OCR_BYTES: "100" });
    expect((await call(api("/ocr"), { method: "POST", body: { image: "not base64!" }, env })).status).toBe(400);
    expect((await call(api("/ocr"), { method: "POST", body: { image: "A".repeat(200) }, env })).status).toBe(413);
  });
});
