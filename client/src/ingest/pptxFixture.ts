// A small .pptx built in code for tests: two slides whose presentation order differs from their file
// names, the first with speaker notes.
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const para = (...runs: string[]) => `<a:p>${runs.map((t) => `<a:r><a:t>${t}</a:t></a:r>`).join("")}</a:p>`;
const shape = (body: string, ph?: string) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="s"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp>`;
const slide = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;

export const PPTX_FILES: Record<string, string> = {
  "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
  "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  "ppt/presentation.xml": `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${RELS}"><Relationship Id="rId2" Type="${T}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${T}/slide" Target="slides/slide2.xml"/></Relationships>`,
  // Shown first: the river.
  "ppt/slides/slide2.xml": slide(shape(para("The river ", "rose in 1903.") + para("Levees failed."), "title")),
  "ppt/slides/_rels/slide2.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
  "ppt/notesSlides/notesSlide1.xml": `<?xml version="1.0" encoding="UTF-8"?><p:notes ${NS}><p:cSld><p:spTree>${shape(para("Mention the 1904 report."), "body")}${shape(para("1"), "sldNum")}</p:spTree></p:cSld></p:notes>`,
  // Shown second: the recovery.
  "ppt/slides/slide1.xml": slide(shape(para("Recovery took a decade."))),
};

/** The fixture as .pptx bytes; `long` fills each slide so it becomes passages of its own. */
export async function buildPptx(long = false): Promise<Uint8Array> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const filler = (topic: string) => Array.from({ length: 12 }, (_, i) => para(`Point ${i + 1} about ${topic}: the town council kept careful records of the work that year.`)).join("");
  const files = long
    ? { ...PPTX_FILES, "ppt/slides/slide2.xml": slide(shape(para("The river rose in 1903.") + filler("the flood"))), "ppt/slides/slide1.xml": slide(shape(filler("the levees") + para("Recovery took a decade."))) }
    : PPTX_FILES;
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array" });
}
