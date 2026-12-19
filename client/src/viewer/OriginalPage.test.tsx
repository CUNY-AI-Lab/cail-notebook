import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const items = [
  { str: "Heading of the page", hasEOL: true, box: [10, 10, 200, 24] as [number, number, number, number] },
  { str: "The committee met each night and kept a careful record", hasEOL: true, box: [10, 40, 400, 54] as [number, number, number, number] },
  { str: "of every vote that was taken during the long strike.", hasEOL: true, box: [10, 60, 380, 74] as [number, number, number, number] },
];

vi.mock("../ingest/pdf", () => ({
  openPdf: async () => ({ numPages: 3 }),
  renderPage: async () => undefined,
  pageTextItems: async (_doc: unknown, n: number) => ({ items: n === 2 ? items : [], width: 1000, height: 1400 }),
}));
vi.mock("../api/endpoints", () => ({ endpoints: { getOriginal: async () => new ArrayBuffer(8) } }));

const { OriginalPage } = await import("./OriginalPage");

describe("the original page", () => {
  it("marks the cited passage and says so; the drawing's name says it is marked", async () => {
    render(<OriginalPage notebookId="nb-a" sourceId="s-1" pageIndex={1} pageLabel="2" passage="The committee met each night and kept a careful record of every vote that was taken during the long strike." />);
    expect(await screen.findByText("Original page 2 of 3. The cited passage is marked on this page.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Original page 2 of the PDF, with the cited passage marked" })).toBeTruthy();
    const marks = document.querySelectorAll(".page-mark");
    expect(marks).toHaveLength(2);
    expect(marks[0]?.getAttribute("aria-hidden")).toBe("true");
    expect((marks[0] as HTMLElement).style.top).toBe(`${(40 / 1400) * 100}%`);
  });

  it("says when the passage could not be marked (a scanned page has no text)", async () => {
    render(<OriginalPage notebookId="nb-b" sourceId="s-1" pageIndex={0} pageLabel="1" passage="A passage that a scanned page cannot show as text at all." />);
    expect(await screen.findByText("Original page 1 of 3. Showing the page; the passage could not be marked on it.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Original page 1 of the PDF" })).toBeTruthy();
    expect(document.querySelectorAll(".page-mark")).toHaveLength(0);
  });

  it("with no cited passage, shows the page and says nothing about marking", async () => {
    render(<OriginalPage notebookId="nb-c" sourceId="s-1" pageIndex={0} pageLabel={null} />);
    expect(await screen.findByText("Original page 1 of 3.")).toBeTruthy();
  });
});
