// Read aloud with the browser's own Web Speech API (decision 5): no hosted voice, nothing leaves the
// device. One reading at a time for the whole page. Text is queued a sentence per utterance, since
// Chromium stops long single utterances early. It never starts by itself.

export type SpeechState = "idle" | "speaking" | "paused";

export const speechSupported = (): boolean => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/** Sentences of at most about 240 characters (a long one is cut at a comma or a space). */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const block of text.split(/\n+/u)) {
    const parts = block.match(/[^.!?。！？]+[.!?。！？]*["”’)\]]*\s*/gu) ?? [];
    for (const raw of parts) {
      let rest = raw.trim();
      while (rest.length > 240) {
        const cut = Math.max(rest.lastIndexOf(", ", 240), rest.lastIndexOf(" ", 240));
        const at = cut > 40 ? cut + 1 : 240;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) out.push(rest);
    }
  }
  return out;
}

type Listener = () => void;

class Reader {
  state: SpeechState = "idle";
  /** Which control started the reading now under way. */
  owner: string | null = null;
  private listeners = new Set<Listener>();
  private run = 0;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(state: SpeechState, owner: string | null) {
    this.state = state;
    this.owner = owner;
    for (const listener of this.listeners) listener();
  }

  speak(owner: string, text: string, lang: string | null): void {
    if (!speechSupported()) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const run = ++this.run;
    const queue = sentences(text);
    if (!queue.length) return this.set("idle", null);
    queue.forEach((sentence, i) => {
      const utterance = new SpeechSynthesisUtterance(sentence);
      if (lang) utterance.lang = lang;
      if (i === queue.length - 1) utterance.onend = () => run === this.run && this.set("idle", null);
      utterance.onerror = () => run === this.run && this.set("idle", null);
      synth.speak(utterance);
    });
    this.set("speaking", owner);
  }

  pause(): void {
    if (this.state !== "speaking") return;
    window.speechSynthesis.pause();
    this.set("paused", this.owner);
  }

  resume(): void {
    if (this.state !== "paused") return;
    window.speechSynthesis.resume();
    this.set("speaking", this.owner);
  }

  stop(owner?: string): void {
    if (owner !== undefined && owner !== this.owner) return;
    if (this.state === "idle") return;
    this.run++;
    if (speechSupported()) window.speechSynthesis.cancel();
    this.set("idle", null);
  }
}

export const reader = new Reader();

if (typeof window !== "undefined") window.addEventListener("pagehide", () => reader.stop());
