// The notebook workspace: panes that resize and collapse from the keyboard and remember it on a
// wide screen; on a phone, panes that a tab or a swipe brings into view.
import { expect, test } from "@playwright/test";
import { newNotebook, overflowsSideways, scrollsVertically } from "./helpers";

test("a side pane resizes and collapses from the keyboard, and the sizes survive a reload", async ({ page }) => {
  await newNotebook(page, `Panes ${Date.now()}`);
  const studio = page.getByRole("region", { name: "Studio and notes" });
  const before = (await studio.boundingBox())!.width;
  const handle = page.getByRole("separator", { name: "Resize studio" });
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(async () => Math.round((await studio.boundingBox())!.width)).toBe(Math.round(before) + 48);

  await page.getByRole("button", { name: "Hide sources" }).click();
  await expect(page.getByRole("button", { name: "Show sources" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Add source" })).toBeHidden();

  // The conversation is never squeezed under 420 px, and the page itself never scrolls.
  const conversation = page.getByRole("region", { name: "Conversation" });
  expect((await conversation.boundingBox())!.width).toBeGreaterThanOrEqual(420);
  expect(await scrollsVertically(page)).toBe(false);

  await page.reload();
  await expect(page.getByRole("button", { name: "Show sources" })).toBeVisible();
  await expect.poll(async () => Math.round((await studio.boundingBox())!.width)).toBe(Math.round(before) + 48);
  await page.getByRole("button", { name: "Show sources" }).click();
  await expect(page.getByRole("button", { name: "Hide sources" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Add source" })).toBeVisible();
});

test("on a phone a tab or a swipe brings each pane into view @phone", async ({ page }) => {
  await newNotebook(page, `Phone ${Date.now()}`);
  const tabs = page.getByRole("tablist", { name: "Notebook sections" });
  await expect(tabs.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeInViewport();

  await tabs.getByRole("tab", { name: "Sources" }).click();
  await expect(page.getByRole("button", { name: "Add source" })).toBeInViewport();
  await expect(tabs.getByRole("tab", { name: "Sources" })).toHaveAttribute("aria-selected", "true");

  await tabs.getByRole("tab", { name: "Studio" }).click();
  await expect(page.getByRole("heading", { name: "Studio", level: 2 })).toBeInViewport();
  // Off-screen panes are inert: out of the tab order and the accessibility tree.
  await expect(page.locator("#pane-sources")).toHaveAttribute("inert", "");
  await expect(page.locator("#pane-conversation")).toHaveAttribute("inert", "");
  await expect(page.locator("#pane-studio")).not.toHaveAttribute("inert");

  // A swipe: scroll the strip one pane to the left and the tab follows.
  await page.locator(".workspace").evaluate((el) => el.scrollBy({ left: -el.clientWidth }));
  await expect(tabs.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeInViewport();
  expect(await overflowsSideways(page)).toBe(false);
});
