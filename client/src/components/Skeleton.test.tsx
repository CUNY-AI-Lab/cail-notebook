import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Skeleton, SKELETON_DELAY_MS } from "./Skeleton";

afterEach(() => {
  vi.useRealTimers();
});

describe("Skeleton", () => {
  it("says what is loading at once, and shows its shapes only if loading takes longer than 150 ms", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { container } = render(
      <Skeleton label="Loading the sources">
        <span className="skeleton" />
      </Skeleton>,
    );
    const group = screen.getByRole("group", { name: "Loading the sources" });
    expect(group.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Loading the sources…");
    expect(container.querySelector(".skeleton")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SKELETON_DELAY_MS - 1);
    });
    expect(container.querySelector(".skeleton")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(container.querySelector(".skeleton-shapes")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector(".skeleton")).toBeTruthy();
  });
});
