import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Splitter } from "./Splitter";

function setup(side: "left" | "right", value = 300, collapsed = false) {
  const onChange = vi.fn();
  const onToggle = vi.fn();
  const onReset = vi.fn();
  render(<Splitter side={side} label="Resize sources" controls="pane-sources" value={value} min={220} max={520} collapsed={collapsed} onChange={onChange} onToggle={onToggle} onReset={onReset} />);
  return { handle: screen.getByRole("separator", { name: "Resize sources" }), onChange, onToggle, onReset };
}

describe("Splitter", () => {
  it("is a focusable window splitter with its value and limits", () => {
    const { handle } = setup("left");
    expect(handle.getAttribute("tabindex")).toBe("0");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    expect(handle.getAttribute("aria-valuemin")).toBe("220");
    expect(handle.getAttribute("aria-valuemax")).toBe("520");
    expect(handle.getAttribute("aria-controls")).toBe("pane-sources");
  });

  it("moves with the arrow keys, 24 px a press, in the direction of the arrow", () => {
    const left = setup("left");
    fireEvent.keyDown(left.handle, { key: "ArrowRight" });
    expect(left.onChange).toHaveBeenLastCalledWith(324);
    fireEvent.keyDown(left.handle, { key: "ArrowLeft" });
    expect(left.onChange).toHaveBeenLastCalledWith(276);
  });

  it("widens the right-hand pane when it moves left", () => {
    const right = setup("right");
    fireEvent.keyDown(right.handle, { key: "ArrowLeft" });
    expect(right.onChange).toHaveBeenLastCalledWith(324);
  });

  it("clamps to the limits, and Home and End go to them", () => {
    const { handle, onChange } = setup("left", 510);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(520);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(220);
    fireEvent.keyDown(handle, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(520);
  });

  it("collapses and restores with Enter, and resets on double-click", () => {
    const { handle, onToggle, onReset } = setup("left");
    fireEvent.keyDown(handle, { key: "Enter" });
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(handle);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("says when its pane is collapsed and ignores the arrows then", () => {
    const { handle, onChange } = setup("left", 300, true);
    expect(handle.getAttribute("aria-valuetext")).toBe("Collapsed");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
