import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const TEXT = [
  "Factions arise from the unequal distribution of property.",
  "Liberty is to faction what air is to fire, an aliment without which it instantly expires.",
  "A republic extends the sphere and takes in a greater variety of parties and interests.",
].join("\n\n");

async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.length}`);
}

async function newNotebook(page: Page, title: string) {
  await page.goto("/notebook/");
  await page.getByRole("textbox", { name: "New notebook" }).fill(title);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

async function pasteSource(page: Page) {
  await page.getByRole("button", { name: "Add source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await dialog.getByRole("radio", { name: "Paste text" }).check();
  await dialog.getByRole("textbox", { name: "Text" }).fill(TEXT);
  await dialog.getByRole("textbox", { name: "Title" }).fill("Madison notes");
  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(page.getByText("Ready").first()).toBeVisible({ timeout: 20_000 });
}

test("add a text source, ask, follow a citation to the highlighted passage", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon/u.test(m.location().url)) errors.push(m.text());
  });
  await newNotebook(page, `E2E ${Date.now()}`);
  await pasteSource(page);
  await page.getByRole("textbox", { name: "Your question" }).fill("Where do factions come from?");
  await page.getByRole("textbox", { name: "Your question" }).press("Enter");
  await expect(page.getByText("The answer is complete.")).toBeVisible({ timeout: 20_000 });
  const chip = page.getByRole("button", { name: /^Citation 1:/u }).first();
  await chip.click();
  const highlighted = page.locator("mark").first();
  await expect(highlighted).toBeVisible();
  await expect(highlighted).toContainText(/Factions|Liberty|republic/u);
  expect(await seriousViolations(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test("the notebook list and a notebook have no serious axe violations", async ({ page }) => {
  await page.goto("/notebook/");
  await expect(page.getByRole("heading", { level: 1, name: "Your notebooks" })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await newNotebook(page, `Axe ${Date.now()}`);
  expect(await seriousViolations(page)).toEqual([]);
});

test("keyboard only: create a notebook, add a source and ask", async ({ page }) => {
  await page.goto("/notebook/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  const title = `Keys ${Date.now()}`;
  // Tab to the new-notebook field without the mouse.
  for (let i = 0; i < 12 && !(await page.getByRole("textbox", { name: "New notebook" }).evaluate((el) => el === el.ownerDocument.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("textbox", { name: "New notebook" })).toBeFocused();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const add = page.getByRole("button", { name: "Add source" });
  for (let i = 0; i < 20 && !(await add.evaluate((el) => el === el.ownerDocument.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: "Paste text" }).focus();
  await page.keyboard.press("Space");
  await dialog.getByRole("textbox", { name: "Text" }).focus();
  await page.keyboard.type(TEXT);
  await page.keyboard.press("Tab");
  await page.keyboard.type("Typed notes");
  await dialog.getByRole("button", { name: "Add source" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Ready").first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole("textbox", { name: "Your question" }).focus();
  await page.keyboard.type("What is liberty to faction?");
  await page.keyboard.press("Enter");
  await expect(page.getByText("The answer is complete.")).toBeVisible({ timeout: 20_000 });
  const chip = page.getByRole("button", { name: /^Citation 1:/u }).first();
  await chip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("mark").first()).toBeVisible();
});

test("the Share dialog shares by email and with a class, and has no serious axe violations", async ({ page }) => {
  await newNotebook(page, `Share ${Date.now()}`);
  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: /^Share/u });
  await dialog.getByRole("textbox", { name: "Add people by CUNY email" }).fill("bob@example.cuny.edu, someone@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Shared with 2 more people. 2 invitation emails sent.");
  await expect(dialog.getByText(/Invited · link works until/u).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Resend invitation to bob@example.cuny.edu" }).click();
  await expect(dialog.getByRole("status")).toContainText("Sent the invitation to bob@example.cuny.edu again.");
  await expect(dialog.getByRole("button", { name: "Remove bob@example.cuny.edu" })).toBeVisible();
  await dialog.getByRole("button", { name: "Share with class" }).click();
  await expect(dialog.getByRole("button", { name: "Remove HIST 210 (local) (Spring 2027)" })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Remove someone@example.cuny.edu" }).click();
  await expect(dialog.getByRole("button", { name: "Remove someone@example.cuny.edu" })).toHaveCount(0);
});
