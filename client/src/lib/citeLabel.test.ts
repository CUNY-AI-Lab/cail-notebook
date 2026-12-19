import { describe, expect, it } from "vitest";
import { chipLabel } from "../chat/render";
import { citeLabel, familyName, rememberSources, sourceRef } from "./citeLabel";

describe("citeLabel", () => {
  const s = (authors: string[], year: string | null = "1903") => ({ title: "The Souls of Black Folk", authors, year });
  it("names one, two or many authors by family name, then the year; the title without authors", () => {
    expect(citeLabel(s(["W. E. B. Du Bois"]))).toBe("Du Bois 1903");
    expect(citeLabel(s(["W. E. B. Du Bois", "Booker T. Washington"]))).toBe("Du Bois and Washington 1903");
    expect(citeLabel(s(["W. E. B. Du Bois", "B. Washington", "I. B. Wells"]))).toBe("Du Bois et al. 1903");
    expect(citeLabel(s(["Wells, Ida B."], null))).toBe("Wells");
    expect(citeLabel(s([]))).toBe("The Souls of Black Folk");
    expect(familyName("Ludwig van Beethoven")).toBe("van Beethoven");
    expect(familyName("Plato")).toBe("Plato");
  });

  it("chips and cited lists use it when the source has authors", () => {
    rememberSources([
      { id: "a", title: "Souls", authors: ["W. E. B. Du Bois"], year: "1903" },
      { id: "b", title: "Notes", authors: [], year: null },
    ]);
    const cite = (source_id: string, n: number, title: string) => ({ marker: 3, id: `S${n}.2`, source_id, source_n: n, source_title: title, page: "44", seq: 2 });
    expect(chipLabel(3, cite("a", 3, "Souls"))).toBe("Citation 3: Du Bois 1903, page 44 (S3)");
    expect(chipLabel(3, cite("b", 4, "Notes"))).toBe("Citation 3: S4 Notes, page 44");
    expect(sourceRef(cite("a", 3, "Souls"))).toBe("Du Bois 1903, Souls (S3)");
    rememberSources([]);
  });
});
