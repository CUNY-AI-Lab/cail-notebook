# CAIL Notebook, round 3: usefulness

December 18, 2026. Reviewed at `main` `64d0b22` (what production runs). Rounds 1 and 2 covered the interface; this round covers what the tool does for people, and where it falls short.

**How this was done.** I read the Worker, the store, the prompts and the client, and ran the app locally (`npm run dev`, scripted Gateway, Node 24) through a short walk: new notebook, two pasted sources, a question, an FAQ, the list. Screenshots are in `ui-review/r3/`. The scripted Gateway gives canned answers, so judgments about answer quality come from the code, the citation evaluation (`docs/eval/citations.md`) and the RF test recorded in the vault note, not from fresh real-model runs. Statements about NotebookLM, Elicit, Perplexity Spaces and open-notebook are from what I know of them, not checked today. The dev server is stopped. Nothing was committed, deployed or sent.

**Cost lens.** Each item says what it adds to the standing infrastructure. "None" means no new binding, service, queue or scheduled job, and no meaningful new storage. More model calls are noted but not counted against an item, as instructed.

---

## 1. The short version

The core is sound: answers cite exact passages, citations open the source, the evaluation passes, and sharing reaches a whole class. The biggest gaps are not missing features from NotebookLM's list. They are these:

1. **A class share does not behave the way an instructor would expect.** Every student's notes and study aids are visible to the whole class, students cannot choose which sources to ask about, and the instructor's ticks change everyone's answers. Details in section 2.
2. **Study aids on a large notebook read very little of it.** Above 150,000 tokens, a study aid is built from 60 passages of about 120 tokens each, about 7,000 tokens in total, found by five fixed English searches. That is why the FAQ covered 14 of 40 sources.
3. **Nothing leaves the tool except through the clipboard.** No download, no print layout, no quiz export. Saved answers lose their working citations.
4. **Two honesty bugs in answers**: the "found no relevant passages" footer on answers that have content, and `[[nosource]]` landing mid-sentence. Both have a specific cause in the code.
5. **Source types stop short of what a course uses**: no slides (PPTX), no images, no audio or video.

The first batch I recommend (section 6) fixes 1, 2, 4 and most of 3 with no new infrastructure.

---

## 2. Findings from the code that were not on the open-items list

These are facts about today's behaviour. Each is the reason for an item below.

**F1. In a shared notebook, notes and study aids are common to everyone.** `listNotes()` and `listArtifacts()` in `worker/src/store/NotebookStore.ts` return every row; the `author` column added in schema v3 is used only to decide who may edit. In a class of 30, a student who presses "Save to notes" publishes that answer to 29 classmates and the instructor, and the Studio list fills with 30 people's quizzes. Conversations are private; these are not. The page does not say so.

**F2. Which sources are ticked is one shared setting, and members cannot change it.** `included` is a column on `sources`. `PATCH /notebooks/:id/sources/:sid` runs `mayChange` before it looks at the body, so a student who unticks a reading they did not add gets "Only the notebook's owner… can change this". A student cannot ask about only this week's reading. When the instructor unticks a source, it is unticked for the whole class, mid-session. The chat and studio routes already accept a per-request `sourceIds` list, so the server side of a fix exists.

**F3. Members' uploads count against the owner's 500 MB**, and any class member can add up to the 50-source limit. There is no way to share a notebook that students can use but not add to.

**F4. Cause of the "found no relevant passages" bug.** In `worker/src/chat.ts`, the footer is chosen from `readSources`, which is filled only when a tool returns passages. In retrieval mode the system prompt already contains every source's summary and topics (`retrievalPrompt` → `sourceList`). A model can answer a broad question ("what is this notebook about?") from those summaries without calling `search` at all. The answer has content, `readSources` is empty, and the footer says "Searched the sources; found no relevant passages" although nothing was searched. The same happens when it calls only `list_sources`. Those answers are also uncitable, because summaries have no passage IDs.

**F5. Cause of the FAQ covering 14 of 40 sources.** `worker/src/artifacts/run.ts`: above `studioWholeTokens` it runs the five fixed queries in `STUDIO_QUERIES` ("why does", "how does it work"…), takes hits until it has `SEARCHED_PASSAGES = 60` passages, and stops. Each hit brings two neighbours, so that is about 20 hits across the whole notebook, with no attempt to give each source a share. The queries are English, so a Spanish corpus is matched only by the vector half of the search.

**F6. A source's summary describes only its first 6,000 tokens** (`SUMMARY_INPUT_TOKENS` in `worker/src/routes/api.ts`, `summaryInput` in the store). For a book, the summary and topics describe the front matter and introduction. Those summaries are what the model sees of a source before it searches, and what the study aids lean on in "summaries" mode.

**F7. The vault's open item "no PDF page viewer" is partly out of date.** `client/src/viewer/OriginalPage.tsx` already draws the stored PDF page ("Show original page"). What is missing is the highlight on that page, and opening on the page view by default for scanned sources.

**F8. Saved answers lose their citations.** "Save to notes" turns chips into text such as `[S3.41]` plus a list. In the note they are plain text; nothing opens the passage.

**F9. The reader shows three pages at a time**, so the browser's own Find covers only those pages. There is no way to find a word across a source or a notebook without spending a model call, though the FTS5 index for it is already there.

**F10. The retention warning is shown only on the page.** A notebook idle for 180 days is deleted; the 30-day warning appears when the owner opens the tool. An instructor who taught a course in spring and returns the next January never saw it. A spring course's notebook is deleted in November.

**F11. Indexing runs only while the page is open** (by design, so no credential is stored). Dropping 30 PDFs and closing the laptop pauses it; it resumes on return (`NotebookView.tsx`). That is the right trade for cost, but the page should say it.

---

## 3. Compared with similar tools, for CUNY's four cases

| Case | What the person does | Where CAIL Notebook is thin today |
|---|---|---|
| **Reading-heavy course (student)** | Opens the instructor's notebook, asks about this week's reading, makes a study guide, quizzes themselves, prints or saves it | Cannot narrow to this week's sources (F2); their notes and quizzes are public to the class (F1); no flashcards; no print or download; lecture slides (PPTX) cannot be added |
| **Instructor preparing a class** | Loads the readings, makes discussion questions and a quiz, shares with the class, reuses next year | No discussion-question or lesson-outline output; cannot steer a study aid ("week 5 only", "harder"); quiz cannot go to Brightspace; no instructions for how the notebook should answer students (NotebookLM's "configure chat", Perplexity Spaces' custom instructions); notebook is deleted between years (F10) |
| **Thesis literature review** | 40–100 articles; asks what the literature says about X; compares studies; exports with real references | Sources are named by file name, with no author or year; no table comparing sources (Elicit's main feature); 50-source limit; long-notebook study aids read 7,000 tokens (F5); nothing exports |
| **Staff with policy documents** | Finds what the policy says, quotes it, checks the page | No keyword search (F9); web-page sources cannot be refreshed when a policy page changes; cited PDF page is not highlighted (F7) |

What the others have that CUNY users would notice: NotebookLM has audio and video overviews, flashcards, mind maps, reports from a prompt, suggested questions drawn from the sources, slides, images, audio and YouTube as sources, and a chat-only way to share. Elicit has extraction tables across papers. Perplexity Spaces has custom instructions and live web search. open-notebook has user-defined "transformations" (a saved prompt run over a source).

What CAIL Notebook already does better for this audience: passage-level citations checked by the server, uncited paragraphs marked, class sharing tied to real rosters, private conversations, no data leaving the Lab's account and Gateway, and open-weight models.

---

## 4. Ranked improvements

Effort: **S** = up to two days, **M** = about a week, **L** = more. Ranked by value to CUNY users for the effort, within each group.

### 4.1 Quick wins

| # | What | Who and when | Effort | Infrastructure | Risks | Where |
|---|---|---|---|---|---|---|
| Q1 | **Make class sharing safe: each person's own ticks, private notes and study aids for members, no dead buttons.** (a) Ticks become per-person: kept in the browser (`localStorage`, per notebook) and sent as `sourceIds`; the owner's stored `included` stays as the default a member starts from. (b) Members see the owner's notes and study aids plus their own; the owner sees their own (not 30 students' quizzes). (c) Send `mine: true/false` on sources, notes and artifacts and hide Rename/Remove/Delete where the server would refuse. (d) One line in the Studio for members: "Notes and study aids you make here are visible only to you." | A student in HIST 210 asks about week 4's two readings only, saves an answer, and makes a quiz, without the class seeing any of it. The instructor's Studio shows only what they made for the class. Fixes F1, F2 and the open "Delete/Rename showing for members". | S–M | None. No schema change: the `author` column exists. | Changes behaviour for the few notebooks already shared: items members made disappear from other people's view. Small-group shares (a reading group) lose shared notes; if that matters, add a per-note "Share with the notebook" toggle later. Ticks kept in the browser do not follow a person to another device. | `worker/src/store/NotebookStore.ts` (`listNotes`, `listArtifacts`, `summaryRow` take the viewer), `worker/src/routes/api.ts`, `shared/types.ts`, `client/src/pages/NotebookView.tsx` (`sourceScope`), `client/src/sources/SourcesPane.tsx`, `client/src/notes/NotesPanel.tsx`, `client/src/studio/StudioPanel.tsx`; `test/sharing.test.ts`, `test/isolation.test.ts` |
| Q2 | **Fix the two answer-honesty bugs.** (a) Search first: before the first model round in retrieval mode, the Worker runs one `search` with the person's question and puts the hits in the conversation as if the model had asked. The model can search again. (b) Footer in three truthful forms: read passages from S…; searched N times and found nothing; answered without searching (which (a) makes rare). (c) Label summaries in the prompt as "for choosing where to search; not citable". (d) `[[nosource]]`: move the mark to the end of its paragraph in the renderer, the way the "uncited" mark is already placed, and show it once per paragraph. | Everyone. A person asks a broad question of a 40-PDF notebook and gets a cited answer and a footer that matches what happened. Also saves one model round, so retrieval answers come sooner (6.2 s mean today). | S | None | The first search uses the question as typed, which can be a poor query for a follow-up ("and the second one?"); keep the model's own searches. Prompt snapshot changes. Re-run `npm run eval:citations` to confirm no drop from 87%. | `worker/src/chat.ts` (`runTurn`, footer), `worker/src/prompts/chat.ts`, `client/src/chat/render.ts` (`nosource` rule, like `uncitedCore`); `test/chat.test.ts`, `test/prompts.test.ts`, `client/src/chat/render.test.ts` |
| Q3 | **Study aids that cover the notebook, and can be steered.** (a) Budget by tokens, not 60 passages: about 40,000 tokens. (b) Give every ticked source a share first (round-robin: its best hits for the kind's queries, searched per source), then fill the rest by rank. (c) Add the sources' own topics to the queries, so searches are in the sources' language. (d) A "Focus" box in Options ("week 5 readings", "only the methods", "harder questions"), added to the task and used as an extra query. (e) Say what it drew on: "Drew on 31 of 40 sources", with the list. (f) For notebooks too large even for that, make one short pass per source and merge (map-reduce); this is the M part and can come second. | A student makes an FAQ for the midterm from 40 readings and gets questions from across them. An instructor asks for a quiz on week 5 only. Fixes F5 and the open "FAQ coverage". | S for a–e; M with f | None | Larger prompts: slower (a study aid already takes up to a minute) and more allowance per output. The focus text is user-written prompt content: keep it inside the task line, capped at 300 characters, after the rules. | `worker/src/artifacts/run.ts`, `worker/src/prompts/studio.ts`, `worker/src/routes/api.ts` (body field), `client/src/studio/StudioPanel.tsx`, `shared/types.ts` (`Artifact.sources_used`); `test/prompts.test.ts`, new coverage test with 40 small sources |
| Q4 | **Get work out: download, print, quiz export, live citations in notes.** (a) "Download" beside "Copy as Markdown" for study aids, notes and answers (`.md`, made in the browser). (b) A print stylesheet so a study guide or quiz prints cleanly, with a list of cited passages at the end; "Print" button. (c) Quiz → a CSV in Brightspace's question-import format; flashcards/key terms → a two-column CSV that Anki and Quizlet import. (d) In notes, `[S3.41]` becomes a working chip (the client knows source numbers; `openViewer` takes a source and passage number). | An instructor moves a 10-question quiz into Brightspace in a minute. A student prints the study guide. A doctoral student pastes cited answers into a draft with the source list. Fixes F8. | S | None; all in the browser, no new dependency | The Brightspace CSV layout must be checked against D2L's current template before release. A note citation whose source was removed must show as plain text. | `client/src/studio/markdown.ts` (add `artifactToCsv`), `client/src/studio/StudioPanel.tsx`, `client/src/notes/NotesPanel.tsx`, `client/src/chat/render.ts` (ID rule for notes), `client/src/styles/` (`@media print`) |
| Q5 | **Two more study aids: flashcards and discussion questions.** Flashcards: term and definition, cited, shown as cards that turn over, with keyboard use. Discussion questions: open questions with what a good answer would draw on, cited, grouped by source or theme. | Students (flashcards are the most-used study format); instructors preparing seminar (discussion questions are the first thing they ask for). | S each | None | Each kind is a schema, a prompt, a view and a Markdown writer; the pattern exists. More tiles: keep the grid at six or seven. | `shared/types.ts` (`ArtifactKind`), `worker/src/artifacts/schemas.ts`, `worker/src/prompts/studio.ts`, `client/src/studio/ArtifactView.tsx`, `types.ts`, `markdown.ts`, `Icon.tsx` |
| Q6 | **Suggested questions from the sources, and an owner's "Start here".** (a) The ingest call that writes a source's summary and topics also writes three questions the source can answer (one more JSON field, same call). The empty conversation shows questions from the ticked sources instead of the three generic ones. (b) The owner can write a short description shown at the top of the conversation to everyone ("Readings for weeks 1–6. Start with the Du Bois."). | A student opening a shared notebook for the first time sees what it is for and three good questions. This is the onboarding NotebookLM does well. | S | None. One new column in the notebook's store (schema v4, append-only) and one in D1 (migration 0005) | Existing sources have no questions until re-summarised: fall back to the generic three. The description is shown as text, never sent to the model. | `worker/src/prompts/chat.ts` (`sourceSummaryMessages`), `worker/src/routes/api.ts` (job step), `worker/src/store/schema.ts`, `migrations/`, `client/src/chat/ConversationPane.tsx` (`EmptyState`) |
| Q7 | **Find in sources without a model.** A search box over the notebook's FTS index: results as source, page and snippet; choosing one opens the reader at the passage. Also offered in Go to… | Staff looking for the clause that mentions "bereavement"; a student checking whether a term appears at all. Free, exact, instant. Fixes F9. | S–M | None; the index exists | FTS5 `unicode61` does no stemming ("policies" ≠ "policy"); say "exact words". | New `GET /notebooks/:id/search` in `worker/src/routes/api.ts` over `NotebookStore.search` with `vector: null`; `client/src/sources/SourcesPane.tsx`, `CommandPalette.tsx` |
| Q8 | **More kinds of source, parsed in the browser.** (a) PowerPoint `.pptx`: text per slide plus speaker notes, slide number as the page. JSZip is already shipped inside mammoth. (b) Images (`.jpg`, `.png`): one page through the existing `/api/ocr` route. (c) Several web addresses at once (one per line). (d) "Fetch again" for a web-page source. | Students add lecture slides and a photo of a handout. Staff refresh a policy page that changed. | S–M (pptx M, the rest S) | None. Slides and images kept as originals count toward the existing 500 MB. | PPTX text order and tables are imperfect; say so. Fetching again changes passage numbers, so old citations to that source must be marked "source updated" (or the refresh adds a new source and offers to remove the old one, which is simpler and safer). | `client/src/ingest/` (new `pptx.ts`), `client/src/ingest/ingest.ts` (`ACCEPT`, `fileType`), `client/src/sources/uploads.ts`, `AddSourceDialog.tsx`, `worker/src/routes/api.ts` (`from-url`), `shared/types.ts` (`SourceKind`) |
| Q9 | **Read more of the notebook at once when the model can.** `wholeContextTokens` is 60,000 for every model. Make it follow the chosen model's `context_length` (already in the catalog), for example half of it, capped at 200,000. | Mid-sized notebooks (a course's 15 articles) get whole-context answers, which in the evaluation were faster (about 2.4 s against 6.2 s) and more often correctly cited (97% and 86% on the two whole-read corpora, 84% on the retrieval one; the retrieval corpus was also the OCR'd one, so the gap is not all retrieval's). | S | None | Each question costs more of the person's allowance and is slower to start. Offer it as the default with the cap as an env var so it can be lowered in a day. | `worker/src/limits.ts`, `worker/src/routes/api.ts` (where `wholeContextTokens` is passed), `worker/src/gateway/client.ts` (`CatalogRow`) |
| Q10 | **Say the things the page leaves unsaid.** "Indexing continues while this page is open" under a running upload (F11); "Summary of the opening pages" on long sources (F6) until B3 lands; for members, whose storage and whose allowance. | Everyone; prevents the two most likely support questions. | S | None | None | `client/src/sources/SourcesPane.tsx`, `client/src/sharing/` |
| Q11 | **Keep notebooks across the academic year.** Raise idle retention from 180 to 400 days, or exempt notebooks shared with a class. Keep the in-page warning. | An instructor who teaches a course once a year. Fixes F10 without email. | S (a config var) | **Small standing storage**: idle notebooks live about twice as long. At beta scale this is cents a month (Durable Object storage is roughly $0.20/GB-month, R2 roughly $0.015/GB-month); at 1,000 users it could add a few dollars to the $15–20 estimate. | Changes what the README and the page promise about retention; a data-retention statement is a decision, not a tweak. | `RETENTION_DAYS` var, `worker/src/limits.ts`, `README.md`, the page's retention text |

### 4.2 Bigger bets

| # | What | Who and when | Effort | Infrastructure | Risks | Where |
|---|---|---|---|---|---|---|
| B1 | **Notebook instructions and a tutor mode.** The owner writes up to about 1,000 characters on how the notebook should answer ("Ask the student what they think first; give hints before answers; answer in Spanish"), with one built-in preset, "Tutor". Appended after the citing rules, which stay fixed. Members see that instructions are set and can read them. | An instructor who wants the class notebook to coach, not hand over answers. This is the feature instructors ask of every AI tool, and the one that most separates a course tool from a general one. | M (mostly prompt testing) | None. One text column. | Instructions are prompt content written by one person and applied to others: keep them after the rules, cap the length, show them to members, never let them change what is citable. Needs its own small evaluation (does tutor mode still cite?). | `worker/src/prompts/chat.ts`, `worker/src/chat.ts`, D1 migration or store schema v4, owner-only route in `worker/src/routes/api.ts`, a settings sheet in `client/src/pages/NotebookView.tsx` |
| B2 | **A class notebook students can use but not add to, and can copy.** (a) An owner setting per share: "can add sources" on or off; off by default for class shares. (b) "Make my own copy": a member gets a personal notebook with the same sources to add to. | (a) protects the instructor's 500 MB and keeps the reading list clean (F3). (b) is how a student takes the course readings into their own paper. | (a) S; (b) M–L | (a) None. (b) **Standing storage**: every copy duplicates the text, the vectors and, if kept, the originals. Thirty students copying a 200 MB notebook is 6 GB. Copy text and index only, and leave originals behind, to keep it small. | (b) crosses owners: it must go through the same D1 check and `address.ts`, and it changes who holds a copy of the instructor's uploads. Decide whether an instructor can forbid copies. | `worker/src/sharing.ts`, `worker/src/routes/api.ts`, `worker/src/store/NotebookStore.ts` (export/import of rows), `worker/src/index-db.ts`, `migrations/` |
| B3 | **Outlines for long sources.** At ingest, a source over about 20,000 tokens gets a short summary per section (by headings where they exist, else by fixed spans), stored with passage ranges. The model gets an `outline` tool, and study aids use outlines to cover a book. The source summary is then written from the outline, not the first 6,000 tokens. | Anyone with a book, a dissertation or a long report: "summarise chapter 4", "how does the argument change across the book?" Fixes F6 and finishes Q3. | M | None. More model calls at ingest (one per section), paid from the uploader's allowance; a small table per notebook. | Longer indexing for long sources, and indexing only runs while the page is open (F11). Make it a step that can be skipped and resumed, like embedding. | `worker/src/routes/api.ts` (job step), `worker/src/store/schema.ts` and `NotebookStore.ts`, `worker/src/prompts/chat.ts` (`TOOLS`), `worker/src/artifacts/run.ts` |
| B4 | **A table across sources (literature matrix).** The person names columns ("research question", "method", "sample", "main finding"); each ticked source gets one cited row; the table can be sorted, opened wide and downloaded as CSV. | A master's or doctoral student building the literature-review matrix by hand in a spreadsheet today. This is what Elicit is used for. | M–L | None. One model call per source per table (allowance, not infrastructure). Stored as a study aid. | A cell that is wrong but cited looks authoritative: keep every cell's chip, mark empty cells "not found in this source", cap at about 30 sources and 6 columns. A wide table needs real care for keyboard and screen-reader use, and for 320 px reflow. | New artifact kind: `worker/src/artifacts/` (a per-source loop, driven from the page like indexing so no request runs long), `client/src/studio/` |
| B5 | **Bibliographic details for sources.** The ingest call also extracts author, year and a short form of the title from the opening pages; the person can correct them. Chips and exports then say "Du Bois 1903, p. 44", not "S3". Accept a `.bib` or `.ris` file to fill details for matching titles. | Literature reviews, and anyone quoting in a paper. Makes Q4's exports usable as written. | M | None. Three columns. | Extraction errors (wrong year) in something that looks like a reference; always show it as editable and never invent a full reference. | `worker/src/prompts/chat.ts`, `worker/src/store/schema.ts`, `shared/types.ts` (`SourceSummary`, `Citation`), `client/src/sources/SourcesPane.tsx`, `client/src/chat/render.ts` (`chipLabel`) |
| B6 | **Highlight the cited passage on the original PDF page**, and open scanned sources on the page view. Uses pdf.js's text layer over the canvas the viewer already draws. | Staff quoting policy; humanities readers who need the page as printed; anyone checking an OCR'd source against the scan. Finishes F7 and the open "PDF page viewer". | M | None | Matching passage text to pdf.js text items is fiddly (hyphenation, columns); scanned pages have no text layer, so highlight the whole page region or none. The text layer must stay readable by screen readers without duplicating the text view. | `client/src/viewer/OriginalPage.tsx`, `client/src/ingest/pdf.ts`, `client/src/viewer/SourceViewer.tsx` |
| B7 | **Ask about a selection; add a selection to a note.** Selecting text in the reader offers "Ask about this" (quotes it into the question box) and "Add to note" (with its citation). | Close reading: the main way humanities students work with a text. | S–M | None | A floating toolbar on selection must work by keyboard and not fight the phone's own selection menu; a fixed pair of buttons in the reader's toolbar that act on the current selection is the safer form. | `client/src/viewer/SourceViewer.tsx`, `client/src/chat/ConversationPane.tsx`, `client/src/notes/NotesPanel.tsx` |
| B8 | **Audio and video sources** (the plan's phase 2): the browser converts and cuts the file, the Gateway's Whisper transcribes it, and it becomes a transcript source with timestamps. Media Tools has the browser half. | Recorded lectures, oral-history interviews, meeting recordings. | M | None new if the audio is not kept: it goes through the Gateway and only the transcript is stored. Keeping originals would use the 500 MB quickly; do not keep them. | Recordings of students or interviewees are exactly the "identifiable research data" the page tells people not to add; the warning needs to be at the upload, not only in the footer. | `client/src/ingest/` (port from Media Tools), new `/api/transcribe` in `worker/src/routes/api.ts`, `client/src/ingest/transcripts.ts` |
| B9 | **Spanish interface.** Strings moved to one catalogue; Spanish first. Answers already follow the question's language. | A large share of CUNY's students and their families' languages; also matches the Lab's bilingual evaluation. | M | None. Upkeep: every new string needs a translation, which is a standing human cost, not a bill. | Half-translated screens are worse than none; do it in one pass with a native reader. | All of `client/src/`, a small `lib/i18n.ts`; no library needed at two languages |
| B10 | **More sources per notebook.** Raise 50 sources / 8,000 passages to 100 / 16,000 after the load test below. The vector scan is in memory: 16,000 passages × 1,024 bytes is 16 MB, inside a Durable Object's limits. | Thesis writers; a year-long course. NotebookLM allows 50 free and 300 paid. | S to change, M to test properly | **Small standing storage** per large notebook (about 16 MB of vectors plus text at the limit). No new service. | Search time and memory at the limit are untested; cold start reloads the matrix. Test with 100 real PDFs first. Do this only together with Q3 and B3, or large notebooks get worse study aids, not better. | `worker/src/limits.ts`, `worker/src/store/NotebookStore.ts` (`loadVectors`), `client/src/sources/SourcesPane.tsx` (the hard-coded 50) |
| B11 | **Audio overview.** Still the plan's phase 3: Kokoro in a Lab container, after a listening test. | Commuters; students who learn by listening. It is the feature people name first when they compare with NotebookLM. | L | **A new service to run**: a container (billed while running, the plan estimates $0.03–0.06 per ten-minute overview), audio files in R2, image rebuilds and voice checks (the plan's 2–3 staff hours a month), and a decision record for a model outside the Gateway. | Plainer voices than NotebookLM's will invite the comparison. See the cheaper step in "Not now" below. | Plan section 4 |

### 4.3 Checks that are not features

| # | What | Why | Effort |
|---|---|---|---|
| C1 | **Screen-reader pass** with VoiceOver and NVDA on the palette, menus, docked reader, streaming announcements, quiz and the new flashcards. A person has to do this; ideally someone at CUNY who uses a screen reader daily. | Open since the redesign. Automated axe checks pass, which does not show that the streaming answer is usable by ear. | Half a day, plus fixes |
| C2 | **Load test: 40 and then 100 real PDFs dropped at once**, with the real Gateway, including two scanned ones and one over 300 pages. Record time to ready, failures, memory, and what happens when the tab closes halfway. | Open item; also the gate for B10. Files are read one at a time and embedded one job at a time, so 40 PDFs may take long enough to need a clearer progress summary ("12 of 40 ready, about 6 minutes left"). | One day |
| C3 | **Extend the citation evaluation** with: a 40-source notebook (study-aid coverage per source), a broad question in retrieval mode (F4), a follow-up question, and tutor mode if B1 is built. | Q2, Q3, Q9 and B1 all change prompts or retrieval. The harness exists (`scripts/eval/citations.mjs`). | One day |
| C4 | **A real invitation email end to end with a second account**, and a class share seen from a student account, after Q1. | Still open in the vault note; Q1 changes what a member sees. | Half a day |

### 4.4 Not now, or not at all

| What | Why not |
|---|---|
| **Reusable share links, public notebooks** | The director's decision. Class sharing and emailed invitations cover the cases. |
| **Web search or "discover sources"** | Needs a search provider (a third-party service with a bill and a contract), and breaks the tool's one promise: answers come only from your sources. Perplexity-style search belongs in another tool. |
| **Answers from general knowledge ("beyond the sources" switch)** | Same promise. Open WebUI and the Sandbox already do open chat. |
| **Indexing on the server after the page closes** (Queues or Workflows) | Needs a stored credential or a Lab-paid allowance to call the Gateway, plus a queue and its failure handling: a standing service and a security surface, to save people from leaving a tab open. Q10's one line of text is the cheap answer. |
| **Vectorize or any outside vector database; a reranker service** | The in-memory scan is exact and fine to 16,000 passages. Nothing in the evaluation points at ranking as the weak step; coverage (Q3) and summaries (B3) are. If the Gateway later lists a reranker, test it then; it would add no infrastructure. |
| **Google Drive, OneDrive or Zotero account connections** | OAuth apps, token storage and review by each provider: secrets to hold and renew. People can download and drop files; B5's `.bib` import gives the Zotero benefit without an account link. |
| **YouTube links as sources** | YouTube blocks server fetches from cloud addresses and its terms forbid it; it would break often. People can paste a transcript today (transcripts are a source kind). |
| **What students asked, shown to the instructor** | Conversations are private by design and the page says so. Even counts by topic would change how students use it. If instructors want to know what confuses the class, the answer is a question they pose in class, not a log. |
| **Live co-editing, presence, comments** | WebSockets held open per notebook mean Durable Objects that no longer sleep cheaply, and a much larger test surface. Notes saved and shared on purpose (Q1's later toggle) are enough for a reading group. |
| **Mind maps, slide decks, infographics, video overviews** | High effort, low study value per hour spent, and mind maps are hard to make accessible. A cited outline (the Summary) does the same job in text. |
| **A rich-text editor for notes** | A large dependency to maintain for little gain over Markdown. Revisit only if people ask. |
| **Audio overview now** | See B11: the only item here that adds a service to run. A cheap first step, if wanted: a "Read aloud" button on summaries using the browser's built-in speech (no service, no cost, quality depends on the device). It would show whether people want audio before the Lab pays to host a voice model. |

---

## 5. Items that add standing cost, in one place

| Item | What it adds |
|---|---|
| Q11 longer retention | More stored idle notebooks; cents now, a few dollars a month at 1,000 users |
| B2(b) personal copies | Storage multiplied by the number of copies; keep to text and index, not originals |
| B10 higher limits | Up to about twice the storage for the largest notebooks |
| B8 audio/video sources | None if audio is not kept; significant R2 use if it is |
| B11 audio overview | A container service, R2 audio, staff upkeep, a decision record |
| B9 Spanish interface | No bill; a translation for every future string |

Everything else, including the whole first batch, adds no binding, service, queue, scheduled job or meaningful storage.

---

## 6. Recommended first batch

Five builds and one check, all with no new infrastructure. Together they make a class share behave properly, make answers and study aids honest about what they read, and let work leave the tool.

| Order | Item | Why first |
|---|---|---|
| 1 | **Q2** Answer-honesty fixes | Smallest, fixes the two visible bugs, and speeds up retrieval answers |
| 2 | **Q1** Class-safe sharing | The one place where today's behaviour could embarrass a student or an instructor; do it before the tool is listed or shared with a real class |
| 3 | **Q3 (a–e)** Study-aid coverage and Focus | Fixes the 14-of-40 FAQ; Focus is the cheapest big gain for instructors |
| 4 | **Q5 + Q4** Flashcards, discussion questions, download, print, quiz and flashcard CSV, live citations in notes | The student and instructor payoffs; all in the browser except two schemas |
| 5 | **Q6** Suggested questions and "Start here" | Makes a shared notebook explain itself on first open |
| alongside | **C1, C3** Screen-reader pass; extended evaluation | C3 gates the release of 1 and 3; C1 covers the new flashcards and quiz with everything else |

About two to three weeks of agent building with review. Next after that: B1 (tutor mode), Q7 (find), Q8 (slides and images), then B3 and B5 for long sources and literature reviews.

### Build plan

Each step follows the repository's rules: tests first, prompt changes visible as snapshot diffs, store migrations append-only, no content in logs, `npm run check` and a range-scoped gitleaks scan before any push. Nothing here touches Admission or Doorway.

**Step 1 — Q2, answers (1–2 days)**
1. Tests in `test/chat.test.ts`: (i) retrieval mode, model answers with no tool call → footer is not "found no relevant passages"; (ii) the first model request already contains a `search` tool result for the question; (iii) zero hits → "searched, found nothing".
2. `worker/src/chat.ts`: before the tool loop, call `runTool` with a synthetic `search` call for `input.content`, push it as an assistant tool call plus tool message, `register` the passages. Count searches and hits in `TurnOutcome`; choose the footer from those counts.
3. `worker/src/prompts/chat.ts`: mark summaries as not citable; accept the snapshot diff.
4. `client/src/chat/render.ts`: hoist `nosource` to the paragraph end, once per paragraph; tests in `render.test.ts`.
5. Run `npm run eval:citations` with a personal key; compare with the December 17 baseline.

**Step 2 — Q1, class-safe sharing (3–4 days)**
1. Tests in `test/sharing.test.ts`: a member lists notes and artifacts and sees the owner's and their own only; the owner does not see a member's; a second member sees neither; every source, note and artifact carries `mine`; a member's chat with `sourceIds` narrower than the stored ticks works; a member's `included` PATCH on another's source still answers 403. Keep `test/isolation.test.ts` untouched and passing.
2. Store: `listNotes(viewer)`, `listArtifacts(viewer)`, `summaryRow(row, viewer)`; one shared `visibleTo(viewer)` clause (`author IS NULL OR author = ?` for members; `author IS NULL` for the owner, where NULL means the owner's).
3. Client: `sourceScope` in `NotebookView.tsx` reads and writes `localStorage` (`cail-notebook:ticks:<notebookId>`), starting from the stored `included`; the owner's ticks still PATCH the stored default. Checkboxes work for members. Hide menu items where `mine` is false. Add the "visible only to you" line for members.
4. Update README and the Share dialog's description of what members can do. Record the behaviour change in the vault note.
5. C4: one class share and one emailed invitation checked from a second account before release.

**Step 3 — Q3 a–e, study aids (2–3 days)**
1. Test: 40 small sources over the whole-read limit → the supplied passages include at least one from every source; the artifact records which sources it drew on.
2. `worker/src/artifacts/run.ts`: replace `SEARCHED_PASSAGES` with a token budget; first pass per source (`stub.search` with one `sourceId`, small `k`), second pass global; add source topics and the focus text to the queries.
3. `focus` field: validated in `routes/api.ts` (≤ 300 characters), placed in the task line in `prompts/studio.ts`, shown in the opened study aid ("Focus: week 5").
4. `Artifact.sources_used: number[]` (source numbers) stored in the artifact body, so no migration; shown as "Drew on 31 of 40 sources".
5. Client: Focus input beside Language in Options.

**Step 4 — Q5 and Q4, outputs and export (4–5 days)**
1. `flashcards` and `discussion` kinds: schema, prompt, queries, title, view, Markdown writer, icon, tile. Flashcard view: a list of buttons that reveal the back, arrow keys to move, no auto-advance; passes axe and works with reduced motion.
2. `artifactToCsv` for quiz (Brightspace layout, checked against D2L's template) and flashcards (term, definition). Download through a Blob link; check the CSP allows `blob:` downloads, else use a `data:` link.
3. Download `.md` for study aids, notes and answers.
4. `@media print` in `client/src/styles/`: only the open study aid or note, citations as a numbered list at the end, no panes.
5. Notes: an inline rule turning `[S<n>.<seq>]` into a chip when source `n` exists; `openViewer({ sourceId, seq })`.

**Step 5 — Q6, first open (2 days)**
1. `sourceSummaryMessages` asks for `"questions": string[3]`; job step stores them (store schema v4: `ALTER TABLE sources ADD COLUMN questions TEXT NOT NULL DEFAULT '[]'`; update the fresh-equals-migrated test).
2. `EmptyState` picks up to three questions across the ticked sources, falling back to today's three.
3. Notebook description: D1 migration `0005` (`description TEXT`), owner-only PATCH (the route exists for the title), shown above the empty conversation and in the list tile's tooltip. Plain text, 500 characters, never sent to the model.

**Release.** One release per step or one for the batch; either way the usual manual workflow at an exact commit, then `verify-release.mjs --deployed`, a signed-in check of a class share from a student account, and a #dev post. Steps 2 and 5 carry migrations (store v4, D1 0005); the others do not.

---

## 7. Decisions for the director

1. **Q1's rule**: in a shared notebook, are members' notes and study aids private to them by default? (Recommended: yes.)
2. **Q11**: change retention to 400 idle days, exempt class-shared notebooks, or leave it at 180?
3. **B1**: may an owner set instructions that shape answers for members, if members can read them?
4. **B2(b)**: may members make a personal copy of a shared notebook's sources, and can an owner forbid it?
5. **Audio**: try the no-cost "Read aloud" step to measure interest before the listening test and the container?
