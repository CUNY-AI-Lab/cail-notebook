import { describe, expect, it } from "vitest";
import { checkUrl, extractArticle, fetchSource, htmlToText, MAX_FETCH_BYTES } from "../worker/src/fetch-url";

const refused = (url: string) => expect(() => checkUrl(url), url).toThrow();

describe("URL rules", () => {
  it("refuses non-public addresses", () => {
    for (const url of [
      "ftp://example.org/",
      "file:///etc/passwd",
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://[::1]/",
      "http://0x7f000001/",
      "http://2130706433/",
      "http://localhost/",
      "http://intranet/",
      "http://db.internal/",
      "http://printer.local/",
      "https://tools.ailab.gc.cuny.edu/notebook/",
      "https://TOOLS.AILAB.GC.CUNY.EDU./notebook/",
      "https://ailab.gc.cuny.edu/",
      "https://anything.ailab.gc.cuny.edu/",
      "https://cail-notebook.someone.workers.dev/",
      "https://example.org:8443/",
      "https://user:pass@example.org/",
      "not a url",
    ]) refused(url);
  });

  it("accepts public pages", () => {
    expect(checkUrl("https://en.wikipedia.org/wiki/Federalist_No._10#Background").href).toBe("https://en.wikipedia.org/wiki/Federalist_No._10");
    expect(checkUrl("http://example.org/a?b=c").hostname).toBe("example.org");
    // Public CUNY pages are legitimate sources; only the lab's own hosts are refused.
    expect(checkUrl("https://www.cuny.edu/about/").hostname).toBe("www.cuny.edu");
    expect(checkUrl("https://www.gc.cuny.edu/news").hostname).toBe("www.gc.cuny.edu");
  });
});

describe("fetching", () => {
  const page = `<!doctype html><html lang="en"><head><title>Faction</title></head><body><nav>Menu Home About</nav><article><h1>On Faction</h1>${"<p>By a faction, I understand a number of citizens united by a common impulse of passion. </p>".repeat(8)}<script>alert(1)</script></article><footer>Copyright</footer></body></html>`;

  it("keeps the main text with headings, no scripts", async () => {
    const result = await fetchSource("https://example.org/f10", async () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }));
    expect(result.kind).toBe("html");
    if (result.kind !== "html") return;
    expect(result.text).toContain("faction");
    expect(result.text).not.toContain("alert(1)");
    expect(result.language).toBe("en");
  });

  it("re-checks every redirect and stops after three", async () => {
    const toLocal = await fetchSource("https://example.org/", async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } })).catch((e) => e);
    expect(toLocal.code).toBe("url_refused");
    const seen: string[] = [];
    const toLab = await fetchSource("https://www.cuny.edu/", async (input) => {
      seen.push(String(input));
      return new Response(null, { status: 302, headers: { location: "https://tools.ailab.gc.cuny.edu/notebook/api/session" } });
    }).catch((e) => e);
    expect(toLab.code).toBe("url_refused");
    // The refused hop is never requested.
    expect(seen).toEqual(["https://www.cuny.edu/"]);
    let hops = 0;
    const loop = await fetchSource("https://example.org/", async () => new Response(null, { status: 301, headers: { location: `https://example.org/${++hops}` } })).catch((e) => e);
    expect(loop.code).toBe("url_unreachable");
    expect(hops).toBe(4);
  });

  it("caps the size and refuses other types", async () => {
    const big = await fetchSource("https://example.org/", async () => new Response("x", { headers: { "content-type": "text/html", "content-length": String(MAX_FETCH_BYTES + 1) } })).catch((e) => e);
    expect(big.code).toBe("url_too_large");
    const streamed = await fetchSource("https://example.org/", async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } }), { headers: { "content-type": "text/plain" } })).catch((e) => e);
    expect(streamed.code).toBe("url_too_large");
    const image = await fetchSource("https://example.org/", async () => new Response("x", { headers: { "content-type": "image/png" } })).catch((e) => e);
    expect(image.code).toBe("url_unsupported");
  });

  it("hands a PDF back as bytes", async () => {
    const result = await fetchSource("https://example.org/a.pdf", async () => new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } }));
    expect(result.kind).toBe("pdf");
  });

  it("sends its own user agent and manual redirects", async () => {
    let init: RequestInit | undefined;
    await fetchSource("https://example.org/", async (_u, i) => {
      init = i;
      return new Response("plain words here", { headers: { "content-type": "text/plain" } });
    });
    expect(init?.redirect).toBe("manual");
    expect((init?.headers as Record<string, string>)["user-agent"]).toBe("CAIL-Notebook");
  });

  it("html to text keeps structure", () => {
    expect(htmlToText("<h2>Title</h2><p>One</p><ul><li>a</li><li>b</li></ul>")).toBe("## Title\n\nOne\n\n- a\n\n- b");
    expect(extractArticle("<html><body><p>tiny</p></body></html>", "https://example.org/").title).toBe("example.org");
  });
});
