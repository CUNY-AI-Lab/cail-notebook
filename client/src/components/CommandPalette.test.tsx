import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotebookSummary } from "../../../shared/types";
import { useCommands, type Command } from "../lib/commands";
import { forgetNotebook, rememberNotebooks } from "../lib/notebookCache";
import { CommandPalette } from "./CommandPalette";

const nb = (id: string, title: string): NotebookSummary => ({
  id, title, source_count: 0, passage_count: 0, stored_bytes: 0, created_at: 0, last_active_at: 0, delete_after: 0, role: "owner", member_count: 0, owner_name: null,
});

function Provider({ commands }: { commands: Command[] }) {
  useCommands("test", () => commands);
  return null;
}

beforeEach(() => {
  history.replaceState(null, "", "/notebook/n/nb-1");
  rememberNotebooks([nb("nb-1", "HIST 210"), nb("nb-2", "ENGL 120 poems")]);
});
afterEach(() => {
  forgetNotebook("nb-1");
  forgetNotebook("nb-2");
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/notebook/");
});

describe("Go to… (command palette)", () => {
  it("opens with Ctrl K, filters as you type, moves with the arrows and runs the choice with Enter", async () => {
    const summary = vi.fn();
    const quiz = vi.fn();
    render(
      <>
        <button type="button">Before</button>
        <CommandPalette />
        <Provider commands={[
          { id: "make:summary", label: "Make a summary", group: "Study aid", icon: "k-summary", run: summary },
          { id: "make:quiz", label: "Make a quiz", group: "Study aid", icon: "k-quiz", run: quiz },
        ]} />
      </>,
    );
    const before = screen.getByRole("button", { name: "Before" });
    before.focus();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const box = await screen.findByRole("combobox", { name: "Go to a notebook, a source or an action" });
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole("dialog").getAttribute("aria-labelledby")).toBeTruthy();
    // Every command, then the other notebooks; never the one open now.
    const names = screen.getAllByRole("option").map((o) => o.textContent);
    expect(names).toEqual(["Make a summary, Study aid", "Make a quiz, Study aid", "ENGL 120 poems, Notebook"]);

    await userEvent.type(box, "make");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    const first = screen.getAllByRole("option")[0]!;
    expect(box.getAttribute("aria-activedescendant")).toBe(first.id);
    expect(first.getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{ArrowDown}");
    const second = screen.getAllByRole("option")[1]!;
    expect(box.getAttribute("aria-activedescendant")).toBe(second.id);
    await userEvent.keyboard("{ArrowDown}");
    expect(box.getAttribute("aria-activedescendant")).toBe(first.id);
    await userEvent.keyboard("{ArrowUp}{Enter}");
    await waitFor(() => expect(quiz).toHaveBeenCalledTimes(1));
    expect(summary).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it("the Go to… button opens it too; Escape closes it and focus goes back to the button; no match says so", async () => {
    render(<CommandPalette />);
    const button = screen.getByRole("button", { name: /Go to…/u });
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    await userEvent.click(button);
    const box = await screen.findByRole("combobox");
    await userEvent.type(box, "zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Nothing matches “zzz”.")).toBeTruthy();
    expect(box.getAttribute("aria-activedescendant")).toBeNull();
    await act(async () => {
      screen.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("a notebook is opened by choosing it", async () => {
    render(<CommandPalette />);
    fireEvent.keyDown(document, { key: "K", metaKey: true });
    const box = await screen.findByRole("combobox");
    await userEvent.type(box, "poems{Enter}");
    await waitFor(() => expect(location.pathname).toBe("/notebook/n/nb-2"));
  });
});
