import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AnswerView } from "./AnswerView";

describe("AnswerView while streaming", () => {
  it("never re-creates text already on screen: earlier paragraphs and the growing one keep their nodes", () => {
    const noop = () => undefined;
    const { container, rerender } = render(<AnswerView content={"First paragraph.\n\nSecond"} citations={[]} onCite={noop} streaming />);
    const first = container.querySelector("p")!;
    const growing = container.querySelectorAll("p")[1]!.firstChild;
    rerender(<AnswerView content={"First paragraph.\n\nSecond paragraph grows."} citations={[]} onCite={noop} streaming />);
    expect(container.querySelector("p")).toBe(first);
    expect(container.querySelectorAll("p")[1]!.firstChild).toBe(growing);
    expect(container.textContent).toContain("Second paragraph grows.");
    // When the answer is stored, the same nodes stay.
    rerender(<AnswerView content={"First paragraph.\n\nSecond paragraph grows."} citations={[]} onCite={noop} />);
    expect(container.querySelector("p")).toBe(first);
  });
});
