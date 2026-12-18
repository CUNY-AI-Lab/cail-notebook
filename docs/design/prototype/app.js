// CAIL Notebook interaction prototype. Plain JavaScript and platform APIs only (View Transitions,
// Web Animations, Popover, <dialog>, pointer events, native drag and drop). Nothing is sent anywhere.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const phone = () => matchMedia("(max-width: 899px)").matches;
const live = (text) => { $("#live").textContent = text; };
const ICON = {
  plus: '<path d="M12 5v14M5 12h14"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>', left: '<path d="M14 6l-6 6 6 6"/>', right: '<path d="M10 6l6 6-6 6"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>', summary: '<path d="M5 6h14M5 12h14M5 18h9"/>', guide: '<path d="M4 5h7v14H4zM13 5h7v14h-7z"/>',
  faq: '<path d="M9 9a3 3 0 1 1 4.5 2.6c-.9.5-1.5 1.2-1.5 2.4M12 18h.01"/>', timeline: '<path d="M4 12h16M8 9v6M16 9v6"/>', quiz: '<path d="M5 12l4 4 10-10"/>',
  sources: '<path d="M6 4h9l3 3v13H6zM9 10h6M9 14h6"/>', chat: '<path d="M4 5h16v11H9l-5 4z"/>', studio: '<path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.500-2.500z"/>',
  file: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>', paste: '<path d="M8 5h8v3H8zM6 6H5v14h14V6h-1"/>', web: '<path d="M7 17L17 7M9 7h8v8"/>', edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', trash: '<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

// ---------- Data ----------
const TEXTS = {
  fed: ["Among the numerous advantages promised by a well constructed Union, none deserves to be more accurately developed than its tendency to break and control the violence of faction.",
    "Factions arise from the unequal distribution of property. Those who hold and those who are without property have ever formed distinct interests in society.",
    "Liberty is to faction what air is to fire, an aliment without which it instantly expires. But it could not be less folly to abolish liberty, which is essential to political life, because it nourishes faction.",
    "A republic extends the sphere and takes in a greater variety of parties and interests; you make it less probable that a majority of the whole will have a common motive to invade the rights of other citizens.",
    "The influence of factious leaders may kindle a flame within their particular States, but will be unable to spread a general conflagration through the other States.",
    "In the extent and proper structure of the Union, therefore, we behold a republican remedy for the diseases most incident to republican government."],
  notes: ["Week 4 asked how Madison's argument about scale holds up for a city university with twenty-five campuses.",
    "Students compared the extended republic to federated governance: more interests, slower majorities.",
    "Open question for next week: does the argument assume that interests stay local?"],
};
const generic = (name) => [`This is the text of ${name}.`, "The prototype does not read real files. In the app this pane shows the source itself, opened at the cited passage.", "Each page or section is labelled, and the original page of a PDF can be shown beside the text."];
let uid = 10;
const NOTEBOOKS = [
  { id: "a", title: "HIST 210 readings", meta: "12 sources · shared with 28", tint: "summary", sources: [] },
  { id: "b", title: "Dissertation chapter 3: tenement photography", meta: "31 sources · 3 days ago", tint: "guide", sources: [] },
  { id: "c", title: "Reading group: Federalist Papers", meta: "3 sources · shared with 3", tint: "faq", sources: [
    { id: 1, n: 1, kind: "txt", title: "Federalist No. 10 (Madison)", meta: "Text · 6 paragraphs", text: TEXTS.fed, on: true, ready: true },
    { id: 2, n: 2, kind: "docx", title: "Seminar notes, week 4", meta: "Word · 3 pages", text: TEXTS.notes, on: true, ready: true },
    { id: 3, n: 3, kind: "pdf", title: "Tenement House Report 1903 (scan)", meta: "PDF · 212 pages", text: generic("the Tenement House Report"), on: true, ready: true }] },
  { id: "d", title: "Grant narrative sources", meta: "7 sources", tint: "timeline", sources: [] },
];
const CITES = { 1: { s: 1, p: 1 }, 2: { s: 1, p: 2 }, 3: { s: 1, p: 3 }, 4: { s: 2, p: 1 }, 5: { s: 1, p: 4 } };
const ANSWERS = [
  "Madison traces faction to the unequal distribution of property: those who hold it and those who do not have always formed distinct interests [1]. He rejects curing it by removing liberty, which he says would be a remedy worse than the disease [2].\n\nA larger republic helps because it takes in more parties and interests, so a majority with a common motive to invade the rights of others is less likely to form [3]. Your seminar notes put it as more interests, slower majorities [4].",
  "The sources agree that scale slows a majority down, but they stress different things. Madison's point is structural: a factious leader can kindle a flame in one state without spreading it to the others [5]. The seminar asked whether that still holds once interests stop being local, and left it open [4].\n\nSo the disagreement is less about whether an extended republic works than about what it assumes [3].",
];
const KINDS = [["summary", "Summary", "a summary", "5 points"], ["guide", "Study guide", "a study guide", "8 terms · 4 questions"], ["faq", "FAQ", "an FAQ", "6 questions"], ["timeline", "Timeline", "a timeline", "7 events"], ["quiz", "Quiz", "a quiz", "5 questions"]];
const state = { nb: null, messages: 0, streaming: false, notes: [], saved: [], answer: 0, reading: null };

// ---------- Motion helpers ----------
/** Run a DOM change inside a view transition where the browser has them; otherwise just run it. */
function transition(change) {
  if (!document.startViewTransition || reduced()) { change(); return Promise.resolve(); }
  return document.startViewTransition(change).finished.catch(() => {});
}
/** FLIP: remember where the children are, change the DOM, then animate each from where it was. */
function flip(container, change) {
  const before = new Map($$(":scope > *", container).map((n) => [n, n.getBoundingClientRect()]));
  change();
  if (reduced()) return;
  for (const n of $$(":scope > *", container)) {
    const was = before.get(n), now = n.getBoundingClientRect();
    if (!was) n.animate([{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2,0,0,1)" });
    else if (was.top !== now.top) n.animate([{ transform: `translateY(${was.top - now.top}px)` }, { transform: "none" }], { duration: 300, easing: "cubic-bezier(0.2,0,0,1)" });
  }
}

// ---------- List page ----------
function renderGrid() {
  const grid = $("#grid");
  grid.innerHTML = `<li class="nb new"><form id="create"><label for="newTitle">New notebook</label><input id="newTitle" placeholder="e.g. HIST 210 readings" maxlength="200"><p></p><button class="btn">Create</button></form></li>`;
  for (const n of NOTEBOOKS) {
    const li = el(`<li class="nb" data-id="${n.id}"><span class="sw k-${n.tint}" aria-hidden="true">${n.title[0]}</span><h3><button>${n.title}</button></h3><small>${n.meta}</small></li>`);
    $("button", li).onclick = () => openNotebook(n, li);
    grid.append(li);
  }
  $("#create").onsubmit = (e) => {
    e.preventDefault();
    const n = { id: `n${uid++}`, title: $("#newTitle").value.trim() || "Untitled notebook", meta: "0 sources", tint: ["summary", "guide", "faq", "timeline", "quiz"][uid % 5], sources: [] };
    NOTEBOOKS.unshift(n);
    openNotebook(n, $(".nb.new"));
  };
}
function openNotebook(n, tile) {
  const h = $("h3", tile);
  if (h) h.style.viewTransitionName = "nb-title";
  tile.style.viewTransitionName = "nb-page";
  return transition(() => {
    if (h) h.style.viewTransitionName = "";
    tile.style.viewTransitionName = "";
    state.nb = n; state.messages = 0; state.saved = []; state.notes = []; state.reading = null;
    $("#list").hidden = true; $("#nb").hidden = false;
    $("#appname").hidden = true; $("#crumb").hidden = false; $("#title").hidden = false; $("#share").hidden = false;
    $("#title").textContent = n.title; document.title = `${n.title} · CAIL Notebook`;
    $("#title").style.viewTransitionName = "nb-title"; $("#pMain").style.viewTransitionName = "nb-page";
    $("#work").classList.remove("reading", "docopen");
    renderSources(); renderThread(); renderStudio(); applyWidths(); gotoTab(1, true);
  }).then(() => { $("#title").style.viewTransitionName = ""; $("#pMain").style.viewTransitionName = ""; if (!phone() && state.nb.sources.length) $("#q").focus(); });
}
function backToList() {
  const id = state.nb.id;
  $("#title").style.viewTransitionName = "nb-title"; $("#pMain").style.viewTransitionName = "nb-page";
  transition(() => {
    $("#title").style.viewTransitionName = ""; $("#pMain").style.viewTransitionName = "";
    state.nb.meta = state.nb.meta.replace(/^\d+ sources?/u, `${state.nb.sources.length} source${state.nb.sources.length === 1 ? "" : "s"}`);
    $("#nb").hidden = true; $("#list").hidden = false;
    $("#appname").hidden = false; $("#crumb").hidden = true; $("#title").hidden = true; $("#share").hidden = true;
    document.title = "CAIL Notebook"; renderGrid();
    const tile = $(`.nb[data-id="${id}"]`);
    if (tile) { tile.style.viewTransitionName = "nb-page"; $("h3", tile).style.viewTransitionName = "nb-title"; }
  }).then(() => $$(".nb, .nb h3").forEach((n) => (n.style.viewTransitionName = "")));
}
$("#crumb").onclick = backToList;
// Rename in place: the new title shows at once (the app would roll back if the server refused).
$("#title").onclick = () => {
  const b = $("#title"), input = el(`<input class="title" aria-label="Notebook title" maxlength="200">`);
  input.value = state.nb.title; b.hidden = true; b.after(input); input.focus(); input.select();
  const done = (save) => { if (save && input.value.trim()) { state.nb.title = input.value.trim(); b.textContent = state.nb.title; live("Renamed."); } input.remove(); b.hidden = false; b.focus(); };
  input.onkeydown = (e) => { if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); };
  input.onblur = () => input.isConnected && done(true);
};

// ---------- Panes: resize, collapse, remember ----------
const sizes = Object.assign({ wl: 304, wr: 356, cl: false, cr: false }, JSON.parse(localStorage.getItem("cail-proto-panes") || "{}"));
function applyWidths() {
  const work = $("#work");
  if (phone()) return;
  let l = sizes.cl ? 56 : sizes.wl, r = sizes.cr ? 56 : sizes.wr;
  const reading = work.classList.contains("reading"), doc = work.classList.contains("docopen");
  if (reading) l = Math.max(sizes.wl, 440);
  if (doc) r = Math.max(sizes.wr, 540);
  const room = innerWidth - 48 - 420; // keep the conversation at least 420px
  if (l + r > room) { if (doc && !reading) l = 56; else if (reading) r = Math.max(56, Math.min(r, room - l) < 280 ? 56 : room - l); else r = Math.max(280, room - l); }
  work.style.setProperty("--wl", `${l}px`); work.style.setProperty("--wr", `${r}px`);
  $("#pSources").classList.toggle("collapsed", l === 56 && !reading); $("#pStudio").classList.toggle("collapsed", r === 56 && !doc);
  $(".split.l").setAttribute("aria-valuenow", Math.round(l)); $(".split.r").setAttribute("aria-valuenow", Math.round(r));
  localStorage.setItem("cail-proto-panes", JSON.stringify(sizes));
}
for (const side of ["l", "r"]) {
  const bar = $(`.split.${side}`), key = side === "l" ? "wl" : "wr", ckey = side === "l" ? "cl" : "cr";
  const [min, max] = side === "l" ? [220, 520] : [280, 640];
  const set = (w) => { sizes[ckey] = w < min - 60; sizes[key] = Math.min(max, Math.max(min, w)); applyWidths(); };
  bar.onpointerdown = (e) => {
    bar.setPointerCapture(e.pointerId); $("#work").classList.add("dragging");
    const start = e.clientX, from = sizes[ckey] ? 56 : sizes[key];
    bar.onpointermove = (m) => set(from + (side === "l" ? m.clientX - start : start - m.clientX));
    bar.onpointerup = () => { bar.onpointermove = null; $("#work").classList.remove("dragging"); };
  };
  bar.ondblclick = () => { sizes[key] = side === "l" ? 304 : 356; sizes[ckey] = false; applyWidths(); };
  bar.onkeydown = (e) => {
    const step = (e.key === "ArrowRight" ? 24 : e.key === "ArrowLeft" ? -24 : 0) * (side === "l" ? 1 : -1);
    if (step) { e.preventDefault(); set((sizes[ckey] ? 56 : sizes[key]) + step); }
    if (e.key === "Enter") { sizes[ckey] = !sizes[ckey]; applyWidths(); }
    if (e.key === "Home") set(min); if (e.key === "End") set(max);
  };
}
$$("[data-collapse]").forEach((b) => {
  const side = b.dataset.collapse;
  b.innerHTML = icon(b.closest(".rail") ? (side === "l" ? "sources" : "studio") : side === "l" ? "left" : "right");
  b.onclick = () => { sizes[side === "l" ? "cl" : "cr"] = !sizes[side === "l" ? "cl" : "cr"]; applyWidths(); };
});
addEventListener("resize", applyWidths);

// ---------- Sources ----------
const KIND = { pdf: "PDF", docx: "DOC", txt: "TXT", web: "WEB" };
function sourceRow(s) {
  const li = el(`<li class="src${s.on ? "" : " off"}" data-id="${s.id}"><span class="kind ${s.kind}" aria-hidden="true">${KIND[s.kind]}</span>
    <button class="src-open" ${s.ready ? "" : "disabled"}><b></b><small>${s.meta}</small></button>
    <button class="icon-btn more" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for S${s.n}">${icon("more")}</button>
    <input type="checkbox" ${s.on ? "checked" : ""} aria-label="Use S${s.n} in answers">${s.ready ? "" : '<span class="bar"><i></i></span>'}</li>`);
  $("b", li).textContent = s.title;
  $(".src-open", li).onclick = () => openReader(s.id, null);
  $("input", li).onchange = (e) => { s.on = e.target.checked; li.classList.toggle("off", !s.on); counts(); };
  $(".more", li).onclick = (e) => openMenu(e.currentTarget, [["edit", "Rename", () => renameSource(s, li)], ["trash", "Remove", () => removeSource(s), "danger"]]);
  return li;
}
function renderSources() { $("#srcList").replaceChildren(...state.nb.sources.map(sourceRow)); counts(); }
function counts() {
  const all = state.nb.sources, ready = all.filter((s) => s.ready && s.on).length;
  $("#srcCount").textContent = all.length ? `Sources · ${all.length}` : "Sources";
  $("#hint").textContent = ready ? `Uses ${ready} ticked source${ready === 1 ? "" : "s"} · Enter to send` : "";
  $("#q").placeholder = ready ? "Ask about your sources…" : "Add a source to ask questions";
  $$(".tile").forEach((t) => (t.disabled = !ready));
  $("#send").disabled = !ready || !$("#q").value.trim() || state.streaming;
  if (!state.messages) renderThread();
}
function addFiles(names) {
  if (sizes.cl) { sizes.cl = false; applyWidths(); }
  const added = names.map((name) => {
    const ext = (name.split(".").pop() || "").toLowerCase();
    const kind = ext === "pdf" ? "pdf" : ext === "docx" || ext === "doc" ? "docx" : name.startsWith("http") ? "web" : "txt";
    const n = Math.max(0, ...state.nb.sources.map((s) => s.n)) + 1;
    const s = { id: uid++, n, kind, title: name.replace(/\.(pdf|docx?|txt|md|srt|vtt)$/iu, ""), meta: "Waiting…", text: generic(name), on: true, ready: false };
    state.nb.sources.push(s); return s;
  });
  flip($("#srcList"), () => { for (const s of added) $("#srcList").append(sourceRow(s)); });
  counts(); live(`Adding ${added.length} source${added.length === 1 ? "" : "s"}.`);
  $("#srcList").lastElementChild?.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  added.forEach((s, i) => processSource(s, i));
}
async function processSource(s, i) {
  const row = () => $(`.src[data-id="${s.id}"]`), set = (text, pct) => { const r = row(); if (!r) return; $("small", r).textContent = text; $(".bar i", r).style.width = `${pct}%`; };
  await wait(350 + i * 450); set("Reading the file…", 12);
  const total = 120 + Math.floor(Math.random() * 260);
  for (let done = 0; done < total; done += Math.ceil(total / 6)) { await wait(420 + Math.random() * 260); if (!row()) return; set(`Indexing ${done} of ${total} passages`, 15 + (done / total) * 80); }
  await wait(380); set("Summarising…", 97); await wait(500);
  s.ready = true; s.meta = `${KIND[s.kind] === "DOC" ? "Word" : KIND[s.kind]} · ${total} passages`;
  const r = row(); if (!r) return;
  $("small", r).textContent = s.meta; $(".src-open", r).disabled = false; $(".bar", r).remove(); $(".kind", r).classList.add("pulse");
  counts(); live(`${s.title} is ready.`);
}
function renameSource(s, li) {
  const input = el(`<input class="src-rename" aria-label="New title for S${s.n}" maxlength="300">`);
  input.value = s.title; li.append(input); input.focus(); input.select();
  const done = (save) => { if (save && input.value.trim()) { s.title = input.value.trim(); $("b", li).textContent = s.title; } input.remove(); $(".more", li).focus(); };
  input.onkeydown = (e) => { if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); };
  input.onblur = () => input.isConnected && done(true);
}
function removeSource(s) {
  const at = state.nb.sources.indexOf(s);
  flip($("#srcList"), () => { state.nb.sources.splice(at, 1); $(`.src[data-id="${s.id}"]`)?.remove(); });
  counts();
  toast(`Removed “${s.title}”.`, "Undo", () => { state.nb.sources.splice(at, 0, s); flip($("#srcList"), () => { const li = sourceRow(s); const next = $("#srcList").children[at]; next ? next.before(li) : $("#srcList").append(li); }); counts(); });
}
$("#add").innerHTML = `${icon("plus")} Add source`; $("#add2").innerHTML = icon("plus");
$("#add").onclick = $("#add2").onclick = () => $("#file").click();
$("#file").onchange = (e) => { if (e.target.files.length) addFiles([...e.target.files].map((f) => f.name)); e.target.value = ""; };
// Drop files anywhere on the notebook.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragenter", (e) => { if (!state.nb || $("#nb").hidden || !hasFiles(e)) return; e.preventDefault(); dragDepth++; $("#drop").classList.add("show"); });
addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("#drop").classList.remove("show"); } });
addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $("#drop").classList.remove("show"); if (state.nb && !$("#nb").hidden) addFiles([...e.dataTransfer.files].map((f) => f.name)); });

// ---------- Menu on the Popover API ----------
function openMenu(button, items) {
  const menu = $("#menu");
  menu.replaceChildren(...items.map(([ic, label, run, cls]) => { const b = el(`<button role="menuitem" class="${cls || ""}">${icon(ic)}${label}</button>`); b.onclick = () => { menu.hidePopover(); run(); }; return b; }));
  menu.showPopover(); button.setAttribute("aria-expanded", "true");
  const r = button.getBoundingClientRect(), m = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(innerWidth - m.width - 8, r.right - m.width))}px`;
  menu.style.top = `${r.bottom + 4 + m.height > innerHeight ? r.top - m.height - 4 : r.bottom + 4}px`;
  $("button", menu).focus();
  menu.ontoggle = (e) => { if (e.newState === "closed") { button.setAttribute("aria-expanded", "false"); if (menu.contains(document.activeElement) || document.activeElement === document.body) button.focus(); } };
  menu.onkeydown = (e) => {
    const list = $$("button", menu), i = list.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    if (e.key === "Home") list[0].focus(); if (e.key === "End") list.at(-1).focus(); if (e.key === "Tab") menu.hidePopover();
  };
}

// ---------- Conversation ----------
const thread = $("#thread"), col = $("#col");
let pinned = true;
const atBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 56;
thread.addEventListener("scroll", () => { pinned = atBottom(); if (pinned) $("#jump").hidden = true; });
const follow = () => { if (pinned) thread.scrollTop = thread.scrollHeight; else if (state.streaming) $("#jump").hidden = false; };
$("#jump").innerHTML = `${icon("down")} Latest`;
$("#jump").onclick = () => { pinned = true; thread.scrollTo({ top: thread.scrollHeight, behavior: reduced() ? "auto" : "smooth" }); $("#jump").hidden = true; };
function renderThread() {
  if (state.messages) return;
  const ready = state.nb.sources.some((s) => s.ready && s.on);
  if (!state.nb.sources.length) {
    col.innerHTML = `<div class="hero"><h2>Start with something to read</h2><p>Add a reading, a transcript or your own notes. Then ask questions and get answers that point to the exact passage.</p><div class="ways">
      <button class="way" data-way="file"><span>${icon("file")}</span>Upload a file<small>PDF, Word, captions</small></button><button class="way" data-way="paste"><span>${icon("paste")}</span>Paste text<small>Notes or an excerpt</small></button><button class="way" data-way="web"><span>${icon("web")}</span>Web address<small>An article or a PDF link</small></button></div><p class="hint">Or drop files anywhere on this page.</p></div>`;
    $$(".way").forEach((b) => (b.onclick = () => (b.dataset.way === "file" ? $("#file").click() : addFiles([b.dataset.way === "paste" ? "Pasted text" : "https://example.org/article"]))));
  } else if (col.dataset.for !== `s${ready}`) {
    col.innerHTML = `<div class="hero"><h2>${ready ? "Ask about your sources" : "Getting your sources ready"}</h2><p>${ready ? "Answers cite numbered passages. Point at a number to preview the passage; select it to read it in the source." : "You can ask as soon as one is ready."}</p>${ready ? `<div class="starters">${["What are the main arguments?", "Where do these sources disagree?", "What should I read first, and why?"].map((t) => `<button class="starter">${t}</button>`).join("")}</div>` : ""}</div>`;
    $$(".starter").forEach((b) => (b.onclick = () => { $("#q").value = b.textContent; $("#q").dispatchEvent(new Event("input")); $("#q").focus(); }));
  }
  col.dataset.for = state.nb.sources.length ? `s${ready}` : "";
}
const q = $("#q");
$("#send").innerHTML = icon("up");
q.addEventListener("input", () => counts());
q.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#form").requestSubmit(); } });
$("#form").onsubmit = (e) => { e.preventDefault(); if (!$("#send").disabled) ask(q.value.trim()); };
function chip(n) {
  const c = CITES[n], s = state.nb.sources.find((x) => x.n === c.s) || state.nb.sources[0];
  const b = el(`<button class="chip" aria-pressed="false" data-n="${n}" aria-label="Citation ${n}: S${s.n} ${s.title}">${n}</button>`);
  b.onclick = () => { hidePreview(true); openReader(s.id, Math.min(c.p, s.text.length - 1), b); };
  b.onmouseenter = b.onfocus = () => showPreview(b, s, Math.min(c.p, s.text.length - 1));
  b.onmouseleave = b.onblur = () => hidePreview();
  return b;
}
async function ask(text) {
  if (!state.messages) col.replaceChildren();
  state.messages++; state.streaming = true; q.value = ""; counts(); pinned = true;
  const quest = el(`<p class="q"></p>`); quest.textContent = text;
  const ans = el(`<div class="a" aria-busy="true"><p class="status"><span class="dots"><i></i><i></i><i></i></span><span>Searching ${state.nb.sources.filter((s) => s.on && s.ready).length} sources…</span></p></div>`);
  col.append(quest, ans); follow(); live("Searching your sources");
  const status = (t) => { $(".status span:last-child", ans).replaceWith(el(`<span>${t}</span>`)); live(t); };
  await wait(900); status("Reading 4 passages…"); await wait(800);
  // The network delivers text in uneven bursts; the page reveals it at an even pace.
  const tokens = ANSWERS[state.answer++ % ANSWERS.length].split(/(\[\d\]|\n\n|\s)/u).filter(Boolean), queue = [];
  let arrived = false;
  (async () => { for (let i = 0; i < tokens.length; ) { const burst = 3 + Math.floor(Math.random() * 14); queue.push(...tokens.slice(i, i + burst)); i += burst; await wait(90 + Math.random() * 320); } arrived = true; })();
  $(".status", ans).remove();
  let p = el("<p></p>"); ans.append(p);
  while (!arrived || queue.length) {
    for (let take = Math.max(1, Math.ceil(queue.length / 10)); take > 0 && queue.length; take--) {
      const t = queue.shift(), m = /^\[(\d)\]$/u.exec(t);
      if (t === "\n\n") { p = el("<p></p>"); ans.append(p); } else if (m) p.append(chip(Number(m[1]))); else if (/^\s$/u.test(t)) p.append(" "); else { const w = el(`<span class="w"></span>`); w.textContent = t; p.append(w); }
    }
    follow(); await wait(reduced() ? 0 : 34);
  }
  await wait(300);
  $$(".w", ans).forEach((w) => w.replaceWith(w.textContent)); ans.normalize(); // leave plain text behind
  const foot = el(`<div class="a-foot"><span>Read 2 sources in full</span><span class="spacer"></span><button class="ghost">Copy</button><button class="ghost save">Save to notes</button></div>`);
  $(".save", foot).onclick = (e) => { e.target.textContent = "Saved to notes"; e.target.disabled = true; addNote(text, ans.querySelector("p").textContent); };
  ans.append(foot); ans.removeAttribute("aria-busy"); state.streaming = false; $("#jump").hidden = true; counts(); follow(); live("The answer is complete.");
}

// ---------- Citation preview, then dock ----------
let previewTimer, previewFor;
function showPreview(button, s, p) {
  if (matchMedia("(hover: none)").matches) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const box = $("#preview"); previewFor = button;
    box.innerHTML = `<b></b><q></q><small>Select to read it in the source</small>`; $("b", box).textContent = `S${s.n} · ${s.title}`; $("q", box).textContent = s.text[p];
    box.id = "preview"; button.setAttribute("aria-describedby", "preview");
    const r = button.getBoundingClientRect(), w = 320, left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    box.style.left = `${left}px`; box.style.setProperty("--ox", `${r.left + r.width / 2 - left}px`);
    const h = box.offsetHeight; box.style.top = `${r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8}px`;
    box.classList.add("show");
  }, 140);
}
function hidePreview(now) { clearTimeout(previewTimer); previewTimer = setTimeout(() => { $("#preview").classList.remove("show"); previewFor?.removeAttribute("aria-describedby"); }, now ? 0 : 160); }
$("#preview").onmouseenter = () => clearTimeout(previewTimer);
$("#preview").onmouseleave = () => hidePreview();
function openReader(sourceId, para, fromChip) {
  const s = state.nb.sources.find((x) => x.id === sourceId); if (!s) return;
  $$('.chip[aria-pressed="true"]').forEach((c) => c.setAttribute("aria-pressed", "false"));
  fromChip?.setAttribute("aria-pressed", "true");
  $$(".src").forEach((r) => r.classList.toggle("on", Number(r.dataset.id) === s.id));
  $("#readerTitle").textContent = `‹ Sources / S${s.n} · ${s.title}`;
  const same = state.reading === s.id;
  if (!same) $("#readerBody").replaceChildren(el(`<p class="page-label">${s.kind === "pdf" ? "Page 7" : "Start"}</p>`), ...s.text.map((t) => { const p = el("<p></p>"); p.textContent = t; return p; }));
  $$("#readerBody mark").forEach((m) => m.replaceWith(m.textContent));
  state.reading = s.id; state.opener = fromChip || document.activeElement;
  $("#work").classList.add("reading"); applyWidths();
  if (para !== null) {
    const p = $$("#readerBody p:not(.page-label)")[para], mark = document.createElement("mark");
    mark.textContent = p.textContent; p.replaceChildren(mark);
    setTimeout(() => p.scrollIntoView({ block: "center", behavior: same && !reduced() ? "smooth" : "auto" }), same ? 0 : 60);
    live(`Showing the cited passage in S${s.n}, ${s.title}.`);
  } else $("#readerBody").scrollTop = 0;
  if (phone() || !fromChip) $("#readerBody").focus({ preventScroll: true });
}
function closePanel(which) {
  $("#work").classList.remove(which === "reader" ? "reading" : "docopen");
  if (which === "reader") { state.reading = null; $$('.chip[aria-pressed="true"]').forEach((c) => c.setAttribute("aria-pressed", "false")); $$(".src.on").forEach((r) => r.classList.remove("on")); }
  applyWidths(); state.opener?.focus?.({ preventScroll: true });
}
$$("[data-close]").forEach((b) => { if (b.classList.contains("icon-btn")) b.innerHTML = icon("x"); if (!b.classList.contains("grab")) b.onclick = () => closePanel(b.dataset.close); });
$("#scrim").onclick = () => { closePanel("reader"); closePanel("doc"); };
// Phone: drag a sheet down by its handle to close it. The close button does the same.
$$(".grab").forEach((g) => {
  const sheet = g.parentElement;
  g.onclick = () => closePanel(g.dataset.close);
  g.onpointerdown = (e) => {
    g.setPointerCapture(e.pointerId); const y0 = e.clientY; sheet.style.transition = "none"; let dy = 0;
    g.onpointermove = (m) => { dy = Math.max(0, m.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
    g.onpointerup = () => { g.onpointermove = null; sheet.style.transition = ""; sheet.style.transform = ""; if (dy > 110) closePanel(g.dataset.close); };
  };
});

// ---------- Studio: a tile becomes a card ----------
function renderStudio() {
  $("#tiles").replaceChildren(...KINDS.map(([k, label, noun, count]) => { const b = el(`<button class="tile k-${k}">${icon(k)}<span>${label}</span></button>`); b.onclick = () => make(k, label, noun, count, b); return b; }));
  $("#saved").replaceChildren(); $("#savedEmpty").hidden = false; $("#vNotes").replaceChildren($("#notesEmpty")); $("#notesEmpty").hidden = false; $("#noteCount").textContent = "0"; counts();
}
async function make(k, label, noun, count, tile) {
  const card = el(`<li class="obj making"><span class="kind k-${k}">${icon(k)}</span><span><b>Writing ${noun}…</b><small>Reading the ticked sources</small></span><button class="ghost">Cancel</button></li>`);
  $("#savedEmpty").hidden = true;
  let cancelled = false;
  $(".ghost", card).onclick = () => { cancelled = true; flip($("#saved"), () => card.remove()); $("#savedEmpty").hidden = $("#saved").children.length > 0; live("Cancelled."); };
  const from = tile.getBoundingClientRect();
  flip($("#saved"), () => $("#saved").prepend(card));
  const to = card.getBoundingClientRect();
  if (!reduced()) { // the card starts where the tile is and settles into the list
    card.getAnimations().forEach((a) => a.cancel());
    card.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: 0.4, transformOrigin: "top left" }, { transform: "none", opacity: 1, transformOrigin: "top left" }], { duration: 460, easing: "cubic-bezier(0.2,0,0,1)" });
    tile.animate([{ transform: "scale(0.94)" }, { transform: "none" }], { duration: 300, easing: "cubic-bezier(0.2,0,0,1)" });
  }
  live(`Writing ${noun}.`);
  for (let s = 1; s <= 4 && !cancelled; s++) { await wait(900); if (card.isConnected) $("small", card).textContent = `${s} s · this can take up to a minute`; }
  if (cancelled) return;
  const title = `${label}: Federalist No. 10`;
  card.classList.remove("making"); card.classList.add("done-flash");
  card.innerHTML = `<span class="kind k-${k}">${icon(k)}</span><button class="obj-open"><b></b><small>${count} · just now</small></button>`;
  $("b", card).textContent = title; $(".obj-open", card).onclick = (e) => openDoc(title, count, e.currentTarget);
  if (!reduced()) $(".obj-open", card).animate([{ opacity: 0 }, { opacity: 1 }], 300);
  live(`${title} is ready.`);
}
function openDoc(title, count, opener) {
  $("#docBody").innerHTML = `<h2></h2><p class="cap">Made from every passage of the ticked sources · ${count}</p>` + ["What is a faction?", "Why not remove the causes of faction?", "Why is a large republic safer than a small one?", "What did the seminar leave open?"].map((t, i) => `<details ${i ? "" : "open"}><summary>${t}</summary><p>${TEXTS.fed[(i % 4) + 1]} <button class="chip" aria-label="Citation ${i + 1}">${i + 1}</button></p></details>`).join("");
  $("#docBody h2").textContent = title; state.opener = opener;
  $$("#docBody .chip").forEach((c, i) => (c.onclick = () => { if (phone()) closePanel("doc"); openReader(1, (i % 4) + 1, c); }));
  $("#work").classList.add("docopen"); applyWidths(); $("#docBody").focus({ preventScroll: true });
}
function addNote(title, body) {
  const n = el(`<div class="note"><b></b><p></p></div>`); $("b", n).textContent = title; $("p", n).textContent = body;
  $("#notesEmpty").hidden = true; $("#vNotes").prepend(n);
  const badge = $("#noteCount"); badge.textContent = String($$("#vNotes .note").length); badge.classList.remove("bump"); void badge.offsetWidth; badge.classList.add("bump"); live("Saved to notes.");
}
$$("#seg button").forEach((b) => (b.onclick = () => { const notes = b.dataset.seg === "notes"; $("#seg").classList.toggle("second", notes); $$("#seg button").forEach((x) => x.setAttribute("aria-selected", String(x === b))); $("#vStudio").hidden = notes; $("#vNotes").hidden = !notes; }));

// ---------- Toast, share, theme ----------
let toastTimer;
function toast(text, action, run) {
  const t = $("#toast"); t.innerHTML = `<span></span>${action ? "<button></button>" : ""}`; $("span", t).textContent = text;
  if (action) { $("button", t).textContent = action; $("button", t).onclick = () => { run(); t.classList.remove("show"); }; }
  t.classList.add("show"); clearTimeout(toastTimer);
  const arm = () => (toastTimer = setTimeout(() => t.classList.remove("show"), 7000));
  arm(); t.onmouseenter = t.onfocusin = () => clearTimeout(toastTimer); t.onmouseleave = t.onfocusout = arm;
}
$("#share").onclick = () => { $("#shareH").textContent = `Share “${state.nb.title}”`; $("#shareDlg").showModal(); };
$("#shareX").innerHTML = icon("x"); $("#shareX").onclick = () => $("#shareDlg").close();
$("#shareForm").onsubmit = (e) => {
  e.preventDefault();
  const list = $("#shareIn").value.split(/[\s,;]+/u).filter((a) => /@.*cuny\.edu$/iu.test(a)); if (!list.length) return;
  for (const a of list) { const li = el(`<li><span><b></b><small>Invited · link works for 30 days</small></span><button class="ghost">Remove</button></li>`); $("b", li).textContent = a; $(".ghost", li).onclick = () => flip($("#people"), () => li.remove()); $("#people").prepend(li); }
  $("#shareStatus").replaceChildren(el(`<p class="strip">Shared with ${list.length} more ${list.length === 1 ? "person" : "people"}. ${list.length} invitation email${list.length === 1 ? "" : "s"} sent.</p>`));
  $("#shareIn").value = ""; $("#share").textContent = `Share · ${$("#people").children.length}`;
};
$("#theme").innerHTML = icon("moon");
$("#theme").onclick = () => { const root = document.documentElement, dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches; transition(() => (root.dataset.theme = dark ? "light" : "dark")); };

// ---------- Command palette (Ctrl or Cmd + K) ----------
const pal = $("#palette"), palInput = $("#palInput"), palList = $("#palList");
$("#kbd").textContent = /Mac|iPhone|iPad/u.test(navigator.platform) ? "⌘K" : "Ctrl K";
function commands() {
  const c = [];
  if (state.nb && !$("#nb").hidden) {
    c.push(["plus", "Add a source", "", () => $("#file").click()], ["chat", "Ask a question", "", () => q.focus()]);
    for (const [k, label, noun, count] of KINDS) c.push([k, `Make ${noun}`, "Studio", () => { const t = $(`.tile.k-${k}`); if (!t.disabled) make(k, label, noun, count, t); }]);
    for (const s of state.nb.sources.filter((x) => x.ready)) c.push(["sources", `Open S${s.n} · ${s.title}`, "Source", () => openReader(s.id, null)]);
    c.push(["sources", sizes.cl ? "Show sources" : "Hide sources", "", () => { sizes.cl = !sizes.cl; applyWidths(); }], ["studio", sizes.cr ? "Show studio and notes" : "Hide studio and notes", "", () => { sizes.cr = !sizes.cr; applyWidths(); }], ["left", "All notebooks", "", backToList]);
  }
  for (const n of NOTEBOOKS) if (n !== state.nb || $("#nb").hidden) c.push(["guide", n.title, "Notebook", () => { const go = () => openNotebook(n, $(`.nb[data-id="${n.id}"]`) || $(".nb.new")); if ($("#nb").hidden) go(); else { $("#nb").hidden = true; $("#list").hidden = false; renderGrid(); go(); } }]);
  c.push(["moon", "Switch between light and dark", "", () => $("#theme").click()]);
  return c;
}
let palItems = [], palAt = 0;
function renderPalette() {
  const f = palInput.value.trim().toLowerCase(); palItems = commands().filter((c) => c[1].toLowerCase().includes(f)); palAt = Math.min(palAt, Math.max(0, palItems.length - 1));
  palList.replaceChildren(...palItems.map(([ic, label, kind], i) => { const li = el(`<li role="option" id="pal${i}" aria-selected="${i === palAt}">${icon(ic)}<span></span><small>${kind}</small></li>`); $("span", li).textContent = label; li.onclick = () => runPalette(i); li.onmousemove = () => { if (palAt !== i) { palAt = i; renderPalette(); } }; return li; }));
  palInput.setAttribute("aria-activedescendant", palItems.length ? `pal${palAt}` : ""); $(`#pal${palAt}`)?.scrollIntoView({ block: "nearest" });
}
function runPalette(i) { const c = palItems[i]; pal.close(); if (c) setTimeout(c[3], 60); }
function openPalette() { palInput.value = ""; palAt = 0; renderPalette(); pal.showModal(); }
palInput.oninput = () => { palAt = 0; renderPalette(); };
palInput.onkeydown = (e) => { if (e.key === "ArrowDown") { e.preventDefault(); palAt = (palAt + 1) % palItems.length; renderPalette(); } if (e.key === "ArrowUp") { e.preventDefault(); palAt = (palAt - 1 + palItems.length) % palItems.length; renderPalette(); } if (e.key === "Enter") { e.preventDefault(); runPalette(palAt); } };
pal.onclick = (e) => { if (e.target === pal) pal.close(); };
$("#cmdk").onclick = openPalette;
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); pal.open ? pal.close() : openPalette(); }
  if (e.key === "Escape" && !pal.open && !$("#shareDlg").open) { if ($("#preview").classList.contains("show")) hidePreview(true); else if ($("#work").classList.contains("docopen")) closePanel("doc"); else if ($("#work").classList.contains("reading")) closePanel("reader"); }
});

// ---------- Phone: swipe between panes (scroll snap), bottom tabs ----------
const TABS = [["sources", "Sources"], ["chat", "Chat"], ["studio", "Studio"]];
$("#tabbar").replaceChildren(...TABS.map(([ic, label], i) => { const b = el(`<button role="tab" aria-selected="${i === 1}"><span>${icon(ic)}</span>${label}</button>`); b.onclick = () => gotoTab(i); return b; }));
const panes = () => [$("#pSources"), $("#pMain"), $("#pStudio")];
function gotoTab(i, instant) { if (!phone()) { panes().forEach((p) => (p.inert = false)); return; } $("#work").scrollTo({ left: i * innerWidth, behavior: instant || reduced() ? "auto" : "smooth" }); setTab(i); }
function setTab(i) { $("#tabbar").style.setProperty("--tab", i); $$("#tabbar button").forEach((b, j) => b.setAttribute("aria-selected", String(i === j))); panes().forEach((p, j) => (p.inert = phone() && i !== j)); }
$("#work").addEventListener("scroll", () => { if (phone()) { const x = $("#work").scrollLeft / innerWidth; $("#tabbar").style.setProperty("--tab", x); clearTimeout(setTab.t); setTab.t = setTimeout(() => setTab(Math.round(x)), 120); } });

// ---------- Capture aid: a visible pointer when the address ends in #demo ----------
if (location.hash === "#demo") { const c = el('<div class="cursor"></div>'); document.body.append(c); addEventListener("pointermove", (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }, true); addEventListener("pointerdown", () => c.classList.add("down"), true); addEventListener("pointerup", () => c.classList.remove("down"), true); }

renderGrid();
window.proto = { addFiles, ask, openNotebook, state };
