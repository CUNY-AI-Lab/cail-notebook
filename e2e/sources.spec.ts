import { expect, test } from "@playwright/test";
import { newNotebook, seriousViolations, TEXT } from "./helpers";

const file = (name: string, body: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(body) });

test("several files chosen at once each get a row and become sources", async ({ page }) => {
  await newNotebook(page, `Files ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await dialog.getByLabel("Files", { exact: true }).setInputFiles([file("federalist-10.txt", TEXT), file("federalist-51.txt", `${TEXT}\n\nAmbition must be made to counteract ambition.`)]);
  await expect(dialog).toHaveCount(0);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByRole("button", { name: /Open S1: federalist-10/u })).toBeVisible({ timeout: 20_000 });
  await expect(list.getByRole("button", { name: /Open S2: federalist-51/u })).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText("Ready")).toHaveCount(2, { timeout: 30_000 });
});

test("files dropped anywhere on the notebook are added; the overlay shows while dragging", async ({ page }) => {
  await newNotebook(page, `Drop ${Date.now()}`);
  // The e2e code has no DOM types; this runs in the page.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drag = await page.evaluateHandle((text) => {
    const w = globalThis as any;
    const data = new w.DataTransfer();
    data.items.add(new w.File([text], "dropped-one.txt", { type: "text/plain" }));
    data.items.add(new w.File([`${text}\n\nA second file.`], "dropped-two.md", { type: "text/markdown" }));
    return data;
  }, TEXT);
  await page.dispatchEvent("main", "dragenter", { dataTransfer: drag });
  await expect(page.getByText("Drop to add to this notebook")).toBeVisible();
  await page.dispatchEvent("main", "dragover", { dataTransfer: drag });
  await page.dispatchEvent("main", "drop", { dataTransfer: drag });
  await expect(page.getByText("Drop to add to this notebook")).toHaveCount(0);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText("Ready")).toHaveCount(2, { timeout: 30_000 });
  await expect(list.getByRole("button", { name: /Open S\d: dropped-one/u })).toBeVisible();
});

test("a source's menu: rename in place, remove with Undo; the open menu has no serious axe violations", async ({ page }) => {
  await newNotebook(page, `Menu ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("dialog", { name: "Add a source" }).getByLabel("Files", { exact: true }).setInputFiles([file("notes.txt", TEXT)]);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText("Ready")).toBeVisible({ timeout: 20_000 });

  const menuButton = page.getByRole("button", { name: "Actions for S1" });
  await menuButton.click();
  const menu = page.getByRole("menu", { name: "Actions for S1" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();

  await menuButton.click();
  await menu.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "New title for S1" });
  await field.fill("Madison on faction");
  await field.press("Enter");
  await expect(list.getByRole("button", { name: "Open S1: Madison on faction" })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("button", { name: "Open S1: Madison on faction" })).toBeVisible();

  const deletes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "DELETE") deletes.push(r.url());
  });
  await page.getByRole("button", { name: "Actions for S1" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(page.getByRole("button", { name: /Open S1/u })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Open S1: Madison on faction" })).toBeVisible();
  expect(deletes).toEqual([]);
});
