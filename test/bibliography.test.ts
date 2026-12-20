// The rule-based readers of bibliographic details (BUILD-PLAN-5 phase 2), on invented strings only.
import { describe, expect, it } from "vitest";
import { bestYear, bylineAuthors, fileNameDetails, firstHeading, frontMatter, issueYear, jstorCover, metadataAuthors, printedTitle, stripChapterNumber } from "../worker/src/bibliography";

describe("printedTitle and bylineAuthors", () => {
  it("a title counts only when its words are printed; one may be missing from a long title", () => {
    expect(printedTitle("How a PI Creates a Partial Receipt", "How a PI Creates a Partial Receipt\n1. Log in")).toBe(true);
    expect(printedTitle("Absence Management", "How a PI Creates a Partial Receipt\n1. Log in to the absence form")).toBe(false);
    expect(printedTitle("Punk in the Shadow of the Long War", "Punk in the Shadow of the Long Wa-\nr")).toBe(true);
    expect(printedTitle("PI", "PI")).toBe(false);
  });

  it("reads the first marked heading near the start as a title", () => {
    expect(firstHeading("1\n# How a PI Creates a Partial Receipt\n1. Log in")).toBe("How a PI Creates a Partial Receipt");
    expect(firstHeading("## Abstract\nText")).toBeNull();
    expect(firstHeading("# 1. Introduction\nText")).toBeNull();
    expect(firstHeading("# Chapter 3\nText")).toBeNull();
    expect(firstHeading("No headings here.")).toBeNull();
    expect(firstHeading(`${"x ".repeat(1_100)}\n# Too Far Down`)).toBeNull();
  });

  it("keeps authors whose surname the byline prints", () => {
    expect(bylineAuthors(["Ana Byline", "Derek Jeter"], "Title\nAna Byline\n1. Log in")).toEqual(["Ana Byline"]);
    expect(bylineAuthors(["Fiona I.B. Ngô"], "Punk in the Shadow of War\nFIONA NGO")).toEqual(["Fiona I.B. Ngô"]);
  });
});

describe("issueYear", () => {
  it.each([
    ["Journal of Imaginary Studies\nVol. 23, No. 2, 2008\nAn Article Title", "2008"],
    ["Quarterly of Things, Volume 85, Number 4, December 2013, pp. 101-120", "2013"],
    ["Environment and Elsewhere A 2015, volume 47, pages 12–30", "2015"],
    ["Bulletin of Noise, No. 48 (Spring, 2001), pp. 30-64", "2001"],
    ["Fanzine Review Issue 100 (Winter 2008)", "2008"],
    ["Media Arts pp. 37–55 Intellect Limited 2018", "2018"],
    ["Annals of Old Things Vol. 19 (1989), 387–420", "1989"],
    ["Revista Inventada, Nos. 3-4, 1999", "1999"],
  ])("reads %j", (head, year) => {
    expect(issueYear(head)).toBe(year);
  });

  it("gives null for a year in running text with no marker", () => {
    expect(issueYear("In 1968 the movement grew, and by 1972 it had spread to every city.")).toBeNull();
  });

  it("reads only the head it is given: a reference list beyond it is never read", () => {
    const head = "An essay without an issue line.\nIt begins here and says much.";
    const pageThree = "\nReferences\nSmith, J. (1994). Old Book. Vol. 3, No. 1, 1994.";
    expect(issueYear(head)).toBeNull();
    // The caller passes the first two pages only; the reader also stops at 12,000 characters.
    expect(issueYear(`${"x ".repeat(6_100)}${pageThree}`)).toBeNull();
  });
});

describe("jstorCover", () => {
  const cover = (authors: string) => `The Unreal Scene and Its Discontents\nAuthor(s): ${authors}\nSource: Imaginary Cultures, No. 48 (Spring, 2001), pp. 30-64\nPublished by: A Press\nStable URL: https://www.jstor.org/stable/1234567\nAccessed: 01/01/2020`;

  it("reads one author, the container and the year", () => {
    expect(jstorCover(cover("Daniel Q. Writer"))).toEqual({ authors: ["Daniel Q. Writer"], container: "Imaginary Cultures", year: "2001" });
  });

  it("reads two authors, and 'A, B and C'", () => {
    expect(jstorCover(cover("Ann One and Bea Two"))?.authors).toEqual(["Ann One", "Bea Two"]);
    expect(jstorCover(cover("Ann One, Bea Two and Cy Three"))?.authors).toEqual(["Ann One", "Bea Two", "Cy Three"]);
    expect(jstorCover(cover("By Ann One and Bea Two"))?.authors).toEqual(["Ann One", "Bea Two"]);
  });

  it("is null for anything that is not a JSTOR cover", () => {
    expect(jstorCover("Author(s): Someone\nSource: Somewhere (2001), pp. 1-2")).toBeNull();
  });
});

describe("frontMatter", () => {
  it("reads the copyright year with and without 'by', and CIP authors", () => {
    const page = "© 2018 Massachusetts Institute of Imagination\nAll rights reserved.\nLibrary of Congress Cataloging-in-Publication Data\nNames: Writer, Meredith Q., author.\nTitle: A Book : a subtitle / Meredith Q. Writer.\nISBN 978-0-000-00000-0";
    expect(frontMatter(page)).toEqual({ year: "2018", authors: ["Meredith Q. Writer"] });
    expect(frontMatter("Copyright © by 2015 Some Press\nISBN 0-00-000000-0")?.year).toBe("2015");
    expect(frontMatter("Copyright (c) 2019 by An Author\nISBN 0-00-000000-0")?.year).toBe("2019");
  });

  it("is null without an ISBN or a CIP block", () => {
    expect(frontMatter("© 2018 Some Journal. All rights reserved.")).toBeNull();
  });
});

describe("metadataAuthors", () => {
  const head = "Text Mining Imagined\nIngrid Fein, Kurt Horn and David Mayer\nAbstract: ...";

  it("turns 'Family, Given;' round and keeps names the page prints", () => {
    expect(metadataAuthors("Fein, Ingrid; Horn, Kurt; Mayer, David", head)).toEqual(["Ingrid Fein", "Kurt Horn", "David Mayer"]);
  });

  it("splits a comma list", () => {
    expect(metadataAuthors("Ingrid Fein, Kurt Horn, David Mayer", head)).toEqual(["Ingrid Fein", "Kurt Horn", "David Mayer"]);
  });

  it("rejects 'Administrator', a typesetter or any name the page does not print", () => {
    expect(metadataAuthors("Administrator", head)).toBeNull();
    expect(metadataAuthors("Ingrid Fein, Typeset Person", head)).toBeNull();
    expect(metadataAuthors("", head)).toBeNull();
  });
});

describe("fileNameDetails", () => {
  it.each([
    ["Writer - 2001 - The Unreal Scene", { surnames: ["Writer"], year: "2001" }],
    ["One and Two - 2014 - A Joint Paper", { surnames: ["One", "Two"], year: "2014" }],
    ["Zeta et al. - 2017 - Ten Rules", { surnames: ["Zeta"], year: "2017" }],
  ])("reads %j", (name, want) => {
    expect(fileNameDetails(name)).toEqual(want);
  });

  it("gives null for a name with no year, or not in that form", () => {
    expect(fileNameDetails("Writer - The Unreal Scene")).toBeNull();
    expect(fileNameDetails("download (3)")).toBeNull();
    expect(fileNameDetails("1-s2.0-S0000-main")).toBeNull();
  });
});

describe("stripChapterNumber", () => {
  it("removes a leading chapter number before a capital", () => {
    expect(stripChapterNumber("6. The Numbers Speak")).toBe("The Numbers Speak");
    expect(stripChapterNumber("Chapter 3: Under the Hood")).toBe("Under the Hood");
  });

  it("leaves titles that start with a number as a word", () => {
    expect(stripChapterNumber("1984")).toBe("1984");
    expect(stripChapterNumber("10 Print CHR$(205.5+RND(1))")).toBe("10 Print CHR$(205.5+RND(1))");
    expect(stripChapterNumber("1. lower case")).toBe("1. lower case");
  });
});

describe("bestYear", () => {
  it("takes Crossref's print date first, then the issue line over Crossref's online date", () => {
    expect(bestYear({ crossrefPrint: "2008", issue: "2009", crossrefOther: "2007" })).toBe("2008");
    expect(bestYear({ issue: "2008", crossrefOther: "2007" })).toBe("2008");
    expect(bestYear({ crossrefOther: "2007", stated: "2006" })).toBe("2007");
    expect(bestYear({ jstor: "2001", copyright: "1999" })).toBe("2001");
    expect(bestYear({ fileName: "2005" })).toBe("2005");
    expect(bestYear({})).toBeNull();
  });
});
