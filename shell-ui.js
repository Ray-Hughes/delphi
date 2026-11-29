// The shell around the pages: command palette, shortcut sheet, key chords and
// the forward button. Loaded before app.js and used by it at call time, so it
// reaches the app's own helpers (el, navigate, state, openModal) as globals.
// No framework: every node is built with el() and set through textContent.

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
const MOD = IS_MAC ? "\u2318" : "Ctrl";

// Node.append writes the word "null" for a null child; el() skips it. This is el() for an existing node.
const put = (node, ...kids) => { for (const k of kids.flat()) if (k != null) node.append(k); return node; };

const kbd = (...keys) => el("span", { className: "kbds" }, ...keys.map((k) => el("kbd", { textContent: k })));

// Palette --------------------------------------------------------------------

/** Subsequence match, scored so a prefix or a word start beats a scattered hit. */
function fuzzy(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  let at = 0;
  let score = 0;
  let run = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, at);
    if (found < 0) return 0;
    const wordStart = found === 0 || /[\s\-_/.:]/.test(t[found - 1]);
    run = found === at ? run + 1 : 0;
    score += 1 + run * 2 + (wordStart ? 4 : 0) - Math.min(found - at, 6) * 0.2;
    at = found + 1;
  }
  return score + (t.startsWith(q) ? 12 : 0) + (t.includes(q) ? 6 : 0) - t.length * 0.15;
}

const PALETTE_PAGES = [
  ["Home", "today", "sun", "g h", "What is late, who is working, what waits on you"],
  ["Needs you", "inbox", "inbox", "g i", "Questions and approvals waiting on you"],
  ["Runs", "runs", "runs", "g r", "Agents working and finished"],
  ["All work", "new", "list", "g a", "Every open task across projects"],
  ["Memory", "memory", "memory", "g m", "The memory console"],
  ["Settings", "settings", "gear", "g s", "Preferences, agents, data"],
];

function paletteEntries() {
  const out = [];
  const go = (next) => () => { $("search").value = ""; return navigate({ query: "", ...next }); };
  for (const [label, view, icon, chord, hint] of PALETTE_PAGES) {
    out.push({ kind: "Go to", label, hint, icon, keys: chord, run: go({ projectId: null, view }) });
  }
  if (typeof HOME_VIEWS !== "undefined" && HOME_VIEWS.includes("extensions")) {
    out.push({ kind: "Go to", label: "Extensions", hint: "Add-ons", icon: "plus", run: go({ projectId: null, view: "extensions" }) });
  }
  if (typeof exPaletteEntries === "function") out.push(...exPaletteEntries(go));
  for (const [tab, label] of [["items", "Memory: browse items"], ["graph", "Memory: graph"], ["processes", "Memory: processes"], ["audit", "Memory: audit log"], ["footprints", "Memory: footprints"], ["admin", "Memory: super-admin"]]) {
    out.push({ kind: "Memory", label, icon: "memory", run: () => { if (typeof mem !== "undefined") mem.tab = tab; return go({ projectId: null, view: "memory" })(); } });
  }
  for (const p of state.projects || []) {
    out.push({ kind: "Project", label: p.name, hint: p.open_count ? `${p.open_count} open` : "quiet", dot: p.colour, run: go({ projectId: p.id, view: "overview" }) });
    for (const [view, label] of [["tasks", "Tasks"], ["notes", "Notes"], ["chat", "Chat"], ["activity", "Activity"]]) {
      out.push({ kind: "Project", label: `${p.name}: ${label}`, dot: p.colour, hidden: true, run: go({ projectId: p.id, view }) });
    }
  }
  for (const t of (state.everyTask || []).filter((x) => x.status !== "done").slice(0, 400)) {
    out.push({ kind: "Task", label: t.title, hint: typeof projectNameOf === "function" ? projectNameOf(t.project_id, "") : "", icon: "list", hidden: true, run: () => openTaskSheet(t.id) });
  }
  const act = (label, hint, run, keys) => out.push({ kind: "Action", label, hint, icon: "open", run, keys });
  act("New project", "Create a project", () => createProject(), null);
  if (state.projectId) act("New AI session", "Pick an agent, a prompt or a task", () => setTimeout(() => openSessionLauncher(), 0), `${MOD} Shift N`);
  act("Go back", "Previous place", () => goBack(), `${MOD} [`);
  act("Go forward", "Next place", () => goForward(), `${MOD} ]`);
  act("Show keyboard shortcuts", "The cheat sheet", () => openShortcuts(), "?");
  act("Toggle inspector", "The details panel on the right", () => inspectorToggle(), `${MOD} \\`);
  act("Sheets: side panel or centred", "Where task and note sheets open", () => setSheetStyle(sheetStyle() === "drawer" ? "modal" : "drawer"), null);
  act("Switch theme", "System, Paper, Dark", () => cycleTheme(), null);
  for (const t of THEMES) {
    act(`Theme: ${t.label}`, t.hint, () => chooseTheme(t.value, { announce: true }));
  }
  for (const d of ["comfortable", "compact"]) {
    act(`Density: ${d}`, "Appearance", async () => { state.settings.density = d; applyLook(state.settings); try { await window.vesra.settings.set({ density: d }); } catch {} });
  }
  for (const a of ["orange", "blue", "green", "violet", "rose"]) {
    act(`Accent: ${a}`, "Appearance", async () => { state.settings.accent = a; applyLook(state.settings); try { await window.vesra.settings.set({ accent: a }); } catch {} });
  }
  for (const [id, label] of [["general", "General and appearance"], ["ai", "AI and agents"], ["memory", "Memory bank"], ["projects", "Projects and workbenches"], ["terminal", "Terminal"], ["notifications", "Notifications and reminders"], ["safety", "Safety guard"], ["data", "Data and backups"], ["shortcuts", "Keyboard shortcuts"], ["extensions", "Extensions"], ["about", "Advanced and about"]]) {
    out.push({ kind: "Settings", label: `Settings: ${label}`, icon: "gear", hidden: true, run: async () => { await go({ projectId: null, view: "settings" })(); setTimeout(() => { const s = document.getElementById(`sx-${id}`); if (s) s.scrollIntoView(); }, 250); } });
  }
  return out;
}

function openPalette(seed = "") {
  const { box, finish } = openModal({ className: "cmdk", label: "Command palette" });
  const input = el("input", { className: "cmdk-input", type: "text", placeholder: "Type a command, a project, a task, or ask the Oracle", spellcheck: false, autocomplete: "off" });
  input.setAttribute("aria-label", "Command palette");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  const list = el("div", { className: "cmdk-list", role: "listbox" });
  const foot = el("div", { className: "cmdk-foot" },
    el("span", {}, kbd("\u2191", "\u2193"), " move"), el("span", {}, kbd("Enter"), " open"), el("span", {}, kbd("Esc"), " close"),
    el("span", { className: "grow" }), el("span", { textContent: "Pages and shortcuts are the same everywhere" }));
  box.append(el("div", { className: "cmdk-bar" }, el("span", { className: "cmdk-glyph", textContent: "\u2315" }), input), list, foot);
  const all = paletteEntries();
  let shown = [];
  let at = 0;

  const paint = () => {
    const q = input.value.trim();
    let rows;
    if (!q) rows = all.filter((e) => !e.hidden).slice(0, 30);
    else {
      rows = all.map((e) => ({ e, s: fuzzy(q, `${e.label} ${e.kind === "Project" || e.kind === "Task" ? "" : e.hint || ""}`) }))
        .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.e);
      rows.push({ kind: "Oracle", label: `Ask the Oracle: ${q}`, icon: "open", run: () => { $("search").value = q; state.query = q; state.view = "oracle"; return refresh(); } });
    }
    shown = rows;
    at = Math.min(at, rows.length - 1);
    list.textContent = "";
    let last = null;
    rows.forEach((e, i) => {
      if (!q && e.kind !== last) { list.append(el("div", { className: "cmdk-group", textContent: e.kind })); last = e.kind; }
      const row = el("div", { className: "cmdk-row" + (i === at ? " on" : ""), role: "option" });
      row.setAttribute("aria-selected", String(i === at));
      put(row, e.dot ? el("span", { className: "dot", style: `background:${safeColour(e.dot)}` }) : el("span", { className: "ico" }, e.icon ? homeIcon(e.icon) : null),
        el("span", { className: "cmdk-label", textContent: e.label }),
        e.hint ? el("span", { className: "cmdk-hint", textContent: e.hint }) : null,
        el("span", { className: "grow" }),
        q ? el("span", { className: "cmdk-kind", textContent: e.kind }) : null,
        e.keys ? kbd(...String(e.keys).split(" ")) : null);
      row.onmousemove = () => { if (at !== i) { at = i; mark(); } };
      row.onclick = () => choose(i);
      list.append(row);
    });
    if (!rows.length) list.append(el("div", { className: "cmdk-none", textContent: "Nothing matches." }));
  };
  const mark = () => {
    [...list.querySelectorAll(".cmdk-row")].forEach((r, i) => { r.classList.toggle("on", i === at); r.setAttribute("aria-selected", String(i === at)); });
    const on = list.querySelector(".cmdk-row.on");
    if (on) on.scrollIntoView({ block: "nearest" });
  };
  const choose = (i) => {
    const e = shown[i];
    if (!e) return;
    finish(null);
    Promise.resolve().then(() => e.run()).catch((error) => notifyError(error));
  };
  input.oninput = () => { at = 0; paint(); };
  input.onkeydown = (ev) => {
    if (ev.key === "ArrowDown") { ev.preventDefault(); at = Math.min(shown.length - 1, at + 1); mark(); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); at = Math.max(0, at - 1); mark(); }
    else if (ev.key === "Enter") { ev.preventDefault(); choose(at); }
  };
  input.value = seed;
  paint();
  requestAnimationFrame(() => input.focus());
}

// Shortcut sheet ---------------------------------------------------------------

const SHORTCUTS = [
  ["Everywhere", [
    [[MOD, "K"], "Command palette"], [["?"], "This sheet"], [[MOD, "F"], "Search and ask the Oracle"],
    [[MOD, "["], "Back"], [[MOD, "]"], "Forward"], [[MOD, ","], "Settings"], [[MOD, "\\"], "Show or hide the inspector"], [["Esc"], "Close, clear, or hide the window"],
  ]],
  ["Go to (press g, then)", [
    [["g", "h"], "Home"], [["g", "i"], "Needs you"], [["g", "r"], "Runs"], [["g", "a"], "All work"], [["g", "m"], "Memory"], [["g", "s"], "Settings"],
  ]],
  ["Lists of work", [
    [["j"], "Next row"], [["k"], "Previous row"], [["x"], "Tick or untick the row"], [["e"], "Open the row"], [["c"], "New item"], [["/"], "Search"], [[MOD, "B"], "Show or hide the sidebar"],
  ]],
  ["In a project", [
    [[MOD, "J"], "Flip between chat and terminal"], [[MOD, "Shift", "N"], "New AI session in the open project"], [["Enter"], "Open the focused row"], [["\u2191", "\u2193"], "Move through the sidebar"],
  ]],
  ["Memory console", [
    [["Click"], "Open a memory in the drawer"], [["Esc"], "Close the drawer"],
  ]],
];

function openShortcuts() {
  const { box, finish } = openModal({ className: "keys-sheet", label: "Keyboard shortcuts" });
  box.append(el("h3", { textContent: "Keyboard shortcuts" }));
  const grid = el("div", { className: "keys-grid" });
  for (const [title, rows] of SHORTCUTS) {
    const col = el("section", {}, el("h4", { textContent: title }));
    for (const [keys, what] of rows) col.append(el("div", { className: "keys-row" }, el("span", { textContent: what }), kbd(...keys)));
    grid.append(col);
  }
  const close = el("button", { className: "btn sm", type: "button", textContent: "Close" });
  close.onclick = () => finish(null);
  box.append(grid, el("div", { className: "ask-actions" }, close));
}

// Keys ---------------------------------------------------------------------------

const CHORDS = { h: "today", t: "today", i: "inbox", r: "runs", a: "new", m: "memory", s: "settings" };
let chordAt = 0;

/** Keeps the titlebar arrows honest after every navigation. */
function paintHistoryButtons() {
  $("tb-back").disabled = !state.history.length;
  $("tb-fwd").disabled = !(state.future || []).length;
}

function typing(target) {
  if (!target || !target.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable;
}

function installShellKeys() {
  $("tb-back").onclick = () => goBack();
  $("tb-fwd").onclick = () => goForward();
  $("search-key").textContent = `${MOD}${IS_MAC ? "" : " "}K`;
  $("search-key").onclick = () => openPalette();
  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (!dialogStack.some((d) => d.box && d.box.classList.contains("cmdk"))) openPalette();
      return;
    }
    if (mod && e.key === "]") { e.preventDefault(); goForward(); return; }
    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") { e.preventDefault(); if (!dialogStack.length) openSessionLauncher(); return; }
    if (mod && e.key === ",") { e.preventDefault(); navigate({ projectId: null, view: "settings", query: "" }); return; }
    if (mod || e.altKey || typing(e.target) || dialogStack.length) return;
    if (e.key === "?") { e.preventDefault(); openShortcuts(); return; }
    if (chordAt && Date.now() - chordAt < 1200 && CHORDS[e.key]) {
      e.preventDefault();
      chordAt = 0;
      navigate({ projectId: null, view: CHORDS[e.key], query: "" });
      return;
    }
    chordAt = e.key === "g" ? Date.now() : 0;
  });
}

// Project pulse --------------------------------------------------------------------

/** A progress ring: stroke-dasharray on a circle, drawn with SVG nodes only. */
function ring(fraction, label, sub) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const svg = mcSvg("svg", { viewBox: "0 0 64 64", class: "ring", role: "img", "aria-label": `${label}, ${Math.round(fraction * 100)} percent` },
    mcSvg("circle", { cx: 32, cy: 32, r, class: "ring-bg" }),
    mcSvg("circle", { cx: 32, cy: 32, r, class: "ring-fg", "stroke-dasharray": `${(c * Math.max(0, Math.min(1, fraction))).toFixed(1)} ${c.toFixed(1)}`, transform: "rotate(-90 32 32)" }));
  return el("div", { className: "ring-wrap" }, svg, el("div", { className: "ring-text" }, el("b", { textContent: label }), el("span", { textContent: sub })));
}

/**
 * The top of a project page: how far along it is, what its memory looks like and
 * which paths agents have worn into it. The memory half is optional, so a project
 * with the bank off simply gets the ring.
 */
async function paintProjectPulse(host, project, { open, done, overdue }) {
  const total = open + done;
  const band = el("section", { className: "pulse" });
  band.append(el("div", { className: "pulse-card" }, ring(total ? done / total : 0, `${done}/${total}`, "done"),
    el("div", { className: "pulse-note", textContent: overdue ? `${overdue} overdue` : open ? `${open} open` : "All clear" })));
  host.append(band);
  if (!window.vesra || !window.vesra.memory) return;
  try {
    const st = await window.vesra.memory.status();
    if (!st || !st.active) return;
    const o = await window.vesra.memory.overview();
    const mine = (o.by_project || {})[String(project.id)] || 0;
    const stale = o.stale_now || 0;
    if (!host.isConnected) return;
    const card = el("div", { className: "pulse-card clickable", tabIndex: 0, role: "button" },
      ring(o.total ? Math.min(1, mine / Math.max(1, o.total)) : 0, String(mine), "memories"),
      el("div", { className: "pulse-note", textContent: stale ? `${stale} stale in the bank` : "Bank is healthy" }));
    card.onclick = () => { if (typeof mem !== "undefined") { mem.tab = "items"; } navigate({ projectId: null, view: "memory", query: "" }); };
    card.onkeydown = (e) => { if (e.key === "Enter") card.click(); };
    band.append(card);
    let fps = [];
    try { fps = await window.vesra.memory.footprints.list({ project_id: String(project.id) }); } catch {}
    if (fps.length && host.isConnected) {
      const worn = fps.reduce((n, f) => n + f.worn_score, 0) / fps.length;
      const fc = el("div", { className: "pulse-card clickable", tabIndex: 0, role: "button" },
        ring(worn, String(fps.length), "footprints"),
        el("div", { className: "pulse-note", textContent: worn < 0.35 ? "Mostly overgrown" : worn < 0.7 ? "Fading" : "Well worn" }));
      fc.onclick = () => { if (typeof mem !== "undefined") { mem.tab = "footprints"; mem.fpProject = String(project.id); } navigate({ projectId: null, view: "memory", query: "" }); };
      fc.onkeydown = (e) => { if (e.key === "Enter") fc.click(); };
      band.append(fc);
    }
  } catch { /* the memory bank is off or unreadable; the ring alone is fine */ }
}
