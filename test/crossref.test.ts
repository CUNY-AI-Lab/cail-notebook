// BUILD-PLAN-4 phase 5: identifying a source by its DOI through Crossref (recorded responses, trimmed
// to the fields read), and the title chain that never replaces a title the person set.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanDoi, doiFromName, doiInText, lookupDoi, plainTitle, readWork } from "../worker/src/crossref";
import { runInDurableObject } from "cloudflare:test";
import { notebookStub } from "../worker/src/store/address";
import type { NotebookStore } from "../worker/src/store/NotebookStore";
import { TITLE_FROM } from "../worker/src/crossref";
import { ALICE, api, call, createNotebook, json, makeEnv } from "./helpers";
import ngo from "./fixtures/crossref/ngo2012.json";
import nyongo from "./fixtures/crossref/nyongo2008.json";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Crossref as recorded: the two works above, 404 for anything else. */
function crossref(seen: string[] = []) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    seen.push(url.toString());
    if (url.hostname !== "api.crossref.org") return new Response("not here", { status: 404 });
    const doi = decodeURIComponent(url.pathname.replace(/^\/works\//u, "")).toLowerCase();
    if (doi === "10.1080/0740770x.2012.720826") return reply(ngo);
    if (doi === "10.1215/01636545-2007-024") return reply(nyongo);
    // Invented: online in 2007, no print date (as Crossref holds some Oxford journals' articles).
    if (doi === "10.9999/online-only") return reply({ status: "ok", message: { DOI: "10.9999/online-only", title: ["Stylometry of an Imagined Poet"], author: [{ given: "Eva", family: "Writer" }], issued: { "date-parts": [[2007, 10]] }, "published-online": { "date-parts": [[2007, 10, 1]] } } });
    return reply({ status: "error", message: "Resource not found." }, 404);
  });
}

afterEach(() => vi.restoreAllMocks());

describe("DOIs and Crossref records", () => {
  it("finds a DOI in a file name or in text, without trailing punctuation", () => {
    expect(doiFromName("10.1080@0740770X.2012.720826")).toBe("10.1080/0740770x.2012.720826");
    expect(doiFromName("10.1215_01636545-2007-024.pdf")).toBe("10.1215/01636545-2007-024");
    expect(doiFromName("Ngo - 2012 - Punk in the Shadow of War")).toBeNull();
    expect(doiInText("To cite this article: Fiona Ngô (2012), Women & Performance, 22:2-3, 203-232, DOI: 10.1080/0740770X.2012.720826.\nTo link")).toBe("10.1080/0740770x.2012.720826");
    expect(doiInText("https://doi.org/10.1093/llc/fqn019)")).toBe("10.1093/llc/fqn019");
    expect(doiInText("no identifier here")).toBeNull();
    expect(cleanDoi("doi: 10.1177/2056305118763366;")).toBe("10.1177/2056305118763366");
  });

  it("decodes entities and drops JATS tags in titles", () => {
    expect(plainTitle("Women &amp; Performance")).toBe("Women & Performance");
    expect(plainTitle("<i>Punk</i>&#8217;d Theory &#x2014; again")).toBe("Punk’d Theory — again");
    // The print year, not the earlier online-first one.
    expect(readWork({ title: ["T"], issued: { "date-parts": [[2013, 11]] }, "published-print": { "date-parts": [[2014, 3]] } }, "10.1/y")?.year).toBe("2014");
    expect(readWork({ title: ["Main"], subtitle: ["A <scp>Sub</scp>title"], author: [{ given: "A.", family: "B" }], issued: { "date-parts": [[2001]] } }, "10.1/x")).toEqual({ doi: "10.1/x", title: "Main: A Subtitle", authors: ["A. B"], year: "2001", yearPrint: null, yearOther: "2001", container: null });
  });

  it("keeps the print year apart from the online one, up to 50 authors, and drops an organisation listed beside people", () => {
    const work = readWork({ title: ["T"], issued: { "date-parts": [[2007, 10]] }, "published-online": { "date-parts": [[2007, 10]] } }, "10.1/z");
    expect(work).toMatchObject({ year: "2007", yearPrint: null, yearOther: "2007" });
    const printed = readWork({ title: ["T"], issued: { "date-parts": [[2013]] }, "published-print": { "date-parts": [[2014]] } }, "10.1/z");
    expect(printed).toMatchObject({ year: "2014", yearPrint: "2014", yearOther: "2013" });
    const many = Array.from({ length: 60 }, (_, i) => ({ given: "A.", family: `Person${i}` }));
    expect(readWork({ title: ["T"], author: many }, "10.1/z")?.authors).toHaveLength(50);
    const withOrg = readWork({ title: ["T"], author: [{ given: "Pat", family: "Garland" }, { name: "Philosophy Documentation Center" }] }, "10.1/z");
    expect(withOrg?.authors).toEqual(["Pat Garland"]);
    expect(readWork({ title: ["T"], author: [{ name: "The Lab Collective" }] }, "10.1/z")?.authors).toEqual(["The Lab Collective"]);
  });

  it("reads a work, and gives null for a 404, a failed request or an oversized reply", async () => {
    const seen: string[] = [];
    crossref(seen);
    expect(await lookupDoi("10.1080/0740770x.2012.720826")).toMatchObject({ doi: "10.1080/0740770x.2012.720826", title: "Punk in the Shadow of War", authors: ["Fiona I.B. Ngô"], year: "2012", container: "Women & Performance: a journal of feminist theory" });
    expect(seen[0]).toBe("https://api.crossref.org/works/10.1080%2F0740770x.2012.720826");
    expect(await lookupDoi("10.9999/nothing")).toBeNull();
    expect(await lookupDoi("10.1080/0740770x.2012.720826", { fetcher: async () => Promise.reject(new Error("down")) })).toBeNull();
    expect(await lookupDoi("10.1080/0740770x.2012.720826", { fetcher: async () => new Response("x".repeat(600 * 1024)) })).toBeNull();
    // The polite pool only when an address is configured.
    await lookupDoi("10.1080/0740770x.2012.720826", { mailto: "lab@example.org" });
    expect(seen.at(-1)).toBe("https://api.crossref.org/works/10.1080%2F0740770x.2012.720826?mailto=lab%40example.org");
  });
});

describe("identifying a source", () => {
  it("keeps only what the document prints: a byline author on page 1, not a sample name on page 2; not a stale metadata title echoed back", async () => {
    crossref();
    const env = await makeEnv({}, {
      chat: (body) => {
        const text = String(body.messages[1]?.content ?? "");
        // The model gives a stale metadata title and names the sample employee in a screenshot.
        const title = text ? "Absence Management" : null;
        return { content: JSON.stringify({ summary: "A how-to guide.", topics: ["a", "b", "c", "d", "e"], questions: [], authors: ["Derek Jeter", "Ana Byline"], year: null, title, doi: null }) };
      },
    });
    const id = await createNotebook(env);
    const page1 = "How To Set Up A Payment Election\nAna Byline, RF CUNY\n1. Log in to Workday using your ID and Password. 2. In the search bar, type in Add Payment Election, then click on the title, as shown in Figure 1 below. ";
    const page2 = "Figure 3\nPayment Election home screen\nDerek Jeter\nExpense Payments";
    const text = page1 + page2;
    const source = (await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", env, body: { kind: "pdf", title: "payment-election-final", title_auto: true, text, pages: [[0, page1.length, "1"], [page1.length, text.length, "2"]] } }))).source;
    let job = source.job;
    for (let i = 0; i < 20 && job.state !== "done"; i++) job = (await json(await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env }))).job;
    const done = (await json(await call(api(`/notebooks/${id}/sources/${source.id}`), { env }))).source;
    expect(done.authors).toEqual(["Ana Byline"]);
    expect(done.title).toBe("payment-election-final");
  });

  const add = async (env: Awaited<ReturnType<typeof makeEnv>>, id: string, title: string, text: string, titleAuto = true) =>
    (await json(await call(api(`/notebooks/${id}/sources`), { method: "POST", env, body: { kind: "pdf", title, text, pages: [[0, text.length, "1"]], ...(titleAuto ? { title_auto: true } : {}) } }))).source;
  const identify = async (env: Awaited<ReturnType<typeof makeEnv>>, id: string, sid: string, metadataTitle: string | null = null) =>
    (await json(await call(api(`/notebooks/${id}/sources/${sid}/identify`), { method: "POST", env, body: { metadata_title: metadataTitle } }))).source;

  it("a DOI-named file becomes its article, with authors, year and DOI", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await add(env, id, "10.1080@0740770X.2012.720826", "Punk in the Shadow of War. Fiona Ngô. Some text of the article.");
    expect(await identify(env, id, source.id)).toMatchObject({ title: "Punk in the Shadow of War", authors: ["Fiona I.B. Ngô"], year: "2012", doi: "10.1080/0740770x.2012.720826" });
  });

  it("finds the DOI in the first pages; a 404 leaves the title alone and the metadata title is used instead", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const printed = await add(env, id, "radical-history", "Radical History Review doi 10.1215/01636545-2007-024 Do You Want Queer Theory");
    expect((await identify(env, id, printed.id)).title).toBe("Do You Want Queer Theory (or Do You Want the Truth)? Intersections of Punk and Queer in the 1970s");
    const unknown = await add(env, id, "10.9999@nothing-here", "The Real Title From Metadata\nAn article whose DOI Crossref does not know.");
    expect(await identify(env, id, unknown.id)).toMatchObject({ title: "10.9999@nothing-here", doi: null });
    expect((await identify(env, id, unknown.id, "The Real Title From Metadata")).title).toBe("The Real Title From Metadata");
    // A metadata title that is itself a file name is not used.
    const other = await add(env, id, "scan-0001", "Text with no identifier.");
    expect((await identify(env, id, other.id, "scan-0001.pdf")).title).toBe("scan-0001");
    // Nor is a Title field the pages never print: a template's leftover (issue #1).
    const guide = await add(env, id, "how-a-pi-creates-a-partial-received-receipt-final", "How a PI Creates a Partial Receipt\n1. Log in to Workday using your ID and Password.");
    expect((await identify(env, id, guide.id, "Absence Management")).title).toBe("how-a-pi-creates-a-partial-received-receipt-final");
    // With its heading marked, the guide takes the heading as its title instead.
    const marked = await add(env, id, "how-a-pi-does-a-one-time-stipend-payment-final", "1\n# How a PI Creates a One-Time Stipend Payment\n1. Log in to Workday using your ID and Password.");
    expect((await identify(env, id, marked.id, "Absence Management")).title).toBe("How a PI Creates a One-Time Stipend Payment");
  });

  it("a metadata title the pages do not print, stored before this check, is replaced by the heading", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const guide = await add(env, id, "guide-final", "1\n# How a PI Creates a Partial Receipt\n1. Log in to Workday.");
    await runInDurableObject(notebookStub(env, ALICE, id), (store: NotebookStore) => store.identify(guide.id, { title: "Absence Management", from: TITLE_FROM.metadata }));
    expect((await identify(env, id, guide.id, "Absence Management")).title).toBe("How a PI Creates a Partial Receipt");
    // A printed metadata title is not stale: the heading does not replace it.
    const paper = await add(env, id, "paper-final", "Text Mining Imagined\n# Introduction to the corpus\nBody.");
    expect((await identify(env, id, paper.id, "Text Mining Imagined")).title).toBe("Text Mining Imagined");
    expect((await identify(env, id, paper.id, null)).title).toBe("Text Mining Imagined");
  });

  it("never replaces a title the person set, at upload or later", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const typed = await add(env, id, "10.1080@0740770X.2012.720826", "Text.", false);
    expect((await identify(env, id, typed.id)).title).toBe("10.1080@0740770X.2012.720826");
    const auto = await add(env, id, "10.1215@01636545-2007-024", "Text.");
    await call(api(`/notebooks/${id}/sources/${auto.id}`), { method: "PATCH", env, body: { title: "My name for it" } });
    expect((await identify(env, id, auto.id)).title).toBe("My name for it");
  });

  it("the printed issue year outranks Crossref's online date", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await add(env, id, "10.9999@online-only", "Literary Studies Imagined, Vol. 23, No. 2, 2008\nStylometry of an Imagined Poet\nEva Writer\nAdvance Access published 2007.");
    expect(await identify(env, id, source.id)).toMatchObject({ title: "Stylometry of an Imagined Poet", authors: ["Eva Writer"], year: "2008" });
  });

  it("without a DOI: a JSTOR cover gives authors and year; a PDF Author field counts only when the page prints the names", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const identifyWith = async (sid: string, body: Record<string, unknown>) => (await json(await call(api(`/notebooks/${id}/sources/${sid}/identify`), { method: "POST", env, body }))).source;
    const cover = await add(env, id, "traber-like", "The Unreal Scene\nAuthor(s): Daniel Q. Writer\nSource: Imaginary Cultures, No. 48 (Spring, 2001), pp. 30-64\nPublished by: A Press\nStable URL: https://www.jstor.org/stable/1234567\n");
    expect(await identifyWith(cover.id, { metadata_title: null })).toMatchObject({ authors: ["Daniel Q. Writer"], year: "2001" });
    const page = "Text Mining Imagined\nIngrid Fein, Kurt Horn and David Mayer\nJournal of Imagined Software, Volume 25, Issue 5, March 2008\n";
    const meta = await add(env, id, "v25i05", page);
    expect(await identifyWith(meta.id, { metadata_title: "Text Mining Imagined", metadata_author: "Fein, Ingrid; Horn, Kurt; Mayer, David" })).toMatchObject({ title: "Text Mining Imagined", authors: ["Ingrid Fein", "Kurt Horn", "David Mayer"], year: "2008" });
    const admin = await add(env, id, "scan-77", page);
    expect((await identifyWith(admin.id, { metadata_author: "Administrator" })).authors).toEqual([]);
  });

  it("never replaces authors or a year the person set", async () => {
    crossref();
    const env = await makeEnv();
    const id = await createNotebook(env);
    const source = await add(env, id, "10.9999@online-only", "Literary Studies Imagined, Vol. 23, No. 2, 2008");
    await call(api(`/notebooks/${id}/sources/${source.id}`), { method: "PATCH", env, body: { authors: ["Someone Else"], year: "1999" } });
    expect(await identify(env, id, source.id)).toMatchObject({ authors: ["Someone Else"], year: "1999" });
  });

  it("a file name in Zotero's form fills authors and year last, after the summary step", async () => {
    crossref();
    const env = await makeEnv({}, { chat: () => ({ content: JSON.stringify({ summary: "About it.", topics: ["a", "b", "c", "d", "e"], questions: [], authors: [], year: null, title: null, doi: null }) }) });
    const id = await createNotebook(env);
    const source = await add(env, id, "Writer and Other - 2014 - A Joint Paper", "A paper whose pages print neither names nor a year.");
    let job = source.job;
    for (let i = 0; i < 20 && job.state !== "done"; i++) job = (await json(await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env }))).job;
    expect((await json(await call(api(`/notebooks/${id}/sources/${source.id}`), { env }))).source).toMatchObject({ authors: ["Writer", "Other"], year: "2014" });
  });

  it("the summary step's stated title replaces a file name; its stated DOI is looked up", async () => {
    crossref();
    const env = await makeEnv({}, {
      chat: (body) => {
        const text = String(body.messages[1]?.content ?? "");
        const doi = text.includes("Ngô") ? "10.1080/0740770X.2012.720826" : null;
        return { content: JSON.stringify({ summary: "About punk.", topics: ["a", "b", "c", "d", "e"], questions: [], authors: [], year: null, title: "Stated Title of the Article", doi }) };
      },
    });
    const id = await createNotebook(env);
    const run = async (title: string, text: string) => {
      const source = await add(env, id, title, text);
      let job = source.job;
      for (let i = 0; i < 20 && job.state !== "done"; i++) job = (await json(await call(api(`/notebooks/${id}/jobs/${job.id}/step`), { method: "POST", env }))).job;
      return (await json(await call(api(`/notebooks/${id}/sources/${source.id}`), { env }))).source;
    };
    expect((await run("scan_0042", "Stated Title of the Article\nAn article with no identifier in it at all.")).title).toBe("Stated Title of the Article");
    expect(await run("ngo-punk", "Fiona Ngô writes about punk.")).toMatchObject({ title: "Punk in the Shadow of War", doi: "10.1080/0740770x.2012.720826", year: "2012" });
  });
});
