// Browser-side code below runs in the page; the root tsconfig has no DOM library, so it is typed loosely.
/* eslint-disable @typescript-eslint/no-explicit-any */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

export const TEXT = [
  "Factions arise from the unequal distribution of property.",
  "Liberty is to faction what air is to fire, an aliment without which it instantly expires.",
  "A republic extends the sphere and takes in a greater variety of parties and interests.",
].join("\n\n");

export async function seriousViolations(page: Page) {
  // Entry animations fade from transparent; measure contrast once they have finished.
  await page.waitForFunction(() => (globalThis as any).document.getAnimations().every((a: any) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.length} ${v.nodes[0]?.target.join(" ")}`);
}

export async function newNotebook(page: Page, title: string) {
  await page.goto("/notebook/");
  await page.getByRole("textbox", { name: "New notebook" }).fill(title);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

/** WCAG contrast of `color` against the first opaque background behind `element`. */
export async function contrast(locator: Locator, which: "border" | "outline" | "text" | "placeholder"): Promise<number> {
  return locator.evaluate((el: any, kind) => {
    const getComputedStyle = (node: any, pseudo?: string): any => el.ownerDocument.defaultView.getComputedStyle(node, pseudo);
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/u);
      if (!m?.[1]) return null;
      const [r, g, b, a = "1"] = m[1].split(/[ ,/]+/u).filter(Boolean);
      return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
    };
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const style = getComputedStyle(el);
    const fg = parse(kind === "border" ? style.borderTopColor : kind === "outline" ? style.outlineColor : kind === "placeholder" ? getComputedStyle(el, "::placeholder").color : style.color);
    // The colour the line sits on: for a border, the parent's background; for an outline or text, the element's own or its ancestors'.
    let node: any = kind === "border" || kind === "outline" ? el.parentElement : el;
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    while (node) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0.5) {
        bg = c;
        break;
      }
      node = node.parentElement;
    }
    if (!fg) return 0;
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  }, which);
}

/** True when the page scrolls sideways (WCAG 1.4.10 reflow). */
export async function overflowsSideways(page: Page): Promise<boolean> {
  return page.locator("html").evaluate((html: any) => html.scrollWidth > html.clientWidth + 1);
}

/** True when the page itself scrolls up and down (the notebook workspace should not). */
export async function scrollsVertically(page: Page): Promise<boolean> {
  return page.locator("html").evaluate((html: any) => html.scrollHeight > html.clientHeight + 1);
}

/** Adds the Federalist text as a pasted source and waits for it to be ready. */
export async function pasteSource(page: Page) {
  await page.getByRole("button", { name: "Add source" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a source" });
  await dialog.getByRole("radio", { name: "Paste text" }).check();
  await dialog.getByRole("textbox", { name: "Text" }).fill(TEXT);
  await dialog.getByRole("textbox", { name: "Title" }).fill("Madison notes");
  await dialog.getByRole("button", { name: "Add source" }).click();
  await expect(page.getByText("Ready").first()).toBeVisible({ timeout: 20_000 });
}
