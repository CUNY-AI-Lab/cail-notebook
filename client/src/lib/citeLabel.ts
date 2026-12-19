// How a source is named in citations: "Du Bois 1903", "Du Bois and Washington 1903", "Du Bois et
// al. 1903", or its title when no author is known. The chip itself stays a number.

export interface Bibliographic {
  title: string;
  authors: string[];
  year: string | null;
}

/** The family name as entered: "W. E. B. Du Bois" → "Du Bois"; "Du Bois, W. E. B." → "Du Bois". */
export function familyName(name: string): string {
  const clean = name.replace(/\s+/gu, " ").trim();
  if (clean.includes(",")) return clean.split(",")[0]!.trim();
  const parts = clean.split(" ");
  if (parts.length === 1) return clean;
  // Keep particles that belong to the family name ("Du Bois", "van der Berg", "de la Cruz").
  let at = parts.length - 1;
  while (at > 0 && /^(da|de|del|della|der|di|du|la|le|van|von|bin|ibn|al|el)$/iu.test(parts[at - 1]!)) at--;
  return parts.slice(at).join(" ");
}

export function citeLabel(source: Bibliographic): string {
  const names = source.authors.map(familyName).filter(Boolean);
  if (!names.length) return source.title;
  const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} et al.`;
  return source.year ? `${who} ${source.year}` : (who as string);
}

// The notebook's sources by ID, kept current by the notebook view, so a citation's label can use
// the source's authors and year wherever it is shown.
const known = new Map<string, Bibliographic>();
export function rememberSources(sources: Array<Bibliographic & { id: string }>): void {
  known.clear();
  for (const s of sources) known.set(s.id, { title: s.title, authors: s.authors ?? [], year: s.year ?? null });
}

/** "Du Bois 1903" when the source has authors, else null. */
export function authoredLabel(sourceId: string): string | null {
  const source = known.get(sourceId);
  return source?.authors.length ? citeLabel(source) : null;
}

/** A table row's source: "Du Bois 1903 (S3)", or "S3 The Souls of Black Folk". */
export function rowLabel(sourceId: string, n: number): string {
  const source = known.get(sourceId);
  if (!source) return `S${n}`;
  return source.authors.length ? `${citeLabel(source)} (S${n})` : `S${n} ${source.title}`;
}

/** A cited source in a list: "Du Bois 1903, The Souls of Black Folk (S3)", or "S3 The Souls of Black Folk". */
export function sourceRef(citation: { source_id: string; source_n: number; source_title: string }): string {
  const label = authoredLabel(citation.source_id);
  return label ? `${label}, ${citation.source_title} (S${citation.source_n})` : `S${citation.source_n} ${citation.source_title}`;
}
