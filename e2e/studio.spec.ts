// Browser-side code below runs in the page; the root tsconfig has no DOM library, so it is typed loosely.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test } from "@playwright/test";
import { newNotebook, overflowsSideways, pasteSource, seriousViolations } from "./helpers";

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

test("a study aid downloads as Markdown and prints alone; a passage ID in a note opens the reader", async ({ page }) => {
  await newNotebook(page, `Export ${Date.now()}`);
  await pasteSource(page);
  await page.getByRole("button", { name: /^FAQ/u }).click();
  const card = page.getByRole("list", { name: "Saved study aids" }).getByRole("button", { name: /FAQ/u }).first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.click();
  const doc = page.getByRole("article");

  await doc.getByRole("button", { name: "Download" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Markdown (.md)" }).click()]);
  expect(download.suggestedFilename()).toBe("faq.md");
  const text = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
  expect(text).toContain("# FAQ");
  expect(text).toMatch(/\[S1\.\d+\]/u);

  // Print shows only the study aid (window.print is stubbed so the dialog does not block the test).
  await page.evaluate(() => {
    (globalThis as any).print = () => undefined;
  });
  await doc.getByRole("button", { name: "Print" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".print-sheet")).toBeVisible();
  await expect(page.locator(".print-sheet")).toContainText("Sources cited");
  await expect(page.getByRole("region", { name: "Conversation" })).toBeHidden();
  await page.evaluate(() => (globalThis as any).dispatchEvent(new Event("afterprint")));
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator(".print-sheet")).toHaveCount(0);
  await doc.getByRole("button", { name: "Back to the studio" }).click();

  // A note with a passage ID: the chip opens the reader at that passage.
  const id = /\[(S1\.\d+)\]/u.exec(text)![1]!;
  await page.getByRole("tab", { name: /^Notes/u }).click();
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Reading notes");
  await page.getByRole("textbox", { name: "Note (Markdown)" }).fill(`Madison on faction [${id}].`);
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByText("Reading notes").click();
  await page.getByRole("button", { name: new RegExp(`^Open S1, passage ${id.split(".")[1]}: Madison notes`, "u") }).click();
  await expect(page.getByRole("complementary", { name: "Source reader" }).locator("mark").first()).toBeVisible();
});

test("a table across two sources fills in row by row; no serious axe violations; at 320px the table scrolls and the page does not", async ({ page }) => {
  await newNotebook(page, `Table ${Date.now()}`);
  await pasteSource(page);
  await page.getByRole("button", { name: "Add source" }).click();
  const add = page.getByRole("dialog", { name: "Add a source" });
  await add.getByRole("radio", { name: "Paste text" }).check();
  await add.getByRole("textbox", { name: "Text" }).fill("The harbour strike of 1912 began on the docks. The committee met each night and kept minutes of every vote.");
  await add.getByRole("textbox", { name: "Title" }).fill("Strike minutes");
  await add.getByRole("button", { name: "Add source" }).click();
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(2, { timeout: 20_000 });
  await page.getByRole("button", { name: /^Table/u }).click();
  const dialog = page.getByRole("dialog", { name: "Make a table" });
  await expect(dialog.getByRole("textbox", { name: "Column 1 label" })).toHaveValue("Research question");
  await dialog.getByRole("button", { name: "Remove column 5" }).click();
  await dialog.getByRole("button", { name: "Remove column 4" }).click();
  await dialog.getByRole("button", { name: "Remove column 3" }).click();
  await dialog.getByRole("button", { name: "Start the table" }).click();
  const region = page.getByRole("region", { name: /^Table of 2 sources/u });
  await expect(region).toBeVisible();
  await expect(region.getByText("What this source says, scripted (column 1).")).toHaveCount(2, { timeout: 20_000 });
  await expect(region.getByRole("rowheader")).toHaveCount(2);
  await expect(page.getByText("The table is finished.")).toBeAttached();
  expect(await seriousViolations(page)).toEqual([]);
  // A chip opens the cited passage.
  await region.getByRole("button", { name: /^Citation 1:/u }).click();
  await expect(page.getByRole("complementary", { name: "Source reader" }).locator("mark.cited-passage")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 640 });
  const narrow = page.getByRole("region", { name: /^Table of 2 sources/u });
  await expect(narrow).toBeVisible();
  expect(await narrow.evaluate((el: any) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await overflowsSideways(page)).toBe(false);
});
