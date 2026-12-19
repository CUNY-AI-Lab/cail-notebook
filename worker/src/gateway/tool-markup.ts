// Some models write a tool call as text instead of returning it as a structured call: DeepSeek's
// DSML markup (`<｜DSML｜ invoke name="search">…`) reached people as an "answer" in December 2026.
// Answers no longer offer tools (BUILD-PLAN-4 phase 1), so this is a guard: it keeps any such markup
// out of what is shown, and can still read it as calls. It accepts what vLLM's and SGLang's DeepSeek
// parsers accept (V3.2 `function_calls`, V4 `tool_calls`, V4.1 ` calls` wrappers; full-width, ASCII
// and doubled bars; a missing `string` attribute; a bare JSON body; a self-closing invoke; an
// unclosed parameter; an invoke with no wrapper).
import type { ToolCall } from "./client";

const BAR = "[|\\uFF5C]{1,2}";
const TAG = (name: string) => `<\\s{0,8}${BAR}\\s{0,8}DSML\\s{0,8}${BAR}\\s{0,8}${name}`;
const CLOSE = (name: string) => `<\\s{0,8}/\\s{0,8}${BAR}\\s{0,8}DSML\\s{0,8}${BAR}\\s{0,8}${name}\\s{0,8}>`;
// Whitespace runs are bounded: unbounded `\\s*` on both sides of `/?` made a long run of spaces quadratic.
const OPEN = new RegExp(`<[\\s/]{0,8}${BAR}\\s{0,8}DSML\\s{0,8}${BAR}`, "u");
const INVOKE_OPEN = new RegExp(`${TAG("invoke")}\\s+name\\s*=\\s*"([^"<>]{1,64})"[^>]*?(/)?\\s*>`, "gu");
const INVOKE_END = new RegExp(`${CLOSE("invoke")}|${TAG("invoke")}\\b|<\\s*/\\s*${BAR}\\s*DSML\\s*${BAR}\\s*(?:function_calls|tool_calls|toolcalls|calls|tool)\\s*>`, "u");
const PARAM_OPEN = new RegExp(`${TAG("parameter")}\\s+name\\s*=\\s*"([^"<>]{1,64})"(?:\\s+string\\s*=\\s*"(true|false)")?[^>]*>`, "gu");
const PARAM_END = new RegExp(`${CLOSE("parameter")}|${TAG("parameter")}\\b`, "u");
/** A trailing fragment that could still grow into the opening of the markup. */
const PARTIAL = /^<[\s/]{0,8}(?:[|\uFF5C]{1,2}\s{0,8}(?:D(?:S(?:M(?:L\s{0,8}(?:[|\uFF5C]{1,2})?)?)?)?)?)?$/u;
/** Held text longer than this cannot become the opening of the markup, so it is released. */
const MAX_HELD = 32;
const NAME = /^[A-Za-z_][\w-]{0,63}$/u;

export function hasToolMarkup(text: string): boolean {
  return OPEN.test(text);
}

/** The text before any tool markup. */
export function withoutToolMarkup(text: string): string {
  const at = text.search(OPEN);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

function untilFirst(text: string, end: RegExp): { body: string; rest: number } {
  const m = end.exec(text);
  return m ? { body: text.slice(0, m.index), rest: m.index } : { body: text, rest: text.length };
}

function valueOf(raw: string, string: string | undefined): unknown {
  const value = raw.trim();
  if (string === "true") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Tool calls written as DSML markup, as structured calls (at most eight). */
export function markupToolCalls(text: string): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const invoke of text.matchAll(INVOKE_OPEN)) {
    const name = invoke[1]!.trim();
    if (!NAME.test(name)) continue;
    const after = (invoke.index ?? 0) + invoke[0].length;
    const body = invoke[2] ? "" : untilFirst(text.slice(after), INVOKE_END).body;
    let args: Record<string, unknown> = {};
    const params = [...body.matchAll(PARAM_OPEN)];
    if (params.length) {
      for (const param of params) {
        const start = (param.index ?? 0) + param[0].length;
        args[param[1]!.trim()] = valueOf(untilFirst(body.slice(start), PARAM_END).body, param[2]);
      }
    } else if (body.trim().startsWith("{")) {
      // A bare JSON object as the invoke's body.
      const parsed = valueOf(body, undefined);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    }
    calls.push({ id: `markup_${calls.length + 1}`, type: "function", function: { name, arguments: JSON.stringify(args).slice(0, 20_000) } });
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
    if (lt >= 0 && all.length - lt <= MAX_HELD && PARTIAL.test(all.slice(lt))) {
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
