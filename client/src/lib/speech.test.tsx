import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadAloud } from "../components/ReadAloud";
import { reader, sentences } from "./speech";

class Utterance {
  lang = "";
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

let spoken: Utterance[] = [];
const synth = { speak: vi.fn((u: Utterance) => spoken.push(u)), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn() };

beforeEach(() => {
  spoken = [];
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  Object.values(synth).forEach((f) => f.mockClear());
});
afterEach(() => {
  reader.stop();
  vi.unstubAllGlobals();
  delete (window as { speechSynthesis?: unknown }).speechSynthesis;
});

describe("Read aloud", () => {
  it("splits text into sentences, and cuts a long one", () => {
    expect(sentences("One. Two? Three!\nFour")).toEqual(["One.", "Two?", "Three!", "Four"]);
    const long = sentences(`${"word ".repeat(80)}end.`);
    expect(long.length).toBeGreaterThan(1);
    expect(long.every((s) => s.length <= 240)).toBe(true);
  });

  it("queues a sentence per utterance; Pause, Resume and Stop; stops when it goes away", async () => {
    const view = render(<ReadAloud text={() => "First sentence. Second sentence."} lang="it" what="the summary" />);
    const button = screen.getByRole("button", { name: "Read aloud: the summary" });
    expect(button.getAttribute("title")).toContain("device's own voice");
    await userEvent.click(button);
    expect(spoken.map((u) => u.text)).toEqual(["First sentence.", "Second sentence."]);
    expect(spoken[0]?.lang).toBe("it");
    await userEvent.click(screen.getByRole("button", { name: "Pause: the summary" }));
    expect(synth.pause).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Resume: the summary" }));
    expect(synth.resume).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Stop reading: the summary" }));
    expect(synth.cancel).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Read aloud: the summary" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Read aloud: the summary" }));
    synth.cancel.mockClear();
    view.unmount();
    expect(synth.cancel).toHaveBeenCalled();
  });

  it("goes back to Read aloud when the last sentence ends", async () => {
    render(<ReadAloud text={() => "Only one."} what="it" />);
    await userEvent.click(screen.getByRole("button", { name: "Read aloud: it" }));
    act(() => spoken.at(-1)?.onend?.());
    expect(screen.getByRole("button", { name: "Read aloud: it" })).toBeTruthy();
  });

  it("is not shown where the browser cannot speak", () => {
    delete (window as { speechSynthesis?: unknown }).speechSynthesis;
    render(<ReadAloud text={() => "x"} what="it" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
