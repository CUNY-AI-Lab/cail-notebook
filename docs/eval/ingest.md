# PDF ingest measures (BUILD-PLAN-4 phase 5)

Run: `node scripts/eval/ingest.mjs <fixtures dir> --crossref` on December 19, 2026, build plan-4 (phase 5).
The fixtures are 51 PDFs (1,562 pages) from the December 19 stress test, kept outside the repository
because they are copyrighted. Their manifest (`fixtures.json`) gives, per file, the title, authors,
year and DOI checked against the PDF, and the scanned and picture pages checked by rendering the pages
and listing their images. Items the manifest marks unverified are listed there.

## Page classes

| Measure | Before (40-character rule) | Now | Gate |
|---|---|---|---|
| Truly scanned pages caught (star1989 pp. 1–34, the 1967 Times clipping) | 33 of 35 (star1989 p. 1 carries a 54-character database footer, the clipping a 46-character date line) | 35 of 35 | ≥ 98%: pass |
| Born-digital text pages offered for OCR | 51 (Broussard 21, Pomerantz 14, Risam 9: half-titles, blank versos) | 0 of 1,527 | 0: pass |
| Picture pages offered (covers, EBSCO notice images, a full-page map) | 6 | 0 | (not a gate) |

How: pages with fewer than 100 non-space characters are checked for images with pdf.js's operator
list (`imageCoverage`); 60% coverage or more is a scan. A lone image page in a document that is at
least 80% text pages is a cover, figure or notice, not a scan. A text layer more than 30% unreadable
characters is `broken` and offered for OCR as well. None of the fixtures has a broken page; the unit
tests cover it.

Caveat: the thresholds (100 characters, 60% coverage, 80% text share) were chosen while looking at
these same fixtures, so the perfect score is an in-sample result. A born-digital document with a
single genuinely scanned page in it (an inserted letter) would now have that page treated as a
picture; runs of two or more scanned pages are still offered.

## OCR cost shown before reading

The prompt now names the pages and the cost: "Pages 1–34 look scanned. Read them with a vision
model? This uses your allowance: about $0.11." The per-page figure (`OCR_USD_PER_PAGE`, $0.003) is
computed from the catalog price of the default OCR model (qwen3-vl-235b-a22b-instruct, $0.53 in and
$2.66 out per million tokens) for about 2,600 tokens in and 600 out per page. It has not yet been
checked against a live OCR run's Gateway cost (see the phase 7 harness results).

## Headings

| Measure | Result |
|---|---|
| PDFs with a usable outline (section bookmarks, not JSTOR "p. 110" or "image 3" bookmarks) | 8 of 51 |
| Outline entries placed on a line of their page (what the page uses when there is an outline) | 90 of 120 (75%) |
| Outline entries found by type size alone (the method used when there is no outline) | 37 of 120 (31%) |

Type size alone misses headings set in bold at body size (Velios, Feinerer); pdf.js's text content
does not say which font is bold, and reading the fonts would need the operator list for every page.

## Titles, authors and year

Measured without the summary step (which needs the model; it is measured in the phase 7 harness).

| Measure | Result | Gate |
|---|---|---|
| DOI-named files given their real title | 2 of 3 | every one: fail. The third (`10.1215@01642472-23-3-484-85-19`) is not a registered DOI (Crossref 404, manifest: "file name only"); its title must come from the summary step |
| Journal articles with the manifest's title | 31 of 43 | |
| Journal articles with title, authors and year all matching | 19 of 43 (44%) | ≥ 90%: not met without the summary step |
| Identified through Crossref | 21 of 51 | |
| Titled from PDF metadata | 14 of 51 (11 right) | |

Misses: DOIs that Crossref does not know (two Unisa Press DOIs return 404 at Crossref; one DOI is
registered with DataCite), DOIs not printed on the first two pages (walker2015), and metadata titles
that are typesetters' job names (now rejected) or chapter titles with a number ("6. The Numbers…").
