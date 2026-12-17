import { describe, expect, it } from "vitest";
import { validPages } from "../../../worker/src/passages";
import { parseMediaToolsJson, parseSrt, parseTime, parseVtt, timestamp, transcriptToText } from "./transcripts";

const SRT = `1
00:00:01,000 --> 00:00:04,000
Welcome to the <i>seminar</i>.

2
00:00:04,500 --> 00:00:07,000
Today we read
two chapters.

3
00:01:10,000 --> 00:01:12,000
After a minute, a new block.
`;

const VTT = `WEBVTT
Kind: captions

NOTE This is a comment

intro
00:00:01.000 --> 00:00:03.000 align:start
<v Ana>Hello everyone.

00:00:03.500 --> 00:00:05.000
<c.yellow>Second</c> cue.
`;

describe("time", () => {
  it("parses and prints timestamps", () => {
    expect(parseTime("01:02:03,500")).toBe(3723.5);
    expect(parseTime("02:03.5")).toBe(123.5);
    expect(parseTime(12)).toBe(12);
    expect(parseTime("12.25")).toBe(12.25);
    expect(parseTime("nonsense")).toBeNull();
    expect(timestamp(3723.9)).toBe("01:02:03");
  });
});

describe("SRT", () => {
  it("strips indexes, timings and tags and keeps cue text", () => {
    const cues = parseSrt(SRT);
    expect(cues.map((c) => c.text)).toEqual(["Welcome to the seminar.", "Today we read two chapters.", "After a minute, a new block."]);
    expect(cues[1]?.start).toBe(4.5);
  });

  it("groups cues into timed paragraphs labelled with their start", () => {
    const { text, pages } = transcriptToText(parseSrt(SRT));
    expect(text).toBe("[00:00:01] Welcome to the seminar. Today we read two chapters.\n\n[00:01:10] After a minute, a new block.");
    expect(pages.map((p) => p[2])).toEqual(["00:00:01", "00:01:10"]);
    expect(validPages(pages, text.length)).toBe(true);
    expect(text.slice(pages[1]![0], pages[1]![1])).toBe("[00:01:10] After a minute, a new block.");
  });
});

describe("VTT", () => {
  it("skips the header and notes, reads voices as speakers", () => {
    const cues = parseVtt(VTT);
    expect(cues).toEqual([
      { start: 1, end: 3, text: "Hello everyone.", speaker: "Ana" },
      { start: 3.5, end: 5, text: "Second cue." },
    ]);
    const { text } = transcriptToText(cues);
    expect(text).toBe("[00:00:01] Ana: Hello everyone.\n\n[00:00:03] Second cue.");
  });
});

describe("Media Tools JSON", () => {
  it("reads {segments} with speakers", () => {
    const cues = parseMediaToolsJson(JSON.stringify({ segments: [{ start: 0, end: 2, text: " Hi there. ", speaker: "SPEAKER_00" }, { start: 2, end: 4, text: "Hello.", speaker: "SPEAKER_01" }, { start: 4.2, end: 6, text: "How are you?", speaker: "SPEAKER_01" }] }));
    const { text, pages } = transcriptToText(cues);
    expect(text).toBe("[00:00:00] SPEAKER_00: Hi there.\n\n[00:00:02] SPEAKER_01: Hello. How are you?");
    expect(validPages(pages, text.length)).toBe(true);
  });

  it("reads an array of {segments} objects and a bare segment array", () => {
    const parts = [{ segments: [{ start: 0, end: 1, text: "One." }] }, { segments: [{ start: 65, end: 66, text: "Two." }] }];
    expect(transcriptToText(parseMediaToolsJson(JSON.stringify(parts))).text).toBe("[00:00:00] One.\n\n[00:01:05] Two.");
    expect(parseMediaToolsJson(JSON.stringify([{ start: "00:00:05", text: "Three." }]))).toEqual([{ start: 5, end: 5, text: "Three." }]);
  });

  it("explains a file with no segments", () => {
    expect(() => parseMediaToolsJson("{}")).toThrow(/No transcript segments/u);
    expect(() => parseMediaToolsJson("not json")).toThrow(/could not be read/u);
  });
});
