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

test("the owner sets a description and tutor mode; a member reads both @theme", async ({ page, browser }, info) => {
  await newNotebook(page, `Seminar ${Date.now()}`);
  const url = page.url();
  // On a phone the panes are tabs.
  const show = async (p: Page, name: string) => {
    const tabs = p.getByRole("tablist", { name: "Notebook sections" });
    if (await tabs.isVisible()) await tabs.getByRole("tab", { name: new RegExp(`^${name}`, "u") }).click();
  };
  await show(page, "Sources");
  await pasteSource(page);
  await page.getByRole("button", { name: "Share" }).click();
  const share = page.getByRole("dialog", { name: /^Share/u });
  await share.getByRole("textbox", { name: "Add people by CUNY email" }).fill("bob@example.cuny.edu");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share.getByRole("status")).toContainText("Shared with 1 more person.");
  await share.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Notebook options" }).click();
  await page.getByRole("menuitem", { name: "Edit description" }).click();
  const describe = page.getByRole("dialog", { name: "Edit description" });
  await describe.getByRole("textbox", { name: "Description" }).fill("Week 5: read Madison first, then ask about faction.");
  await describe.getByRole("button", { name: "Save description" }).click();
  await expect(describe).toHaveCount(0);

  await page.getByRole("button", { name: "Notebook options" }).click();
  await page.getByRole("menuitem", { name: "How this notebook answers" }).click();
  const sheet = page.getByRole("dialog", { name: "How this notebook answers" });
  await sheet.getByRole("radio", { name: /^Tutor/u }).check();
  await sheet.getByRole("textbox", { name: "Instructions for answers (optional)" }).fill("Relate answers to this week's question.");
  expect(await seriousViolations(page)).toEqual([]);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);

  const bobContext = await browser.newContext({ ...info.project.use, extraHTTPHeaders: { "x-dev-as": "bob" } });
  const bob = await bobContext.newPage();
  try {
    await bob.goto(url);
    await expect(bob.getByRole("heading", { level: 1 })).toBeVisible();
    await show(bob, "Chat");
    await expect(bob.getByRole("region", { name: "Start here" })).toContainText("Week 5: read Madison first");
    await bob.getByRole("button", { name: "Tutor mode" }).click();
    const read = bob.getByRole("dialog", { name: "How this notebook answers" });
    await expect(read).toContainText("Relate answers to this week's question.");
    await expect(read.getByRole("radio")).toHaveCount(0);
    expect(await seriousViolations(bob)).toEqual([]);
  } finally {
    await bobContext.close();
  }
});

test("a member makes their own copy of a shared notebook and asks a question in it", async ({ page, browser }, info) => {
  const title = `Copyable ${Date.now()}`;
  await newNotebook(page, title);
  const url = page.url();
  await pasteSource(page);
  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: /^Share/u });
  await dialog.getByRole("textbox", { name: "Add people by CUNY email" }).fill("bob@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Shared with 1 more person.");
  // New notebooks allow copies.
  await expect(dialog.getByRole("checkbox", { name: "People with access can make their own copy of the sources" })).toBeChecked();
  await dialog.getByRole("button", { name: "Close" }).click();

  const bobContext = await browser.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { "x-dev-as": "bob" } });
  const bob = await bobContext.newPage();
  try {
    await bob.goto(url);
    await expect(bob.getByText(/^Shared (with you|by )/u)).toBeVisible();
    await bob.getByRole("button", { name: "Notebook options" }).click();
    await bob.getByRole("menuitem", { name: "Make my own copy" }).click();
    const copy = bob.getByRole("dialog", { name: "Make your own copy" });
    await expect(copy.getByText(/not copied/u)).toBeVisible();
    expect(await seriousViolations(bob)).toEqual([]);
    await copy.getByRole("button", { name: "Make my copy" }).click();
    await expect(bob.getByRole("heading", { level: 1, name: `Copy of ${title}` })).toBeVisible({ timeout: 20_000 });
    expect(bob.url()).not.toBe(url);
    await expect(bob.getByText(/^Shared (with you|by )/u)).toHaveCount(0);
    await expect(bob.getByRole("checkbox", { name: "Use S1 Madison notes in answers" })).toBeChecked();
    const question = bob.getByRole("textbox", { name: "Your question" });
    await question.fill("Where do factions come from?");
    await question.press("Enter");
    await expect(bob.getByText("The answer is complete.")).toBeAttached({ timeout: 20_000 });
    await expect(bob.locator(".chip").first()).toBeVisible();
  } finally {
    await bobContext.close();
  }
});

test("evidence a member's focused study aid stored is charged to the owner and leaves with the member", async ({ page, browser }, info) => {
  await newNotebook(page, `Evidence ${Date.now()}`);
  const url = page.url();
  const id = new URL(url).pathname.split("/").filter(Boolean).at(-1)!;
  await pasteSource(page);
  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: /^Share/u });
  await dialog.getByRole("textbox", { name: "Add people by CUNY email" }).fill("bob@example.cuny.edu");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Shared with 1 more person.");
  await dialog.getByRole("button", { name: "Close" }).click();
  const storedBytes = async () => {
    const body = await (await page.request.get("/notebook/api/notebooks")).json();
    return Number(body.notebooks.find((n: { id: string }) => n.id === id).stored_bytes);
  };
  const before = await storedBytes();

  const bobContext = await browser.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { "x-dev-as": "bob" } });
  const bob = await bobContext.newPage();
  try {
    await bob.goto(url);
    await bob.getByText("Options").click();
    await bob.getByLabel(/^Focus/u).fill("how factions are controlled");
    await bob.getByRole("button", { name: /^FAQ/u }).click();
    await expect(bob.getByRole("list", { name: "Saved study aids" }).getByRole("button", { name: /FAQ/u }).first()).toBeVisible({ timeout: 20_000 });
    // The member's focused evidence counts toward the owner's storage…
    await expect.poll(storedBytes).toBeGreaterThan(before);
    await bob.getByRole("button", { name: "Leave", exact: true }).click();
    await bob.getByRole("dialog", { name: "Leave this notebook?" }).getByRole("button", { name: "Leave notebook" }).click();
    await expect(bob.getByRole("heading", { level: 1, name: /notebooks/iu })).toBeVisible();
  } finally {
    await bobContext.close();
  }
  // …and leaves with them: no row of it is left, to the byte.
  await expect.poll(storedBytes).toBe(before);
});
