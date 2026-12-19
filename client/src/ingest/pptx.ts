// PowerPoint (.pptx): JSZip (already shipped with the Word reader) opens the package; each slide's
// paragraphs become lines, and its speaker notes follow under "Notes:". One page per slide, labelled
// with the slide number. The original deck is not kept.
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL = "http://schemas.openxmlformats.org/package/2006/relationships";

export interface Slide {
  /** The slide number, from 1, in presentation order. */
  number: number;
  text: string;
}

interface Zip {
  file(path: string): { async(type: "string"): Promise<string> } | null;
}

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("This slide deck could not be read.");
  return doc;
}

/** Relationship ID → target path, resolved against the folder of the part that owns the rels. */
function relationships(doc: Document, folder: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  for (const rel of Array.from(doc.getElementsByTagNameNS(REL, "Relationship"))) {
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (!id || !target || rel.getAttribute("TargetMode") === "External") continue;
    map.set(id, { target: resolve(folder, target), type: rel.getAttribute("Type") ?? "" });
  }
  return map;
}

function resolve(folder: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = folder.split("/").filter(Boolean);
  for (const piece of target.split("/")) {
    if (piece === "..") parts.pop();
    else if (piece && piece !== ".") parts.push(piece);
  }
  return parts.join("/");
}

const dirOf = (path: string) => path.split("/").slice(0, -1).join("/");
const relsOf = (path: string) => `${dirOf(path)}/_rels/${path.split("/").at(-1)}.rels`;

/** Each <a:p> of an element as a line: its <a:t> runs joined, line breaks kept. */
function paragraphs(root: Element | Document): string[] {
  const lines: string[] = [];
  for (const p of Array.from(root.getElementsByTagNameNS(A, "p"))) {
    let line = "";
    for (const node of Array.from(p.getElementsByTagNameNS("*", "*"))) {
      if (node.namespaceURI !== A) continue;
      if (node.localName === "t") line += node.textContent ?? "";
      else if (node.localName === "br") line += "\n";
    }
    const clean = line.replace(/[ \t\u00a0]+/gu, " ").trim();
    if (clean) lines.push(clean);
  }
  return lines;
}

/** A notes page's own text: its body placeholders (not the slide number or the slide picture). */
function notesText(doc: Document): string[] {
  const shapes = Array.from(doc.getElementsByTagNameNS(P, "sp"));
  const lines: string[] = [];
  for (const shape of shapes) {
    const ph = shape.getElementsByTagNameNS(P, "ph")[0];
    const type = ph?.getAttribute("type");
    if (ph && type !== "body") continue;
    lines.push(...paragraphs(shape));
  }
  return lines;
}

/** The slides of a .pptx, in presentation order. */
export async function readSlides(zip: Zip): Promise<Slide[]> {
  const read = async (path: string) => {
    const file = zip.file(path);
    return file ? xml(await file.async("string")) : null;
  };
  const presentation = await read("ppt/presentation.xml");
  const presRels = await read("ppt/_rels/presentation.xml.rels");
  if (!presentation || !presRels) throw new Error("This file is not a PowerPoint slide deck (.pptx).");
  const rels = relationships(presRels, "ppt");
  const slides: Slide[] = [];
  const ids = Array.from(presentation.getElementsByTagNameNS(P, "sldId"));
  for (const [index, id] of ids.entries()) {
    const target = rels.get(id.getAttributeNS(R, "id") ?? "")?.target;
    if (!target) continue;
    const slide = await read(target);
    if (!slide) continue;
    const lines = paragraphs(slide);
    const slideRels = await read(relsOf(target));
    if (slideRels) {
      const notes = [...relationships(slideRels, dirOf(target)).values()].find((r) => r.type.endsWith("/notesSlide"));
      const notesDoc = notes ? await read(notes.target) : null;
      const said = notesDoc ? notesText(notesDoc) : [];
      if (said.length) lines.push("", "Notes:", ...said);
    }
    slides.push({ number: index + 1, text: lines.join("\n") });
  }
  return slides;
}

/** Opens a .pptx with JSZip, loaded only when a deck is added. */
export async function readPptx(buffer: ArrayBuffer): Promise<Slide[]> {
  type Load = (data: ArrayBuffer) => Promise<Zip>;
  const mod = (await import("jszip")) as unknown as { loadAsync?: Load; default?: { loadAsync?: Load } };
  const load = mod.default?.loadAsync ?? mod.loadAsync;
  if (!load) throw new Error("The slide reader could not be loaded. Reload the page and try again.");
  let zip: Zip;
  try {
    zip = await load(buffer);
  } catch {
    throw new Error("This slide deck could not be read. Save it again as .pptx and try once more.");
  }
  return readSlides(zip);
}
