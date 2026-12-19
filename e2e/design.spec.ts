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
  expect(await contrast(page.locator(".composer-field"), "border")).toBeGreaterThanOrEqual(3);
});

test("pages reflow at 320 px without sideways scrolling @theme", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/notebook/");
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
  await newNotebook(page, `Reflow ${Date.now()}`);
  expect(await overflowsSideways(page)).toBe(false);
  // Every pane of the swiping layout is reachable, and fits the width (no content lost sideways).
  for (const tab of ["Sources", "Chat", "Studio"]) {
    await page.getByRole("tab", { name: tab }).click();
    const region = page.locator(".pane:not([inert])").first();
    await expect(region).toBeInViewport({ ratio: 0.9 });
    const fits = await region.evaluate((el: any) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
  }
  await page.getByRole("button", { name: /Go to…/u }).click();
  await expect(page.getByRole("combobox", { name: "Go to a notebook, a source or an action" })).toBeFocused();
  expect(await overflowsSideways(page)).toBe(false);
});

test("with reduced motion nothing animates: no Web Animations and no CSS animation longer than a frame @theme", async ({ page }) => {
  test.skip(test.info().project.name === "chromium", "reduced motion is on in the dark and phone projects");
  const record = () =>
    page.evaluate(() =>
      (globalThis as any).document
        .getAnimations()
        .map((a: any) => ({ kind: a.constructor.name, name: a.animationName ?? a.transitionProperty ?? a.id ?? "", ms: Number(a.effect?.getComputedTiming().duration ?? 0) }))
        .filter((a: any) => a.ms > 1),
    );
  await newNotebook(page, `Still ${Date.now()}`);
  expect(await record()).toEqual([]);
  await page.getByRole("button", { name: /Go to…/u }).click();
  expect(await record()).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "All notebooks" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  expect(await record()).toEqual([]);
});

test("on a phone the top bar fits at 390 px: nothing cut short, and the model folds under it @phone", async ({ page }) => {
  await page.goto("/notebook/");
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  await expect(page.locator(".quota-chip")).toContainText(/left$/u);
  // Every control and label in the bar sits inside the screen and shows all of its text.
  const clipped = await page.locator(".site-header").evaluate((header: any) => {
    const width = header.ownerDocument.documentElement.clientWidth;
    return [...header.querySelectorAll(".brand, .quota-chip, .goto-button, .model-toggle")]
      .filter((el: any) => {
        const r = el.getBoundingClientRect();
        return r.left < 0 || r.right > width + 0.5 || el.scrollWidth > el.clientWidth + 1;
      })
      .map((el: any) => el.className);
  });
  expect(clipped).toEqual([]);
  const toggle = page.getByRole("button", { name: "Model" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // One verified model (the scripted dev-model): the fold names it instead of offering a choice.
  const picker = page.locator(".header-more .model-name");
  await expect(picker).toHaveText("Local scripted model");
  const fits = await picker.evaluate((el: any) => el.getBoundingClientRect().right <= el.ownerDocument.documentElement.clientWidth);
  expect(fits).toBe(true);
});
