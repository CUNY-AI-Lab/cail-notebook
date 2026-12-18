import { expect, test } from "@playwright/test";
import { newNotebook } from "./helpers";

test("New notebook is the first tile; a tile opens its notebook with focus on the title, and All notebooks returns to the tile", async ({ page }) => {
  const title = `Tiles ${Date.now()}`;
  await newNotebook(page, title);
  // A new notebook takes focus to its title.
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeFocused();

  await page.getByRole("link", { name: "All notebooks" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  const grid = page.locator(".list-main > .notebook-grid").first();
  await expect(grid.locator(":scope > li").first().getByRole("textbox", { name: "New notebook" })).toBeVisible();
  const link = page.getByRole("link", { name: title, exact: true });
  await expect(link).toBeFocused();

  await link.click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeFocused();
  await expect(page.getByRole("button", { name: "Add source" })).toBeVisible();
  // No view-transition names are left behind on either page.
  const named = await page.evaluate(() => [...(globalThis as any).document.querySelectorAll("[style*=view-transition-name]")].length);
  expect(named).toBe(0);
});

test("a notebook is renamed in place on its tile; Escape keeps the old name", async ({ page }) => {
  const title = `Rename ${Date.now()}`;
  await newNotebook(page, title);
  await page.getByRole("link", { name: "All notebooks" }).click();
  await page.getByRole("button", { name: `Actions for ${title}` }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: `New name for ${title}` });
  await field.fill("Not this");
  await field.press("Escape");
  await expect(page.getByRole("link", { name: title, exact: true })).toBeFocused();
  await page.getByRole("button", { name: `Actions for ${title}` }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await field.fill(`${title} renamed`);
  await field.press("Enter");
  await expect(page.getByRole("link", { name: `${title} renamed`, exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("link", { name: `${title} renamed`, exact: true })).toBeVisible();
});

test("people just shared with appear at the top of the list, with a confirmation", async ({ page }) => {
  await newNotebook(page, `Top ${Date.now()}`);
  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: /^Share/u });
  const field = dialog.getByRole("textbox", { name: "Add people by CUNY email" });
  await field.fill("first@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Shared with 1 more person.");
  await field.fill("second@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.locator(".share-list > li").first()).toContainText("second@example.cuny.edu");
});
