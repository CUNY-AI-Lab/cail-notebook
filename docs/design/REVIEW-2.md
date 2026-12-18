# CAIL Notebook, round 2: interaction model, technology, logos, and one build order

This document follows `REVIEW.md` (round 1). Round 1 said what the app should look like. This round says how it should *move and respond*, what technology that needs, which logo files go where, and gives a single ordered plan that replaces section 3 of round 1. Sections 1, 2 and 4 of round 1 still stand.

Written before the build; kept here as the design record. The prototype is in `prototype/` beside this file.

**The short version**

- The app does not feel stiff because of React or because of CSS. It feels stiff because of five specific things in the code, listed in section 1.1. All five can be fixed in the present stack.
- **Stack decision: stay on React 19 and plain CSS, add no runtime dependency.** Use what browsers now ship (View Transitions, the Web Animations API, the Popover API, `<dialog>`, scroll snap, `@starting-style`) plus three small modules of our own, about 300 lines in total. Section 2 gives the measured cost of every alternative.
- A working prototype of the whole interaction model is in `ui-review/prototype/`. It is 13 KB of JavaScript gzipped with no library, runs under the app's exact Content-Security-Policy with no violations, and passes the axe WCAG 2.1 A/AA scan in light and dark at desktop and phone sizes. Section 4 says how to open it and what it does not prove.
- The build order is eight pull requests, A to H, in section 5.

---

## 1. Fluidity inventory

### 1.1 The five causes of stiffness in the present code

| # | What the code does now | Where | What the person feels |
|---|---|---|---|
| 1 | Every streamed token calls `setPending`, and `AnswerView` re-renders the **whole answer** as an HTML string through `dangerouslySetInnerHTML`. | `chat/ConversationPane.tsx` line 158, `chat/AnswerView.tsx` lines 10 and 17 | Text arrives in uneven lumps at network pace. A selection made while the answer streams is lost. Any animation on a chip would restart on every token. The work grows with the square of the answer's length. |
| 2 | An effect calls `scrollIntoView({ block: "end" })` whenever the answer text changes. | `ConversationPane.tsx` line 100 | Scroll up to re-read the question while the answer is still arriving, and the page pulls you back down, every token. |
| 3 | When the stream ends, the pending question and answer are removed and the stored messages are fetched and rendered in their place. | `ConversationPane.tsx` lines 179 and 184 | A flash at the end of every answer, and focus or selection inside the answer is lost. |
| 4 | Every change of state is a mount or an unmount: dialogs, the source viewer, list rows, route changes. `navigate()` also jumps to the top of the page. | `components/Modal.tsx`, `lib/route.ts` line 21, `pages/NotebookView.tsx` line 262 | Things blink in and out. Nothing comes from anywhere or goes anywhere. |
| 5 | A source is added one file at a time through a modal form (`<input type="file">` without `multiple`), there is no drag and drop, and progress lives in the dialog and in one "active job". | `sources/AddSourceDialog.tsx` line 245, `ingest/jobs.ts` | Adding ten readings is ten trips through a dialog. |

None of these needs a new language. Each needs a different way of writing the same React.

### 1.2 Moment by moment

"Prototype" in the last column means the behaviour is working in `ui-review/prototype/` and visible in the capture.

| Moment | Now | Target | How | Accessibility | Prototype |
|---|---|---|---|---|---|
| **Asking** | The question appears with "Reading your sources". | The question rises into place at once. A status line changes as the server reports stages ("Searching 3 sources…", "Reading 4 passages…"). | The `onStatus` handler already exists; give the status line its own element and cross-fade the text. | Status text also goes to the existing polite live region. The three dots are hidden under reduced motion. | Yes |
| **Streaming text** | Lumps at network pace; whole answer re-rendered. | An even reveal, a little faster when the buffer is long, so it never falls behind. Text already shown never moves or re-renders. | Buffer deltas in a ref; drain once per animation frame; commit at most one state update per frame. Split the answer into blocks at blank lines; finished blocks are memoised components; only the last block changes, and it is patched by appending, not replaced. Details in step C. | The streaming answer is **not** a live region (it would read every word twice). `aria-busy` while streaming; "The answer is complete." at the end, as now. | Yes |
| **Citation chips arriving** | Appear with the lump of text they are in. | Each chip pops in (scale and fade, 260 ms) at the moment its marker is revealed. | Falls out of the append-only patch: a chip is inserted once, so its entry animation runs once. | A chip is a real `<button>` with the same accessible name as today (`Citation 1: S1 …`). Hit area is 28 px high by an invisible pad; contrast is 9:1. | Yes |
| **Auto-scroll** | Forced to the bottom on every token. | Follows the answer only while the reader is at the bottom. Scroll up and it stops; a "Latest" pill appears; one press returns and resumes following. | A `useStickToBottom` hook: a passive scroll listener sets `pinned` when within 56 px of the end. No `scrollIntoView` in an effect. | The pill is a button, reachable by keyboard, hidden from the accessibility tree when not shown. | Yes |
| **End of the answer** | Pending items swapped for stored ones (flash). | Nothing visibly changes except that "Copy" and "Save to notes" fade in under the answer. | Give the pending turn a client key and keep that key when the stored message replaces it, so React keeps the same DOM node. | Focus stays where it was. | Yes |
| **Adding sources** | One file per trip through a modal. | Three ways, all leading to the same place. (a) **Drop files anywhere** on the notebook: a full-window overlay says "Drop to add to this notebook". (b) "Add source" opens the file picker directly, with several files allowed. (c) "Paste text" and "Web address" stay in a small dialog. Every file becomes a row in the list **at once**, with its own state: Waiting, Reading the file, Indexing 120 of 357 passages (a thin bar), Ready (the icon pulses once). | Window-level `dragenter`/`dragover`/`drop` listeners in `NotebookView`; `multiple` on the input; rows created optimistically from the file names; the existing `JobQueue` already runs jobs one after another and `JobState` already has `cursor` and `total` for the bar. | Drag and drop is an extra, never the only way (WCAG 2.5.7). Each row's status is text, not colour. One polite announcement when files are added and one for each that becomes ready. | Yes |
| **List changes** (a source is added or removed, a note is saved, a study aid appears) | The list re-renders; items jump. | New items slide and fade in; items below move smoothly to make room; a removed item's neighbours close the gap. | A 20-line FLIP helper on the Web Animations API (`lib/motion.ts`). | No motion under `prefers-reduced-motion`; the change itself still happens. | Yes |
| **Citation hover** | Nothing. | Rest the pointer on a chip, or move keyboard focus to it, and a small card shows the source title and the first lines of the passage. | One positioned element, shown after 140 ms. | Meets WCAG 1.4.13: it can be hovered without closing, Esc dismisses it without moving focus, and it stays until the pointer or focus leaves. It is tied to the chip with `aria-describedby`. Not shown on touch screens, where the tap goes straight to the reader. | Yes |
| **Citation click** | A modal covers the answer. | The reader **docks** in the place of the Sources pane, which widens to about 440 px. The passage is scrolled to the middle and its highlight settles from blue to yellow. The chip stays pressed. A second chip moves the same reader (smooth scroll if it is the same source). Esc or the close button restores the Sources list and returns focus to the chip. On a phone the reader is a sheet from the bottom over the conversation. | The reader is a sibling of the Sources pane in the same grid cell; a class on the workspace swaps them and changes the column width with a CSS transition on `grid-template-columns`. | Desktop: an `<aside>` landmark, not a dialog, because the page stays usable beside it. Phone: a real modal (`<dialog>.showModal()`), because it covers the page. The chip has `aria-pressed`. | Yes |
| **Resizing panes** | Fixed columns. | Drag the gap between panes. Double-click resets. Each side pane collapses to a 56 px rail and comes back. Sizes are remembered. | A `Splitter` component: pointer events with pointer capture, widths as CSS custom properties set through the CSSOM (allowed by the CSP), saved in `localStorage`. The transition is switched off while dragging. | The W3C "window splitter" pattern: `role="separator"`, focusable, `aria-valuenow/min/max`, arrow keys move it 24 px, Home and End go to the limits, Enter collapses and restores. The collapse buttons are ordinary buttons, so no dragging is ever required. | Yes |
| **Making a study aid** | A button, then a spinner in a narrow column, then a long document in that column. | Press a tinted tile and a card **leaves the tile** and settles at the top of "Saved" with a shimmer, the elapsed time and Cancel. When it is done the card becomes the finished object in place (title, "6 questions · just now") and its icon pulses once. Press the card and the output opens **wide** in the place of the Studio pane (about 540 px). | FLIP from the tile's rectangle to the card's, with the Web Animations API. The job continues if the person leaves the pane. | The shimmer is removed under reduced motion; the text "Writing an FAQ…" and the elapsed time carry the state. Announced once at start and once at the end. | Yes |
| **Rename** (notebook, source, note) | A dialog or a form. | Press the title; it becomes a field in place; Enter saves, Esc cancels. The new title shows at once and is rolled back with a message if the server refuses. | Local state updated before the request; revert in the `catch`. | The field has a label. Focus returns to the title afterwards. | Yes (notebook and source) |
| **Tick and untick a source** | Already optimistic. | Keep. Add: the row dims, and the hint under the composer ("Uses 3 ticked sources") updates at once. | CSS only. | | Yes |
| **Remove a source or a note** | Confirm dialog, then the row vanishes. | Recommended: the row slides away at once and a bar offers **Undo** for about seven seconds; the delete is sent when the bar goes away or the page is hidden. Fallback if the Lab prefers certainty: keep the confirm dialog and only animate the removal. **Deleting a whole notebook keeps its confirm dialog** either way. | The client holds the delete; `pagehide` sends it with `fetch(..., { keepalive: true })`. | The bar is a status message with a real button, stays while hovered or focused (WCAG 2.2.1), and Undo is also offered by keyboard focus order. | Yes |
| **List ↔ notebook** | The page is replaced and jumps to the top. | The notebook tile **becomes** the conversation pane and its title **becomes** the title in the top bar; the side panes fade in. Going back reverses it. | Same-document View Transition around the route change, with `view-transition-name` given to the two pairs only for the length of the transition. The notebook view must render its shell at once from data the list already has (title, counts) and fill in the rest, or there is nothing to transition to. | Skipped under reduced motion (the page still changes). Focus goes to the page's `h1` as now. Browsers without the API just change the page. | Yes |
| **Share dialog** | A long modal form. | The dialog rises and fades in over a dimming backdrop and leaves the same way. Each address added appears at the top of the list at once as "Invited · link works for 30 days"; a green strip says what happened. | `@starting-style` and `transition-behavior: allow-discrete` on `dialog[open]`, no JavaScript. | Still the native modal `<dialog>`: focus trap, Esc and return of focus come from the browser. | Yes |
| **Menus** ("⋯" on a row) | Buttons in a row. | A small menu that grows from the button. | The Popover API gives the top layer, light dismiss and Esc; about 60 lines add roving focus with the arrow keys, Home, End, and return of focus. | The W3C menu-button pattern: `aria-haspopup`, `aria-expanded`, `role="menu"` and `menuitem`. | Yes |
| **Keyboard** | Tab order only. | One shortcut, **Ctrl K / ⌘K**, opens "Go to…": type to find a notebook, a source or an action (Add a source, Make a summary, Hide sources…). Enter in the composer sends; Shift Enter makes a new line; Esc closes whatever is on top, innermost first. | A native `<dialog>` with a combobox and listbox, about 80 lines. No library. | Only a modifier shortcut, so WCAG 2.1.4 (single-character shortcuts) does not apply. The palette is also a visible button in the top bar, so the shortcut never has to be known. Warranted because the app has many notebooks and sources and its users include people who do not use a pointer. | Yes |
| **Phone** | A tab strip that swaps one pane for another. | The three panes sit side by side and the page **swipes** between them with scroll snap. A bottom bar shows where you are, follows the finger, and switches by tap. The reader and an opened study aid are sheets from the bottom that can be dragged down by their handle. | CSS `scroll-snap-type: x mandatory` on the workspace; the off-screen panes are `inert`. The sheet handle uses pointer events. | Every gesture has a one-tap equivalent (the tabs, the close button), which is what WCAG 2.5.1 asks. Off-screen panes are out of the tab order and the accessibility tree. | Yes |
| **Loading** | "Loading…" text. | Skeletons in the shape of what is coming, shown only after 150 ms so that fast loads do not flash. | CSS. | `aria-busy` on the region. | No (round 1, 2.8) |

### 1.3 What not to animate

Fluid does not mean busy. Three rules keep it calm, and they are the difference between this and a demo reel:

1. **Motion explains a change of place or state, and nothing else.** A card comes from its tile; a reader comes from the side it will sit on; a row closes a gap. Nothing bounces, nothing moves on its own, nothing loops except the progress shimmer and the three status dots.
2. **Three durations and two curves**, from round 1: 120 ms for hover and press, 220 ms for things appearing, 360 ms for panes; the view transition is 420 ms. All of them are zero under `prefers-reduced-motion`, set once on the tokens.
3. **Text the person is reading never moves.** Streaming only appends. The reader opening changes the width of the answer column once and then leaves it alone.

---

## 2. Technology decision

### 2.1 What was measured

Sizes are minified and gzipped, each built alone with esbuild with React external, from the versions on npm today. For scale: the app's own JavaScript is about **238 KB** gzipped in two chunks.

| Option | Version, licence | Cost (gzip) | What it would give | Verdict |
|---|---|---|---|---|
| **Same-document View Transitions** (`document.startViewTransition`) | Platform. Chrome and Edge 111, Safari 18.0, Firefox 144 (caniuse data, checked from the copy in the repo's `node_modules`) | 0 | Shared-element route changes; cross-fade of any DOM change | **Use**, as progressive enhancement, for list ↔ notebook only. Where it is missing the page just changes. |
| **Web Animations API** (`element.animate`) | Platform, every browser since 2020 | 0 | FLIP for lists and for tile → card; cancellable; no style injection | **Use.** |
| **`@starting-style`, `transition-behavior: allow-discrete`** | Platform. Chrome 117, Safari 17.4/17.5, Firefox 129 (from memory; check before relying on it) | 0 | Entry and exit transitions for `<dialog>` and popovers with no JavaScript | **Use.** Where missing, things appear without the transition. |
| **Popover API** | Platform, in all current browsers since 2024 (from memory) | 0 | Top layer, light dismiss, Esc for menus | **Use**, with our own keyboard handling. |
| **CSS scroll snap** | Platform, universal | 0 | Phone panes that swipe | **Use.** |
| **CSS scroll-driven animations** | Chrome 115, Safari 26; not in Firefox by default (from memory) | 0 | Effects tied to scroll position | **Do not use.** Nothing in this app needs it. A shadow under a pane header on scroll is the only candidate and is not worth a feature that one browser lacks. |
| **`interpolate-size`** | Chromium only | 0 | Animate to `height: auto` | **Do not rely on it.** Where a height must animate, use the `grid-template-rows: 0fr → 1fr` technique, which works everywhere. |
| **CSS anchor positioning** | Chrome 125 in part, full support only recent (Safari 26/27, Firefox very recent) | 0 | Position menus and previews without JavaScript | **Not yet.** Ten lines of `getBoundingClientRect` do it today. Revisit in a year. |
| **`field-sizing: content`** | Chromium, recent Safari; not Firefox (from memory) | 0 | Composer grows with its text | **Use as enhancement**, keep the present JavaScript auto-size as the fallback. |
| **Motion** (`motion`, was Framer Motion), full `motion` + `AnimatePresence` | 15.0.3, MIT | **59.7 KB** | Layout animation, exit animation, springs, gestures | **No.** A quarter of the app's size again for what `element.animate` and a FLIP helper do in 20 lines. |
| Motion, `LazyMotion` + `m` + `domAnimation` | same | 40.8 KB (58.3 KB with layout) | The same, loaded lazily | No, same reason. |
| Motion, `motion/mini` `animate()` only | same | 3.7 KB | A thin wrapper on the Web Animations API | No. It wraps an API we can call directly. |
| **Radix** dropdown menu (+ tooltip) | 2.3.1, MIT | 35.4 KB (37.9 KB) | Menus and tooltips with tested accessibility | **No.** The Popover API removed most of the reason for it. |
| **React Aria Components** (menu, popover, button; + tooltip, combobox, listbox, dialog) | 1.23.0, Apache-2.0 | 54.6 KB (74.3 KB) | The most thorough accessibility of any option, including screen-reader quirks | **Not now. Named as the fallback**: if the hand-written menu or palette fails review with a real screen reader, replace those two components with this, loaded lazily, and nothing else changes. |
| **react-resizable-panels** | 4.27.5, MIT | 18.6 KB | Resizable panes | **No.** Its build creates a `<style>` element at run time, which the app's CSP (`style-src 'self'`) would block. The splitter here is about 70 lines. |
| **@floating-ui/react** | 0.27.20, MIT | 11.9 KB | Positioning with collision handling | No. Two things need positioning and both are simple. |
| **cmdk** | 1.1.1, MIT | 22.5 KB | A command palette | No. The palette is an input and a filtered list. |

### 2.2 Would another framework buy fluidity?

No, and this is the part of the question that most deserves a straight answer.

- **Svelte** has transitions and `animate:flip` built in, and that is pleasant. But those features are conveniences over the same browser APIs listed above. The prototype does everything in this document in plain JavaScript with no framework at all, which shows that the framework is not where the fluidity comes from.
- **Solid** updates the DOM more finely than React, which would help cause 1 (re-rendering the whole answer). But the fix for cause 1 is to stop re-rendering the whole answer, which is a 60-line change in React, not a rewrite.
- A rewrite would cost about 5,400 lines of client code and its React Testing Library suite, plus the end-to-end suite's assumptions, to end up with the same five problems to solve in a different syntax. The ingest code (PDF, Word, transcripts) and the Worker would be untouched either way, so the "new language" would be only a new view layer.
- React is also what the Lab's other tools use, and what the people and agents who maintain this one know.

"A different language" is the right instinct pointed at the wrong layer. What changes is not the language but the *model*: the app stops being a set of pages and dialogs that are swapped, and becomes one workspace whose parts change size, place and state. That is a change in how the components are written (sections 1 and 5), and in using the animation features of the platform that did not exist two years ago.

### 2.3 The stack

**React 19 + one stylesheet + platform APIs. Zero new runtime dependencies.** New code of our own:

| Module | Size | What it is |
|---|---|---|
| `client/src/lib/motion.ts` | ~60 lines | `reducedMotion()`, `viewTransition(change)` (wraps `document.startViewTransition` with `flushSync`, falls back to calling `change`), `flip(container, change)`, `flyFrom(element, rect)`. |
| `client/src/components/Splitter.tsx` + `lib/usePaneSizes.ts` | ~110 lines | The window-splitter pattern and the remembered sizes. |
| `client/src/components/Menu.tsx` | ~80 lines | Menu button on the Popover API with arrow-key focus. |
| `client/src/lib/useStickToBottom.ts` | ~30 lines | Follow the end only while pinned. |
| `client/src/components/CommandPalette.tsx` | ~90 lines | `<dialog>` + combobox + listbox. Last phase. |

Development dependencies: only the two font packages already proposed in round 1, used at build time to copy the files (`@fontsource-variable/atkinson-hyperlegible-next` 5.3.1 and `@fontsource-variable/source-serif-4` 5.3.2, both OFL-1.1), or copy the three `.woff2` files and the two licence texts from `ui-review/prototype/fonts/` and add no package at all. The second is simpler and is what I recommend.

**Why this is the right call, in one paragraph.** The measured cost of buying fluidity from libraries is 60 to 150 KB for things the platform now does for nothing, and two of the candidates conflict with the app's CSP. The platform route costs about 370 lines that the Lab owns and can read. It keeps the accessibility the app already gets from native `<dialog>`, real buttons and real form controls, because nothing is replaced by a re-implementation. And every piece degrades to "it still works, without the animation" on an older browser, which matters at a university where the browsers are whatever the lab machines have.

**The one caveat.** Hand-written menus and comboboxes are where accessibility bugs live. The prototype passes axe, but axe does not catch everything. Step E and step H each end with a check using VoiceOver and NVDA. If that check finds problems that take more than a day to fix, switch those two components to React Aria Components (Apache-2.0, loaded lazily, about 55 KB only when a menu first opens) and check first that it injects no `<style>` element.

---

## 3. Logos

The official set in `ui-review/logos/` has a horizontal and a vertical lockup in four colourings. All eight are small (2 to 3 KB).

| Place | Light theme | Dark theme |
|---|---|---|
| Top bar, every page (26 px high; 22 px on a phone) | **Horizontal, Colori** | **Horizontal, Bianco** |
| Join page, signed-out page, full-page errors (centred, about 96 px high) | **Vertical, Colori** | **Vertical, Bianco** |
| Printed study aids and exported notes; `forced-colors` (Windows high contrast) | Horizontal, **Nero** | Horizontal, Bianco |
| Quiet uses, if any are added later (a footer, a watermark) | Horizontal, **Grigio** | Horizontal, Bianco at 60% opacity |

Rules:

- **Drop the white chip** from round 1. The white logo on the dark canvas is the Lab's own answer and looks right (see the dark capture).
- Do **not** use Colori on dark: its wordmark is `#0f172a`, which is nearly the dark canvas colour. Do not recolour the bars to match the app's accent; the logo's blues are the Lab's, the app's accent is CUNY blue, and they sit together without matching.
- Keep clear space around it equal to the height of one bar, and do not place anything but the page title to its right in the bar.
- No favicon change is proposed. If one is wanted, the four bars alone (without the wordmark) would need to be supplied by whoever owns the logo; do not crop it ourselves.

Implementation:

```tsx
<picture>
  <source srcSet={logoWhite} media="(prefers-color-scheme: dark)" />
  <img src={logoColor} alt="CUNY AI Lab" width={116} height={26} />
</picture>
```

- One `<img>` with `alt="CUNY AI Lab"`, as now, so the existing test that looks for that image name (`App.test.tsx` line 53) still passes.
- **A CSP detail that was tested.** The official files colour their shapes with a `<style>` block inside the SVG. Loaded through `<img>` under the app's policy they render correctly. Opened directly as a document they are blocked by `style-src 'self'` and show black. To be safe everywhere, `ui-review/prototype/logos/` contains all eight files rewritten mechanically to use `fill="…"` attributes with the same colours and paths (and file names without spaces: `cail-horizontal-color.svg`, `-white`, `-grey`, `-black`, and the same for `vertical`). A screenshot of the top bar before and after the rewrite is byte-identical. Use those files.
- At under 4 KB Vite will inline them as `data:` URIs, which `img-src 'self' data:` allows. Either way works.
- Delete `client/src/assets/cuny-ai-lab-logo.png` (12.8 KB).

---

## 4. The prototype

**Open it:** double-click

`docs/design/prototype/index.html`

It needs no server and no install: it is one `index.html`, one stylesheet, one script, three fonts and the logos. (Any static file server pointed at the folder also works; `csp-check.mjs` serves it that way.) Use a current Chrome, Edge or Safari to see the list ↔ notebook transition.

**Things to try**

1. Open "Reading group: Federalist Papers". Watch the tile become the page.
2. Press a starter question, then Enter. While the answer streams, scroll up: it stops following and offers "Latest".
3. Rest the pointer on a citation number; then click it. Click another. Press Esc.
4. Drag two or three files from the desktop onto the window. (Nothing is read or sent; only the names are used.)
5. Drag the gap between two panes. Double-click it. Press the arrow at the top of Sources to collapse it. Reload: the sizes are remembered.
6. Press a Studio tile; then press the card it makes. Press a citation inside the FAQ.
7. Press Ctrl K (⌘K on a Mac) and type "summ".
8. "⋯" on a source: Rename, Remove, then Undo.
9. Press the notebook's title to rename it. Press Share and add `ana@hunter.cuny.edu, bob@gc.cuny.edu`.
10. The moon button switches light and dark. (Prototype only: the app should simply follow the system setting.)
11. Narrow the window below 900 px, or use a phone-sized emulation: swipe between the panes.
12. Create a new notebook from the first tile to see the empty state.

**Captures** (made with Playwright; the orange dot is a drawn pointer, present only when the address ends in `#demo`)

| File in `ui-review/capture/` | What |
|---|---|
| `prototype-desktop-light.mp4` (44 s), `prototype-desktop-dark.mp4` (44 s) | The whole tour at 1440×900. `.webm` originals are beside them. |
| `prototype-phone-light.mp4` (30 s) | 390×844 with touch. |
| `contact-sheet-desktop-light.png`, `contact-sheet-desktop-dark.png`, `contact-sheet-phone-light.png` | Every key frame on one image. |
| `frames-desktop-light/`, `frames-desktop-dark/` (40 frames each), `frames-phone-light/` (32) | Numbered stills, e.g. `03-open-notebook-2.png` (mid-transition), `13-citation-preview.png`, `18-docked-second.png`, `19-drop-overlay.png`, `26-tile-to-card-3.png`, `30-output-open.png`, `32-palette.png`, `35-removed-undo.png`. |

Scripts, in `ui-review/`: `capture.mjs` (the recording), `csp-check.mjs`, `axe-check.mjs`.

**What was checked, and the result**

| Check | Result |
|---|---|
| The three recorded runs (desktop light, desktop dark, phone light) | Completed with no console or page errors. |
| Served with the app's exact `Content-Security-Policy` header and driven through ask, cite, dock, studio, menu and palette | No violations. So the techniques (CSSOM custom properties, Web Animations, Popover, View Transitions) all work under `style-src 'self'`. |
| axe, WCAG 2.0/2.1 A and AA rules, with reduced motion on: list, answer, reader open, output open, palette; 1440 and 390 wide; light and dark | No violations in any of the 16 scans. (The first run found one: the empty hover card had a tooltip role with no name. Fixed by hiding it when not shown.) |
| Reduced motion | The same flows complete with animation off. |

**What it does not prove**

- It is plain JavaScript, not React. It proves the interaction model and the platform techniques, not the React code. Section 5 says how each maps to React.
- It was run only in Chromium. Safari 18+ and Firefox 144+ have View Transitions according to caniuse, but I did not run the prototype in them. Step G includes doing so.
- The data is invented and the "stream" is a timer. The uneven bursts are simulated so that the even reveal has something to smooth.
- It has not been used with a screen reader. axe passing is necessary, not sufficient.
- It uses `light-dark()` for brevity. The app should keep the `prefers-color-scheme` media query from round 1's tokens, which works on older browsers.
- A few things from the app are absent because they were not the point: the skip link, the model picker, the class-sharing controls, the PDF page view in the reader, and the notebook title as an `h1` (in the app the title button must sit inside the `h1`).
- Mid-flight, the list ↔ notebook transition is a cross-fade between two different pictures (a tile and a pane), so for a few frames both are faintly visible. It reads well at speed; it is not a true morph, and no technique would make it one.

---

## 5. Build order

Eight pull requests. Each leaves the app working and the tests green, and each is small enough to review. This replaces section 3 of `REVIEW.md`; the table maps the old steps to the new ones.

| New | Contains | Old steps (round 1) | Size |
|---|---|---|---|
| **A** | Tokens, dark mode, borders removed, fonts, logos, `lib/motion.ts` | 1, and the fonts half of 6 | M |
| **B** | Workspace shell, splitters, collapse, remembered sizes, phone panes and tab bar | 2 | M–L |
| **C** | Conversation: streaming pipeline, follow-the-end, stable keys, bubbles, chips, composer, empty states | 3 | L |
| **D** | Citations: hover card and docked reader | 5 | L |
| **E** | Sources: several files, drop anywhere, per-row progress, moving lists, menu, rename in place, undo | the icons and Menu half of 6 | L |
| **F** | Studio: tiles, tile → card, open wide, Studio/Notes switch | 4 | M |
| **G** | Notebook list tiles, list ↔ notebook transition, Share dialog | 7 | M |
| **H** | Command palette, skeletons, reduced-motion and screen-reader pass | 8 | M |

A comes first because everything else uses its tokens. B before C and D because the reader and the wide output need the grid. C is the largest gain in feel for the least visual change, so if the work had to stop early, **A, B, C and D are the ones that matter most.**

The repository's rule is tests first for changes in behaviour. Each step lists the tests to write before the code.

### A. Foundations (no change in behaviour)

- `client/src/styles.css`: add the token block from `ui-review/mockups/tokens.css` (light, dark by media query, reduced-motion block that zeroes the durations). Replace hard-coded colours, radii and borders with tokens as in round 1 step 1. Set `color-scheme: light dark`. Add `@font-face` for the three font files.
- `client/src/assets/fonts/`: copy `atkinson-hyperlegible-next-latin-wght-normal.woff2` (34 KB), `…-italic.woff2` (38 KB), `source-serif-4-latin-wght-normal.woff2` (51 KB) and the two `OFL-*.txt` files from `ui-review/prototype/fonts/`. Preload the two upright files in `client/index.html`. No italic for the serif; no optical-size file.
- `client/src/assets/`: add `cail-horizontal-color.svg`, `cail-horizontal-white.svg`, `cail-vertical-color.svg`, `cail-vertical-white.svg`, `cail-horizontal-black.svg` from `ui-review/prototype/logos/`; delete the PNG.
- `client/src/components/Shell.tsx`: the `<picture>` from section 3.
- `client/src/pages/JoinPage.tsx`: vertical logo.
- New `client/src/lib/motion.ts` with unit tests (`motion.test.ts`): `viewTransition` calls the change synchronously when the API is missing or motion is reduced; `flip` does not throw when `element.animate` is missing (jsdom).
- Tests: none change except any snapshot of the logo `src`. Add an e2e check that runs the existing axe scan with `colorScheme: "dark"`.
- Done when: every existing screen is legible in dark, contrast pairs from round 1's table hold, no console CSP errors.

### B. The workspace

- `client/src/pages/NotebookView.tsx`: the three panes always mounted in a grid (`grid-template-columns: var(--wl) 12px minmax(0,1fr) 12px var(--wr)`), full height (`100dvh` minus the bar), each pane scrolling on its own. Remove the page-level scroll for this view.
- New `client/src/components/Splitter.tsx` and `client/src/lib/usePaneSizes.ts` (sizes and collapsed flags in `localStorage` under one key; clamp 220–520 left, 280–640 right; never let the centre fall under 420 px).
- Phone (under 900 px, the present `useNarrow` breakpoint): the workspace becomes a horizontal scroll-snap container; the tab strip moves to a bottom bar; a scroll listener sets the selected tab; off-screen panes get `inert`. Keep `role="tablist"`/`tab`/`tabpanel` and the existing arrow-key handling (lines 118–126).
- `client/src/lib/route.ts`: remove `window.scrollTo(0, 0)` for the notebook view (there is no page scroll any more); keep it for the list.
- Tests first: `Splitter.test.tsx` (arrow keys change `aria-valuenow`; Enter collapses; value is clamped; size is restored from storage). `App.test.tsx`: on a wide screen all three regions are present at once. e2e: phone project still reaches each pane by its tab.
- Decide and record: the visible phone labels. I recommend "Sources", "Chat", "Studio"; the tests that use "Conversation" and "Notes & Studio" change with them (see section 6).
- Done when: keyboard-only resize and collapse work; sizes survive a reload; on a phone a swipe and a tap both change pane.

### C. The conversation

This is the step that removes causes 1, 2 and 3.

- New `client/src/chat/useStreamBuffer.ts`: `push(text)` appends to a ref; a `requestAnimationFrame` loop moves `max(1, ceil(queue/10))` tokens per frame into state, so there is at most one render per frame and the reveal speeds up when it is behind. Under reduced motion it flushes everything at once. Flush on `done`.
- `client/src/chat/render.ts`: add `splitBlocks(content)` that cuts at blank lines outside code fences and tables (`paragraphLines` at line 99 already finds paragraph bounds). Unit-test it against the cases in `render.test.ts`.
- `client/src/chat/AnswerView.tsx`: render a list of `<AnswerBlock>` components, memoised on their own text and on the citations they mention. Finished blocks never re-render. The last block, while streaming, is a `StreamingBlock` that renders the new HTML into a `<template>` and, when the old content is a prefix of the new (the normal case), **appends only the new nodes**; otherwise it replaces. That keeps selection, lets each chip animate once, and makes the cost of a token independent of the length of the answer. The click handler by delegation (lines 11–16) stays.
- `client/src/chat/ConversationPane.tsx`: `onDelta` calls `buffer.push`. Remove the effect at line 100 and use new `lib/useStickToBottom.ts` plus a "Latest" button. Give `Pending` a client id and, at lines 179–184, keep that id as the React key for the stored messages that replace it, so the DOM nodes survive. The status line is its own element.
- CSS: question bubble, answer as plain text on the pane, chips as round buttons, composer as one rounded field with a round send button whose accessible name stays **"Ask"** if that is what the tests use today, starter questions, the two empty states from round 1 (2.8).
- Tests first: `useStreamBuffer.test.ts` (fake timers: ten pushes in one frame make one state update; order kept; flush on done). `render.test.ts`: `splitBlocks`. `ConversationPane` test: after a delta, a node in the first paragraph is the *same node* as before (identity check), and scrolling up prevents following. e2e: "The answer is complete." still appears; add a check that the scroll position does not change after scrolling up mid-stream. To make that testable, give the dev worker's scripted stream a slower mode (`scripts/dev/dev-worker.ts` streams at 30 ms a word now, which was too fast even to screenshot).
- Done when: a 2,000-word answer streams without dropped frames on a mid-range laptop (check in the Performance panel: no long tasks from `AnswerView`), text can be selected mid-stream, and there is no flash at the end.

### D. Citations

- New `client/src/chat/CitationPreview.tsx`: one instance per conversation, positioned from the chip's rectangle, shown on `pointerenter` and `focus` after 140 ms, with the three WCAG 1.4.13 behaviours. Needs the passage text: use what the citation already carries (`Citation` in `shared/types.ts`); if it carries only an id, show the source title and page and fetch the passage on first hover, cached.
- `client/src/viewer/SourceViewer.tsx`: split into `SourceReader` (the content: text, PDF page, highlight and scroll-to-passage) and two shells. `DockedReader` is an `<aside aria-label="Source reader">` rendered in the Sources grid cell. `ReaderSheet` wraps the same content in the existing `Modal` styled as a bottom sheet, used when `useNarrow()` is true.
- `client/src/pages/NotebookView.tsx`: the `viewer` state (line 36) stays; line 262 renders the docked reader inside the grid instead of a modal; a class on the workspace widens the left column. Esc closes it and returns focus to the chip that opened it. The pressed chip gets `aria-pressed`.
- Highlight: `scrollIntoView({ block: "center" })`, smooth only when the reader was already open on the same source and motion is allowed; the highlight colour settles over 900 ms.
- Tests first: e2e "citation opens the passage" currently expects a dialog on desktop; change it to expect the `complementary` region and the highlighted text, and assert the answer is still visible. Keep the dialog expectation in the phone project. `App.test.tsx`: Esc returns focus to the chip.
- Done when: the answer and the passage can be read side by side at 1280 px wide; on a phone the sheet can be closed by button, by Esc and by dragging the handle.

### E. Sources

- `client/src/sources/AddSourceDialog.tsx`: the file route leaves the dialog. "Add source" becomes a button with a small menu (Upload files, Paste text, Web address), or keeps opening the dialog with the file choice first; either way the input gets `multiple` and choosing files closes the dialog at once. The dialog remains for text and web address, so the existing tests of those two paths keep their shape.
- New `client/src/sources/useDropFiles.ts` and a `DropOverlay` in `NotebookView`: window-level listeners, a depth counter for `dragenter`/`dragleave`, only for drags that carry files. Unsupported types make a row with a plain message ("This kind of file can't be added"), not a silent failure.
- `client/src/ingest/jobs.ts` and `sources/SourcesPane.tsx`: several files are enqueued at once; each has a row from the moment it is chosen with one of Waiting / Reading the file / Indexing *n* of *m* passages / Ready / an error with Retry. `JobListener` already reports `active` and `errors`; add the job's `cursor` and `total` to the event so that the row can show the bar. No content goes in logs (repository rule).
- `SourcesPane.tsx`: rows without borders; `flip()` around list changes; "⋯" opens the new `components/Menu.tsx`; Rename is in place and optimistic.
- Remove with Undo, if the Lab accepts it (see 1.2); otherwise keep `ConfirmDialog` and animate.
- Tests first: `AddSourceDialog.test.tsx`: choosing three files creates three rows. `jobs.test.ts`: queue order and the progress event. `Menu.test.tsx`: arrow keys, Home, End, Esc returns focus, Tab closes. e2e: upload two files in one go with `setInputFiles([a, b])`; simulate a drop with a `DataTransfer` (as `ui-review/capture.mjs` does). If Undo is adopted: the delete request is not sent until the bar goes, and is sent on `pagehide`.
- Check with VoiceOver and NVDA: the menu, the progress announcements.
- Done when: ten PDFs can be dropped at once and each shows its own progress.

### F. Studio

- `client/src/studio/StudioPanel.tsx`: tinted tiles (the five kind tints from the tokens), disabled with a reason when no source is ready. Pressing one adds a "making" card to Saved at once and calls `flyFrom(card, tileRect)`. The card shows elapsed time and Cancel; on completion it becomes the object card.
- `client/src/studio/ArtifactView.tsx`: opened from a card, it renders in the Studio grid cell at about 540 px, as the reader does on the left; on a phone, a sheet. Citations inside it open the reader.
- `client/src/notes/NotesPanel.tsx` and the Studio/Notes segmented control (`role="tablist"`), with the count that bumps when an answer is saved.
- Tests first: a card appears immediately on press (before the request resolves); Cancel removes it; the output opens in the region, not a dialog, on desktop. Update the e2e names if "Notes & Studio" changes.
- Done when: a study aid can be made, read at a comfortable width, and its citations followed, without losing the conversation.

### G. List, route transition, Share

- `client/src/pages/NotebookList.tsx`: tiles, first tile is "New notebook" (the label and the Create button keep their names; the e2e uses both).
- `client/src/lib/route.ts`: `navigate(path, { transition?: () => void })` wraps the route change in `viewTransition`. The caller names the pair of elements just before and clears the names after (see `openNotebook` in `ui-review/prototype/app.js`).
- `client/src/pages/NotebookView.tsx` and `pages/notebookContext.ts`: render the shell immediately from the `NotebookSummary` the list already has (pass it through a small in-memory cache keyed by id), with skeletons in the panes, then fill in. Without this the transition has only "Loading…" to arrive at.
- `client/src/styles.css`: the `::view-transition-*` rules from `ui-review/prototype/styles.css`, and `animation: none` for them under reduced motion.
- `client/src/sharing/ShareDialog.tsx` and `components/Modal.tsx`: entry and exit by `@starting-style`; people appear at the top at once; the green strip.
- Tests first: jsdom has no `startViewTransition`, so the unit tests exercise the fallback path; assert navigation still works. e2e in Chromium exercises the real path. Run the prototype and then the app in Safari and Firefox by hand.
- Done when: opening a notebook from the list shows its title with no blank frame in between.

### H. Palette, skeletons, final pass

- New `client/src/components/CommandPalette.tsx`, mounted in `Shell.tsx`, with a visible "Go to…" button. Commands come from the route's context: notebooks always; in a notebook also its sources and actions.
- Skeletons for the list, the panes and the reader, shown after 150 ms.
- A sweep: every animation off under reduced motion; every new control reachable and operable by keyboard; focus visible on every surface tone in both themes; 320 px wide without horizontal scroll (WCAG 1.4.10), which the swiping phone layout must be checked against specifically, since reflow rules allow a scroll container but not lost content.
- Check with VoiceOver and NVDA: palette, menu, reader, streaming announcements. This is the point at which to decide on the React Aria fallback.
- Update `README.md` and the user-facing help text for: several files at once, drop anywhere, Ctrl K.

---

## 6. Test impact

Round 1 section 4 has the line-by-line table for the restyle. These are the additional effects of the interaction changes.

| Test or selector today | Affected by | What to do |
|---|---|---|
| e2e `getByRole("button", { name: /^Citation 1:/u })` then a dialog | D | Keep the chip's name. Desktop project expects a `complementary` region named "Source reader"; phone project still expects a dialog. |
| e2e `getByRole("dialog", { name: "Add a source" })`, `radio "Paste text"`, `textbox "Text"`, `textbox "Title"` | E | Unchanged if the dialog is kept for text and web address, which is why the plan keeps it. |
| e2e `getByRole("button", { name: "Add source" })` (4 uses) | E | Keep the name. If it becomes a menu button, the tests add one step. Simpler: the button opens the dialog as now, and the dialog's file route accepts several files and closes at once. |
| e2e `getByText("Ready")` (2) | E | Keep the word "Ready" as the row's final state text, at least for screen readers. |
| e2e `getByText("The answer is complete.")` (2), `getByRole("status")` (2) | C | Keep the live region and the sentence exactly. Adding more `role="status"` elements (toast, share strip) will break `getByRole("status")` if it expects one; scope those locators to their region first. |
| e2e `textbox "Your question"`, `textbox "New notebook"`, `button "Create"`, `heading level 1 "Your notebooks"`, `heading level 1 <title>` | C, G | Keep every name. The notebook title stays an `h1`; the rename button goes inside it. |
| e2e Share: `dialog /^Share/`, `textbox "Add people by CUNY email"`, `button "Share"` and `"Share with class"`, `Remove …`, `Resend invitation to …`, `text /Invited · link works until/` | G | Keep every name and the "Invited · link works until" wording (the prototype's "for 30 days" is only a sketch). The top bar's Share button gains a count ("Share · 3"): the test that uses `{ name: "Share", exact: true }` then needs the count kept out of the accessible name or the locator loosened. |
| e2e `link "Skip to content"` | B | Keep it; its target is the conversation pane. |
| `App.test.tsx` tab names "Sources", "Conversation", "Notes & Studio" | B, F | Change with the labels, in the same pull request. |
| `App.test.tsx` line 53, image named "CUNY AI Lab" | A | Passes unchanged with `<picture>`. |
| axe scans in e2e | all | Add the dark scheme (A), the open reader (D), the open menu (E), the palette (H). |
| jsdom gaps | A, C, E, G | `element.animate`, `startViewTransition`, `showPopover` and `matchMedia` are missing or partial in jsdom. `lib/motion.ts` and `Menu.tsx` must guard each, as `Modal.tsx` already guards `showModal`. Add the stubs once in `client/src/test-setup.ts`. |

---

## 7. Decisions for the Lab

These are choices, not engineering questions. A default is given for each so that the build is not blocked.

1. **Undo in place of "Are you sure?"** for removing a source or a note. Default: adopt it for sources and notes; keep the confirm for deleting a notebook.
2. **Phone tab labels**: "Sources / Chat / Studio" (default) or the present longer ones.
3. **A light/dark switch in the app.** Default: none; follow the system. The switch in the prototype is only there for the demonstration.
4. **Swiping between panes on phones.** Default: yes, with the tabs. If testing with real users finds that horizontal swipes fight with selecting text or scrolling wide tables in the reader, turn the swipe off and keep the tabs; it is one CSS declaration.
5. **The command palette.** Default: build it last (H). It is the one item here that is a new feature and not a better version of an existing one, so it is the first to drop if time is short.

## 8. Risks specific to this round

- **Hand-written widgets.** Covered in 2.3: two screen-reader checks, and a named fallback.
- **The append-only streaming patch** is the cleverest code in the plan. It must fall back to replacing the block whenever the new HTML is not an extension of the old (a table row completing, a list changing type), and that path needs its own test. If it proves fragile, the simpler version (memoised finished blocks, last block replaced each frame) still fixes most of cause 1; only mid-stream selection inside the last paragraph and the chip pop are lost.
- **View Transitions capture a picture of the old page.** Anything that changes during the 420 ms is not seen until it ends, so the transition must not be started while an answer is streaming; navigate without it in that case.
- **`inert` and scroll snap on phones** must be checked with VoiceOver on iOS, where swipe gestures mean something else to the screen reader. The tabs are the route for those users, which is why they stay.
- **Remembered pane sizes** from a wide monitor must be clamped on a narrow one, on load and on resize. The prototype does this; test it.
- **Browser data marked "from memory"** in section 2.1 should be checked against caniuse or MDN before a feature is relied on without a fallback. Every use proposed here has a fallback, so none of them can break the app; they can only fail to animate.
