# CAIL Notebook

A CUNY AI Lab research notebook: add your own sources (PDFs, Word files, web pages, pasted text,
transcripts), ask questions and get answers that cite the passages they rest on, and turn the
sources into summaries, study guides, FAQs, timelines and quizzes. Every citation opens the source
at the cited passage.

It is an unlisted beta for CUNY AI Lab members, behind CUNY Login, at
`https://tools.ailab.gc.cuny.edu/notebook/`.

## Using it

- **Add sources** with Add source, or drop files anywhere on a notebook. Several files can be
  chosen or dropped at once; each gets its own row with its progress, and can be retried, read
  as scanned pages, or cancelled on its own. Pasted text and web addresses use the same dialog.
- **Recordings** (MP3 or WAV up to 4 hours; M4A, MP4, MOV, WebM, Ogg or FLAC up to 20 minutes)
  become transcripts. The row says how long the recording is and what transcribing it will cost
  from the person's allowance (about $0.03 an hour), with the warning "Do not add recordings of
  students or of research participants.", and nothing is sent until Transcribe. Citations and the
  reader show times ("At 12:34"); Go to, in a transcript's reader, opens the section at a time.
- **Ask** in the conversation. Answers stream in and cite numbered passages; resting on a number
  previews the passage, and choosing it opens the source beside the answer (a sheet on a phone).
  An empty conversation offers questions the sources can answer, written with each source's
  summary (Refresh summary, in a source's menu, writes them for sources added earlier).
- **The owner's notes for the people a notebook is shared with**: a short description shown above
  the conversation ("Start here"), and how it answers (the notebook's options, "How this notebook
  answers"): standard, or tutor mode, which asks the student to try first and gives hints before
  explanations, plus optional instructions. Members can always read both; neither changes study
  aids, and answers still cite the sources.
- **Studio**: the tiles make a summary, a study guide, an FAQ, a timeline, a quiz, flashcards or
  discussion questions from the ticked sources, with an optional focus ("week 5 readings"). An
  opened study aid says how many of the sources it drew on. **Table** compares the sources side by
  side: name up to six columns (or start from "Literature review"), and each ticked source becomes
  a cited row, filled one source at a time. Notes sit beside them.
- **Find in sources** finds exact words in every source, ticked or not; selecting text in the
  reader offers "Ask about selection" and "Add selection to a note". Long sources get an outline
  (sections with short summaries) that the reader's Sections list and study aids use. "Edit
  details" sets a source's authors and year, which name it in citations ("Du Bois 1903").
- **PDFs**: "Show original page" marks the cited passage on the page when it can be found there.
- **Getting work out**, all in the browser: a study aid downloads as Markdown, flashcards and key
  terms as CSV, and a quiz as a Brightspace question-library CSV (not yet tried in a real course);
  answers and notes download as Markdown; a study aid or a note prints alone. Passage IDs in a note
  (`[S3.41]`) open the reader. **Read aloud** on answers, study aids and notes uses your device's
  own voice (the Web Speech API); quality varies by browser, and no hosted voice is involved.
- **Go to… (Ctrl K, or ⌘K on a Mac)** finds a notebook, a source or an action by typing. The same
  button is in the top bar.
- On a phone the three panes are tabs (Sources, Chat, Studio) that can also be swiped.

## What is stored, and for how long

Notebooks, the text of their sources, their search index, conversations, notes and saved outputs
are stored in the CUNY AI Lab's Cloudflare account (one Durable Object per notebook, with an index in
D1). Uploaded PDF and Word originals are kept in R2 so the viewer can show the original page.
Recordings are not kept anywhere: each part passes through to the Gateway and only the transcript
is stored. A
notebook is deleted, with everything in it, 400 days after it was last used; the page warns 30 days
ahead and offers Keep. With `RETENTION_EMAIL` set to `"on"` (on since December 19, 2026; `"off"` stops it), the daily sweep also
asks Admission (`AdmissionSharing.sendRetentionWarning`, which looks up the owner's address itself)
to email the owner once per deletion date (`migrations/0008_retention_warning.sql`): only an
accepted warning counts; a refusal or an unknown outcome is never resent; a request to wait, or
Admission being unreachable, is retried later with the same request ID. Using the notebook or Keep
forgets the warning. Deleting a notebook deletes it at once, after a confirmation. Removing a
source or a note takes it off the screen at once with Undo for a few seconds; the delete is sent
when the Undo bar goes (or, with `keepalive`, when the page is closed).

Questions and passages are sent through the CUNY AI Lab Gateway to the model the person picks; the
person's own Gateway allowance pays for every call. Only models that passed every chat gate of a
release run can be picked (`CHAT_MODELS_VERIFIED`, checked against the newest
`docs/eval/release-*.md` by `scripts/verify-release.mjs`); with one, the header names it. Operational logs carry request IDs, route
templates, status codes, durations and counts only: never a question, a title, source text, a web
address or the person's identity.

**Do not add student work or identifiable research data.**

## How it works

- `worker/src/index.ts`: a Hono Worker reached only through CAIL Doorway's `NOTEBOOK` service
  binding (no route, no workers.dev address). Each request carries two identity assertions, one for
  this tool (`cail:notebook`) and one for the Gateway (`cail:gateway`); both are verified with
  `@cuny-ai-lab/cail-identity`. Writes must come from `https://tools.ailab.gc.cuny.edu`.
- `worker/src/store/NotebookStore.ts`: one SQLite Durable Object per notebook, named from the
  verified subject and the notebook ID (`worker/src/store/address.ts` is the only place that maps
  them), holding sources, passages, int8 embeddings, an FTS5 index, threads, notes and outputs.
- Ingestion happens in the browser (pdf.js, mammoth); the Worker splits text into passages of
  about 120 tokens and embeds them with `bge-m3` through the Gateway in resumable steps. Scanned
  pages, and large pictures on text pages that the PDF holds no words for (screenshots), are read by
  a vision model after the person confirms; a picture is cropped and its words follow the page's
  own, labelled. What was read is kept, so Retry never pays twice. Recordings are decoded in the
  browser (its own decoder, no added library) to 16 kHz mono WAV and cut at pauses into parts of
  at most four minutes; `POST /api/transcribe` sends one part (at most 8 MB) to Whisper through
  the Gateway's `/v1/run`, once, and returns its timed segments. Parts go one at a time; a failed
  part can be retried without redoing the others. The recording itself is never stored: only the
  transcript is (`docs/eval/transcription.md`).
- Retrieval: vector scan plus BM25 (FTS5) fused by reciprocal rank, with neighbouring passages.
- Chat (`worker/src/chat.ts`): small notebooks are read whole (up to 60,000 tokens, or half the
  chosen model's context window up to 200,000); larger ones are searched with the question first,
  then the model may make up to three more rounds of `search`/`read_passages` tool calls before a
  streamed answer. The line under an answer says whether it read the sources whole, which sources
  its passages came from, or that nothing matched. The model cites passage
  IDs (`[S2.14]`); the Worker keeps only IDs it supplied that turn and turns them into numbered
  citation chips.
- Studio outputs (`worker/src/artifacts/`): one JSON-mode call validated against a schema; an output
  with too few valid citations is refused. Sources too long to read whole supply up to 40,000
  tokens of passages: first a share for every source (up to 1,500 tokens each), then the best
  matches across them all. What it drew on and the focus are kept in the stored JSON (`_meta`).
- The Gateway is reached only through the `GATEWAY` service binding (`GatewayInternal`).
- Web-page sources: the Worker runs with `global_fetch_strictly_public` (egress to public addresses
  only), refuses private-looking names and the lab's own hosts, and re-checks every redirect hop.
- Per-person storage (500 MB) is reserved in D1 in one conditional statement before an upload
  starts, so concurrent uploads cannot pass the limit together.
- Sharing (`migrations/0004_share_by_email_and_class.sql`, `worker/src/sharing.ts`): Doorway gives
  the tool only an opaque subject, never an email. The owner types or pastes CUNY email addresses, or
  picks a class they teach, and Admission's `AdmissionSharing` entrypoint does the rest:
  - each address becomes an opaque sharing handle, so a person whose CUNY Login address matches gets
    the notebook at once (Admission tells the tool a signed-in person's handles and current classes,
    cached in D1 for five minutes, at most an hour stale during an Admission outage);
  - each address also gets an invitation email from Admission (sent whether or not the person has
    CAIL access, so it reveals nothing): a single-use link, valid 30 days, that lets in whoever
    signs in from it, which covers people whose CUNY Login address differs; it says how to request
    access. Only the link's SHA-256 is stored; removing the person withdraws it and the access of
    whoever used it. Sharing again or Resend sends a fresh link.
  Suggestions are only people the owner shared with before and people who shared with them. People
  with access can read sources, chat, and make notes and study aids; they can add sources unless the
  owner turns that off (`migrations/0005_sharing_settings.sql`), and change or delete only what they
  added. Each person ticks their own sources: the owner's ticks are everyone's starting point and
  are stored on the source; a member's are kept in their browser and sent with each question.
  A member's notes and study aids are private to them until they show them to everyone (store
  schema v4, `shared`); the owner's are shown to everyone until made private, and the owner may
  delete what a member has shown. Conversations stay private to the person who started them.
  Limits are per person: the owner keeps 500 notes and 200 study aids, each member 100 and 40, and
  members together at most 1,500 and 400 (`ITEM_LIMITS` in the store). The Share dialog shows the
  owner how many private items members have made (never their content) and can delete them.
  Leaving deletes the member's private notes, study aids and conversations; so does the owner
  removing the share that gave them access (`share_authors` in `0005`, recorded when a member opens
  the notebook or saves something), unless another share still covers them. Renaming,
  deleting and sharing are the owner's. Their uploads count against the owner's storage; their
  questions spend their own Gateway allowance. Up to 100 people and 10 classes per notebook. The
  hand-made links of `0003_sharing.sql` are gone; people who joined by one keep their access.
- Personal copies (`migrations/0007_copies.sql`): a member can make their own copy of a shared
  notebook ("Make my own copy" in the notebook's options), and the owner can duplicate one. The copy
  is a new notebook of the copier's with the sources' text, outline and search index (vectors
  copied, the full-text index rebuilt), keeping the source numbers; not the original files,
  conversations, notes, study aids, sharing or instructions. It is filled one part of one source at
  a time, each step checking again that the copier still has access and copying is still allowed;
  an unfinished copy says how far it got and offers Continue. No model call and no allowance. The
  owner can forbid copies in the Share dialog; notebooks shared before this release start with
  copying off, new ones allow it. A copy is the copier's: losing access later does not remove it.
  **Storage:** every copy stores the text and index again in the copier's own 500 MB (a copy is
  refused when the text would not fit); this is the approved standing cost of the feature.

## Develop

Node 24.7 or later.

```bash
npm ci
npm run check   # types, logging rule, release config, worker + client tests, build, dry-run deploy
npm run dev     # http://127.0.0.1:8787/notebook/ with a test identity issuer and a scripted Gateway
npm run e2e     # Playwright + axe against `npm run dev` (needs `npx playwright install chromium`)
```

`npm run dev` runs the real Worker under `wrangler dev` behind `scripts/dev/dev-worker.ts`, a stand-in
for Doorway that signs both identity legs. With `CAIL_API_KEY` set to a personal Gateway key, model
calls go to the real Gateway through a local proxy that keeps the key in memory and charges its owner;
the key is never printed or written. `npm run eval:citations` (same key) runs the citation evaluation.

`docs/eval/` has the Gateway probe, the Doorway streaming check and the citation evaluation.

## Release

Pushing to `main` does not deploy. A release is the "Check and private release" workflow, run by
hand for an exact `main` commit, in the `production` environment (secrets `CLOUDFLARE_API_TOKEN`,
`CLOUDFLARE_ACCOUNT_ID`, `CAIL_IDENTITY_JWKS`). It applies D1 migrations, deploys with the commit as
the version tag, and reads the deployment back with `scripts/verify-release.mjs --deployed`.

## License

GNU Affero General Public License v3.0 or later (`LICENSE`). © 2026 CUNY AI Lab.

Third-party code shipped to the browser: pdf.js (Apache-2.0), mammoth (BSD-2-Clause), markdown-it
(MIT), React (MIT). Fonts, self-hosted from `client/src/assets/fonts/` (Latin and Latin Extended
subsets from Fontsource): Atkinson Hyperlegible Next (Braille Institute) and Source Serif 4 (Adobe),
both under the SIL Open Font License 1.1 (`OFL-atkinson.txt`, `OFL-source-serif.txt`). The CUNY AI Lab
logos in `client/src/assets/logos/` are the Lab's own. In the Worker: Mozilla Readability (Apache-2.0), linkedom (ISC), Hono (MIT), zod
(MIT).
