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
