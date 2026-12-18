# CAIL Notebook: UI/UX review and design direction

> Round 2 is in `REVIEW-2.md` beside this file. It adds the interaction and technology decisions and replaces section 3 of this document with a single build order. Sections 1, 2 and 4 here still stand.

Reviewed 17 December 2026 against `main` at `30baa9e`, run locally with `npm run dev` (scripted model, local sign-in). Nothing in the repo was changed.

- Screenshots of the app as it is: `shots/` (134 files, named `NN-state--desktop-light.png`, `--desktop-dark`, `--phone-light`, `--phone-dark`; 1440×900 and 390×844).
- Sketches of the proposed direction: `mockups/after-*.png`, built from `mockups/*.html` and `mockups/mock.css`.
- Tokens ready to paste: `mockups/tokens.css` (also written out in section 3).
- Scripts: `shoot.mjs` (app), `shoot-mock.mjs` (sketches), `contrast.mjs` (the contrast figures quoted below).

Two notes on the evidence. The studio kinds other than FAQ, and the processing and failed sources, are real components fed mocked API responses, because the scripted model only writes FAQs. The sketches use fallback fonts and text glyphs in place of icons; they show layout, surface and colour, not final type or iconography.

---

## 1. Diagnosis

The feedback ("boxes everywhere and very little fluidity") is accurate, and it has six concrete causes.

### 1.1 Every element has the same box

One recipe is applied everywhere: white fill, 1px grey border, 8–12px radius, often a shadow as well. It is on `.pane`, `.notebook-card`, `.create-form`, `.storage-statement`, `.empty-state`, `.artifact-card`, `.note`, `.quiz-choice`, `.share-link`, `.button.secondary`, `.chip`, `.status-pill`, `.topics li`, every input, and the header and footer rules.

Because the boxes nest, the outlines stack. The worst case is the quiz (`shots/21-studio-quiz--desktop-light.png`): page → `.pane` (border and shadow) → `.artifact-card` (border) → `.quiz-choice` (border) → radio button. That is four outlines around one answer choice. The empty notebook (`shots/06-notebook-empty--desktop-light.png`) shows a bordered pane holding a dashed `.empty-state` box holding two lines of text, above a bordered textarea.

When everything is outlined, nothing is grouped: the eye reads a grid of rectangles and not a workspace.

### 1.2 Nothing is more important than anything else

- The three panes are identical: same white, same border, same shadow, same serif `h2`. The conversation, which is the point of the tool, has no more presence than the list of buttons beside it.
- One button style does almost every job. `.button.secondary.small` is used for Share, New, Keep, the five studio kinds, New note, Previous/Next and Copy as Markdown. Making a study guide looks the same as paging a document.
- Under every source there is a row of text links, `Rename` and a red `Delete` (`.source-actions`). With six sources that is six red words in a column (`shots/10-sources-processing-and-failed--phone-light.png`). The same pattern repeats on notebook cards (`.card-actions`: Open, Rename, Delete) and notes.
- Spacing is uniform. Almost every gap is 6–16px, so related and unrelated things sit the same distance apart.

### 1.3 The page is a document, not a workspace

`.pane` has `max-height: calc(100vh - 130px)` and `position: sticky`, inside a page that also scrolls, under a 76px header, a breadcrumb, a title row, and above a footer. The result:

- The panes do not fill the window. With a short conversation there is a band of empty grey below them and a footer (`shots/13-chat-answer--desktop-light.png`).
- The question box moves. It sits at the end of the conversation pane, so its position changes as answers arrive (compare `13-chat-answer--desktop-light.png` and `13-chat-answer--desktop-dark.png`, where a second answer pushes it down and the footer is cut off).
- About 170px at the top is chrome before any content.

### 1.4 State changes are abrupt

The stylesheet has one animation, `.spinner`. There are no transitions at all. So:

- An answer, a new source, a saved note and a finished study aid all appear in one frame.
- Opening a studio output swaps a one-line card for a long document in place, and the notes below jump down (`shots/20-studio-list` → `21-studio-summary`).
- "Making" a study aid is a tinted box that appears under the buttons and then vanishes while a card appears somewhere else (`shots/17-studio-making--desktop-light.png`).
- Loading is a line of grey text in the top-left corner of an empty page: "Opening notebook…" (`shots/08-notebook-loading--desktop-light.png`), "Loading notebooks…" (`01-list-loading`).
- Dialogs appear and disappear with no movement.

### 1.5 The citation, which is the best feature, hides the answer

Selecting a citation chip opens the source in a modal 900px wide that covers the conversation (`shots/14-citation-viewer--desktop-light.png`). You cannot see the sentence and its evidence together, and checking three citations means opening and closing three dialogs. On a 1440px screen there is room for both.

The studio has the opposite problem. Summaries, study guides and quizzes are read inside a 340px column (`shots/21-studio-summary--desktop-light.png`) while the middle of the screen is mostly empty.

### 1.6 Empty, phone and dark states

- **Empty states are instructions in dashed boxes.** The empty list (`shots/02-list-empty--desktop-light.png`) says "No notebooks yet" in a dashed rectangle; the action is a form in the opposite corner. The empty notebook (`06-notebook-empty`) shows three boxes of explanation, a disabled Ask button and five greyed studio buttons. The one useful action, Add source, is a small button in the top-left pane.
- **On a phone, nearly half the screen is header.** The logo, the allowance chip and the model picker wrap to three rows (about 185px), then come the breadcrumb, a two-line title, Share and the tabs. Content starts around 400px down an 844px screen, and the question box is below the fold (`shots/06-notebook-empty--phone-light.png`, `13-chat-answer--phone-light.png`).
- **There is no dark mode.** `:root` sets `color-scheme: light` and there is no `prefers-color-scheme` rule. The dark and light desktop screenshots are byte-for-byte identical. The brief asks for real contrast in both, so this is a gap, not a polish item.

### 1.7 Smaller findings

- Input, secondary-button and quiz-choice borders are `#d5dae3` on white, a contrast of 1.4:1. WCAG 1.4.11 asks 3:1 for the boundary of a control. Axe does not test this, so the e2e run is green.
- Georgia bold for every heading, with system sans for everything else, reads as a government form. Serif is right for titles and for the source text; it is too heavy for pane labels.
- The storage notice is a permanent quarter-width card with a blue stripe on the list page. It matters, but it does not need to outweigh the notebooks.
- In the Share dialog the result message is a loose paragraph between the form and the list, and on a phone the status line breaks as "Invited · link works until Jan / 16" (`shots/23-share-filled--phone-light.png`).
- Reduced motion freezes the spinner into a static ring, which looks broken.

What already works and should stay: the copy is plain and good; labels, live regions and focus handling are careful; the CUNY blue is distinctive; the cited-passage highlight is clear; the question bubble is the one soft shape in the app and points the right way.

---

## 2. Design direction: "Reading room"

One idea: **the notebook is a desk, not a form.** The window is a tinted canvas. Three soft panes sit on it and fill it. The middle pane is the page you are working on and is the brightest thing on screen; the side panes are quieter shelves for sources and for things you have made. Depth comes from tone and one soft shadow, not from outlines. Things move only to show where they came from or what changed.

See `mockups/after-notebook--desktop-light.png`, `after-notebook-reading--desktop-dark.png`, `after-notebook-empty--desktop-light.png`, `after-list--desktop-light.png` and `after-notebook--phone-light.png`.

### 2.1 Layout

**Desktop (900px and wider).** The notebook view becomes an app shell exactly as tall as the window.

- A slim top bar, 56px: Lab logo, "Notebooks /", the notebook title, then allowance, model and Share on the right. The separate breadcrumb and title rows go away.
- Below it, three panes in a grid with 12px gaps: Sources (about 300px), Conversation (the rest), Studio and Notes (about 360px). Each pane scrolls on its own. The page itself does not scroll.
- The question box is pinned to the bottom of the conversation pane and never moves. The conversation is held to a readable column, 44rem wide, centred.
- Either side pane collapses to a 72px rail with a button. The grid animates.
- **The source opens beside the answer.** Selecting a citation widens the Sources pane to about 460px and shows the source there, scrolled to the highlighted passage, with "‹ Sources" to go back. The studio pane collapses to its rail to make room. The answer stays in view and the chip you chose stays filled. Selecting another chip moves the same reader; nothing opens or closes.
- **A studio output opens wide.** Opening a saved output widens the right pane to about 560px (and narrows Sources to its rail) so a quiz or study guide has room. Closing it returns the layout.

**Phone (below 900px).** One pane at a time, as now, with three changes.

- The header is one row: logo mark and notebook title. Allowance and model move behind a single "More" button.
- The tabs move to a bar fixed at the bottom of the screen, where a thumb reaches them: Sources, Chat, Studio. They stay a real `tablist`.
- The question box is fixed just above the tab bar on the Chat tab.
- The source reader and an opened studio output are full-screen sheets that rise from the bottom, with a close button at the top.

**List page.** A normal scrolling page: a large title, then a grid of notebook tiles. The first tile is the "New notebook" field. The storage notice becomes a short paragraph under the grid.

### 2.2 Surfaces and elevation instead of borders

Four tones and two shadows do all the grouping.

| Token | Used for |
|---|---|
| `--canvas` | The window behind everything |
| `--surface-1` | Side panes, quiet cards, the composer field |
| `--surface-2` | The conversation pane, dialogs, saved-output and notebook tiles |
| `--surface-3` | Hover and pressed states, wells, skeletons, the selected source row |
| `--lift-1` | The conversation pane and tiles: a barely-there shadow |
| `--lift-2` | Dialogs, sheets and menus only |

Rules:

1. **A line is drawn only around something you type into, and around focus.** Inputs get `--field-border`, which meets 3:1. Nothing else has a border.
2. **Never put a surface inside the same surface.** A card on a side pane is `--surface-2` on `--surface-1`. A row inside the conversation is plain text on `--surface-2`.
3. **At most two levels deep.** Pane, then item. A quiz choice is a `--surface-1` row that turns `--accent-soft` when chosen, not a third outline.
4. **Separate with space first, tone second, a hairline last.** `--hairline` exists for long lists such as "People with access".

### 2.3 Type

Two self-hosted families, both under the SIL Open Font License 1.1, which allows bundling and serving them from the Lab's own host.

- **Atkinson Hyperlegible Next** (Braille Institute) for the interface and for answers. It was designed for low-vision readers, with letterforms that are hard to confuse (I, l, 1; O, 0). For a university with many disabled students that is a reason, not only a look. It comes in seven weights and as a variable font.
- **Source Serif 4** (Adobe) for notebook and document titles, the empty-state prompt, and the text of a source in the reader. It replaces Georgia and is used in its weight-only variable file (51 KB; the file with the optical-size axis is 122 KB and not worth it), and reads well at both title and body sizes.

Ship the Latin subsets as `.woff2` from `client/src/assets/fonts/`, with `font-display: swap` and the current system stacks as fallbacks. The Fontsource packages (`@fontsource-variable/atkinson-hyperlegible-next`, `@fontsource-variable/source-serif-4`) are a convenient source for the files; they are font files, not runtime code. Check the names and file sizes when adding them. The CSP needs no change: `font-src` falls back to `default-src 'self'` (`worker/src/security.ts`). Add both to the third-party list in `README.md` with their licence files.

Scale (the body stays 16px):

| Token | Size | Used for |
|---|---|---|
| `--t-xs` | 13px | Dates, counts, status |
| `--t-sm` | 14px | Controls, pane labels, secondary text |
| `--t-md` | 16px | Body, questions |
| `--t-lg` | 17px, line-height 1.65 | Answers; source text in the reader (serif, 1.7) |
| `--t-xl` | 22px serif | Dialog titles, an opened output's title |
| `--t-2xl` | 28px serif | The empty-state prompt |
| `--t-3xl` | 32–44px serif | "Your notebooks" |

Pane labels ("Sources · 4", "Saved") stop being serif `h2` display headings. They stay `h2` in the markup and become 14px bold sans in the secondary ink. The big type is spent on the notebook's own content.

### 2.4 Colour

CUNY blue `#003da5` stays as the one accent. Neutrals are cool and slightly blue so the panes feel related to it. The five studio kinds each get a soft tint, used only for that kind's tile and icon, so outputs are recognisable at a glance. This is the app's one place for colour beyond blue.

Contrast, computed with the WCAG formula (`contrast.mjs`). AA needs 4.5:1 for text and 3:1 for control boundaries and focus rings.

| Pair | Light | Dark |
|---|---|---|
| Text `--ink` on canvas / surface-1 / surface-2 / surface-3 | 15.2 / 16.2 / 17.2 / 14.1 | 16.0 / 14.9 / 13.7 / 11.6 |
| Secondary `--ink-2` on canvas / surface-1 / surface-2 / surface-3 | 6.9 / 7.3 / 7.8 / 6.4 | 9.0 / 8.4 / 7.7 / 6.5 |
| Links and text buttons `--accent` on canvas / surface-1 / surface-2 / surface-3 | 8.4 / 8.9 / 9.5 / 7.8 | 9.9 / 9.2 / 8.5 / 7.2 |
| Filled button: `--on-accent` on `--accent-fill` | 9.5 | 9.8 |
| Chip and question bubble: text on `--accent-soft` | 10.6 (chip), 14.1 (ink) | 7.2 (chip), 11.6 (ink) |
| Field border on surface-2 / surface-1 / canvas (needs 3) | 4.1 / 3.9 / 3.6 | 4.5 / 4.9 / 5.3 |
| Focus ring `--accent` on surface-1 / canvas (needs 3) | 8.9 / 8.4 | 9.2 / 9.9 |
| `--danger` on surface-2 / surface-1 / its soft fill | 7.4 / 7.0 / 6.4 | 8.0 / 8.6 / 7.7 |
| `--ok` on its soft fill | 6.2 | 8.2 |
| `--warn-ink` on `--warn-soft` | 8.5 | 10.2 |
| Text on the cited-passage `--mark` | 14.3 | 7.7 |
| Studio kinds, ink on tint: summary / guide / FAQ / timeline / quiz | 10.6 / 8.0 / 9.1 / 7.4 / 7.2 | 8.7 / 8.6 / 8.6 / 9.6 / 8.9 |

Every pair passes AA; most pass AAA. Dark mode follows the system setting through `prefers-color-scheme`; no toggle is needed for the first pass.

One asset problem, now solved: the app's logo is a PNG with a near-black wordmark and disappears on a dark bar. The Lab's official set has a white version; REVIEW-2.md section 3 says which file goes where. Ignore the white chip in the first-round sketches.

### 2.5 Radius and spacing

- Radius: `--r-xs` 6px (marks, tiny tags), `--r-sm` 10px (inputs, icon tiles), `--r-md` 14px (rows, buttons that are tiles), `--r-lg` 20px (panes, cards, dialogs), `--r-xl` 28px (the composer), `--r-pill` (chips, pill buttons, segmented controls). Bigger things get bigger corners. The rule that makes nesting look right: an inner radius is the outer radius minus the padding between them.
- Spacing on a 4-point scale: 4, 8, 12, 16, 24, 32, 48, 64. Use 4–8 inside a component, 12–16 between siblings, 24–32 between groups, 48–64 around a page title or an empty state. The difference between "inside" and "between" is what replaces the borders.

### 2.6 Motion

Motion has one job here: to show where something came from or that something is happening. Three durations and two curves.

- `--d-fast` 120ms: hover, press, chip fill, tab change.
- `--d-base` 220ms: a message, a card or a row arriving; a disclosure opening.
- `--d-slow` 360ms: panes resizing, sheets and dialogs.
- `--ease-out` `cubic-bezier(0.2, 0, 0, 1)` for things arriving or growing; `--ease-in` `cubic-bezier(0.3, 0, 1, 1)` for things leaving.

| Moment | What happens |
|---|---|
| A question is sent | The bubble rises 8px and fades in (`--d-base`). The answer area appears at once with a three-dot pulse and the status text ("Searching sources…"), which cross-fades as it changes. |
| An answer streams | Text appears as it arrives, as now. Chips fade in. No per-word animation. |
| A chip is chosen | The chip fills. The Sources pane widens (`--d-slow`). The passage starts at `--accent-soft` and settles to `--mark` over 600ms, once, so the eye lands on it. |
| A source is added | Its row slides down into the list and fades in. The progress bar's fill animates between steps. On Ready, the status text cross-fades and the row's icon tile gets one soft pulse. |
| A source fails | No shake. The row's status turns to `--danger` text with a Try again button. |
| A study aid is made | A skeleton card appears at the top of Saved, where the real card will be, with a slow shimmer and "Writing a summary… 12 s · Cancel". The finished card replaces it in place. Nothing jumps. |
| An output is opened | The card grows into the widened pane (`--d-slow`); the others fade back. |
| A pane collapses | `grid-template-columns` animates (`--d-slow`). |
| A dialog opens | Fades in and rises 12px with the backdrop (`--d-base`). It closes without animation; see section 4. |
| A phone sheet opens | Slides up from the bottom (`--d-slow`). |
| A phone tab changes | A 120ms cross-fade. No sideways slide. |
| Something loads | A skeleton in the shape of what is coming, not a line of text: tiles on the list page, three pane outlines for a notebook, lines of text in the reader. |

**Reduced motion.** With `prefers-reduced-motion: reduce` all three durations become 0, so every change is instant. The shimmer becomes a static `--surface-3` fill. The three-dot pulse and the spinner become the plain text status that is already there ("Searching sources…"), with no frozen ring. Smooth scrolling is off. Nothing depends on an animation finishing: state lives in the markup and motion is decoration on top.

Animate only `opacity`, `transform` and, for panes, `grid-template-columns`. No blur, no parallax, nothing that loops except the making and thinking indicators.

### 2.7 How each part looks and behaves

**Top bar** (`.site-header`). 56px, the canvas colour, no bottom border. The allowance becomes a quiet pill with a small meter and the same sentence as now. The model picker loses its box and reads "Model: Recommended ▾"; it is still a native `select` with its label.

**Sources** (`sources/SourcesPane.tsx`). A label with the count and a collapse button. "Add source" is a full-width soft-blue button: the most visible control in the pane. Each source is a row with no outline: a 36px tile for its kind (PDF, DOC, TXT, WEB, in the kind tints), the title, one line of meta, and the checkbox on the right. Rename, Delete and "Summary and topics" move into a "⋯" button on each row, which opens a small menu; the row stays one or two lines tall. The row you are reading is `--surface-3`. A source being processed shows its progress bar under the meta line and the sentence it already has ("Indexing 140 of 380 passages"). The "S1" tag stays, smaller, because citations refer to it.

**Conversation** (`chat/ConversationPane.tsx`). No "Conversation" display heading: the thread picker, New and Delete become a quiet row at the top of the pane (the `h2` stays, visually hidden). The question is a soft bubble on the right, as now, without its border. **The answer is plain text on the page with no left bar and no box**, at 17px. Its footer is one quiet line: what was read on the left, Copy and Save to notes as text buttons on the right. The composer is a single rounded field with a round send button whose accessible name is still "Ask"; it grows from one line to six as you type. The hint below it shrinks to "Uses 2 ticked sources · Enter to send".

**Citation chips** (`.chip`). Round pills in `--accent-soft`, no border, 22px high with a larger invisible hit area (24px minimum). Hover or focus fills them. The chip whose passage is open stays filled. Their accessible names do not change.

**Source reader** (`viewer/SourceViewer.tsx`). Docked in the Sources pane on desktop, a sheet on phones, as in 2.1. Serif text at 17px/1.7, a 60–70 character line. Page labels become small centred dividers. Previous, Next and "Show original page" sit in a slim sticky bar at the top of the reader.

**Studio** (`studio/StudioPanel.tsx`, `ArtifactView.tsx`). The five kinds are a two-column grid of tinted tiles, each with an icon and a name: things you can pick up, not a row of small buttons. Language moves into an "Options" disclosure under the tiles. Saved outputs are object cards: kind icon tile, title, a count and a date ("8 questions · today"). An opened output gets a proper document layout in the widened pane: serif title, the "made from" note as a caption, and Copy as Markdown and Delete in a "⋯" menu. Inside it: FAQ items and review questions are disclosure rows separated by space; the timeline keeps its rail; quiz choices are filled rows, not outlined ones, with the correct and wrong states shown by fill plus an icon and the word, never colour alone.

**Notes** (`notes/NotesPanel.tsx`). Studio and Notes share the right pane through a two-part segmented control ("Studio", "Notes · 1") instead of being stacked, so neither pushes the other down. Notes are `--surface-2` cards showing a title and two lines of preview; selecting one opens it. The editor replaces the list while you write, with a back link, instead of pushing the list down.

**Notebook list** (`pages/NotebookList.tsx`). A grid of tiles, about 230px wide and 170px tall, `--surface-2` with `--lift-1`. Each has a tinted initial in the corner (the tint is picked from the five kind tints by a hash of the notebook ID, so it is stable), the title in serif, and one line of meta. The whole tile is the link. Rename and Delete or Leave are in a "⋯" menu. A deletion warning is a small amber strip inside the tile with its Keep button. The first tile holds the "New notebook" field and Create button. "Shared with you" is a second grid under a small heading. Tiles lift 2px on hover.

**Share dialog** (`sharing/ShareDialog.tsx`). The same content in three clear steps of space, no inner boxes: add people (field and Share), share with a class, people with access. The result message becomes a tinted status strip (`--ok-soft`, or `--warn-soft` when an address was rejected) directly under the field it refers to. Each person is a two-line row: address, then status in secondary text; Resend and Remove on the right. The rules paragraph moves behind "What can people I share with do?". On phones the dialog is a full-height sheet.

**Dialogs in general** (`.modal`). 20px radius, `--lift-2`, a slightly blurred-looking backdrop achieved with colour only (`rgba` scrim, no `backdrop-filter`). The head loses its bottom border. The "Add a source" dialog's three choices (`.segmented`) become the same segmented control used for Studio and Notes, and the file input becomes a drop area that says "Choose a file or drop it here", wrapping the real `input type="file"`.

### 2.8 Empty and loading states

- **No notebooks.** The page title, then the "New notebook" tile, focused, beside three faint placeholder tiles. One line under it: "Make one for a course, a project or a reading group." No dashed box.
- **A notebook with no sources** (`mockups/after-notebook-empty--desktop-light.png`). The conversation pane carries the invitation: a serif prompt, "Start with something to read", one sentence, and three large choices that open the Add a source dialog on the right tab: Upload a file, Paste text, Web address. The studio tiles are visibly inactive, with "Outputs you make appear here." The composer says "Add a source to ask questions".
- **Sources ready, no questions yet.** The prompt changes to "Ask about your sources" with three starter questions as pills that fill the composer when chosen: "What are the main arguments?", "Where do these sources disagree?", "What should I read first, and why?". They are fixed text, cost nothing, and show what the tool is for.
- **Loading.** Skeletons as described in 2.6, each with the existing `role="status"` text kept for screen readers.
- **Errors.** A failed studio output replaces its skeleton card with a `--danger-soft` card saying what happened and offering Try again, in the place the output would have been, not as a red sentence under the buttons (`shots/19-studio-error--desktop-light.png`). A notebook that cannot be opened gets a centred message with a link back to the list.

---

## 3. Implementation plan

Ordered so the first three steps deliver most of the visible change with CSS and very little React. Sizes: S is under half a day, M about a day, L two to three days.

### Step 1. Tokens, dark mode and the removal of borders (S–M, CSS only)

File: `client/src/styles.css`.

- Replace the `:root` block with the tokens below. Keep the old names as aliases for one release so nothing breaks mid-change: `--primary: var(--accent)`, `--primary-dark: var(--accent-strong)`, `--navy: var(--ink)`, `--bg: var(--canvas)`, `--surface: var(--surface-2)`, `--surface-tint: var(--accent-soft)`, `--border: var(--field-border)`, `--border-soft: var(--hairline)`, `--text: var(--ink)`, `--muted: var(--ink-2)`, `--danger-bg: var(--danger-soft)`, `--ok-bg: var(--ok-soft)`, `--warn-bg: var(--warn-soft)`, `--radius: var(--r-lg)`, `--radius-sm: var(--r-sm)`, `--shadow: var(--lift-1)`.
- Replace the hard-coded colours with tokens: `#c4d3ee`, `#c9d6ee` (`.beta-tag`, `.quota-chip`), `#5c4200`, `#6b4b00` (`.quota-low`, `.nosource`), `#861d29` (`.button.danger:hover`), `#ebc4ca` (`.error-banner`), `#b8c7e6` (`.spinner`), `#d3def2` (`.question`), `#b9cbeb` (`.chip`), `#a9b0bf`, `#b4bac7` (`.uncited-mark`, `p.uncited`), `#c2d1ec` (`.artifact-open`), `#c6d4ee` (`.timeline`), `#fff` (`.button.primary`, `.chip:hover`, `.original-canvas`), and the undefined `--surface-alt` and `--mono` fallbacks in the Sharing block.
- Remove `border` from `.pane`, `.notebook-card`, `.create-form`, `.storage-statement`, `.empty-state`, `.artifact-card`, `.note`, `.question`, `.chip`, `.making`, `.share-link`, `.site-header`, `.site-footer`, `.modal-head`, `.source-item`, `.card-actions`, `.answer-foot`, `.ask-form`, `.pane-inner + .pane-inner`. Remove `border-left` from `.message-assistant` and `.storage-statement`. Give side panes `--surface-1`, `.pane-conversation` `--surface-2` and `--lift-1`, cards on side panes `--surface-2`.
- Inputs keep one line: `box-shadow: inset 0 0 0 1px var(--field-border)` in place of `border`, and `--accent` at 2px on focus in addition to the outline.
- `.quiz-choice`: fill `--surface-1`, no border; `:has(input:checked)` → `--accent-soft`.
- `.logo` treatment for dark: `.brand img { background: #fff; border-radius: var(--r-sm); padding: 4px 8px; }` inside the dark media query, until a light logo exists.

```css
:root {
  color-scheme: light dark;
  /* Surfaces: depth comes from tone, not from borders. */
  --canvas: #eef1f6;
  --surface-1: #f6f8fb;
  --surface-2: #ffffff;
  --surface-3: #e4e9f2;
  /* Text */
  --ink: #171b26;
  --ink-2: #4a5266;
  /* Accent: CUNY blue */
  --accent: #003da5;
  --accent-strong: #002d72;
  --accent-soft: #e1e9f9;
  --on-accent: #ffffff;
  --accent-fill: #003da5;
  /* Lines: only form fields and focus get a line */
  --field-border: #737d94;
  --hairline: rgba(23, 27, 38, 0.08);
  /* Status */
  --danger: #a12633;   --danger-soft: #fbeaec;
  --ok: #1a6537;       --ok-soft: #e3f3e8;
  --warn-ink: #5c4200; --warn-soft: #fff3d6;
  --mark: #ffe9a3;
  /* Studio kinds */
  --k-summary: #e1e9f9;  --k-summary-ink: #002d72;
  --k-guide: #dcf1ee;    --k-guide-ink: #0b4f47;
  --k-faq: #ebe5f8;      --k-faq-ink: #44297f;
  --k-timeline: #fbecd2; --k-timeline-ink: #6b4300;
  --k-quiz: #e3f3e8;     --k-quiz-ink: #1a5a32;
  /* Elevation: two levels only */
  --lift-1: 0 1px 2px rgba(0, 31, 76, 0.05), 0 4px 16px rgba(0, 31, 76, 0.05);
  --lift-2: 0 2px 6px rgba(0, 31, 76, 0.08), 0 18px 48px rgba(0, 31, 76, 0.16);
  /* Radius */
  --r-xs: 6px; --r-sm: 10px; --r-md: 14px; --r-lg: 20px; --r-xl: 28px; --r-pill: 999px;
  /* Spacing: 4-point scale */
  --s-1: 4px; --s-2: 8px; --s-3: 12px; --s-4: 16px; --s-5: 24px; --s-6: 32px; --s-7: 48px; --s-8: 64px;
  /* Type */
  --sans: "Atkinson Hyperlegible Next", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --serif: "Source Serif 4", Charter, Georgia, "Times New Roman", serif;
  --t-xs: 0.8125rem; --t-sm: 0.875rem; --t-md: 1rem; --t-lg: 1.0625rem;
  --t-xl: 1.375rem; --t-2xl: 1.75rem; --t-3xl: clamp(2rem, 4vw, 2.75rem);
  /* Motion */
  --ease-out: cubic-bezier(0.2, 0, 0, 1);
  --ease-in: cubic-bezier(0.3, 0, 1, 1);
  --d-fast: 120ms; --d-base: 220ms; --d-slow: 360ms;
  --topbar-h: 56px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #0e1219; --surface-1: #151a24; --surface-2: #1b2130; --surface-3: #262e40;
    --ink: #e9edf5; --ink-2: #aab4c8;
    --accent: #9dbcff; --accent-strong: #c3d6ff; --accent-soft: #1f2d4d;
    --on-accent: #0a1a3d; --accent-fill: #a9c4ff;
    --field-border: #7d88a1; --hairline: rgba(233, 237, 245, 0.1);
    --danger: #ff9aa5; --danger-soft: #3a1a20;
    --ok: #7fd69b; --ok-soft: #14301f;
    --warn-ink: #f3d58a; --warn-soft: #332708;
    --mark: #5a4700;
    --k-summary: #1f2d4d;  --k-summary-ink: #b9ceff;
    --k-guide: #12332f;    --k-guide-ink: #8fdccf;
    --k-faq: #2a2146;      --k-faq-ink: #cdbcf7;
    --k-timeline: #35280c; --k-timeline-ink: #f1cf8b;
    --k-quiz: #14301f;     --k-quiz-ink: #93dcaa;
    --lift-1: 0 1px 2px rgba(0, 0, 0, 0.4), 0 4px 16px rgba(0, 0, 0, 0.25);
    --lift-2: 0 2px 6px rgba(0, 0, 0, 0.5), 0 18px 48px rgba(0, 0, 0, 0.5);
  }
}
@media (prefers-reduced-motion: reduce) {
  :root { --d-fast: 0ms; --d-base: 0ms; --d-slow: 0ms; }
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
}
```

Two dark-mode details the tokens do not cover: `.button.primary` must use `background: var(--accent-fill); color: var(--on-accent)` (white on the light-blue dark accent would fail), and `.original-canvas` keeps a white background because it shows a scanned page.

### Step 2. The workspace shell (M, CSS plus a few lines of React)

Files: `client/src/styles.css`, `client/src/pages/NotebookView.tsx`, `client/src/chat/ConversationPane.tsx`.

- `.site-header`/`.header-inner`: `min-height: var(--topbar-h)`, padding `0 16px`, no wrap on desktop; `.brand img { height: 28px }`; `.brand-name` 1rem.
- `.notebook-page`: `height: calc(100dvh - var(--topbar-h)); display: flex; flex-direction: column; padding: 0 12px 12px; max-width: none`.
- `.notebook-head`: one row. `.breadcrumb` and `.head-actions` side by side, `.notebook-heading` at 1.125rem serif with ellipsis.
- `.panes`: `flex: 1; min-height: 0; grid-template-columns: 304px minmax(0, 1fr) 356px; gap: 12px; align-items: stretch; transition: grid-template-columns var(--d-slow) var(--ease-out)`.
- `.pane`: drop `max-height`, `position: sticky`, `top`; add `display: flex; flex-direction: column; overflow: hidden; border-radius: var(--r-lg)`. `.pane-inner` gets `overflow: auto; min-height: 0`.
- `.conversation`: drop `min-height: 60vh`. `.messages-wrap`: `overflow: auto; flex: 1`. `.messages` and `.ask-form`: `max-width: 44rem; margin-inline: auto; width: 100%`. `.ask-form` is no longer sticky; it is simply the last flex child.
- Composer: `.ask-form textarea` → `rows={1}` in `ConversationPane.tsx`, `field-sizing: content; max-height: 9.5rem; border-radius: var(--r-xl); padding-right: 56px`; `.ask-row .button.primary` positioned inside the field as a 40px round button. Keep the visible word "Ask" for now; swap to an arrow icon with `aria-label="Ask"` when icons land (step 6).
- The footer: in the notebook view it would sit below the window. Add a `compact` prop to `Layout` (`components/Shell.tsx`, passed from `App.tsx` for the notebook route) that renders the same three footer links as a small row at the bottom of the Sources pane, and hides `.site-footer`. If that is deferred, leave the footer below the shell, reachable by scrolling.
- Phone (`@media (max-width: 899px)`): `.pane-tabs { position: fixed; inset: auto 0 0 0; }` as a three-column bar on `--surface-2` with `padding-bottom: env(safe-area-inset-bottom)`; `.notebook-page { padding-bottom: 64px }`; `.ask-form` sits above the bar. The `tablist` stays where it is in the markup, so reading and tab order do not change. Shorten the visible tab labels through CSS only if needed; the label "Notes & Studio" can stay.
- Phone header: wrap `QuotaChip` and `ModelPicker` in a `<details class="header-more">` with the summary "More" in `Shell.tsx`; on desktop the `details` is styled open and its summary hidden. About 10 lines.

### Step 3. Chat, chips and empty states (M)

Files: `client/src/styles.css`, `chat/ConversationPane.tsx`, `sources/SourcesPane.tsx`, `pages/NotebookList.tsx`.

- `.message-assistant`: no bar, no padding-left. `.answer` at `var(--t-lg)`/1.65. `.answer-foot`: no rule; text buttons right-aligned.
- `.question`: `border-radius: var(--r-lg) var(--r-lg) var(--r-xs) var(--r-lg)`, fill `--accent-soft`.
- `.chip`: pill, no border, `transition: background var(--d-fast)`, `::after` extending the hit area to 24px. Add `.chip[aria-pressed="true"]` for the open citation (the delegated click handler in `chat/AnswerView.tsx` sets it; `chat/render.ts` emits the buttons).
- Entry animation: `@keyframes rise { from { opacity: 0; transform: translateY(8px); } }` on `.message`, `.source-item`, `.artifact-card`, `.note`, `.notebook-card`, `var(--d-base) var(--ease-out) both`.
- `.status-line`: replace `.spinner` with three dots (`.thinking`), pure CSS.
- Empty notebook: in `ConversationPane.tsx`, when there are no ready sources render `.hero` with the prompt and three buttons, "Upload a file", "Paste text", "Web address". They call a new `openAddSource(mode)` on the notebook context (`pages/notebookContext.ts`), which `SourcesPane.tsx` uses to open `AddSourceDialog` with an initial mode (new optional prop `initialMode`). When sources are ready and there are no messages, render the three starter pills, which call `setQuestion`.
- Empty list: replace `.empty-state` in `NotebookList.tsx` with one line under the create tile and three `aria-hidden` placeholder tiles.
- `.empty-state`: no dashed border anywhere it remains.

### Step 4. Studio tiles, object cards, Studio/Notes switch (M)

Files: `studio/StudioPanel.tsx`, `studio/ArtifactView.tsx`, `notes/NotesPanel.tsx`, `pages/NotebookView.tsx`, `styles.css`.

- `.studio-buttons`: `display: grid; grid-template-columns: 1fr 1fr; gap: 8px`. Each button gets `className={`studio-tile studio-tile-${k.kind}`}` and the kind tint. Still `button` elements in the same `role="group"`.
- `.studio-language`: wrap in `<details class="studio-options"><summary>Options</summary>…`.
- `.making`: becomes a skeleton `li` at the top of `.artifact-list` (render the list whenever `making` is set). Keep the existing `role="status"` region for the announcement.
- `.artifact-card`: `--surface-2`, `--lift-1`, a kind tile to the left of `.artifact-title`, the date under the title. Add `data-kind={artifact.kind}`.
- Opened output widens the pane: `NotebookView.tsx` holds `focus: "none" | "reader" | "studio"` and sets `data-focus` on `.panes`; CSS: `.panes[data-focus="studio"] { grid-template-columns: 72px minmax(0, 1fr) 560px; }`. `StudioPanel` reports open and close through the notebook context.
- Studio/Notes: a two-tab `tablist` (`.seg`) at the top of the right pane in `NotebookView.tsx`, rendering `StudioPanel` or `NotesPanel`. Arrow-key handling can reuse `onTabKey`.
- Quiz, FAQ and timeline restyles in `styles.css` (`.quiz-choice`, `.quiz-correct`, `.quiz-wrong`, `.faq-item`, `.timeline`); add a tick or cross icon to correct and wrong choices in `ArtifactView.tsx`.
- Studio error: render the error as a card in the list position.

### Step 5. The docked source reader (L)

Files: `viewer/SourceViewer.tsx`, `components/Modal.tsx`, `pages/NotebookView.tsx`, `sources/SourcesPane.tsx`, `styles.css`.

- Add a `docked` mode to `Modal`: it calls `dialog.show()` instead of `showModal()`, so the element is still a `dialog` with the same name, but the rest of the page stays usable. Escape and the close button still close it and return focus to the chip.
- At 900px and wider, `NotebookView` renders `SourceViewer` inside the Sources `section` (in place of `SourcesPane`, which stays mounted but hidden) and sets `data-focus="reader"`: `.panes[data-focus="reader"] { grid-template-columns: 460px minmax(0, 1fr) 72px; }`.
- Below 900px it stays modal and gets the sheet style: `.modal-viewer { inset: auto 0 0 0; width: 100%; max-height: 92dvh; border-radius: var(--r-lg) var(--r-lg) 0 0; }` with a slide-up.
- `.cited-passage`: the settle animation from `--accent-soft` to `--mark`.
- Move focus to the reader's heading when it opens, and announce "Showing S1, page 7" through the existing live region.

### Step 6. Fonts and icons (S–M)

- Add the two `.woff2` families under `client/src/assets/fonts/` with `@font-face` rules at the top of `styles.css`; add licence files; update `README.md`.
- Icons: about 14 inline SVGs in one file, `client/src/components/icons.tsx` (add, send, more, close, collapse, the five studio kinds, four source kinds), each `aria-hidden` with `currentColor`. No icon library.
- A small `Menu` component (`components/Menu.tsx`, about 60 lines: a button with `aria-haspopup="menu"`, a `role="menu"` list, arrow keys, Escape, outside-click) for the "⋯" on sources, notebook tiles, notes and outputs.

### Step 7. Notebook list tiles and the Share dialog (M)

- `pages/NotebookList.tsx`: `.notebook-card` as a tile; the title link gets `::after { content: ""; position: absolute; inset: 0; }` so the whole tile is clickable while the link's name stays the title; remove the separate Open button; Rename and Delete in the menu; `.create-form` becomes the first tile in `.notebook-grid`; `StorageStatement` moves under the grid as a paragraph (`.list-layout` becomes one column). Initial swatch: `data-tint={hash(id) % 5}`.
- `sharing/ShareDialog.tsx`: move `.share-status` under the field it refers to and give it the tinted strip; two-line `.share-list li`; wrap `.share-rules` in `details`.
- `.modal`: radius, `--lift-2`, entry animation with `@starting-style`; full-height sheet below 600px.
- `sources/AddSourceDialog.tsx`: restyle `.segmented`; wrap the file input in a drop area.

### Step 8. Skeletons and polish (S)

- `.skeleton` utility with shimmer; use it for `Loading notebooks…` (`NotebookList.tsx`), `Opening notebook…` (`NotebookView.tsx`), `Loading the source…` (`SourceViewer.tsx`) and `Loading saved outputs…` (`StudioPanel.tsx`), keeping the status text for screen readers.
- Optional: wrap `navigate()` in `lib/route.ts` with `document.startViewTransition` where it exists, and give the notebook title a `view-transition-name`, so a tile's title becomes the page title.

After steps 1–3 the app no longer looks boxed or static. Steps 4 and 5 are what make it feel like a workspace. Steps 6–8 are finish.

---

## 4. Risks

### Accessibility

- **Dark mode is untested by the current suite.** `e2e/playwright.config.ts` runs one light Chromium project. Add a second project with `colorScheme: "dark"` that runs the axe test, or dark contrast regressions will ship unseen. The same goes for a 390px viewport project: the phone layout has no automated check today.
- **Borders carried meaning.** With outlines gone, a control must still be recognisable as a control. Fields keep a 3:1 line; buttons keep a fill or coloured bold text; the checked, correct and wrong quiz states need an icon or word as well as a fill (WCAG 1.4.1). Check the result in Windows High Contrast (`forced-colors`): tone-only surfaces vanish there, so add `@media (forced-colors: active) { .pane, .notebook-card, .artifact-card { border: 1px solid CanvasText; } }`.
- **Independent scrolling panes.** A pane that scrolls and has no focusable child cannot be scrolled by keyboard. Give `.messages-wrap` and the reader `tabindex="0"` with a label (axe rule `scrollable-region-focusable` is serious and would fail the e2e check otherwise).
- **Reflow and zoom.** A fixed-height shell must not trap content at 200% zoom or at 320px wide (WCAG 1.4.10). Below about 600px of window height, fall back to the scrolling page: `@media (max-height: 600px) { .notebook-page { height: auto; } .pane { overflow: visible; } }`.
- **The docked reader is a non-modal dialog.** Focus must move into it on open and back to the chip on close, and Escape must close it without closing anything else. It must not be `aria-modal`.
- **Menus hide actions.** Rename and Delete behind "⋯" is cleaner, but one step further for keyboard and switch users. Each menu button needs a name that includes the item ("More actions for S1 Federalist No. 10").
- **Fixed bottom bars on phones** can cover the focused element (WCAG 2.4.11). Add `scroll-padding-bottom` equal to the bar's height, and check with the on-screen keyboard open.
- **Motion.** Everything is gated by the three duration tokens, so the reduced-motion block covers it; any animation written with a literal duration would escape, so review for that.
- **Target size.** Chips are 22px tall; the `::after` hit area brings them to 24px (WCAG 2.5.8). Adjacent chips need 2px between hit areas.

### Performance

- Two variable fonts add roughly 100–200 KB of `.woff2` in total for Latin subsets; check the real figure when adding them. `font-display: swap` avoids invisible text, and the fallbacks are close enough in width that reflow is small. If weight matters, ship two static weights of each instead.
- Animating `grid-template-columns` relays out the three panes on every frame. It is fine at this size, but the PDF canvas in `OriginalPage.tsx` should not re-render during the transition; render after `transitionend`.
- A long conversation re-running the `rise` animation on every message when a thread loads would be wasteful. Apply it only to messages added after mount (a class set for new items).
- No `backdrop-filter` and no large blurred shadows, both of which are costly on low-end phones and Chromebooks.

### Tests that depend on what would change

`e2e/notebook.spec.ts`:

| The test relies on | Affected by | What to do |
|---|---|---|
| A textbox named "New notebook" and a button "Create", reached within 12 Tab presses of the skip link | Step 7 (create tile) | Keep the visible field and button in the first tile; do not hide the field behind a click. Keep the form before the grid's other tiles in the markup. |
| Exactly one button named "Add source" outside the dialog, reached within 20 Tab presses | Steps 2–4 (collapse buttons, Share, More, hero buttons) | Name the hero buttons "Upload a file", "Paste text", "Web address", never "Add source". Count the tab stops before it after adding the collapse and More buttons. |
| Radios named "Paste text" in the dialog "Add a source"; textboxes "Text" and "Title" | Step 7 (segmented restyle) | Keep them as radio inputs; restyle only. |
| The text "Ready" becoming visible | Steps 1, 6 (source rows) | Keep the word. If the Sources pane can start collapsed, it must not do so by default. |
| Textbox "Your question", Enter sends, the text "The answer is complete." | Step 2 (composer) | Keep the label and the live region. |
| Buttons matching `^Citation 1:` and a visible `mark` | Steps 3, 5 | Chip names unchanged; the reader still renders `mark`. |
| Dialog `^Share`, textbox "Add people by CUNY email", button "Share" (exact), `role="status"` text, "Share with class", "Remove …", "Resend invitation to …" | Step 7 | Keep one `role="status"` element in the dialog; if the status strip moves under the field and a second status appears for the class, `getByRole("status")` becomes ambiguous and the test fails. Keep the names. |
| No serious or critical axe violations on the list, a new notebook, the viewer and the Share dialog | Every step | Colour contrast and scrollable regions are the two rules most likely to trip. |

`client/src/App.test.tsx` (jsdom, so layout does not matter but names and text do):

| Line(s) | Relies on | Affected by |
|---|---|---|
| 53–54 | Image named "CUNY AI Lab"; the text "Beta" | Keep both in the slim top bar. |
| 55, 159 | The exact text "$3.42 of $10.00 left this month" | Keep this sentence in the allowance pill. Shortening it to "$3.42 left" breaks both lines. |
| 56–57, 78 | A control labelled "Model" with its options | Keep the native `select` and label, including inside the phone "More" disclosure. |
| 58, 68, 187 | A link named exactly "HIST 210" (the notebook title) | The stretched-link pattern keeps this; wrapping the whole tile's content in the link would change the name and break it. |
| 59 | "Do not add student work or identifiable research data" on the list page | Keep the sentence when the storage notice becomes a paragraph. |
| 60, 69–71 | "Will be deleted on" and a button "Keep HIST 210" | Keep the wording in the amber strip (the sketch's "Deleted on Dec 29 unless kept" would break it). |
| 61–62 | Footer links "Report a problem" and "GNU AGPL v3" with exact addresses | The list page keeps the footer. In the notebook view the compact row must carry the same links. |
| 102–103 | `h1` with the notebook title; "This notebook will be deleted on" | Keep the title as the page's `h1` wherever it moves. |
| 104, 144, 165 | Chip named "Citation 1: S1 Smith 2019, page 7" | Unchanged. |
| 105, 143 | "Read the source in full", "Searched 1 source" | Keep the answer footer's wording. |
| 107–110 | `findByRole("dialog", { name: "S1 · Smith 2019" })`, then the passage and "Page 7" inside it | The docked reader stays a `dialog` with that name. jsdom has no `show()` or `showModal()`; `Modal.tsx` already guards `showModal` and must guard `show` the same way. |
| 140–141, 148 | Label "Your question"; buttons "Ask" and "Save to notes" | An icon-only send button needs `aria-label="Ask"`. |
| 185–189 | Heading "Shared with you" whose section holds the link and a "Leave Zach's readings" button, and no button matching `Rename|Delete` | If Leave moves into a "⋯" menu it is not in the document until the menu opens: either keep Leave visible on shared tiles or update the test. |
| 212–229 | The Share flow: "+ zach@gc.cuny.edu", status sentences, "Joined", "Invited · link works until", Remove and Resend names | Keep the wording; see the status note above. |
| 236–238, 250 | "Shared with you" or "Shared by Zach M" badge; a "Leave" button; no "Share" button | Keep in the top bar. |

`client/src/sources/AddSourceDialog.test.tsx` covers the dialog's fields; a new `initialMode` prop needs a default so existing tests pass unchanged.

Moving Rename and Delete into menus is the change most likely to need test edits, because menu items are not rendered until opened. Budget for updating those assertions in the same commit as step 6, written first, as `AGENTS.md` asks.

### Product risks

- **Starter questions** are fixed text and may not suit every notebook (a notebook of meeting transcripts, say). Keep them generic or leave them out; do not generate them with a model call, which would spend the person's allowance unasked.
- **Kind tints on notebook tiles** are decoration. If people read meaning into them, switch the tiles to a single tint.
- **The logo on dark** is settled: use the official white logo (REVIEW-2.md section 3).
