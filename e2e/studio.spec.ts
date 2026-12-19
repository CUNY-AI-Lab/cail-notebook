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

test("flashcards are made, flipped by keyboard and studied one at a time @theme", async ({ page }) => {
  await newNotebook(page, `Cards ${Date.now()}`);
  const tabs = page.getByRole("tablist", { name: "Notebook sections" });
  // On a phone each pane is brought into view by its tab.
  const show = async (name: string) => {
    if (await tabs.isVisible()) await tabs.getByRole("tab", { name }).click();
  };
  await show("Sources");
  await pasteSource(page);
  await show("Studio");
  await page.getByRole("button", { name: /^Flashcards/u }).click();
  const saved = page.getByRole("list", { name: "Saved study aids" });
  const card = saved.getByRole("button", { name: /^Flashcards/u }).first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.click();
  // Beside the conversation on a wide screen; a sheet on a phone.
  const doc = page.getByRole("article", { name: "Flashcards" }).or(page.getByRole("dialog", { name: "Flashcards" }));
  await expect(doc.getByText(/Drew on 1 of 1 source/u)).toBeVisible();
  const front = doc.getByRole("button", { name: "Faction" });
  await front.focus();
  await page.keyboard.press("Enter");
  await expect(front).toHaveAttribute("aria-expanded", "true");
  await expect(doc.getByText("A number of citizens united by a common interest.")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await doc.getByRole("button", { name: "Study one at a time" }).click();
  const study = doc.getByRole("group", { name: "Study the cards one at a time" });
  await study.getByRole("button", { name: "Flip" }).focus();
  await page.keyboard.press("Enter");
  await expect(study.getByText("A number of citizens united by a common interest.")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(study.getByText("Card 2 of 3")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});
