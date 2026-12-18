import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS, useUndo } from "./UndoBar";

function Harness({ commit, leave, undo }: { commit: () => Promise<void>; leave: () => void; undo: () => void }) {
  const { offer, bar } = useUndo();
  return (
    <>
      <button type="button" onClick={() => offer({ key: "s1", message: "Removed “Interview”.", undo, commit, leave })}>
        Remove
      </button>
      {bar}
    </>
  );
}

describe("Undo bar", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const calls = { commit: vi.fn(async () => undefined), leave: vi.fn(), undo: vi.fn() };
    const user = { click: async (el: HTMLElement) => act(() => void fireEvent.click(el)) };
    render(<Harness {...calls} />);
    return { ...calls, user };
  };

  it("sends the delete only when the bar goes away", async () => {
    const { commit, user } = setup();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("status").textContent).toContain("Removed “Interview”.");
    act(() => vi.advanceTimersByTime(UNDO_MS - 100));
    expect(commit).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("Undo puts it back and nothing is sent", async () => {
    const { commit, undo, user } = setup();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(UNDO_MS * 2));
    expect(commit).not.toHaveBeenCalled();
  });

  it("stays while it has focus (WCAG 2.2.1), then goes", async () => {
    const { commit, user } = setup();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    act(() => screen.getByRole("button", { name: "Undo" }).focus());
    act(() => vi.advanceTimersByTime(UNDO_MS * 2));
    expect(commit).not.toHaveBeenCalled();
    act(() => screen.getByRole("button", { name: "Remove" }).focus());
    act(() => vi.advanceTimersByTime(UNDO_MS));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("sends the delete with keepalive when the page is hidden, and only once", async () => {
    const { commit, leave, user } = setup();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(leave).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(UNDO_MS * 2));
    expect(commit).not.toHaveBeenCalled();
  });
});
