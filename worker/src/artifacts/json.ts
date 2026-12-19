// Tolerant reading of JSON written by a model (BUILD-PLAN-4 phase 2). The repairs follow PaperQA2's
// llm_parse_json: drop reasoning tags and code fences, take the outermost object, remove trailing
// commas and escape raw control characters inside strings. A reply cut off by the output limit is
// closed at its last complete value, so the items before the cut can still be used.

/** The text a model's JSON reply most likely is: no reasoning block, no fence, from the first "{". */
function body(content: string): string {
  let text = content.replace(/<think>[\s\S]*?<\/think>/gu, "").replace(/^\s*<think>[\s\S]*$/u, "").trim();
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)(?:```|$)/u.exec(text);
  if (fence && fence[1]?.includes("{")) text = fence[1];
  const start = text.indexOf("{");
  return start >= 0 ? text.slice(start) : text;
}

/** Trailing commas removed and control characters inside strings escaped; nothing else changed. */
export function repairJson(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\t" ? "\\t" : ch === "\r" ? "\\r" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === ",") {
      // A comma followed only by whitespace and a closing bracket is dropped.
      let j = i + 1;
      while (j < text.length && /\s/u.test(text[j]!)) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** The JSON object in a model's reply, or undefined when it cannot be read whole. */
export function readModelJson(content: string): unknown {
  const text = body(content);
  for (const candidate of [text, text.slice(0, text.lastIndexOf("}") + 1)]) {
    if (!candidate) continue;
    const plain = tryParse(candidate);
    if (plain.ok) return plain.value;
    const repaired = tryParse(repairJson(candidate));
    if (repaired.ok) return repaired.value;
  }
  return undefined;
}

/**
 * Ways to close a reply that stops part-way, from the most kept to the least: each ends at a value
 * that was complete (a closing "}" or "]"), with the brackets still open closed after it.
 */
export function* closedPrefixes(content: string): Generator<unknown> {
  const text = repairJson(body(content));
  const cuts: Array<{ at: number; open: string }> = [];
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      stack.pop();
      if (stack.length === 0) break;
      cuts.push({ at: i + 1, open: stack.map((c) => (c === "{" ? "}" : "]")).reverse().join("") });
    }
  }
  // Only the last few cuts: each try re-repairs the whole prefix, so trying every cut is quadratic.
  for (let k = cuts.length - 1; k >= Math.max(0, cuts.length - 20); k--) {
    const { at, open } = cuts[k]!;
    const parsed = tryParse(repairJson(text.slice(0, at) + open));
    if (parsed.ok) yield parsed.value;
  }
}
