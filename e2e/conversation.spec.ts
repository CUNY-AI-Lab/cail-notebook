// Streaming: the answer follows the end only while the reader is there, a "Latest" button brings
// them back, and the streamed answer is not swapped for a re-rendered copy at the end.
import { expect, test } from "@playwright/test";
import { newNotebook, pasteSource, seriousViolations } from "./helpers";

test("scrolling up while an answer streams stops the follow; Latest resumes it; nothing flashes at the end", async ({ page }) => {
  await newNotebook(page, `Stream ${Date.now()}`);
  await pasteSource(page);
  const question = page.getByRole("textbox", { name: "Your question" });
  await question.fill("Tell me at length about factions.");
  await question.press("Enter");

  const thread = page.locator(".thread");
  const first = page.getByText(/^Paragraph 1 of a long scripted answer/u);
  await expect(first).toBeVisible({ timeout: 15_000 });
  const firstHandle = await first.elementHandle();
  await expect(page.getByText(/^Paragraph 8 of/u)).toBeAttached({ timeout: 15_000 });

  // Scroll to the top: the stream keeps arriving but the reader stays where they are.
  await thread.evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  const held = await thread.evaluate((el) => el.scrollTop);
  await page.waitForTimeout(800);
  expect(await thread.evaluate((el) => el.scrollTop)).toBe(held);

  await page.getByRole("button", { name: "Latest" }).click();
  await expect(page.getByRole("button", { name: "Latest" })).toBeHidden();
  await expect.poll(() => thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { timeout: 5_000 }).toBeLessThan(60);

  await expect(page.getByText("The answer is complete.")).toBeAttached({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Save to notes" })).toBeVisible();
  // The first paragraph is the same element it was while streaming.
  expect(await firstHandle!.evaluate((el) => el.isConnected)).toBe(true);
});

test("resting on a citation previews the passage; the preview can be hovered and Escape dismisses it", async ({ page }) => {
  await newNotebook(page, `Preview ${Date.now()}`);
  await pasteSource(page);
  const question = page.getByRole("textbox", { name: "Your question" });
  await question.fill("Where do factions come from?");
  await question.press("Enter");
  await expect(page.getByText("The answer is complete.")).toBeAttached({ timeout: 20_000 });
  const chip = page.getByRole("button", { name: /^Citation 1:/u }).first();
  await chip.hover();
  const preview = page.getByRole("tooltip");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText(/Factions|Liberty|republic/u);
  await preview.hover();
  await page.waitForTimeout(400);
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
});

test("on a phone a citation opens the passage in a sheet that closes back to the chip @phone", async ({ page }) => {
  await newNotebook(page, `Sheet ${Date.now()}`);
  await page.getByRole("tab", { name: "Sources" }).click();
  await pasteSource(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  const question = page.getByRole("textbox", { name: "Your question" });
  await question.fill("Where do factions come from?");
  await question.press("Enter");
  await expect(page.getByText("The answer is complete.")).toBeAttached({ timeout: 20_000 });
  await page.getByRole("button", { name: /^Citation 1:/u }).first().click();
  const sheet = page.getByRole("dialog", { name: /^S1 · / });
  await expect(sheet.locator("mark").first()).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Citation 1:/u }).first()).toBeFocused();
});

test("Stop keeps what was written, after a reload too, and asking again does not repeat the question", async ({ page }) => {
  await newNotebook(page, `Stop ${Date.now()}`);
  await pasteSource(page);
  const question = page.getByRole("textbox", { name: "Your question" });
  await question.fill("Tell me at length about factions.");
  await question.press("Enter");
  await expect(page.getByText(/^Paragraph 2 of a long scripted answer/u)).toBeAttached({ timeout: 15_000 });
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("You stopped this answer.")).toBeVisible();
  await expect(page.getByText(/^Paragraph 1 of a long scripted answer/u)).toBeAttached();
  await expect(question).toHaveValue("");
  await page.reload();
  await expect(page.getByText("You stopped this answer.")).toBeVisible();
  await expect(page.locator(".question")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test("on a phone the conversation's controls share one row, and it can be renamed @phone", async ({ page }) => {
  await newNotebook(page, `Row ${Date.now()}`);
  await page.getByRole("tab", { name: "Sources" }).click();
  await pasteSource(page);
  await page.getByRole("tab", { name: "Chat" }).click();
  const question = page.getByRole("textbox", { name: "Your question" });
  await question.fill("Where do factions come from, and what did the framers think should be done about them?");
  await question.press("Enter");
  await expect(page.getByText("The answer is complete.")).toBeAttached({ timeout: 20_000 });
  const options = page.getByRole("button", { name: "Conversation options" });
  const middles = await page.locator(".thread-controls > select, .thread-controls > button").evaluateAll((els: any[]) => els.map((el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
  expect(middles).toHaveLength(3);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
  await options.click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Factions");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.locator(".thread-controls select option:checked")).toHaveText("Factions");
  await expect(options).toBeFocused();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/phone-chat.png` });
});
