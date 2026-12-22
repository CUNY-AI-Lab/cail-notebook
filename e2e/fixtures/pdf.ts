// A small text PDF for the end-to-end tests: two pages of Helvetica text, built by hand so no PDF
// library is needed. Each page is a list of lines.

const escape = (text: string) => text.replace(/[\\()]/gu, (c) => `\\${c}`);

/** A grey picture 400 × 300 points, under the text (an inline image, stretched). */
const PICTURE = "q 400 0 0 300 72 200 cm BI /W 4 /H 4 /CS /G /BPC 8 /F /AHx ID 00ff00ffff00ff0000ff00ffff00ff00> EI Q";

/** `pictures`: indexes of the pages that also carry a picture. */
export function buildPdf(pages: string[][], pictures: number[] = []): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 font; then a page and its content for each page.
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  pages.forEach((lines, i) => {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    pageIds.push(pageId);
    const body = `BT /F1 12 Tf 16 TL 72 720 Td ${lines.map((line) => `(${escape(line)}) Tj T*`).join(" ")} ET${pictures.includes(i) ? ` ${PICTURE}` : ""}`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const HARBOUR_PDF = (pictures: number[] = []) =>
  buildPdf([
    [
      "The Harbour Report",
      "This report describes the harbour and the work done on its docks",
      "in the years before the strike. It draws on letters, ledgers and",
      "the recollections of the families who lived beside the water.",
      "The first chapter sets out the sources and how they were read.",
    ],
    [
      "Chapter two",
      "The committee met each night and kept a careful record of every",
      "vote that was taken by the members during the long strike of 1912.",
      "Those minutes survive in the city archive and are quoted here.",
      "They show how the dockers chose their delegates and their demands.",
    ],
  ], pictures);
