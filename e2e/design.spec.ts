// The design system's promises, measured in the browser in each project (light, dark, phone):
// field boundaries and focus rings meet 3:1 (WCAG 1.4.11), placeholders 4.5:1, and the pages
// reflow at 320 px without sideways scrolling (1.4.10).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test } from "@playwright/test";
import { contrast, newNotebook, overflowsSideways } from "./helpers";

test("fields, placeholders and focus rings have enough contrast @theme", async ({ page }) => {
  await page.goto("/notebook/");
  const field = page.getByRole("textbox", { name: "New notebook" });
  await expect(field).toBeVisible();
  expect(await contrast(field, "border")).toBeGreaterThanOrEqual(3);
  expect(await contrast(field, "placeholder")).toBeGreaterThanOrEqual(4.5);
  await field.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(field).toBeFocused();
  expect(await contrast(field, "outline")).toBeGreaterThanOrEqual(3);
  const create = page.getByRole("button", { name: "Create" });
  await field.fill("Contrast");
  await create.focus();
  expect(await create.evaluate((el: any) => el.ownerDocument.defaultView.getComputedStyle(el).outlineStyle)).toBe("solid");
  expect(await contrast(create, "outline")).toBeGreaterThanOrEqual(3);

  // The field and the button beside it share height, radius and type size.
  const [f, b] = await Promise.all([field, create].map((l) => l.evaluate((el: any) => { const s = el.ownerDocument.defaultView.getComputedStyle(el); return { h: Math.round(el.getBoundingClientRect().height), r: s.borderTopLeftRadius, size: s.fontSize }; })));
  expect(b).toEqual(f);

  await create.click();
  const question = page.getByRole("textbox", { name: "Your question" });
  await expect(question).toBeVisible();
  expect(await contrast(page.locator(".composer, .ask-form textarea").first(), "border")).toBeGreaterThanOrEqual(3);
});

test("pages reflow at 320 px without sideways scrolling @theme", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/notebook/");
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
  await newNotebook(page, `Reflow ${Date.now()}`);
  expect(await overflowsSideways(page)).toBe(false);
});
