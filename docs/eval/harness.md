# The release harness (`npm run eval:all`)

BUILD-PLAN-4 phase 7. It runs the real Worker under `wrangler dev` with local storage and the real
Gateway behind `scripts/dev/gateway-proxy.mjs`, which keeps a personal key in memory only. Then it
measures ingest, retrieval, chat and study aids, and writes one JSON and one Markdown file per run.

```sh
CAIL_API_KEY=… npm run eval:all -- \
  --corpora <public corpora dir> --stress <stress dir> --fixtures <fixtures dir> \
  --models deepseek-v4.1-flash-1214,gpt-oss-120b \
  --parts ingest,retrieval,chat,studio --runs 5 \
  --persist <state dir> --ocr-cache <file> --out <dir> --label <name> \
  [--notebooks dh,punk] [--sets dh,public-en] [--kinds faq,discussion] [--var WHOLE_CONTEXT_CAP=60000] [--judge glm-5.3]
node scripts/eval/rejudge.mjs --in <run.json>   # judge a finished run's citations again
```

- **The stress corpus and the fixture manifest are copyrighted.** They live outside the repository:
  four notebooks of PDFs and notes, 15 questions per notebook with key phrases and types, and a manifest
  of titles, authors, years and DOIs. The raw JSON quotes them, so it stays outside too. Only the
  aggregate Markdown is copied here.
- `--persist` keeps local storage, so sources are indexed once and later runs reuse them. The same
  goes for study-aid evidence, which the Notebook stores per source.
- Scanned pages are found by the page classifier (`client/src/ingest/pageMap.ts`, as the page does).
  They are rendered with `pdftoppm`, a development tool only, and read through `/api/ocr`.
  `--ocr-cache` keeps the result.
- `retrieval` uses `/__eval/search`, a route that exists only in `scripts/dev/dev-worker.ts` in
  real-Gateway mode. It runs the first search a chat turn makes, with no model involved.

## Measures

| Measure | How |
|---|---|
| Markup leaks | `hasToolMarkup` on the streamed answer |
| Answered and cited | answerable questions with at least one citation and no error |
| Key-passage recall (chat) | answerable questions with key phrases where a cited passage contains one (letters and digits only, so line breaks and hyphens do not matter) |
| Key passage in top 12 (retrieval) | the same test on the 12 hits of the first search: the hit passage itself, or the hit with the neighbours the model is also shown |
| Citation precision | per citation: a key-phrase passage counts as supported. Otherwise the judge grades the passage against its sentence as `full`, `partial` or `none`. Reported three ways: full or partial; full only; ALCE (full, or partial in a sentence its cited passages support together) |
| Citation recall | per factual sentence: the judge says the sentence's own cited passages support it |
| Faithfulness | per factual sentence: some passage the answer cited supports it |
| Unanswerable | questions whose sources do not say: the answer carries `[[nosource]]` |
| Wrong no-source | answerable questions answered with `[[nosource]]` and no citation |
| Invented IDs | `dropped_citations` from the `done` event (IDs the model wrote that were never shown) |
| Study aids | per output: failure, sources used / offered (timeline: offered sources the manifest marks as dated), largest share of items from one source, citations that resolve to passage text, the share of evidence candidates whose quote verified, and, on run 1, the judge's verdict on 4 items per output and on each sampled quiz's marked answer |
| Cost | the `/quota` delta per part (the Gateway's own estimate, which lags by a few seconds), plus usage-priced cost from the proxy when replies carry usage |

The judge is `glm-5.3`, called through the proxy at temperature 0 in JSON mode. Agreement with a second
reader is recorded with each run's results.

## A person's check of the judge (`scripts/eval/agreement-page.mjs`)

BUILD-PLAN-5 phase 0A. A local page that asks a person to grade what the judge graded, without
showing the judge's verdict until the last item is done.

```sh
node scripts/eval/agreement-page.mjs --in <run.json> [--in-b <run.json>] --out <human.json> --seed 5
node scripts/eval/agreement-page.mjs --out <human.json> --report
```

- **Part A, 50 graded citations** from the `--in` runs: every citation the judge graded `none`, then
  `partial` and `full` in equal numbers up to 50. Keyed citations were never judged and are left out.
- **Part B, 30 sentences**: factual sentences that cite at least one passage, 15 the judge found
  supported by their own citations and 15 it did not, each shown with the passages it cites. Runs
  given with `--in-b` are read for part B only (a run with high recall has few unsupported sentences).
- Keys: `1` full, `2` partial, `3` none (part B: `1` supported, `3` not); `u` undoes. Each answer is
  written to `--out` at once, and reopening resumes.
- The end screen and `--report` give, for each part, agreement, Cohen's kappa and the confusion
  table; for part A also agreement on "supports at all" (full or partial against none).
- **Gate:** "supports at all" at least 90% on part A, and agreement at least 90% on part B. If either
  fails, revise that judge prompt, rejudge the stored answers (`rejudge.mjs`), and re-score only the
  items whose verdict changed.
- `--in` and `--out` quote the sources, so they stay outside the repository. Only the aggregate is
  copied into `docs/eval/`.
