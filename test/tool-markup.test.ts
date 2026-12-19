// DSML tool calls written as text (December 2026): parsed in tool rounds, kept out of answers.
import { describe, expect, it } from "vitest";
import { hasToolMarkup, MarkupGuard, markupToolCalls, withoutToolMarkup } from "../worker/src/gateway/tool-markup";

const B = "\uFF5C";
const call = (name: string, params: string) => `<${B}DSML${B} invoke name="${name}">${params}</${B}DSML${B} invoke>`;
const param = (name: string, value: string, string = true) => `<${B}DSML${B} parameter name="${name}" string="${string}">${value}</${B}DSML${B} parameter>`;

describe("tool markup", () => {
  it("parses DSML invokes into calls, JSON for non-string parameters", () => {
    const text = `\n\n<${B}DSML${B} calls>\n${call("search", param("query", "punk resistance") + param("source_ids", '["S1","S7"]', false))}\n${call("read_passages", param("ids", '["S1.4"]', false))}</${B}DSML${B} calls>`;
    expect(hasToolMarkup(text)).toBe(true);
    const calls = markupToolCalls(text);
    expect(calls.map((c) => c.function.name)).toEqual(["search", "read_passages"]);
    expect(JSON.parse(calls[0]!.function.arguments)).toEqual({ query: "punk resistance", source_ids: ["S1", "S7"] });
    expect(JSON.parse(calls[1]!.function.arguments)).toEqual({ ids: ["S1.4"] });
    expect(withoutToolMarkup(`Answer.${text}`)).toBe("Answer.");
  });

  it("accepts ASCII bars and spaces, and ignores ordinary angle brackets", () => {
    expect(hasToolMarkup("< |DSML| invoke name=\"search\">")).toBe(true);
    expect(hasToolMarkup("x < y and <b>bold</b>")).toBe(false);
  });

  it("the guard holds back a split opening and drops everything from the markup on", () => {
    const g = new MarkupGuard();
    expect(g.push("Prose first. <")).toBe("Prose first. ");
    expect(g.push(`${B}DS`)).toBe("");
    expect(g.push(`ML${B} calls> rest`)).toBe("");
    expect(g.tripped).toBe(true);
    expect(g.push("more")).toBe("");
    expect(g.flush()).toBe("");
  });

  it("the guard releases a held '<' that turns out to be ordinary text", () => {
    const g = new MarkupGuard();
    expect(g.push("a <")).toBe("a ");
    expect(g.push(" b")).toBe("< b");
    expect(g.push("ends with <")).toBe("ends with ");
    expect(g.flush()).toBe("<");
    expect(g.tripped).toBe(false);
  });
});

describe("tool markup: every DeepSeek dialect and variant (vLLM and SGLang parser rules)", () => {
  const F = "\uFF5C";
  const tag = (bar: string, body: string) => `<${bar}DSML${bar}${body}>`;
  const end = (bar: string, body: string) => `</${bar}DSML${bar}${body}>`;
  const dialect = (bar: string, wrapper: string) =>
    `${tag(bar, wrapper)}\n${tag(bar, ' invoke name="search"')}\n${tag(bar, ' parameter name="query" string="true"')}punk scenes${end(bar, " parameter")}\n${end(bar, " invoke")}\n${end(bar, wrapper)}`;
  const want = { name: "search", args: { query: "punk scenes" } };
  const lead = (text: string) => text.slice(0, text.indexOf("<"));
  const parsed = (text: string) => markupToolCalls(text).map((c) => ({ name: c.function.name, args: JSON.parse(c.function.arguments) }));

  const fixtures: Record<string, string> = {
    "V3.2 function_calls": dialect(F, "function_calls"),
    "V4 tool_calls": dialect(F, "tool_calls"),
    "V4.1 ' calls' with spaces": dialect(F, " calls").replaceAll("DSML", "DSML "),
    "ASCII bars": dialect("|", " calls"),
    "doubled bars": dialect(`${F}${F}`, " calls"),
    "misspelt wrapper toolcalls": dialect(F, "toolcalls"),
    "missing string attribute": `${tag(F, ' invoke name="search"')}${tag(F, ' parameter name="query"')}punk scenes${end(F, " parameter")}${end(F, " invoke")}`,
    "bare JSON body": `${tag(F, " calls")}${tag(F, ' invoke name="search"')}{"query": "punk scenes"}${end(F, " invoke")}${end(F, " calls")}`,
    "unclosed parameter": `${tag(F, ' invoke name="search"')}${tag(F, ' parameter name="query" string="true"')}punk scenes${end(F, " invoke")}`,
    "invoke with no wrapper": `Let me look. ${tag(F, ' invoke name="search"')}${tag(F, ' parameter name="query" string="true"')}punk scenes${end(F, " parameter")}${end(F, " invoke")}`,
  };
  for (const [name, text] of Object.entries(fixtures)) {
    it(`${name}: one search call, never shown`, () => {
      expect(hasToolMarkup(text)).toBe(true);
      expect(parsed(text)).toEqual([want]);
      const g = new MarkupGuard();
      expect(g.push(`Prose. ${text}`) + g.flush()).toBe(`Prose. ${lead(text)}`);
    });
  }

  it("a self-closing invoke is a call with no arguments", () => {
    expect(parsed(`${tag(F, " calls")}${tag(F, ' invoke name="list_sources"/')}${end(F, " calls")}`)).toEqual([{ name: "list_sources", args: {} }]);
  });

  it("a non-string parameter is JSON; a missing attribute falls back to text", () => {
    const text = `${tag(F, ' invoke name="read"')}${tag(F, ' parameter name="from" string="false"')}40${end(F, " parameter")}${tag(F, ' parameter name="ids"')}["S1.4"]${end(F, " parameter")}${tag(F, ' parameter name="note"')}not json${end(F, " parameter")}${end(F, " invoke")}`;
    expect(parsed(text)).toEqual([{ name: "read", args: { from: 40, ids: ["S1.4"], note: "not json" } }]);
  });

  it("a stream split at every character of the markup never lets any of it through", () => {
    for (const text of Object.values(fixtures)) {
      const whole = `An answer [S1.2]. ${text} trailing`;
      for (let at = 1; at < whole.length; at++) {
        const g = new MarkupGuard();
        const out = g.push(whole.slice(0, at)) + g.push(whole.slice(at)) + g.flush();
        expect(out, `split at ${at}`).toBe(`An answer [S1.2]. ${lead(text)}`);
      }
    }
  });
});
