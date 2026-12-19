// Transcript files (SRT, WebVTT, Media Tools JSON) to text and a page map (pure). Cues are grouped
// into blocks of about a minute (a new block also starts when the speaker changes); each block is a
// paragraph "[12:34] Speaker: text" (hours only past the first) and a "page" labelled with its start time, so citations
// show where in the recording a passage is.
import type { PageRange } from "./pageMap";

export interface Cue {
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

const BLOCK_SECONDS = 60;

/** A time as a transcript shows it: "0:05", "12:34", "1:02:03". */
export function timestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** "01:02:03,500", "01:02:03.500", "02:03.5" or a number of seconds → seconds. */
export function parseTime(value: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  const text = value.trim().replace(",", ".");
  if (/^\d+(\.\d+)?$/u.test(text)) return Number(text);
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/u.exec(text);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

const ARROW = /^\s*(\S+)\s+-->\s+(\S+)/u;

function cleanCueText(lines: string[]): string {
  return lines
    .join(" ")
    .replace(/<[^>]*>/gu, "") // VTT voice/class tags and SRT <i>/<b>
    .replace(/\{\\[^}]*\}/gu, "") // SSA-style override tags some SRT files carry
    .replace(/\s+/gu, " ")
    .trim();
}

/** Cue blocks are separated by blank lines; a block's timing line holds "-->". */
function parseCueBlocks(text: string, vtt: boolean): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/^\ufeff/u, "").replace(/\r\n?/gu, "\n").split(/\n{2,}/u);
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line.trim() !== "");
    const timing = lines.findIndex((line) => ARROW.test(line));
    if (timing < 0) continue; // WEBVTT header, NOTE, STYLE, REGION blocks, stray text
    const match = ARROW.exec(lines[timing] as string);
    const start = parseTime(match?.[1] ?? "");
    const end = parseTime(match?.[2] ?? "");
    if (start === null) continue;
    let speaker: string | undefined;
    const body = lines.slice(timing + 1);
    if (vtt) {
      const voice = /^<v(?:\.[^\s>]*)?\s+([^>]+)>/u.exec(body[0] ?? "");
      if (voice?.[1]) speaker = voice[1].trim();
    }
    const cueText = cleanCueText(body);
    if (!cueText) continue;
    cues.push({ start, end: end ?? start, text: cueText, ...(speaker ? { speaker } : {}) });
  }
  return cues;
}

export function parseSrt(text: string): Cue[] {
  return parseCueBlocks(text, false);
}

export function parseVtt(text: string): Cue[] {
  return parseCueBlocks(text, true);
}

/** Media Tools JSON: {segments:[{start,end,text,speaker?}]}, an array of those, or a bare segment array. */
export function parseMediaToolsJson(text: string): Cue[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This JSON file could not be read.");
  }
  const segments: unknown[] = [];
  const collect = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (Array.isArray(record.segments)) record.segments.forEach((s) => segments.push(s));
      else if ("text" in record) segments.push(record);
    }
  };
  collect(data);
  const cues: Cue[] = [];
  for (const segment of segments) {
    if (!segment || typeof segment !== "object") continue;
    const s = segment as Record<string, unknown>;
    const body = typeof s.text === "string" ? s.text.replace(/\s+/gu, " ").trim() : "";
    const start = typeof s.start === "number" || typeof s.start === "string" ? parseTime(s.start) : null;
    if (!body || start === null) continue;
    const end = typeof s.end === "number" || typeof s.end === "string" ? parseTime(s.end) : null;
    const speaker = typeof s.speaker === "string" && s.speaker.trim() ? s.speaker.trim().slice(0, 80) : undefined;
    cues.push({ start, end: end ?? start, text: body, ...(speaker ? { speaker } : {}) });
  }
  if (!cues.length) throw new Error("No transcript segments were found in this JSON file. Media Tools transcripts have a list of segments with start times and text.");
  return cues;
}

/** Groups cues into timed paragraphs and builds the page map. */
export function transcriptToText(cues: Cue[]): { text: string; pages: PageRange[] } {
  const blocks: Array<{ start: number; speaker: string | undefined; parts: string[] }> = [];
  for (const cue of cues) {
    const current = blocks[blocks.length - 1];
    if (current && cue.speaker === current.speaker && cue.start - current.start < BLOCK_SECONDS) current.parts.push(cue.text);
    else blocks.push({ start: cue.start, speaker: cue.speaker, parts: [cue.text] });
  }
  let text = "";
  const pages: PageRange[] = [];
  for (const block of blocks) {
    if (text) text += "\n\n";
    const start = text.length;
    const label = timestamp(block.start);
    text += `[${label}] ${block.speaker ? `${block.speaker}: ` : ""}${block.parts.join(" ")}`;
    // Labels must rise with the text; equal timestamps in a row stay as separate ranges.
    pages.push([start, text.length, label]);
  }
  return { text, pages: pages.length > 10_000 ? [] : pages };
}
