// A recording becomes a timed transcript (phase 12), against the scripted Gateway: its /v1/run
// answers one segment every five seconds of each part it is sent.
import { expect, test } from "@playwright/test";
import { newNotebook, overflowsSideways, seriousViolations } from "./helpers";

/** `seconds` of a tone, 44.1 kHz stereo 16-bit WAV, so the page has to decode and resample it. */
function toneWav(seconds: number): Buffer {
  const rate = 44100;
  const frames = seconds * rate;
  const data = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((i * 2 * Math.PI * 220) / rate) * 8000);
    data.writeInt16LE(v, i * 4);
    data.writeInt16LE(v, i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test("a recording asks first, is transcribed, and its transcript opens at a time @theme", async ({ page }) => {
  await newNotebook(page, `Recording ${Date.now()}`);
  // On a phone the panes are tabs.
  const tabs = page.getByRole("tablist", { name: "Notebook sections" });
  if (await tabs.isVisible()) await tabs.getByRole("tab", { name: /^Sources/u }).click();
  const transcribeCalls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/transcribe")) transcribeCalls.push(r.headers()["content-type"] ?? "");
  });
  await page.getByRole("button", { name: "Add source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await dialog.getByLabel("Files", { exact: true }).setInputFiles([{ name: "seminar.wav", mimeType: "audio/wav", buffer: toneWav(130) }]);
  const list = page.getByRole("list", { name: "Sources" });
  // Nothing is spent before the person agrees; the warning is shown in full.
  await expect(list.getByText("Do not add recordings of students or of research participants.")).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText(/A recording of 2 min 10 s\. Transcribe it with a speech model\? This uses your allowance: less than \$0\.01/u)).toBeVisible();
  expect(transcribeCalls).toEqual([]);
  expect(await seriousViolations(page)).toEqual([]);
  expect(await overflowsSideways(page)).toBe(false);

  await list.getByRole("button", { name: "Transcribe" }).click();
  await expect(list.getByRole("button", { name: /Open S1: seminar/u })).toBeVisible({ timeout: 30_000 });
  await expect(list.getByText("Ready")).toBeVisible({ timeout: 30_000 });
  expect(transcribeCalls).toEqual(["audio/wav"]);
  await expect(list.getByText("3 sections")).toBeVisible();

  await list.getByRole("button", { name: /Open S1: seminar/u }).click();
  const reader = page.getByRole("complementary", { name: "Source reader" }).or(page.getByRole("dialog", { name: /S1 · seminar/u }));
  await expect(reader.getByRole("heading", { name: "At 0:00" })).toBeVisible();
  await expect(reader.getByText(/Liberty is to faction what air is to fire, said 0 seconds into this part/u)).toBeVisible();
  await reader.getByRole("textbox", { name: "Go to" }).fill("2:05");
  await reader.getByRole("button", { name: "Go" }).click();
  await expect(reader.getByRole("heading", { name: "At 2:00" })).toBeFocused();
  expect(await seriousViolations(page)).toEqual([]);
});

test("a recording too long to read whole is refused before anything is decoded or sent", async ({ page }) => {
  await newNotebook(page, `Long recording ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("dialog", { name: "Add a source" }).getByLabel("Files", { exact: true }).setInputFiles([{ name: "talk.ogg", mimeType: "audio/ogg", buffer: Buffer.alloc(33 * 1024 * 1024) }]);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText(/read whole in your browser, so it can be up to 20 minutes long/u)).toBeVisible({ timeout: 20_000 });
  await expect(list.getByRole("button", { name: /Retry/u })).toHaveCount(0);
  await expect(list.getByRole("button", { name: /Remove talk\.ogg/u })).toBeVisible();
});
