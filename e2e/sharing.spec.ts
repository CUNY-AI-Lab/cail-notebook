// A shared notebook, seen by its owner (alice) and by a member (bob). The local stand-in for
// Doorway lets a browser context act as bob with the `x-dev-as` header; it is never deployed.
import { expect, test, type Page } from "@playwright/test";
import { newNotebook, pasteSource, seriousViolations } from "./helpers";

async function pasteSecond(page: Page) {
  await page.getByRole("button", { name: "Add source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await dialog.getByRole("radio", { name: "Paste text" }).check();
  await dialog.getByRole("textbox", { name: "Text" }).fill("Ambition must be made to counteract ambition.\n\nThe interest of the man must be connected with the constitutional rights of the place.");
  await dialog.getByRole("textbox", { name: "Title" }).fill("Checks and balances");
  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(page.locator(".source-item.status-ready")).toHaveCount(2, { timeout: 20_000 });
}

test("a member ticks their own sources, keeps their notes to themselves, and the owner sets who may add sources", async ({ page, browser }, info) => {
  await newNotebook(page, `Class ${Date.now()}`);
  const url = page.url();
  await pasteSource(page);
  await pasteSecond(page);

  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: /^Share/u });
  await dialog.getByRole("textbox", { name: "Add people by CUNY email" }).fill("bob@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Shared with 1 more person.");
  await expect(dialog.getByRole("checkbox", { name: "People with access can add sources" })).toBeChecked();
  expect(await seriousViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Close" }).click();

  const bobContext = await browser.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { "x-dev-as": "bob" } });
  const bob = await bobContext.newPage();
  try {
    await bob.goto(url);
    await expect(bob.getByText(/^Shared (with you|by )/u)).toBeVisible();
    // Bob unticks S2 for himself; the question names only S1.
    const s2 = bob.getByRole("checkbox", { name: "Use S2 Checks and balances in answers" });
    await expect(s2).toBeChecked();
    await s2.uncheck();
    await expect(bob.getByRole("button", { name: "Use the owner's selection" })).toBeVisible();
    const asked = bob.waitForRequest((r) => r.method() === "POST" && /\/threads\/[^/]+\/messages$/u.test(r.url()));
    const question = bob.getByRole("textbox", { name: "Your question" });
    await question.fill("Where do factions come from?");
    await question.press("Enter");
    const body = (await asked).postDataJSON() as { sourceIds: string[] };
    expect(body.sourceIds).toHaveLength(1);
    await expect(bob.getByText("The answer is complete.")).toBeAttached({ timeout: 20_000 });

    // The owner's ticks are unchanged.
    await page.reload();
    await expect(page.getByRole("checkbox", { name: "Use S2 Checks and balances in answers" })).toBeChecked();

    // Bob's note is his alone.
    await bob.getByRole("tab", { name: /^Notes/u }).click();
    await expect(bob.locator(".notes-panel").getByText("Notes and study aids you make are visible only to you unless you choose to show them.")).toBeVisible();
    await bob.getByRole("button", { name: "New note" }).click();
    await bob.getByRole("textbox", { name: "Title" }).fill("Bob's private thoughts");
    await bob.getByRole("textbox", { name: "Note (Markdown)" }).fill("Only for me.");
    await bob.getByRole("button", { name: "Add note" }).click();
    await expect(bob.getByText("Bob's private thoughts")).toBeVisible();
    await expect(bob.locator(".notes-panel").getByText("Only you")).toBeVisible();
    expect(await seriousViolations(bob)).toEqual([]);
    await bob.getByRole("tab", { name: /^Study aids/u }).click();
    expect(await seriousViolations(bob)).toEqual([]);

    await page.reload();
    await page.getByRole("tab", { name: /^Notes/u }).click();
    await expect(page.getByRole("button", { name: "New note" })).toBeVisible();
    await expect(page.getByText("Bob's private thoughts")).toHaveCount(0);

    // The owner turns adding off; Bob no longer sees Add source.
    await page.getByRole("button", { name: "Share" }).click();
    await dialog.getByRole("checkbox", { name: "People with access can add sources" }).uncheck();
    await expect(dialog.getByRole("checkbox", { name: "People with access can add sources" })).not.toBeChecked();
    await bob.reload();
    await expect(bob.getByText("The owner adds the sources for this notebook.")).toBeVisible();
    await expect(bob.getByRole("button", { name: "Add source" })).toHaveCount(0);
  } finally {
    await bobContext.close();
  }
});
