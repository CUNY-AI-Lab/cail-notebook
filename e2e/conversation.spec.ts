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
