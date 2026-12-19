// Some models write a tool call as text instead of returning it as a structured call: DeepSeek's
// DSML markup (`<｜DSML｜ invoke name="search">…`) reached people as an "answer" in December 2026.
// These helpers recognise that markup, turn it into calls in a tool round, and keep it out of answers.
import type { ToolCall } from "./client";

const BAR = "[|\\uFF5C]";
const OPEN = new RegExp(`<\\s*/?\\s*${BAR}\\s*DSML\\s*${BAR}`, "u");
const INVOKE = new RegExp(`<\\s*${BAR}\\s*DSML\\s*${BAR}\\s*invoke\\s+name="([A-Za-z_][\\w-]{0,63})"\\s*>([\\s\\S]*?)<\\s*/\\s*${BAR}\\s*DSML\\s*${BAR}\\s*invoke\\s*>`, "gu");
const PARAM = new RegExp(`<\\s*${BAR}\\s*DSML\\s*${BAR}\\s*parameter\\s+name="([A-Za-z_]\\w{0,63})"(?:\\s+string="(true|false)")?\\s*>([\\s\\S]*?)<\\s*/\\s*${BAR}\\s*DSML\\s*${BAR}\\s*parameter\\s*>`, "gu");
/** A trailing fragment that could still grow into the opening of the markup. */
const PARTIAL = /^<\s*(?:\/\s*)?(?:[|\uFF5C]\s*(?:D(?:S(?:M(?:L\s*(?:[|\uFF5C])?)?)?)?)?)?$/u;

export function hasToolMarkup(text: string): boolean {
  return OPEN.test(text);
}

/** The text before any tool markup. */
export function withoutToolMarkup(text: string): string {
  const at = text.search(OPEN);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

/** Tool calls written as DSML markup, as structured calls (at most eight). */
export function markupToolCalls(text: string): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const invoke of text.matchAll(INVOKE)) {
    const args: Record<string, unknown> = {};
    for (const param of (invoke[2] ?? "").matchAll(PARAM)) {
      const raw = (param[3] ?? "").trim();
      if (param[2] === "false") {
        try {
          args[param[1]!] = JSON.parse(raw);
        } catch {
          args[param[1]!] = raw;
        }
      } else args[param[1]!] = raw;
    }
    calls.push({ id: `markup_${calls.length + 1}`, type: "function", function: { name: invoke[1]!, arguments: JSON.stringify(args).slice(0, 20_000) } });
    if (calls.length >= 8) break;
  }
  return calls;
}

/**
 * Passes streamed text through, holding back a trailing "<…" that could still become tool markup.
 * Once markup appears, it and everything after it is dropped, and `tripped` is set.
 */
export class MarkupGuard {
  private held = "";
  tripped = false;

  push(text: string): string {
    if (this.tripped) return "";
    const all = this.held + text;
    this.held = "";
    const at = all.search(OPEN);
    if (at >= 0) {
      this.tripped = true;
      return all.slice(0, at);
    }
    const lt = all.lastIndexOf("<");
    if (lt >= 0 && PARTIAL.test(all.slice(lt))) {
      this.held = all.slice(lt);
      return all.slice(0, lt);
    }
    return all;
  }

  flush(): string {
    const rest = this.tripped ? "" : this.held;
    this.held = "";
    return rest;
  }
}
