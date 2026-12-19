import { describe, expect, it } from "vitest";
import { askText, passageAt, quote, readSelection, selectionNote } from "./selection";

describe("reader selection", () => {
  it("maps an offset to the passage it falls in, or the one before", () => {
    const w = { passages: [{ seq: 2, start: 0, end: 10 }, { seq: 3, start: 10, end: 20 }] };
    expect(passageAt(w, 0)).toBe(2);
    expect(passageAt(w, 15)).toBe(3);
    expect(passageAt(w, 25)).toBe(3);
  });

  it("quotes every line, and cuts a long selection for the question box", () => {
    expect(quote("a\nb")).toBe("> a\n> b");
    const long = askText("x".repeat(700));
    expect(long.startsWith("> ")).toBe(true);
    expect(long.endsWith("…\n\n")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(2 + 600 + 2);
  });

  it("titles a note with the first 60 characters and ends it with the passage ID", () => {
    const note = selectionNote("word ".repeat(30), 3, 7);
    expect(note.title.length).toBeLessThanOrEqual(60);
    expect(note.body.endsWith("\n\n[S3.7]")).toBe(true);
  });

  it("reads a selection inside the reader without the screen-reader words, at the right passage", () => {
    document.body.innerHTML = `<div id="root"><div data-start="100"><span>Before. </span><mark><span class="sr-only">Cited passage: </span>The river.</mark><span> After it.</span></div></div><p id="out">Outside</p>`;
    const root = document.getElementById("root")!;
    const w = { passages: [{ seq: 1, start: 100, end: 108 }, { seq: 2, start: 108, end: 118 }, { seq: 3, start: 118, end: 130 }] };
    const markText = root.querySelector("mark")!.lastChild!;
    const range = document.createRange();
    range.setStart(markText, 0);
    range.setEnd(markText, 5);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    expect(readSelection(root, w)).toEqual({ text: "The r", seq: 2 });
    const outside = document.createRange();
    outside.selectNodeContents(document.getElementById("out")!);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(outside);
    expect(readSelection(root, w)).toBeNull();
  });
});
