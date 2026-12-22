import { expect, test } from "@playwright/test";
import { newNotebook, overflowsSideways, pasteSource, seriousViolations, TEXT } from "./helpers";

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

test("find in sources: a word finds its passage, the hit opens the reader marked there; no serious axe violations; reflows at 320px", async ({ page }) => {
  await newNotebook(page, `Find ${Date.now()}`);
  await pasteSource(page);
  const search = page.getByRole("search", { name: "Find in sources" });
  await search.getByRole("searchbox", { name: "Find in sources" }).fill("aliment");
  const hit = page.getByRole("button", { name: /aliment without which/u });
  await expect(hit).toBeVisible();
  await expect(hit.locator("mark")).toHaveText("aliment");
  await expect(page.getByText("1 passage in 1 source", { exact: true })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await hit.click();
  const reader = page.getByRole("complementary", { name: "Source reader" });
  await expect(reader.locator("mark.cited-passage")).toContainText("aliment without which");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByRole("tab", { name: "Sources" })).toBeVisible();
  await page.getByRole("tab", { name: "Sources" }).click();
  await expect(page.getByRole("searchbox", { name: "Find in sources" })).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
});

test("a PowerPoint deck becomes a source with one page per slide; a passage on slide 2 opens there", async ({ page }) => {
  const { buildPptx } = await import("../client/src/ingest/pptxFixture");
  await newNotebook(page, `Slides ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("dialog", { name: "Add a source" }).getByLabel("Files", { exact: true }).setInputFiles([{ name: "floods.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: Buffer.from(await buildPptx(true)) }]);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText("Ready")).toBeVisible({ timeout: 20_000 });
  await expect(list.getByText("Slides", { exact: true })).toBeVisible();
  await expect(list.getByText("2 slides")).toBeVisible();
  await page.getByRole("searchbox", { name: "Find in sources" }).fill("decade");
  await page.getByRole("button", { name: /^Slide 2 .*Recovery took a decade/u }).click();
  const reader = page.getByRole("complementary", { name: "Source reader" });
  await expect(reader.getByRole("region", { name: "Slide 2" }).locator("mark.cited-passage")).toContainText("Recovery took a decade");
});

test("a cited passage in a PDF is marked on the original page; the choice of page is remembered", async ({ page }) => {
  const { HARBOUR_PDF } = await import("./fixtures/pdf");
  await newNotebook(page, `PDF page ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("dialog", { name: "Add a source" }).getByLabel("Files", { exact: true }).setInputFiles([{ name: "harbour.pdf", mimeType: "application/pdf", buffer: HARBOUR_PDF() }]);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText("Ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("searchbox", { name: "Find in sources" }).fill("minutes survive");
  await page.getByRole("button", { name: /minutes survive/u }).first().click();
  const reader = page.getByRole("complementary", { name: "Source reader" });
  await expect(reader.locator("mark.cited-passage")).toContainText("minutes survive");
  await reader.getByRole("button", { name: "Show original page" }).click();
  await expect(reader.getByText(/The cited passage is marked on this page\./u)).toBeVisible({ timeout: 15_000 });
  const canvas = reader.getByRole("img", { name: /with the cited passage marked/u });
  const box = await canvas.boundingBox();
  const marks = reader.locator(".page-mark");
  expect(await marks.count()).toBeGreaterThan(0);
  const mark = await marks.first().boundingBox();
  expect(box && mark).toBeTruthy();
  expect(mark!.x).toBeGreaterThanOrEqual(box!.x - 1);
  expect(mark!.y).toBeGreaterThanOrEqual(box!.y - 1);
  expect(mark!.x + mark!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
  expect(mark!.y + mark!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
  expect(await seriousViolations(page)).toEqual([]);
  // Closing and opening the source again shows the page.
  await page.keyboard.press("Escape");
  await page.getByRole("search", { name: "Find in sources" }).getByRole("button", { name: "Clear" }).click();
  await page.getByRole("button", { name: /^Open S1/u }).click();
  await expect(page.getByRole("complementary", { name: "Source reader" }).getByRole("button", { name: "Show text" })).toBeVisible();
});

test("a PDF with a screenshot on a text page offers to read the picture, and keeps the page's own text", async ({ page }) => {
  const { HARBOUR_PDF } = await import("./fixtures/pdf");
  await newNotebook(page, `Pictures ${Date.now()}`);
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("dialog", { name: "Add a source" }).getByLabel("Files", { exact: true }).setInputFiles([{ name: "guide.pdf", mimeType: "application/pdf", buffer: HARBOUR_PDF([1]) }]);
  const list = page.getByRole("list", { name: "Sources" });
  await expect(list.getByText(/Page 2 has a picture that may hold text, such as a screenshot\. Read it with a vision model\?/u)).toBeVisible({ timeout: 20_000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/pictures-ask.png` });
  const sent = page.waitForRequest((r: any) => r.url().endsWith("/api/ocr"), { timeout: 15_000 });
  await list.getByRole("button", { name: "Read the pictures" }).click();
  // Only the picture is sent, four by three, not the portrait page: the size is in the JPEG's frame header.
  const jpeg = Buffer.from((await sent).postDataJSON().image, "base64");
  let at = 2;
  while (jpeg[at + 1] !== 0xc0 && jpeg[at + 1] !== 0xc2) at += 2 + jpeg.readUInt16BE(at + 2);
  expect(jpeg.readUInt16BE(at + 7) / jpeg.readUInt16BE(at + 5)).toBeCloseTo(4 / 3, 1);
  await expect(list.getByText("Ready")).toBeVisible({ timeout: 20_000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/pictures.png` });
  await page.getByRole("button", { name: /^Open S1/u }).click();
  const reader = page.getByRole("complementary", { name: "Source reader" });
  await expect(reader.getByText(/Those minutes survive/u)).toBeVisible();
  await expect(reader.getByText(/Text in a picture on this page/u)).toBeVisible();
});
