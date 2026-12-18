import { expect, test } from "@playwright/test";
import { newNotebook, pasteSource, seriousViolations } from "./helpers";

test("a study aid is made from a tile, read wide beside the conversation, and its citations followed", async ({ page }) => {
  await newNotebook(page, `Studio ${Date.now()}`);
  await pasteSource(page);
  await page.getByRole("button", { name: /^FAQ/u }).click();
  const saved = page.getByRole("list", { name: "Saved study aids" });
  await expect(saved.getByText("Writing an FAQ…")).toBeVisible();
  const card = saved.getByRole("button", { name: /FAQ/u }).first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(saved.getByText("Writing an FAQ…")).toHaveCount(0);
  await card.click();
  const doc = page.getByRole("article");
  await expect(doc).toBeVisible();
  await expect(doc.getByText("What is this notebook about?")).toBeVisible();
  // Read at a comfortable width, with the conversation still there.
  await expect.poll(async () => (await page.getByRole("region", { name: "Studio and notes" }).boundingBox())?.width ?? 0).toBeGreaterThan(500);
  await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await doc.getByText("What is this notebook about?").click();
  await doc.getByRole("button", { name: /^Citation 1:/u }).first().click();
  await expect(page.getByRole("complementary", { name: "Source reader" }).locator("mark").first()).toBeVisible();
  await expect(doc).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Source reader" })).toHaveCount(0);
  await doc.getByRole("button", { name: "Back to the studio" }).click();
  await expect(doc).toHaveCount(0);
  await expect(card).toBeFocused();
});
