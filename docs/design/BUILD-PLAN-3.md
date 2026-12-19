# CAIL Notebook: build plan for the usefulness round

December 18, 2026. For the agent that builds it. This file is meant to be enough on its own; the reasoning behind each item is in `REVIEW-3.md` beside it (copy both into `docs/design/` in phase 0).

## 0. Ground rules

**Repository.** `CUNY-AI-Lab/cail-notebook`, start from `main` at `64d0b22` (what production runs). Work on one branch, `usefulness`. Each phase below is one reviewable commit or a short run of commits; do not mix phases in a commit. Read `AGENTS.md` and `README.md` first; their rules win over this file where they differ.

**Stack.** Cloudflare Worker (Hono), D1 (`cail-notebook`, migrations 0001–0004 applied), R2 (`cail-notebook-files`), one SQLite Durable Object per notebook (`NotebookStore`, schema v3), React 19 and plain CSS. Model calls only through `env.GATEWAY`. Sharing through `env.ADMISSION_SHARING`.

**Commands.** Node 24 (`export PATH=$HOME/.nvm/versions/node/v24.22.1/bin:$PATH`; the machine's default Node 26 breaks the client tests). `npm ci`, `npm run check` before every commit, `npm run e2e` for phases that touch the client, `gitleaks detect --source . --redact --log-opts="main..HEAD"` before any push.

**Rules that apply to every phase.**
- Tests first for every behaviour change. Never weaken `test/isolation.test.ts`.
- Store migrations in `worker/src/store/schema.ts` are append-only; `test/fixtures/schema-v1.json` stays frozen; the "fresh equals migrated" test in `test/store.test.ts` must pass after every new version.
- Prompts live in `worker/src/prompts/`; accept snapshot diffs in `test/prompts.test.ts` deliberately and mention them in the commit.
- No content in logs: no question, title, source text, file name, address, instruction text or search term. New events use counts and codes only.
- Only `worker/src/store/address.ts` maps a subject and notebook ID to a Durable Object. Every notebook route goes through `owned(c)` in `worker/src/routes/api.ts`.
- Never send a subject or sharing handle to the browser.
- No new binding, queue, scheduled job, service or third-party API. No new runtime dependency except `jszip`, named in phase 7 (already shipped inside mammoth).
- Do not touch Admission or Doorway, except phase 13, which is separate and waits for a go-ahead.
- Do not deploy and do not change production. Releases are manual (section 17).
- Commit messages end with the `Co-Authored-By:` line naming the agent.

**Not in this plan (decided).** Reusable share links; public notebooks; web search; answers from general knowledge; server-side indexing through queues; any outside vector database or reranker service; Drive, OneDrive, Zotero or YouTube connections; instructor views of students' questions; live co-editing; mind maps, slides, infographics, video; a rich-text note editor; a hosted audio overview; the Spanish interface; raising the 50-source and 8,000-passage limits (waits for the load test, check K5).

## 1. Accessibility and design requirements for everything new

Apply these to every new control, panel and state; each phase adds only what is specific to it.

- **WCAG 2.1 AA.** Text contrast 4.5:1; large text and non-text (input borders, focus rings, icons that carry meaning, highlight outlines) 3:1; in light and dark. Every new screen passes the existing axe check (`seriousViolations` in `e2e/helpers.ts`) in the light-desktop, dark-desktop and phone projects.
- **Keyboard.** Everything reachable and operable by keyboard, with the existing visible focus ring and no trap. Escape closes what it opened and focus returns to the opener. Menus use `client/src/components/Menu.tsx`; dialogs use `Modal.tsx`.
- **Names and states.** Every control has an accessible name that says what it acts on ("Download Study guide as Markdown"). Toggles use `aria-pressed` or a real checkbox. Status changes go to a polite live region, said once, not per keystroke or per token.
- **Reflow and target size.** No sideways scroll at 320 px wide (the one exception is a data table inside its own scrolling region, phase 9). Targets at least 24 by 24 CSS px; use the existing control heights.
- **Motion.** Use the helpers in `client/src/lib/motion.ts`; nothing moves under `prefers-reduced-motion`.
- **Spacing, sizes, type.** Only tokens from `client/src/styles/tokens.css`: spacing on the 4 px scale; control heights from the existing control tokens, so a button, an input and a select in one row are the same height; font sizes from the 1.2 type scale. Do not write a raw pixel size, a new font size or a new colour in component CSS. If a value is missing, add a token that fits the scale and say so in the commit.
- **Surfaces.** Shaded surfaces, not outlined boxes, as in the redesign.
- **Words.** Plain language. "Source" and "passage" are the established terms.

## 2. Phase 0: branch and baselines

1. Create `usefulness` from `main`. Copy `REVIEW-3.md` and this file into `docs/design/`.
2. Run `npm run check` and `npm run e2e`; record the counts (116 Worker, 142 client, 31 browser tests at `64d0b22`) in the first commit message.
3. If a personal Gateway key is available as `CAIL_API_KEY`, run `npm run eval:citations` and keep the output as the baseline for check K3. If not, say so in the hand-off; do not block.

## 3. Phase 1: honest, faster answers

Fixes the stored-answer footer bug and `[[nosource]]` mid-sentence. No schema or API change.

**Cause of the footer bug.** In `worker/src/chat.ts` (`runTurn`), the footer text is chosen from `readSources`, which is filled only when a tool returns passages. In retrieval mode the system prompt already holds each source's summary (`retrievalPrompt` → `sourceList`), so the model can answer without calling `search`. The footer then reads "Searched the sources; found no relevant passages" over an answer that has content.

**Changes.**
1. `worker/src/chat.ts`, retrieval branch: before the tool loop, run one search with the person's question (reuse `runTool` with a synthetic call `{ id: "pre", type: "function", function: { name: "search", arguments: JSON.stringify({ query: input.content.slice(0, 500) }) } }`), push it into `messages` as an assistant message carrying that tool call followed by the tool result, and `register` its passages. It counts as a round; the loop then runs at most `MAX_TOOL_ROUNDS - 1` model rounds with tools. Status event: "Searching your sources".
2. Count `searches` and `hits` in `TurnOutcome`. The footer (`sources_used`) is exactly one of:
   - whole-context: unchanged ("Read all N sources in full");
   - passages were read: unchanged form ("Searched N sources; read passages from S1, S4");
   - searched, nothing came back: "Searched the sources N times; nothing matched";
   - no search ran (should not happen after step 1; keep for safety): "Answered without reading passages".
3. `worker/src/prompts/chat.ts`: in `sourceList`, label the summary line `Summary (for choosing where to search; not citable):`. In `retrievalPrompt` add: "Summaries are not sources. State something only if a passage you were given supports it." Change rule 3 to: "…say so plainly in a sentence of its own, at the start of a paragraph, and end that sentence with [no-source]."
4. `client/src/chat/render.ts`: move the `nosource` inline token to the end of its paragraph's inline children in a core rule, like `uncitedCore`, and emit it once per paragraph. A paragraph that has it does not also get the "uncited" mark.
5. **Whole-context limit follows the model.** `worker/src/limits.ts`: keep `wholeContextTokens` as the floor; add `wholeContextCap` (default 200,000, var `WHOLE_CONTEXT_CAP`). Where `wholeContextTokens` is passed to `runTurn` in `worker/src/routes/api.ts`, pass `max(floor, min(cap, floor(model.context_length × 0.5)))`, or the floor when `context_length` is unknown. Add the var to `wrangler.jsonc`, `scripts/dev/wrangler.dev.jsonc`, the `Env` type, and `scripts/verify-release.mjs` if that script lists vars.
6. **Copy.** `client/src/sources/SourcesPane.tsx`: while any source is indexing, one line under the pane note: "Indexing continues while this page is open." For a source over 20,000 tokens, the summary disclosure is titled "Summary of the opening pages, and topics" (phase 8 removes this for sources with an outline).

**Tests.**
- Worker (`test/chat.test.ts`): the first model request in retrieval mode already contains a tool result for the question; a model that answers with no tool call gets a footer naming the sources read; zero hits gives "nothing matched"; a follow-up can still cite an earlier passage; model rounds with tools never exceed `MAX_TOOL_ROUNDS - 1`; the whole-context limit rises with a 400k-context model and is capped.
- Prompt snapshots updated.
- Client (`client/src/chat/render.test.ts`): `[[nosource]]` mid-sentence renders at the paragraph end, once; no "uncited" mark on that paragraph.

**Accessibility.** The moved "not in sources" mark keeps its text (not colour alone) and 4.5:1 contrast.

## 4. Phase 2: class-safe sharing

Decision 1: in a shared notebook a member's notes and study aids are private to them by default. Also: each person's own source ticks, no dead buttons, and an owner switch for whether people can add sources.

**Today.** `listNotes()` and `listArtifacts()` in `worker/src/store/NotebookStore.ts` return every row to everyone. `included` on `sources` is one shared setting, and `PATCH …/sources/:sid` answers members 403 for sources they did not add. `allowedSources()` intersects any `sourceIds` a request sends with `included = 1`.

### 4.1 Schema

**Store v4** (append to `MIGRATIONS`):
```sql
ALTER TABLE notes ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
UPDATE notes SET shared = 1 WHERE author IS NULL;
UPDATE artifacts SET shared = 1 WHERE author IS NULL;
```
`author IS NULL` means the owner's (existing convention).

**D1 migration `0005_sharing_settings.sql`:**
```sql
ALTER TABLE notebooks ADD COLUMN members_can_add INTEGER NOT NULL DEFAULT 1;
```

### 4.2 Rules

- **Visible** to a viewer: a note or study aid is listed if `shared = 1` or it is the viewer's own (owner: `author IS NULL`; member: `author = viewer.author`). One helper in the store builds this clause; `listNotes(viewer)` and `listArtifacts(viewer)` use it. `viewer` is the `{ author, owner }` object `owned(c)` already builds.
- **New items**: the owner's are created with `shared = 1`; a member's with `shared = 0`.
- **Changing `shared`**: only the item's author. `PATCH /notebooks/:id/notes/:nid` and a new `PATCH /notebooks/:id/artifacts/:aid` accept `{ shared: boolean }`.
- **Editing and deleting**: the author always. The owner may also delete (not edit) any item with `shared = 1`. Anyone else, or an item not visible to the caller, gets 404 (not 403, so a private item's existence is not revealed). Replace the note and artifact uses of `mayChange` with a `mayChangeItem` that applies this. Sources keep `mayChange`.
- **Leaving**: `DELETE /notebooks/:id/membership` also deletes the leaver's private notes, private study aids and conversations (new store method `deleteAuthored(author)`); their shared items and their sources stay. Items of a person the owner removed stay stored, visible to nobody, and go when the notebook is deleted (the tool cannot tie a removed share to an author hash). Say this in the README.
- **Source ticks**: `included` stays as the owner's setting and is the default everyone starts from. `allowedSources(sourceIds)` changes: when `sourceIds` is given, use exactly those that exist and are not `failed`, ignoring `included`; when absent, use `included = 1` as now.
- **Adding sources**: when `members_can_add = 0`, `POST …/sources`, `POST …/sources/from-url` and `PUT …/sources/:sid/original` answer members 403 `owner_only`, "The owner has turned off adding sources to this notebook." The owner is never affected.

### 4.3 How existing shared notebooks migrate

No data is moved or deleted. When a notebook's store first wakes after the release, v4 runs:
- Everything the owner made (author NULL) gets `shared = 1`. **Owners keep seeing all of their own notes and study aids, and so does every member, exactly as before.**
- Everything a member made keeps `shared = 0`. **From then on only its author sees it. The owner stops seeing members' notes and study aids, and members stop seeing each other's.** An author can switch an item back to "Everyone".
- Sources are unchanged: everyone still sees every source, whoever added it, and the owner can still rename or remove any of them.
- Conversations are unchanged (already private).
- `members_can_add` is 1 for every existing notebook: nothing changes until an owner switches it off.
- Each person's ticks start from the owner's stored ticks, so nobody's answers change at release.

Production holds a handful of shared notebooks at this point (the RF job-aids test notebook with three shares is the known one). Put the two bold sentences in the release post.

### 4.4 API

- `SourceSummary`, `Note`, `Artifact` in `shared/types.ts` gain `mine: boolean`; `Note` and `Artifact` gain `shared: boolean`. The row mappers take the viewer.
- `GET /notebooks/:id` adds `settings: { members_can_add: boolean }`.
- `PATCH /notebooks/:id` (owner only) accepts `members_can_add` as well as `title`, each optional.
- `PATCH /notebooks/:id/artifacts/:aid`: new, `{ shared }` only.

### 4.5 Client

- `client/src/pages/NotebookView.tsx`: ticks become per person. State `ticks: Set<sourceId>`, read from `localStorage["cail-notebook:ticks:<notebookId>"]` when present, else from the sources' `included`. A source that arrives later starts ticked. `sourceScope` is always sent (ticked, not failed, not pending removal), replacing the present "only while Undo is pending" logic. For the **owner**, ticking also PATCHes `included` as today, so the owner's choice stays the default for people who have not chosen. For a **member**, ticking is local only.
- `SourcesPane.tsx`: checkboxes read and write `ticks`. For a member whose ticks differ from the owner's, a text button "Use the owner's selection" resets them. Show Rename and Remove only when `source.mine` or the viewer is the owner. When the viewer is a member and `members_can_add` is false, hide "Add source", ignore drops, and show the pane note "The owner adds the sources for this notebook."
- `NotesPanel.tsx`, `StudioPanel.tsx`: menu items by `mine` (and Delete for the owner on shared items). For the author, a menu item "Show to everyone in this notebook" / "Make private to me". In a shared notebook, each item carries a small text label "Only you" or "Everyone". For a member, one line at the top of the Notes tab and under the tiles: "Notes and study aids you make are visible only to you unless you choose to show them." Hide the toggle and labels in a notebook that is not shared (`member_count === 0` and the viewer is the owner).
- `client/src/sharing/ShareDialog.tsx`: a checkbox "People with access can add sources", help text "Their uploads count toward your storage." Update the dialog's summary of what people with access can do.
- README "Sharing" paragraph updated.

### 4.6 Tests

- Worker (`test/sharing.test.ts`): a member lists the owner's shared items and their own only; the owner does not see a member's private note; a second member sees neither; the author shares an item and all three see it; the owner can delete a shared member item but not edit it; a private item answers 404 to the owner; `mine` is right for owner and member on all three kinds; chat and a study aid with `sourceIds` naming a source the owner unticked use it; without `sourceIds` the stored ticks apply; `members_can_add = 0` blocks all three add routes for a member and not the owner; leaving deletes the leaver's private items and conversations.
- Store (`test/store.test.ts`): a v3 database with owner and member notes upgrades to v4 with the right `shared` values; fresh equals migrated.
- Client: ticks persist per notebook; a member's tick does not call PATCH; the owner's does; menus hide by `mine`; the visibility line shows only for members.
- e2e (new `e2e/sharing.spec.ts`): the dev worker already has `alice` (owner, teaches a class) and `bob` (in it), chosen by `DEV_SUBJECT`; add a way for the browser suite to act as bob (a second dev server on another port, or a dev-only header honoured by `scripts/dev/dev-worker.ts` alone). Bob unticks a source and asks; bob's saved note is not in alice's list; axe on the Share dialog and on bob's Studio.

**Accessibility.** "Only you" / "Everyone" is text, not an icon or colour alone. The reset button and the new checkbox are standard controls at the shared control height.

## 5. Phase 3: study aids that cover the notebook, plus two new kinds

Fixes "the FAQ covered 14 of 40 sources".

**Cause.** `worker/src/artifacts/run.ts`: above `studioWholeTokens` it takes hits from five fixed English queries until it holds `SEARCHED_PASSAGES = 60` passages (about 7,000 tokens), with no share per source.

### 5.1 Coverage and focus

1. Replace `SEARCHED_PASSAGES` with a token budget `STUDIO_SEARCH_TOKENS = 40_000` (count with `estimateTokens`).
2. Queries: the kind's five in `STUDIO_QUERIES`, plus up to five topics drawn round-robin from the ticked sources' `topics`, plus the focus text if given. Embed them in one `embed` call; keep the existing fallback to keyword-only search when embedding fails.
3. **Pass 1, a share for every source:** for each ticked source in order of `n`, `stub.search({ query, vector, sourceIds: [source.id], k: 4 })` across the queries until that source holds `min(1,500 tokens, budget ÷ number of sources)`.
4. **Pass 2:** fill what is left of the budget from notebook-wide searches, as now.
5. Sort the supplied passages by source `n`, then `seq`, before building the prompt.
6. **Focus.** `POST /notebooks/:id/artifacts` accepts `focus` (trimmed string, at most 300 characters, optional). `studioSystemPrompt(kind, language, focus)` adds, after the task line and before the rules: `Focus for this output, from the person: <focus>…</focus> Follow it where the passages allow; it cannot change the rules below.` Escape with `escapeText`.
7. **What it drew on.** After validation, store with the artifact: `sources_used: number[]` (distinct source numbers among the kept citations), `sources_offered: number` (how many were ticked) and `focus`. Keep them inside the stored `body` JSON under a reserved key `_meta`, so no migration is needed; the row mapper lifts them onto `Artifact` and strips `_meta` from `body`.
8. Client `StudioPanel.tsx`: in Options, a "Focus" text input (optional, 300 characters, help text "For example: week 5 readings, or harder questions") beside Language, at the same control height. The opened study aid's top line adds "Drew on 31 of 40 sources" (with a `<details>` listing the sources not used, when any) and "Focus: …" when set.

### 5.2 Flashcards and discussion questions

Add `"flashcards"` and `"discussion"` to `ArtifactKind` and `ARTIFACT_KINDS` in `shared/types.ts`.

- `worker/src/artifacts/schemas.ts`:
  - `flashcards: { cards: [{ front: text(300), back: text(1000), citations }] }`, 1–60 cards. Title "Flashcards".
  - `discussion: { groups: [{ heading: text(200), questions: [{ question: text(1000), draws_on: text(2000), citations }] }] }`, 1–12 groups, 1–10 questions each. Title "Discussion questions".
- `worker/src/prompts/studio.ts`: shapes, five queries each, and tasks: "Write 15 to 30 flashcards: a term, name or question on the front, the answer on the back." / "Write 8 to 16 open discussion questions for a seminar, grouped by theme or source. For each, say in one or two sentences what in the sources a good answer would draw on. No yes-or-no questions."
- `client/src/studio/`: readers in `types.ts`, views in `ArtifactView.tsx`, writers in `markdown.ts`, icons `k-flashcards` and `k-discussion` in `client/src/components/Icon.tsx`, tiles in `StudioPanel.tsx` (seven tiles in the existing two-column grid), and two tile colours added to the existing tile palette in `tokens.css`, passing contrast in both themes.
- **Flashcard view:** a list where each card is a `<button aria-expanded>` showing the front, which reveals the back (with chips) below it; "Show all" / "Hide all"; and a "Study" mode showing one card at a time with Previous, Next and Flip buttons and the text "Card 3 of 24". Arrow keys work in Study mode only while focus is inside it. No flip animation under reduced motion.
- The error message for an unknown kind in `routes/api.ts` lists all kinds.

### 5.3 Tests

- Worker: with 40 small sources above the whole-read limit, the passages supplied to the model include at least one from every source and stay within the budget; `focus` appears in the system prompt, escaped, and is refused over 300 characters; `sources_used` matches the kept citations; both new kinds validate, cite, and refuse an under-cited output; prompt snapshots.
- Client (`StudioPanel.test.tsx`, plus `ArtifactView` tests): seven tiles; Focus is sent; the "Drew on" line; flashcard reveal and Study mode by keyboard.
- e2e (`e2e/studio.spec.ts`): make flashcards with the scripted Gateway (extend the scripted replies under `scripts/dev/` for the two kinds), flip by keyboard, axe.

## 6. Phase 4: getting work out, and Read aloud

All in the browser; no server change.

1. **Download.** `client/src/lib/download.ts`: `downloadText(filename, mime, text)` using a Blob URL and a temporary `<a download>`. Confirm in the e2e test that the page's CSP (`worker/src/security.ts`) lets the download through; if a browser blocks it, do not loosen the CSP: fall back to a `data:` URL.
   - Study aid: a "Download" menu beside "Copy as Markdown" with Markdown (`.md`), and CSV for quizzes and flashcards.
   - Note: menu item "Download as Markdown".
   - Answer: "Download" beside Copy (the question as a heading, the answer with `[S3.41]` IDs, and the passage list `answerText` already builds).
   - File names: the title in lower case, other characters to hyphens, at most 60 characters.
2. **Print.** `@media print` rules in `client/src/styles/` and a "Print" button on an opened study aid and an opened note. Print shows only that item: title, date, body, then "Sources cited" as a numbered list (chip number, source title, page). Chips print as bracketed numbers. Set a body class (`printing`) before `window.print()` and remove it on `afterprint`. `<details>` content prints open; a quiz prints its questions first and an answer key at the end.
3. **CSV.**
   - Flashcards, and a study guide's key terms: two columns, front then back, no header row, RFC 4180 quoting, UTF-8.
   - Quiz for Brightspace: section 6.1.
4. **Working citations in notes.** In `client/src/chat/render.ts`, a notes renderer with an inline rule that turns `[S<n>.<seq>]` into a chip button when a source numbered `n` exists in the notebook (name: "Open S3, passage 41: <source title>"); otherwise the text is left alone. `NotesPanel.tsx` handles chip clicks with `openViewer({ sourceId, seq, opener })`. "Save to notes" keeps writing IDs as it does now.
5. **Read aloud** (decision 5). `client/src/lib/speech.ts` and a `ReadAloud` control on answers, opened study aids and opened notes.
   - Shown only when `"speechSynthesis" in window`.
   - Text: the rendered text without chips, marks or the passage list; for a quiz, questions and choices but not answers.
   - Split into sentences and queue one `SpeechSynthesisUtterance` each (long single utterances stop early in Chromium). `lang` from the study aid's language, else the first cited source's language, else the document's.
   - One reading at a time for the whole page. The button's label changes: "Read aloud" → "Pause" → "Resume"; a "Stop" button shows while active. Cancel on unmount, on leaving the notebook and on `pagehide`.
   - Do not announce progress through a live region (it would talk over the speech and over a screen reader). It never starts by itself.
   - Title text and README: "Uses your device's own voice; quality varies by browser." No hosted voice model is involved.

### 6.1 Brightspace quiz CSV

Checked on December 18, 2026 against D2L's own help article "Manage questions in Question Library" (https://community.d2l.com/brightspace/kb/articles/27274-manage-questions-in-question-library). The file has no header row; each row starts with a keyword in column A; each question starts at `NewQuestion`. D2L documents these rows for a multiple-choice question, and the export uses only these:

```
NewQuestion,MC
Title,<short title>
QuestionText,<question>
Points,1
Option,100,<correct choice>
Option,0,<wrong choice>
Option,0,<wrong choice>
Option,0,<wrong choice>
Feedback,<explanation, then "Sources: " and the cited passages as text>
```

- `Title`: "Q<number>: " plus the first 60 characters of the question.
- Choices are written in the quiz's order; the correct one gets 100, the others 0.
- Plain text only: strip Markdown, do not use the `HTML` flag. RFC 4180 quoting. UTF-8 **without** a byte-order mark (a mark in front of the first `NewQuestion` may stop it being recognised), line ends CRLF.
- File name `<title>-brightspace.csv`. Beside the menu item, help text: "Import in Brightspace: Quizzes → Question Library → Import → Upload a file."

**Not verified, so not used:** the `ID` and `Difficulty` rows and the extra `Option` columns (an HTML flag and per-choice feedback) appear in instructors' guides and in D2L's downloadable template but not in the article; the article states no encoding, size or count limits. **Open:** the format has not been tested by importing a file into a real Brightspace course. That is check K4, and it needs a person with instructor access.

### 6.2 Tests

- Client: `artifactToCsv` for quiz and flashcards (commas, quotes, newlines, non-ASCII; the correct choice carries 100; no mark at the start of the Brightspace file); file-name slug; the notes renderer makes `[S2.5]` a chip only when S2 exists; the print class is set and cleared; the speech helper with a stubbed `speechSynthesis` (queues sentences, pause, resume, stop, cancel on unmount, hidden when unsupported).
- e2e: download a study aid and read the file (`page.waitForEvent("download")`); a note citation opens the reader at the passage; under `page.emulateMedia({ media: "print" })` only the study aid shows.

**Accessibility.** The Download menu is a `Menu`. Printed output keeps heading order. Read aloud is fully keyboard-operable and never starts by itself (WCAG 1.4.2).

## 7. Phase 5: first open, tutor mode, retention

### 7.1 Schema

**Store v5:**
```sql
ALTER TABLE sources ADD COLUMN questions TEXT NOT NULL DEFAULT '[]';
```
**D1 migration `0006_description_instructions_retention.sql`:**
```sql
ALTER TABLE notebooks ADD COLUMN description TEXT;
ALTER TABLE notebooks ADD COLUMN instructions TEXT;
ALTER TABLE notebooks ADD COLUMN answer_mode TEXT NOT NULL DEFAULT 'standard';  -- 'standard' | 'tutor'
-- Retention goes from 180 to 400 idle days: 400 × 86,400,000 ms.
UPDATE notebooks SET delete_after = last_active_at + 34560000000;
```

### 7.2 Suggested questions

- `sourceSummaryMessages` in `worker/src/prompts/chat.ts` asks for `{"summary", "topics", "questions"}`: "`questions` lists exactly three questions this document can answer, in its language, each under 120 characters." The job step in `routes/api.ts` stores up to three strings of at most 160 characters (`finishJob(jobId, summary, topics, questions)`), and tolerates their absence. `SourceSummary.questions: string[]`.
- `EmptyState` in `client/src/chat/ConversationPane.tsx`: the starters are up to three questions, one each from different ticked sources (most recently added first), falling back to today's three generic ones.
- Source menu item "Refresh summary" (the source's author, or the owner): `POST /notebooks/:id/sources/:sid/resummarise` starts a job in state `summarising` for a ready source; the page drives it with the existing step loop. This is how sources added before the release get questions.

### 7.3 Description ("Start here")

- `PATCH /notebooks/:id` (owner) accepts `description` (plain text, at most 500 characters; empty clears). Returned by `GET /notebooks/:id`, not by the list.
- Shown as a paragraph above the empty conversation, and otherwise as one line with "More" at the top of the conversation. The owner edits it from the notebook's title menu ("Edit description") in a small dialog. Text only: no Markdown, no live links. Never sent to a model.

### 7.4 Tutor mode and owner instructions (decision 3)

- `PATCH /notebooks/:id` (owner) accepts `answer_mode` (`standard` | `tutor`) and `instructions` (plain text, at most 1,000 characters). `GET /notebooks/:id` returns both to everyone with access.
- `worker/src/prompts/chat.ts`: `wholeContextPrompt` and `retrievalPrompt` take `{ mode, instructions }` and add, **after** `CITING_RULES` and before the sources:
  - tutor, a fixed block `TUTOR_RULES`: "You are tutoring a student on these sources. Do not hand over a finished answer to a question that asks for analysis or judgment. First ask what the student thinks, or point to where in the sources to look, citing the passage. Give hints before explanations. When the student has tried, confirm or correct, with citations. Answer factual look-up questions directly. Keep replies short."
  - instructions, when set: `The notebook's owner asks that answers also follow these instructions, where they do not conflict with the rules above: <owner_instructions>…</owner_instructions>`, escaped with `escapeText`.
  - The citing rules stay first and unchanged. Neither applies to study aids.
- `runTurn` gets both from the D1 notebook row that `owned(c)` already loads; add the columns to the access query in `worker/src/index-db.ts`.
- Client: a "How this notebook answers" sheet from the notebook's title menu. Owner: a radio group Standard / Tutor, a textarea for instructions with a character count, Save. Member: the same content, read-only. In the conversation header, when the mode is tutor or instructions are set, a text button "Tutor mode" or "Owner's instructions" opens the sheet, so a member can always read what shapes the answers.
- Log only `answer_mode` and whether instructions are set, never the text.

### 7.5 Retention to 400 days (decision 2, first half)

- `worker/src/limits.ts` `retentionDays: 400`; `RETENTION_DAYS: "400"` in `wrangler.jsonc` and `scripts/dev/wrangler.dev.jsonc`; `scripts/verify-release.mjs` if it pins the value; `README.md`; the header comment in `worker/src/retention.ts`; and every interface string that says 180 (search the client for "180"; the page reads the number from the list response's `limits.retention_days`, so most text should follow by itself). The warning stays 30 days ahead.
- The statement in 0006 moves every existing notebook's deletion date to 400 days after it was last used.
- Email delivery of the warning is phase 13.

### 7.6 Tests

- Worker: the summary step stores questions and tolerates none; resummarise is refused for a source that is not ready and for a member who did not add it; description and instructions length limits; a member cannot PATCH them but can read them; both prompts with tutor mode and with instructions (snapshots), instructions escaped; a new notebook's `delete_after` is 400 days out.
- D1: apply 0005 and 0006 on the test database and check an existing row's `delete_after`.
- Client: starters come from sources; the sheet is read-only for members; the header button appears only when something is set.
- e2e: the owner sets tutor mode and a description; a member sees both; axe on the sheet.

## 8. Phase 6: find in sources, and acting on a selection

### 8.1 Find (no model call)

- Store: `find({ query, sourceIds?, limit = 50 })`. Build the FTS expression with the same sanitising as `ftsQuery` in `worker/src/store/search.ts`, joined with `AND`; if that returns nothing, retry with `OR`. Search every source that is not `failed` (or `sourceIds`), whatever is ticked. The FTS table is contentless, so build each snippet from the source text: the passage's character range, cut to about 200 characters around the first matching word, with the match offsets inside the snippet. Return `{ hits: [{ source_id, source_n, source_title, seq, page, snippet, marks: [[from, to]] }], total, matched: "all" | "any" }`.
- Route: `GET /notebooks/:id/find?q=…` (1–200 characters). It does not move the retention clock. Log the hit count only.
- Client: a search field at the top of the Sources pane inside an element with `role="search"`, labelled "Find in sources", the same height as the Add source button. Submitting (Enter, or 300 ms after typing stops, at least two characters) replaces the source list with results grouped by source: page, and the snippet with `<mark>` on the matches. Choosing one opens the reader at the passage. Escape or "Clear" brings the source list back and returns focus to the field. A polite status says "12 passages in 4 sources", or "No passage has all of these words; showing passages with any of them", or "Nothing found". Help text: "Finds exact words."
- `client/src/components/CommandPalette.tsx`: when the typed text matches no command, offer "Find “…” in sources", which fills the field and runs it.

### 8.2 Selection in the reader

- `client/src/viewer/SourceViewer.tsx`: two buttons in the reader's toolbar, "Ask about selection" and "Add selection to a note", `aria-disabled` (with the title "Select some text in the source first") until the selection lies inside `.viewer-text`. Track with a `selectionchange` listener.
- Map the selection to a passage with the window's `passages` ranges and `offset` (the passage the selection starts in).
- Ask: puts `> <selection, at most 600 characters>` and a blank line into the question box and focuses it. Nothing is sent.
- Add to a note: creates a note titled with the first 60 characters, body `> <selection>\n\n[S<n>.<seq>]` (phase 4 renders the ID as a working chip), and announces "Added to notes".
- No floating toolbar.

### 8.3 Tests

- Store and Worker: AND, then the OR fallback; the snippet and marks land on the word; `failed` sources are left out; unticked sources are included; quotes and FTS operators in the query are inert; a member can find.
- Client: debounce; results; Escape restores the list and focus; the selection buttons enable and disable; the note gets the right ID.
- e2e (`e2e/sources.spec.ts`): find a word, open the hit, the passage is marked; axe on the results; 320 px.

## 9. Phase 7: more kinds of source

### 9.1 PowerPoint

- Dependency: add `jszip` to `dependencies`, pinned to the exact version already in `package-lock.json` through mammoth (no new bytes are shipped). Import it dynamically, as mammoth is.
- New `client/src/ingest/pptx.ts`: read `ppt/presentation.xml` and `ppt/_rels/presentation.xml.rels` for the slide order; for each slide, each `<a:p>` (its `<a:t>` runs joined) on its own line; speaker notes from the slide's notes part (through the slide's rels) under a line "Notes:". One page per slide; the page label is the slide number. Parse with `DOMParser`. Limit 50 MB. Legacy `.ppt` is refused with "Save it as .pptx first."
- `shared/types.ts`: `SourceKind` and `SOURCE_KINDS` gain `"pptx"` and `"image"`; the Worker's kind validation; `KIND_LABEL` ("Slides", "Image"); the reader's page unit is "Slide" for pptx. The original `.pptx` is **not** stored.
- `client/src/ingest/ingest.ts`: `ACCEPT` and `fileType` gain `.pptx`, `.jpg`, `.jpeg`, `.png`, `.webp`; `client/src/sources/uploads.ts` routes them; help text in `AddSourceDialog.tsx`.

### 9.2 Images

- A dropped image is drawn to a canvas, scaled so its long side is at most 2,000 px, encoded as JPEG under the existing OCR byte limit, and sent through the existing `POST /api/ocr` after the same confirmation scanned PDFs use ("Read this image with a vision model?"). It becomes a one-page source of kind `image`.
- Store the scaled JPEG as the original (add `image/jpeg` to `ORIGINAL_TYPES` in `routes/api.ts`), counted against the 500 MB like any original. The reader's "Show original" shows it in an `<img>` from a blob URL (`img-src` already allows `blob:`), with the alt text "Original image of <title>".

### 9.3 Several addresses, and fetching again

- `AddSourceDialog.tsx`, web-address mode: a textarea, one address per line, at most 10; each becomes its own row in the uploads list with its own result.
- Source menu for a web-page source: "Fetch again". It adds the page as a **new** source through the existing `from-url` route and, once that is ready, shows a notice on the old one: "A newer copy was added as S14. Remove this one?" with Remove (normal Undo). No update in place, so old citations stay valid.

### 9.4 Progress for a large drop

- When more than three uploads or indexing jobs are in progress, one summary line above the list: "12 of 40 ready". A polite live region, updated at most every five seconds.

### 9.5 Tests

- Client: `pptx.test.ts` with a fixture built in the test with JSZip (two slides, one with notes, slide order differing from file order); image scaling ends under the limit; multi-address parsing (blank lines, duplicates, the limit); Fetch again offers removal only once the new source is ready; the summary line's counts.
- Worker: kinds `pptx` and `image` accepted; an `image/jpeg` original stored and served; an oversized one refused.
- e2e: add a `.pptx` fixture; a citation opens slide 2.

## 10. Phase 8: long sources (outlines) and bibliographic details

### 10.1 Schema — store v6

```sql
CREATE TABLE sections (
  source_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  from_seq INTEGER NOT NULL,
  to_seq INTEGER NOT NULL,
  summary TEXT,
  PRIMARY KEY (source_id, idx)
);
ALTER TABLE sources ADD COLUMN authors TEXT NOT NULL DEFAULT '[]';
ALTER TABLE sources ADD COLUMN year TEXT;
```
Deleting a source deletes its sections.

### 10.2 Outlines

Today a source's summary describes only its first 6,000 tokens (`SUMMARY_INPUT_TOKENS`), which for a book is the front matter.

- **When.** A source over 20,000 tokens gets an outline. Job states become `embedding → outlining → summarising → done` (`JobStateName` gains `"outlining"`); shorter sources skip it.
- **Sections.** When embedding finishes, the store computes sections from `passages.heading`: a new section starts where the heading changes. If that gives fewer than three sections, or any section over 12,000 tokens, split by spans of about 6,000 tokens instead (titled "Part 1"…). At most 60 sections; merge the smallest neighbours to fit. Insert the rows with `summary NULL`; set the job's `cursor = 0` and `total` = the number of sections.
- **Steps.** Each `POST …/jobs/:jid/step` in state `outlining` summarises one section: its text up to 6,000 tokens in; JSON `{"title": string, "summary": string}` out, the summary at most 80 words in the document's language. A reply that cannot be used leaves the heading as the title and the summary NULL and moves on; sign-in, allowance and cancel errors stop the job and leave it resumable, as the summary step does.
- **Source summary.** When an outline exists, `summaryInput` returns the section titles and summaries instead of the first 6,000 tokens. Drop the "opening pages" wording from phase 1 for those sources.
- **Chat.** A new tool `outline` in `TOOLS`: `{ source_id }` → the sections as lines `S3 §4 "Title" (passages 210–268): summary`, under a first line "Outline, not citable: read the passages before stating anything." Mention it in `retrievalPrompt`.
- **Study aids.** In pass 1 of `artifacts/run.ts` (phase 3), a source with an outline is covered section by section: each section contributes its best hit for the queries, up to the source's share, which rises to 4,000 tokens for outlined sources when the budget allows. The outline summaries go into the prompt under "Outlines (not citable)".
- **Existing sources.** "Refresh summary" (phase 5) on a source over 20,000 tokens starts at `outlining`.
- **Reader.** When a source has sections, a "Sections" select in the reader toolbar jumps to a section's first passage.
- `statusText` in `SourcesPane.tsx`: "Outlining 3 of 14 sections".

### 10.3 Bibliographic details

- The summary step's JSON adds `"authors": string[]` and `"year": string | null`: "Only what the document itself states near its beginning; otherwise an empty list and null. Never guess." Stored when well-formed (at most 10 names of 100 characters; a four-digit year or null).
- `SourceSummary` gains `authors` and `year`. `PATCH …/sources/:sid` accepts them (the source's author, or the owner).
- Client: source menu "Edit details" opens a dialog with Title, Authors (one per line) and Year. A helper `citeLabel(source)` gives "Du Bois 1903" (the first author's family name as entered; "Du Bois and Washington 1903"; "Du Bois et al. 1903"; the title when there is no author). Use it in the source row's second line, in `chipLabel` ("Citation 3: Du Bois 1903, page 44 (S3)"), in the citation preview, in the printed "Sources cited" list, and in the passage list of copied or downloaded Markdown. The chip itself stays a number.
- **Optional last step of this phase** (drop it if the phase runs long, and say so in the hand-off): import a `.bib` or `.ris` file from the source list. Parse in the browser (small hand-written readers for title, author and year), match entries to sources by normalised title, and show a table of proposed changes to confirm before any PATCH.

### 10.4 Tests

- Store: sectioning by headings; the fallback spans; the cap of 60; deletion with the source; v5 → v6 and fresh equals migrated.
- Worker: the job passes through `outlining` only for long sources and resumes half-way; the summary uses the outline; the `outline` tool's output; a study aid touches every section's range of an outlined source within the budget; authors and year stored only when well-formed; PATCH validation; snapshots.
- Client: status text; the Sections select moves the reader; `citeLabel` cases; the Edit details dialog; the `.bib` and `.ris` readers and matcher, if built.

## 11. Phase 9: a table across sources

A study aid of kind `matrix`: the person names columns, and each ticked source becomes a cited row.

- **Types.** `ArtifactKind` gains `"matrix"`. Body: `{ columns: [{ label, ask }], rows: [{ source_id, source_n, status: "ok" | "failed", cells: [{ text, citations }] }], pending: source_id[] }`. Limits: 1–6 columns; label at most 60 characters, `ask` at most 200; at most 30 sources ("Tick 30 sources or fewer for a table.").
- **Routes.**
  - `POST /notebooks/:id/artifacts` with `{ kind: "matrix", columns, sourceIds }` creates the artifact with no rows and `pending` = the sources, and returns at once (no model call).
  - `POST /notebooks/:id/artifacts/:aid/rows` with `{ source_id }` (the artifact's author only): one JSON-mode call for that source. Input: all its passages when it is under 60,000 tokens; otherwise its outline (if any) plus, for each column, the top 6 hits for `label + " " + ask` within that source. Reply `{"cells": [{"text": string, "citations": string[]}]}`, one per column in order; the prompt says to write "Not stated in this source." with no citation when the source does not say. Validate with zod; keep only citation IDs that were supplied; a cell with other text and no valid citation becomes "Not stated in this source." Append the row, extend `artifact.citations` (markers continue from the current highest), and remove the source from `pending` (new store method `appendMatrixRow`).
  - The page drives it one source at a time, like indexing. Closing the page pauses it; reopening the study aid shows "Continue (12 sources left)".
- **Prompt:** `matrixRowPrompt` in `worker/src/prompts/studio.ts`, with the same rules as the other study aids. Columns are the person's text: escape them and place them inside `<columns>`.
- **Client.** A tile "Table" ("Compare sources side by side"). It opens a dialog: a preset select (Literature review: Research question, Method, Sample or data, Main findings, Limitations; or Blank), editable column rows (label, what to look for), Add column, Remove, Start. The view is a real `<table>` with a `<caption>`, `<th scope="col">` for columns and `<th scope="row">` for the source (its `citeLabel` and S-number, as a button that opens the source), cells with chips. Rows appear as they finish; a failed row says "Could not read this source" with Retry. The table sits in `<div role="region" aria-label="…" tabindex="0">`, which scrolls sideways by itself; the page never does. It opens in the wide Studio layout. Download as CSV (each cell's text, then a last column listing the row's cited passage IDs) and as a Markdown table; print in landscape.
- **Tests.** Worker: creation validation; a row for a short source and for a long one; citations filtered and numbered across rows; uncited claims replaced; only the author can add rows; a member's table is private by default (phase 2); snapshot. Client: the column editor; rows fill in; Retry; CSV. e2e: build a two-source table with the scripted Gateway; axe; at 320 px the region scrolls and the page does not.

## 12. Phase 10: the cited passage on the original PDF page

Closes the open item "the viewer shows extracted text, not the PDF page". The page view already exists (`client/src/viewer/OriginalPage.tsx`, "Show original page"); it lacks the highlight.

- `client/src/ingest/pdf.ts`: export a helper returning a page's text items with their transforms (`page.getTextContent()`) and the viewport used to draw.
- `OriginalPage.tsx` receives the cited passage's text (from the reader's current window) when the page shown is the cited page. Normalise both the passage and the page's joined item text (collapse whitespace, drop soft hyphens and end-of-line hyphenation, lower-case); locate the passage by its first 60 and last 60 normalised characters; map the span back to items. Draw one absolutely positioned box per line of items over the canvas (`aria-hidden`, no pointer events): a translucent fill in the existing cited-passage colour plus a 2 px outline with at least 3:1 contrast against white. Scroll the first box into view.
- When the passage cannot be located (a scanned page with no text layer, or a match covering under 60% of it), draw nothing and say so in the status line: "Showing the page; the passage could not be marked on it." When it is: "The cited passage is marked on this page."
- The canvas keeps `role="img"`; its label becomes "Original page 44 of the PDF, with the cited passage marked" when marked. The text view remains the accessible reading of the passage; add nothing that repeats it for screen readers.
- Remember "page or text" per source for the session (`sessionStorage`).
- A passage that runs across two pages: mark what is on the cited page.
- **Tests.** Client: the normalise-and-match function on fixtures (hyphenation across lines, two columns, a ligature, no match); the status texts; the preference. e2e: with a small text-PDF fixture, open a citation, switch to the page, expect at least one highlight box within the canvas; axe.

## 13. Phase 11: a personal copy of a shared notebook

Decision 4: members can make their own copy; the owner can forbid it; text and index only, no original files.

### 13.1 Schema — D1 migration `0007_copies.sql`

```sql
ALTER TABLE notebooks ADD COLUMN allow_copies INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notebooks ADD COLUMN copied_from TEXT;   -- the source notebook's ID while a copy is in progress, else NULL
-- Notebooks shared before this release start with copying off; their owners can turn it on.
UPDATE notebooks SET allow_copies = 0
 WHERE id IN (SELECT notebook_id FROM notebook_shares UNION SELECT notebook_id FROM notebook_members);
```
No store schema change.

### 13.2 Behaviour

- `PATCH /notebooks/:id` (owner) accepts `allow_copies`; `GET /notebooks/:id` returns it in `settings`. Share dialog checkbox: "People with access can make their own copy of the sources", help text "A copy is theirs: removing their access later does not remove it."
- `POST /notebooks/:id/copy` (the owner always; a member only when `allow_copies = 1`, else 403 "The owner has turned off copying for this notebook."): checks the caller's notebook limit and that the text fits the caller's remaining storage; creates a notebook owned by the caller titled "Copy of <title>" with `copied_from = :id`; initialises its store with the **same embedding model** as the source store; returns `{ notebook, sources: [{ n, title }] }` (every `ready` source).
- `POST /notebooks/:newId/copy/step` (the new notebook's owner) with `{ n, part }`: re-checks, through the same access path as `owned`, that the caller may still read `copied_from` and that copying is still allowed; then copies one part of one source. `exportSource(n, part)` on the source store returns the source row, its text chunks, and its passages with their vectors, at most 400 passages a part (keep each RPC message under about 4 MB). `importSource(part)` on the new store inserts them, rebuilding the FTS rows from the text and character ranges (the FTS table is contentless and cannot be copied) and marking the passages embedded. Idempotent per `n` and part.
  - Copied with a source: kind, title, origin, language, page map, summary, topics, questions, authors, year, sections.
  - Not copied: the original file (`r2_key` NULL, `original_bytes` 0, so `has_original` is false), `included` (all start ticked), `author` (the copy's sources belong to the new owner), conversations, notes, study aids, sharing, instructions.
- Source numbers are kept, so "S3" is the same source in the copy.
- After the last part the client calls `POST /notebooks/:newId/copy/finish`: sets `copied_from = NULL` and refreshes the counts (`setCounts`). An unfinished copy shows "Copying sources: 12 of 40" with Continue; otherwise it is an ordinary notebook and can be deleted.
- No model call; no allowance is used.
- Client: "Make my own copy" in the notebook's title menu (members, when allowed) and "Duplicate" for the owner. A dialog says what is copied ("the sources' text and search index") and what is not ("the original files, conversations, notes and study aids"), then shows progress, then opens the copy.
- README: a paragraph under Sharing. **Storage:** every copy stores the text and index again in the copier's own 500 MB; this is the approved standing cost of the feature.

### 13.3 Tests

- Worker: refused when forbidden, allowed for the owner regardless; refused over the notebook or storage limit; a copied source answers a search with the same hits as the original for the same vector and words; no original is served from the copy; a step answers 404 once the member loses access mid-copy and 403 once copying is switched off; steps are idempotent; the copy's owner is the caller and the original's owner cannot open it; nothing but sources crosses. Add a case to `test/isolation.test.ts` (leave the existing ones as they are): someone without access cannot copy.
- D1: 0007 sets `allow_copies = 0` only for notebooks with shares or members.
- Client: dialog, progress, Continue after a reload.
- e2e: bob copies alice's shared notebook and asks a question in the copy.

## 14. Phase 12: audio and video sources (gated)

**Run the two gates first and stop if either fails.**

1. **Gateway gate.** With a small probe under `scripts/spikes/` (personal key through the dev proxy, as `scripts/spikes/gateway-probe.mjs` does), confirm that the Gateway binding can transcribe a short clip with an open-weight speech model (the original plan names `whisper-large-v3-turbo` through `POST /v1/run`, at most 8 MiB a call) and record what comes back (segments with times?). If it cannot, write the finding to `docs/eval/` and skip the phase.
2. **Conversion gate, a decision this plan cannot make.** The original plan says to port Media Tools' browser conversion (to 16 kHz mono, cut into segments of at most 8 MiB). Read that repository's implementation before writing anything. If it depends on a large WebAssembly build (ffmpeg.wasm or similar), **stop and report**: that is a heavy new dependency and needs the director's yes. If it uses the browser's own decoding (`AudioContext.decodeAudioData` or WebCodecs) and a small encoder, port that.
3. If both pass: `POST /api/transcribe` (one segment, one attempt, a size cap from one constant, a language hint); the browser sends segments in order with progress and can resume; the result becomes a `transcript` source with time-stamped sections (the kind and its reader exist: `client/src/ingest/transcripts.ts`). **The audio is not stored**, in R2 or anywhere, so the phase adds no storage. The upload confirmation carries the warning in full: "Do not add recordings of students or of research participants."
4. Tests as for OCR: the size cap; one segment a call; resume; cancel; quota and sign-in errors stop cleanly; nothing of the content in logs.

## 15. Phase 13: the deletion warning by email (needs a go-ahead; two repositories)

**Finding.** The existing invitation path cannot do this as it stands. `AdmissionSharing.sendShareInvitation` takes an address the owner typed and sends the invitation message with a join link. Notebook holds no addresses, only opaque subjects, and Admission offers no call for "send this message to this subject". It **can** be done without a new service: one new method on the same Admission entrypoint, sent by the daily cron Notebook already runs. That means a pull request and a release in `cail-tools-admission`, which this round's rules say not to touch. Do not start without the director's go-ahead.

**If approved.**
- Admission: `sendRetentionWarning({ subject, notebookTitle, deleteAfter, requestId })` on `AdmissionSharing`. It looks up the subject's address itself; sends one plain message from `ailab@gc.cuny.edu` ("Your notebook “…” will be deleted on <date> because it has not been used. Open it and choose Keep to keep it."); leaves the title out when it looks like a link (the rule the invitation already follows); returns the `InvitationResult` shape; has its own rate limit; and the release script checks that the export exists.
- Notebook, **D1 migration `0008_retention_warning.sql`:** `ALTER TABLE notebooks ADD COLUMN warned_at INTEGER;`
- `worker/src/retention.ts` `sweep` (no new trigger): take up to 100 notebooks with `delete_after - now <= warnDays` and `warned_at IS NULL`, call the method, set `warned_at` when it answers `accepted`. `touchNotebook` and Keep clear `warned_at`. Behind a var `RETENTION_EMAIL` (`"off"` by default) so Notebook can ship first. Log counts only.
- Tests: warned once; cleared by use; an Admission failure leaves it for the next day; the deletion sweep is unaffected; off by default.

Until then the warning stays on the page only; the move to 400 days (phase 5) is what protects a course taught once a year.

## 16. Checks (not release items)

| # | Check | When | Who |
|---|---|---|---|
| K1 | **Screen-reader pass** with VoiceOver (Safari) and NVDA (Firefox or Chrome): palette, menus, docked reader, streaming announcements, quiz, flashcards and Study mode, find results, the table, Read aloud alongside a screen reader, the page-highlight status. Planned fallback if the menus or palette fail: React Aria Components for those two widgets only. | After phases 3, 6 and 9 | A person; the building agent cannot do it. Record findings in `docs/design/` |
| K2 | **Signed-in acceptance with two real accounts**: a real invitation email end to end; a class share seen by a student (ticks, a private note, hidden buttons, adding sources switched off, tutor mode, a copy); every source kind; Spanish chat; phone and keyboard passes. | After phases 2, 5 and 11 | A person with a second account |
| K3 | **Citation evaluation**, extended in `scripts/eval/` with a 40-source notebook (per-source coverage of an FAQ), a broad question in retrieval mode, a follow-up, and tutor mode. Targets stay 90% of answers cited and 85% of citations correct; for tutor mode, at least 80% of replies that state facts are cited. Compare with the phase 0 baseline. | After phases 1, 3, 5 and 8 | Agent, with a personal Gateway key |
| K4 | **Brightspace import**: import the quiz CSV into a real course's Question Library. | After phase 4 | An instructor or the director |
| K5 | **Load test**: 40, then 100 real PDFs dropped at once, real Gateway, two scanned and one over 300 pages; record time to ready, failures, memory, and what happens when the tab closes half-way. It is the gate for any later rise in the 50-source and 8,000-passage limits, which this plan does not make. | Any time after phase 7 | Agent, with a person's files |

## 17. Release checklist

Releases are manual and are not part of the build. Phases can be released together or in groups (suggested: 1–5, 6–7, 8–10, 11, 12, 13). For each release:

1. `usefulness` reviewed and merged to `main`; `npm run check`, `npm run e2e` and the range-scoped gitleaks scan clean.
2. **D1 migrations, in number order, before the Worker:** `0005_sharing_settings`, `0006_description_instructions_retention`, `0007_copies`, and `0008_retention_warning` only with phase 13. Each only adds columns or updates values, so the running Worker keeps working between migration and deploy. 0006 changes every notebook's deletion date; 0007 switches copying off for already-shared notebooks. The release workflow applies migrations itself; from a workstation, run `wrangler d1 migrations apply cail-notebook --remote` first.
3. **Store migrations need no step:** v4, v5 and v6 run inside each notebook's Durable Object the next time it is used. They cannot be rolled back. An older Worker still runs against the new columns (it selects named columns, and `SELECT *` on artifacts tolerates the extra one; confirm that in a test before the first release). Never release store v4 without the phase 2 client.
4. Vars present in `wrangler.jsonc`: `RETENTION_DAYS=400`, `WHOLE_CONTEXT_CAP`, and `RETENTION_EMAIL` with phase 13.
5. Deploy the exact commit (the "Check and private release" workflow, or the project-local Wrangler as before; Node 24, full commit sha), then `node scripts/verify-release.mjs --deployed`.
6. **Live checks, signed in:**
   - the list loads; an existing notebook opens; its deletion date is about 400 days after it was last used;
   - the RF job-aids notebook: a broad question gets a footer naming the sources read; a new FAQ says "Drew on N of 40" with N well above 14;
   - as owner: your notes and study aids are all still there, marked "Everyone";
   - as a member (second account): the owner's items show; your own older items show to you only; a tick you change does not change the owner's; Rename and Remove are absent on others' sources;
   - download a study aid; print preview; a citation in a note opens the reader;
   - signed out, the new routes (`…/find`, `…/copy`, `…/artifacts/:aid/rows`, the PATCH routes) answer 401;
   - no console errors; the new log events carry no content.
7. Update the vault note `01 Projects/CAIL Notebook.md` (state, what changed for sharing, retention 400, open items closed) and post to #dev, including the two bold sentences from section 4.3.

## 18. Estimate

Working days of agent building with review, in order:

| Phase | Days |
|---|---|
| 0 Baselines | 0.5 |
| 1 Honest answers | 2 |
| 2 Class-safe sharing | 5 |
| 3 Study-aid coverage, flashcards, discussion questions | 4 |
| 4 Download, print, CSV, note citations, Read aloud | 4 |
| 5 Suggested questions, description, tutor mode, retention | 4 |
| 6 Find, selection | 3 |
| 7 Slides, images, several addresses, progress | 4 |
| 8 Outlines, bibliographic details | 6 |
| 9 Table across sources | 5 |
| 10 PDF page highlight | 4 |
| 11 Personal copies | 4 |
| 12 Audio and video sources (if both gates pass) | 5 |
| 13 Warning email (if approved; includes the Admission half) | 3 |
| **Total** | **about 53** (45 without 12 and 13) |

Phases 1–5 (the first batch, plus decisions 1, 3 and 5 and the retention change) are about 20 days.

## 19. Open questions and things this plan could not settle

1. **Warning email (phase 13)** needs a new method in Admission, so a go-ahead to change that repository. The existing invitation call cannot send it.
2. **Audio and video sources (phase 12)** depend on a Gateway probe and on how Media Tools converts audio in the browser; a large WebAssembly encoder would be a new dependency needing a yes.
3. **Brightspace CSV** uses only the rows D2L's article documents; it has not been imported into a real course (check K4).
4. **A removed member's private items** stay stored, invisible, until the notebook is deleted, because the tool cannot tie a removed share to an author. If that is not acceptable, the fix is to record the author hash with each share from now on, so removal can purge.
5. **Per-person ticks live in the browser** and do not follow someone to another device. Keeping them in the notebook's store is possible later if people ask.
6. **Copying starts off for already-shared notebooks** (migration 0007) and on for new ones. Say if new notebooks should start with it off as well.
7. **Tutor mode wording** (`TUTOR_RULES`) is a first draft; expect to tune it after K3 and a real class.
8. **Owner's private notes.** Under the rule in 4.2 everything the owner makes starts as "Everyone", and the owner can make an item private. Say if the owner's notes (as opposed to study aids) should start private instead.
