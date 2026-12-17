# Citation evaluation (plan task 1.22)

Run 2026-12-17 against the real Gateway, with a personal key held in memory by a local proxy
(`scripts/dev/gateway-proxy.mjs`). The Worker ran under `wrangler dev` with fresh local storage
(`scripts/dev/dev-worker.ts`). Every source went in through the public API, the scanned book page by
page through `/api/ocr`. Each question was asked in a new thread. Harness: `scripts/eval/citations.mjs`;
questions and answer keys: `scripts/eval/questions.json`; raw results: `citations-2026-12-17.json`.

- Answer model: `deepseek-v4.1-flash-1214` (the catalog's recommended default at the time).
- Embeddings: `bge-m3`. OCR: `qwen3-vl-235b-a22b-instruct`.
- Judge for citations that do not contain a key phrase: `glm-5.3`, temperature 0, JSON verdict.

## Corpora (all public domain)

| Corpus | Source | Size | Answer path |
|---|---|---|---|
| English | *The Federalist* No. 10 (Madison, 1787), Project Gutenberg #1404 | 3,031 words | whole context |
| Spanish | "Nuestra América" (Martí, 1891), es.wikisource | 3,784 words; 2 of 10 questions asked in English | whole context |
| OCR'd book | *The Souls of Black Folk* (Du Bois, 1903), Gutenberg #408, rendered to 216 page images (Times, 21 pt, light noise, 0.4° skew) and read back with `/api/ocr` | 68,628 words, ~100k tokens | retrieval (tool loop) |

The page images stand in for a scanned book: making them from known text lets the run measure OCR
recall exactly. They are cleaner than a real 1903 scan, so the OCR figure is a best case.

## How a citation is scored

- **Answer cited:** the answer carries at least one valid citation chip (IDs the server could resolve).
- **Citation correct:** the cited passage contains one of the question's key phrases, or the judge says
  the passage supports the sentence the chip ends.
- **Key passage cited:** at least one citation in the answer points at a passage containing a key phrase.

## Results

| | Answers cited | Key passage cited | Citations | Correct |
|---|---|---|---|---|
| English | 10/10 | 10/10 | 32 | 31 (97%) |
| Spanish | 10/10 | 10/10 | 35 | 30 (86%) |
| OCR'd book | 10/10 | 10/10 | 88 | 74 (84%) |
| **All** | **30/30 (100%)** | **30/30** | **155** | **135 (87.1%)** |

Targets: at least 90% of answers cited (met: 100%) and at least 85% of citations correct (met: 87.1%).
No invented IDs reached the page (0 dropped), no turn failed, and the Gateway returned no errors in
643 calls. OCR read 216 pages in 362 s with 99.96% mean word recall and no truncated page. Mean answer
time: 2.2–2.5 s for whole-context answers, 6.2 s for the retrieval path. The Gateway's own estimate
of the whole run, OCR included, was about $0.43.

## What changed between runs

The first run (same corpora and questions) scored 117/141 citations correct (83.0%), with the OCR'd
book at 59/76 (77.6%). Search results then showed a hit and its two neighbours as one block under the
hit's ID, so a sentence quoting a neighbour was cited to the wrong passage. Search results now list the
hit and its neighbours as separate `<passage>` elements, each with its own ID (store test "returns
each hit's neighbours as separate citable passages"), and the citing rules ask the model to cite the
passage that itself contains what it states. The second run is the one reported above.

## Limits of this measure

- The judge is conservative: several "unsupported" verdicts are quotations that run across two
  adjacent passages, or summaries of a passage's neighbour. Read the raw results before tuning further.
- Thirty questions, one answer model, one run each. Treat the figures as a regression baseline, not a
  benchmark.
- Re-run with `CAIL_API_KEY=... npm run eval:citations -- --corpora <dir> --ocr-cache <file>`.

## Making the corpora

Into one directory `<dir>`:

1. `en-federalist-10.txt`: from Gutenberg #1404 (`pg1404.txt`), the text from the second "FEDERALIST
   No. 10" heading up to "FEDERALIST No. 11", with hard line wraps joined inside paragraphs.
2. `es-nuestra-america.txt`: the plain-text extract of "Nuestra América" from the es.wikisource API
   (`action=query&prop=extracts&explaintext=1`).
3. `souls-pages/NNN.txt`: Gutenberg #408 between the START and END markers, unwrapped, then packed
   into pages of at most 2,400 characters at paragraph (or sentence) boundaries: 216 pages.
4. `souls-scans/NNN.jpg`: each page rendered with ImageMagick:
   `magick -size 1120x1634 -background white -fill black -font "Times New Roman.ttf" -pointsize 21
   -gravity northwest caption:@NNN.txt -bordercolor white -border 60 -attenuate 0.3 +noise Gaussian
   -rotate 0.4 -background white -flatten -quality 80 NNN.jpg`.
