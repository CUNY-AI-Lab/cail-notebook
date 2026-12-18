import { expect, test } from "@playwright/test";
import { newNotebook, pasteSource, seriousViolations } from "./helpers";

test("the palette has no serious axe violations, and Escape returns focus to Go to… @theme", async ({ page }) => {
  await page.goto("/notebook/");
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  await page.getByRole("button", { name: /Go to…/u }).click();
  await expect(page.getByRole("combobox", { name: "Go to a notebook, a source or an action" })).toBeFocused();
  await expect(page.getByRole("listbox", { name: "Results" }).getByRole("option").first()).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Go to a notebook, a source or an action" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Go to…/u })).toBeFocused();
});

test("Ctrl K: go to a source, make a study aid, hide a pane, open another notebook", async ({ page }) => {
  const other = `Other ${Date.now()} ${Math.random().toString(36).slice(2, 7)}`;
  await newNotebook(page, other);
  await newNotebook(page, `Palette ${Date.now()}`);
  await pasteSource(page);

  await page.keyboard.press("Control+K");
  await page.keyboard.type("S1");
  await expect(page.getByRole("listbox", { name: "Results" }).getByRole("option", { name: /^S1 · /u })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: "Source reader" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+K");
  await page.keyboard.type("make faq");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("list", { name: "Saved study aids" }).getByRole("button", { name: /FAQ/u }).first()).toBeVisible({ timeout: 20_000 });

  await page.keyboard.press("Control+K");
  await page.keyboard.type("hide sources");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Show sources" })).toBeVisible();

  await page.keyboard.press("Control+K");
  await page.keyboard.type(other);
  await expect(page.getByRole("listbox", { name: "Results" }).getByRole("option", { name: new RegExp(`^${other}\\b`, "u") })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: other })).toBeVisible();
});
