// The right icon rail and its inspector, the slide-over drawers the task and
// note sheets open in, and the skeletons async pages show while they load.
// Loaded after shell-ui.js and before app.js, and used by app.js at call time,
// so it reaches the app's helpers (el, state, openTaskSheet) as globals.
// Nothing here builds markup from a string: every node is made with el() and
// text goes in through textContent.

const PL_STORE = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private storage costs a remembered layout, nothing worse */ } },
};

// Settings remembered under delphi.* keys by an earlier version came across with the
// data folder; they are copied to vesra.* once, here, before anything reads them.
// legacy: delphi, remove in 2.2
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key && key.startsWith("delphi.") && localStorage.getItem("vesra." + key.slice(7)) === null) {
      localStorage.setItem("vesra." + key.slice(7), localStorage.getItem(key));
    }
  }
} catch { /* no storage, no remembered layout */ }

const plIcon = (...paths) => mcSvg("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
  ...paths.map((d) => mcSvg("path", { d })));

const PL_ICONS = {
  panel: () => plIcon("M4 5h16v14H4z", "M15 5v14"),
  search: () => plIcon("M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M20 20l-4-4"),
  keys: () => plIcon("M3 7h18v10H3z", "M7 11h.01M11 11h.01M15 11h.01M8 14h8"),
  close: () => plIcon("M18 6L6 18M6 6l12 12"),
  open: () => plIcon("M14 4h6v6", "M20 4l-9 9", "M18 14v5H5V6h5"),
  dock: () => plIcon("M4 5h16v14H4z", "M13 5v14"),
  float: () => plIcon("M5 5h14v14H5z", "M9 9h6v6H9z"),
};

// Inspector -----------------------------------------------------------------

const insp = { open: PL_STORE.get("vesra.inspector.open", "0") === "1", sel: null, token: 0 };

function inspectorToggle(next = !insp.open) {
  insp.open = next;
  PL_STORE.set("vesra.inspector.open", next ? "1" : "0");
  paintRail();
  paintInspector();
  if (next) { const c = document.querySelector("#inspector .insp-close"); if (c && !insp.sel) c.focus({ preventScroll: true }); }
}

function inspectSelect(kind, id) {
  insp.sel = { kind, id: String(id) };
  if (!insp.open) { insp.open = true; PL_STORE.set("vesra.inspector.open", "1"); paintRail(); }
  paintInspector();
}

function paintRail() {
  const rail = document.getElementById("irail");
  if (!rail) return;
  rail.textContent = "";
  const btn = (icon, label, run, pressed = null) => {
    const b = el("button", { className: "irail-btn", type: "button", title: label }, icon());
    b.setAttribute("aria-label", label);
    if (pressed !== null) { b.setAttribute("aria-pressed", String(pressed)); b.classList.toggle("on", pressed); }
    b.onclick = run;
    return b;
  };
  const toggle = btn(PL_ICONS.panel, `${insp.open ? "Hide" : "Show"} the inspector (${MOD} \\)`, () => inspectorToggle(), insp.open);
  toggle.setAttribute("aria-controls", "inspector");
  toggle.setAttribute("aria-expanded", String(insp.open));
  toggle.dataset.act = "inspector";
  rail.append(toggle,
    btn(PL_ICONS.search, `Command palette (${MOD} K)`, () => openPalette()),
    el("span", { className: "grow" }),
    btn(PL_ICONS.keys, "Keyboard shortcuts (?)", () => openShortcuts()));
  document.body.classList.toggle("insp-open", insp.open);
}

const plWhen = (stamp) => (stamp ? `${spanWords(TIME.secondsSince(stamp))} ago` : "never");

function plKv(rows) {
  const dl = el("dl", { className: "insp-kv" });
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === "") continue;
    dl.append(el("dt", { textContent: k }), el("dd", {}, v));
  }
  return dl;
}

function plAction(label, run, cls = "") {
  const b = el("button", { className: `btn sm ${cls}`.trim(), type: "button", textContent: label });
  b.onclick = async () => { try { await run(); } catch (error) { notifyError(error); } };
  return b;
}

const plExcerpt = (text, n = 600) => {
  const t = String(text || "").trim();
  return t.length > n ? `${t.slice(0, n).trimEnd()}...` : t;
};

async function inspectorContent(sel) {
  if (sel.kind === "task") {
    const d = await window.vesra.tasks.detail(Number(sel.id));
    if (!d) return { empty: "That task is gone." };
    const t = d.task;
    const done = (d.subtasks || []).filter((s) => s.status === "done").length;
    const run = state.runs.find((r) => r.task_id === t.id && RUN_OPEN.includes(r.state));
    return {
      label: `Task ${t.id}`, title: t.title,
      chips: [el("span", { className: `insp-chip tone-${statusOf(t)}`, textContent: statusOf(t) }), el("span", { className: "insp-chip", textContent: `${t.priority} priority` }),
        t.due ? el("span", { className: "insp-chip" + (isOverdue(t) ? " late" : ""), textContent: `due ${t.due}` }) : null],
      body: [
        plKv([["Project", d.project ? d.project.name : "None"], ["Owner", t.owner], ["Parent", d.parent ? d.parent.title : null],
          ["Subtasks", (d.subtasks || []).length ? `${done} of ${d.subtasks.length} done` : null],
          ["Sheet entries", String((d.comments || []).length)], ["Agent", run ? (run.harness_label || run.harness) : null], ["Updated", plWhen(t.updated_at)]]),
        t.detail ? el("p", { className: "insp-text", textContent: plExcerpt(t.detail) }) : null,
      ],
      actions: [
        plAction("Open", () => openTaskSheet(t.id), "primary"),
        plAction(t.status === "done" ? "Reopen" : "Mark done", async () => { await window.vesra.tasks.update(t.id, { status: t.status === "done" ? "todo" : "done" }); await refresh(); paintInspector(); }),
      ],
    };
  }
  if (sel.kind === "note") {
    const n = (state.notes || []).find((x) => String(x.id) === sel.id);
    if (!n) return { empty: "That note is not in this view any more." };
    return {
      label: `Note ${n.id}`, title: n.title,
      chips: [el("span", { className: "insp-chip", textContent: n.kind || "note" }), n.pinned ? el("span", { className: "insp-chip", textContent: "pinned" }) : null],
      body: [plKv([["Project", typeof projectNameOf === "function" ? projectNameOf(n.project_id, "") : ""], ["Updated", plWhen(n.updated_at)], ["Length", `${(n.body || "").split(/\s+/).filter(Boolean).length} words`]]),
        n.body ? el("p", { className: "insp-text", textContent: plExcerpt(n.body) }) : null],
      actions: [plAction("Open", () => openNoteSheet(n), "primary")],
    };
  }
  if (sel.kind === "run") {
    const r = state.runs.find((x) => String(x.id) === sel.id);
    if (!r) return { empty: "That run has finished and moved on." };
    const since = r.started_at || r.created_at;
    return {
      label: `Run ${r.id}`, title: r.harness_label || r.harness,
      chips: [runStateChip(r)],
      body: [plKv([["Project", r.project_name], ["Task", r.task_id ? `#${r.task_id}` : null], ["Started", since ? plWhen(since) : null],
        ["Cost", runCost(r)], ["Workbench", r.workbench && r.workbench.branch ? r.workbench.branch : null]]),
        r.last_activity ? el("p", { className: "insp-text", textContent: plExcerpt(r.last_activity, 300) }) : null],
      actions: [
        r.task_id ? plAction("Open Sheet", () => openRunSheet(r), "primary") : null,
        RUN_OPEN.includes(r.state) && r.state === "running" ? plAction("Stop", () => stopRun(r), "danger") : null,
      ],
    };
  }
  if (sel.kind === "memory") {
    const d = await window.vesra.memory.detail(sel.id);
    const it = d.item;
    return {
      label: "Memory", title: String(it.content || "").split("\n")[0].slice(0, 140),
      chips: [el("span", { className: "insp-chip", textContent: it.type }), el("span", { className: "insp-chip" + (d.live && d.live.stale ? " late" : ""), textContent: d.live && d.live.stale ? "stale" : it.status })],
      body: [plKv([["Project", mcProject(it.project_id)], ["Agent", it.agent], ["Confidence", it.confidence == null ? null : Number(it.confidence).toFixed(2)], ["Added", mcAgo(it.created_at)]]),
        el("p", { className: "insp-text", textContent: plExcerpt(it.content) })],
      actions: [plAction("Open", () => openMemoryItem(it.id, null), "primary")],
    };
  }
  return { empty: "Nothing to show for that." };
}

async function paintInspector() {
  const panel = document.getElementById("inspector");
  if (!panel) return;
  panel.hidden = !insp.open;
  document.body.classList.toggle("insp-open", insp.open);
  if (!insp.open) return;
  const mine = ++insp.token;
  const head = el("header", { className: "insp-head" }, el("h2", { textContent: "Inspector" }), el("span", { className: "grow" }));
  const close = el("button", { className: "icon-btn insp-close", type: "button", title: "Hide the inspector" }, PL_ICONS.close());
  close.setAttribute("aria-label", "Hide the inspector");
  close.onclick = () => { inspectorToggle(false); const t = document.querySelector("#irail [data-act=inspector]"); if (t) t.focus({ preventScroll: true }); };
  head.append(close);
  const body = el("div", { className: "insp-body" });
  panel.textContent = "";
  panel.append(head, body);
  if (!insp.sel) {
    body.append(inspectorEmpty());
    return;
  }
  body.append(el("div", { className: "skel-page insp-skel" }, el("i"), el("i"), el("i")));
  let c;
  try { c = await inspectorContent(insp.sel); } catch (error) { c = { empty: `Could not load it: ${error.message || error}` }; }
  if (mine !== insp.token) return;
  body.textContent = "";
  if (c.empty) { body.append(inspectorEmpty(c.empty)); return; }
  put(body, el("div", { className: "insp-kind", textContent: c.label }), el("h3", { className: "insp-title", textContent: c.title }),
    el("div", { className: "insp-chips" }, ...c.chips.filter(Boolean)), ...c.body, el("div", { className: "insp-actions" }, ...c.actions.filter(Boolean)));
  markInspected();
}

function inspectorEmpty(text = "Select a task, note, run or memory to see its details here. Press Enter on a row, or click it. Double click opens it in full.") {
  return el("div", { className: "insp-empty" }, el("p", { textContent: text }));
}

/** Highlights the inspected row after any repaint of the page. */
function markInspected() {
  for (const n of document.querySelectorAll(".inspected")) n.classList.remove("inspected");
  if (!insp.open || !insp.sel) return;
  const key = `${insp.sel.kind}:${insp.sel.id}`;
  for (const n of document.querySelectorAll("[data-inspect]")) if (n.dataset.inspect === key) n.classList.add("inspected");
}

const PL_INTERACTIVE = "button, a, input, select, textarea, summary, label, [contenteditable], [role=menuitem], [role=checkbox], .ts-ring, .check";

function plSelectFrom(node) {
  const [kind, ...rest] = node.dataset.inspect.split(":");
  inspectSelect(kind, rest.join(":"));
}

function plOpenFrom(node) {
  const [kind, ...rest] = node.dataset.inspect.split(":");
  const id = rest.join(":");
  if (kind === "task") return openTaskSheet(Number(id));
  if (kind === "note") { const n = (state.notes || []).find((x) => String(x.id) === id); if (n) return openNoteSheet(n); }
  if (kind === "run") { const r = state.runs.find((x) => String(x.id) === id); if (r) return openRunSheet(r); }
  if (kind === "memory") return openMemoryItem(id, null);
}

function installInspector() {
  paintRail();
  paintInspector();
  // Captured, and only while the panel is open: a click on a row then selects it
  // for the inspector instead of opening its sheet. Closed, rows behave as ever.
  document.addEventListener("click", (e) => {
    if (!insp.open || !e.target.closest) return;
    const row = e.target.closest("[data-inspect]");
    if (!row || e.target.closest(".overlay, .mc-drawer, #inspector")) return;
    const inner = e.target.closest(PL_INTERACTIVE);
    if (inner && row.contains(inner) && inner !== row) return;
    e.preventDefault();
    e.stopPropagation();
    plSelectFrom(row);
  }, true);
  document.addEventListener("dblclick", (e) => {
    if (!insp.open || !e.target.closest) return;
    const row = e.target.closest("[data-inspect]");
    if (!row || e.target.closest(".overlay, .mc-drawer, #inspector")) return;
    const inner = e.target.closest(PL_INTERACTIVE);
    if (inner && row.contains(inner) && inner !== row) return;
    plOpenFrom(row);
  }, true);
  document.addEventListener("keydown", (e) => {
    if (insp.open && e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && e.target.dataset && e.target.dataset.inspect && !dialogStack.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      plSelectFrom(e.target);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "\\" && !e.altKey) { e.preventDefault(); inspectorToggle(); }
  }, true);
  const main = document.querySelector(".main");
  let queued = false;
  new MutationObserver(() => {
    if (queued || !insp.open) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; markInspected(); });
  }).observe(main, { childList: true, subtree: true });
}

// Slide-over drawers --------------------------------------------------------

const plDrawers = new Set();

const sheetStyle = () => (PL_STORE.get("vesra.sheets.style", "drawer") === "modal" ? "modal" : "drawer");

function setSheetStyle(style) {
  PL_STORE.set("vesra.sheets.style", style);
  for (const d of plDrawers) d.apply();
}

const plFocusable = (root) => [...root.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")]
  .filter((n) => n.offsetParent !== null || n === document.activeElement);

/**
 * Presents a sheet's overlay as a panel sliding in from the right, or as the
 * centred sheet it always was, whichever the person last chose. The sheet keeps
 * its own Escape and close handling; this adds what a drawer needs on top: the
 * page behind goes inert so Tab cannot wander into it, Tab wraps inside, focus
 * lands in the sheet, and goes back to what opened it when the overlay goes.
 */
function asDrawer(overlay, { kind = "sheet" } = {}) {
  const sheet = overlay.firstElementChild;
  if (!sheet) return;
  const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const grip = el("button", { className: "drawer-grip", type: "button" });
  const entry = {
    apply() {
      const drawer = sheetStyle() === "drawer";
      overlay.classList.toggle("drawer", drawer);
      overlay.dataset.kind = kind;
      grip.textContent = "";
      grip.append((drawer ? PL_ICONS.float : PL_ICONS.dock)());
      const label = drawer ? "Show centred instead of as a side panel" : "Show as a side panel";
      grip.title = label;
      grip.setAttribute("aria-label", label);
    },
  };
  grip.onclick = () => { setSheetStyle(sheetStyle() === "drawer" ? "modal" : "drawer"); grip.focus({ preventScroll: true }); };
  // The sheet paints its header after it is attached, so the grip settles beside Close a frame later.
  const place = () => {
    const closer = sheet.querySelector('.icon-btn[title^="Close"], .icon-btn[aria-label^="Close"]');
    if (closer && closer.parentElement && grip.nextElementSibling !== closer) { grip.classList.add("icon-btn", "inline"); closer.before(grip); }
    // A drawer reaches the top edge, so the window buttons ride in its header instead of being covered.
    if (closer && closer.parentElement && !sheet.querySelector(".wc-in") && typeof chromeDrawerButtons === "function") {
      const wc = chromeDrawerButtons();
      if (wc) { closer.after(wc); sheet.classList.add("has-wc"); }
    }
  };
  sheet.append(grip);
  place();
  requestAnimationFrame(place);
  entry.apply();
  plDrawers.add(entry);
  for (const n of document.querySelectorAll(".titlebar, .body")) n.inert = true;
  sheet.tabIndex = -1;
  overlay.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const items = plFocusable(sheet);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (!sheet.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  requestAnimationFrame(() => { if (!sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true }); });
  const watch = new MutationObserver(() => {
    if (overlay.isConnected) return;
    watch.disconnect();
    plDrawers.delete(entry);
    if (!plDrawers.size) for (const n of document.querySelectorAll(".titlebar, .body")) n.inert = false;
    if (opener && opener.isConnected && !document.querySelector(".overlay") && typeof opener.focus === "function") opener.focus({ preventScroll: true });
  });
  watch.observe(document.body, { childList: true });
}

// Skeletons -----------------------------------------------------------------

/** Placeholder blocks for a page that is still loading. They fade in late, so a fast load never flashes them. */
function plSkeleton(shape = "rows") {
  const kids = shape === "memory" ? [["stat", 4], ["row", 5]] : shape === "runs" ? [["bar", 1], ["row", 3], ["row", 2]] : [["row", 4]];
  const page = el("div", { className: `skel-page ${shape}`, role: "status" });
  page.setAttribute("aria-label", "Loading");
  for (const [type, n] of kids) {
    const group = el("div", { className: `skel-group ${type}` });
    for (let i = 0; i < n; i++) group.append(el("i"));
    page.append(group);
  }
  return page;
}
