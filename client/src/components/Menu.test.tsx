import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Menu } from "./Menu";

function setup() {
  const rename = vi.fn();
  const remove = vi.fn();
  render(
    <>
      <Menu label="Actions for S1" items={[{ label: "Rename", onSelect: rename }, { label: "Open the web page", onSelect: () => undefined }, { label: "Remove", onSelect: remove, danger: true }]} />
      <button type="button">After</button>
    </>,
  );
  const button = screen.getByRole("button", { name: "Actions for S1" });
  return { button, rename, remove };
}

describe("Menu", () => {
  it("is a menu button: it opens on Enter and focuses the first item", async () => {
    const { button } = setup();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Actions for S1" });
    expect(button.getAttribute("aria-controls")).toBe(menu.id);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rename" }));
  });

  it("moves with the arrow keys, wraps, and goes to the ends with Home and End", async () => {
    const { button } = setup();
    button.focus();
    await userEvent.keyboard("{Enter}");
    const item = (name: string) => screen.getByRole("menuitem", { name });
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Open the web page"));
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(item("Rename"));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(item("Remove"));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(item("Rename"));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(item("Remove"));
  });

  it("ArrowUp on the button opens it at the last item", async () => {
    const { button } = setup();
    button.focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Remove" }));
  });

  it("Escape closes it and returns focus to the button", async () => {
    const { button } = setup();
    await userEvent.click(button);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("Tab closes it", async () => {
    const { button } = setup();
    await userEvent.click(button);
    await userEvent.tab();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("choosing an item runs it, closes the menu and returns focus to the button", async () => {
    const { button, remove } = setup();
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
