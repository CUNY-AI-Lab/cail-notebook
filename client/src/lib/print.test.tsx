import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrintHost, printItem } from "./print";

afterEach(() => vi.unstubAllGlobals());

describe("Print", () => {
  it("shows only the item while printing: the class is set, then cleared after printing", () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    render(<PrintHost />);
    act(() => printItem(<h1>Flashcards</h1>));
    expect(print).toHaveBeenCalledTimes(1);
    expect(document.body.classList.contains("printing")).toBe(true);
    expect(document.querySelector(".print-sheet h1")?.textContent).toBe("Flashcards");
    act(() => {
      window.dispatchEvent(new Event("afterprint"));
    });
    expect(document.body.classList.contains("printing")).toBe(false);
    expect(document.querySelector(".print-sheet")).toBeNull();
  });
});
