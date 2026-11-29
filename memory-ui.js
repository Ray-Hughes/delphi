// The Memory page: a console over the memory bank (memory/console.js, through
// window.vesra.memory). Loaded before app.js and only called from it, so the
// helpers it borrows (el, notify, openModal, projectNameOf) are read at call time.
//
// Nothing here builds markup from the bank's text: every string goes through
// el() as text. A forget is only sent after the person confirmed it in the
// dialog below, and the profile and redaction phrases are typed by the person
// and checked again in the main process.

const mem = {
  tab: "overview",
  filters: { q: "", type: "", status: "", agent: "", project_id: "", sensitivity: "", sort: "created", dir: "desc", pinned: false },
  limit: 100,
  selected: new Set(),
  graphMode: "bank",
  graphProject: "",
  graphFocus: null,
  jobFilter: "",
  audit: { agent: "", action: "", project: "", from: "", to: "" },
  fpProject: "",
  last: {},
};

const MEM_TABS = [
  ["overview", "Overview"], ["items", "Items"], ["graph", "Graph"], ["processes", "Processes"],
  ["audit", "Audit"], ["footprints", "Footprints"], ["admin", "Super-admin"],
];

const MC = () => window.vesra.memory;
// The preload puts footprints beside memory, not inside it.
const FP = () => window.vesra.footprints;
const mcAgo = (iso) => {
  const t = Date.parse(iso || "");
  if (!t) return "never";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const mcDay = (iso) => (iso ? String(iso).slice(0, 10) : "none");
const mcBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const mcProject = (id) => (id === null || id === undefined || id === "none" ? "No project" : (typeof projectNameOf === "function" ? projectNameOf(Number(id) || id, `Project ${id}`) : `Project ${id}`));
const mcSvg = (tag, attrs = {}, ...kids) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const k of kids) if (k) node.append(k);
  return node;
};
const mcSafe = async (fn) => {
  try { return await fn(); } catch (error) { notifyError(error); return undefined; }
};

const mcChip = (text, tone = "") => el("span", { className: `mc-chip ${tone}`.trim(), textContent: text });
const mcStatusTone = { active: "ok", stale: "warn", superseded: "mute", deleted: "bad" };

function mcCard(title, hint, ...kids) {
  return el("section", { className: "mc-card" },
    el("header", {}, el("h3", { textContent: title }), hint ? el("span", { className: "mc-hint", textContent: hint }) : null),
    ...kids);
}

function mcKv(rows) {
  const dl = el("dl", { className: "mc-kv" });
  for (const [k, v] of rows) dl.append(el("dt", { textContent: k }), el("dd", {}, v));
  return dl;
}

function mcBars(counts, { label = (k) => k, onPick = null } = {}) {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  const box = el("div", { className: "mc-bars" });
  if (!entries.length) box.append(el("div", { className: "mc-empty", textContent: "Nothing yet." }));
  for (const [k, n] of entries) {
    const row = el("div", { className: "mc-bar" + (onPick ? " pick" : "") });
    row.append(el("span", { className: "l", textContent: label(k), title: label(k) }),
      el("span", { className: "t" }, el("i", { style: `width:${Math.max(3, (n / max) * 100)}%` })),
      el("b", { textContent: String(n) }));
    if (onPick) { row.tabIndex = 0; row.onclick = () => onPick(k); row.onkeydown = (e) => { if (e.key === "Enter") onPick(k); }; }
    box.append(row);
  }
  return box;
}

function mcSelect(options, value, onChange, { label } = {}) {
  const s = el("select", { className: "field mc-sel" });
  if (label) s.setAttribute("aria-label", label);
  for (const [v, t] of options) s.append(el("option", { value: v, textContent: t }));
  s.value = value;
  s.onchange = () => onChange(s.value);
  return s;
}

/** A panel that slides in from the right over the page, closed by Escape or the scrim. */
function mcDrawer(title, sub) {
  const scrim = el("div", { className: "mc-scrim" });
  const panel = el("aside", { className: "mc-drawer", role: "dialog" });
  panel.setAttribute("aria-label", title);
  const close = () => { document.removeEventListener("keydown", key, true); scrim.remove(); panel.remove(); };
  const key = (e) => {
    if (dialogStack.length) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  };
  const x = el("button", { className: "btn sm", type: "button", textContent: "Close" });
  x.onclick = close;
  const body = el("div", { className: "mc-drawer-body" });
  panel.append(el("header", {}, el("div", {}, el("h3", { textContent: title }), sub ? el("div", { className: "mc-hint", textContent: sub }) : null), x, chromeDrawerButtons()), body);
  scrim.onclick = close;
  document.addEventListener("keydown", key, true);
  document.body.append(scrim, panel);
  requestAnimationFrame(() => { scrim.classList.add("on"); panel.classList.add("on"); });
  x.focus();
  return { body, close, panel };
}

/**
 * A confirmation. With `typed`, the confirm button stays off until that exact
 * phrase is in the field, and the typed text is what resolves, so it can be
 * handed on for checking. Without it, resolves true. Null on cancel.
 */
function mcConfirm({ title, message, confirm = "Confirm", danger = false, typed = null, detail = null }) {
  const { box, finish, promise } = openModal({ className: "mc-confirm", label: title });
  box.append(el("h3", { textContent: title }), el("p", { textContent: message }));
  if (detail) box.append(detail);
  let input = null;
  const go = el("button", { className: "btn " + (danger ? "danger" : "primary"), type: "button", textContent: confirm });
  if (typed) {
    box.append(el("p", { className: "mc-hint" }, "Type ", el("code", { textContent: typed }), " to confirm."));
    input = el("input", { className: "field mono-in", type: "text", spellcheck: false, autocomplete: "off" });
    input.setAttribute("aria-label", "Confirmation phrase");
    input.oninput = () => { go.disabled = input.value !== typed; };
    input.onkeydown = (e) => { if (e.key === "Enter" && !go.disabled) { e.preventDefault(); go.click(); } };
    go.disabled = true;
    box.append(input);
  }
  const cancel = el("button", { className: "btn", type: "button", textContent: "Cancel" });
  cancel.onclick = () => finish(null);
  go.onclick = () => finish(typed ? input.value : true);
  box.append(el("div", { className: "ask-actions" }, cancel, go));
  (input || cancel).focus();
  return promise;
}

const mcApproveForget = (count, preview) => mcConfirm({
  title: `Forget ${count === 1 ? "this memory" : `${count} memories`}?`,
  message: "This deletes it for good: its text, anchors, provenance, feedback and vectors. Agents will never see it again. By confirming you are approving this deletion yourself.",
  confirm: "Forget", danger: true,
  detail: preview ? el("blockquote", { className: "mc-quote", textContent: preview }) : null,
});

async function renderMemoryConsole(root) {
  const status = await MC().status();
  if (!status.active) return renderMemoryInactive(root, status);
  const page = el("div", { className: "mc-page" });
  const tabs = el("nav", { className: "mc-tabs", role: "tablist" });
  const body = el("div", { className: "mc-body" });
  const paint = async () => {
    renderSidebar();
    for (const t of tabs.children) t.setAttribute("aria-selected", String(t.dataset.tab === mem.tab));
    body.textContent = "";
    body.append(el("div", { className: "mc-skeleton" }, el("i"), el("i"), el("i")));
    const next = el("div", { className: "mc-pane" });
    try { await TAB_PAINT[mem.tab](next, paint); }
    catch (error) { next.append(el("div", { className: "mc-error" }, el("strong", { textContent: "This tab failed to load" }), String(error.message || error))); }
    body.textContent = "";
    body.append(next);
  };
  for (const [key, label] of MEM_TABS) {
    const b = el("button", { className: "mc-tab", type: "button", role: "tab", textContent: label });
    b.dataset.tab = key;
    b.onclick = () => { mem.tab = key; paint(); };
    tabs.append(b);
  }
  tabs.append(el("span", { className: "grow" }), el("span", { className: "mc-path", title: status.dir, textContent: status.dir }));
  page.append(tabs, body);
  root.append(page);
  await paint();
}

function renderMemoryInactive(root, status) {
  const make = el("button", { className: "btn primary", type: "button", textContent: "Create the memory bank" });
  make.onclick = async () => {
    make.disabled = true;
    await mcSafe(() => MC().init());
    render();
  };
  root.append(el("div", { className: "mc-page" },
    el("div", { className: "mc-hero" },
      el("h2", { textContent: "No memory bank here yet" }),
      el("p", { textContent: "The memory bank is where agents keep what they learn about your projects, with where it came from and when it goes stale. Nothing is created until you ask, and everything stays in a folder on this machine." }),
      el("code", { textContent: status.dir }),
      el("div", { className: "mc-actions" }, make)),
    mcCard("Meanwhile: the map of your notes and tasks", "this works without a bank", el("div", { id: "mc-mindmap" }))));
  renderMindMap($("mc-mindmap"));
}

// Overview --------------------------------------------------------------------

async function paintOverview(pane, repaint) {
  const o = await MC().overview();
  mem.last.overview = o;
  const tile = (n, label, tone, go) => {
    const t = el("button", { className: `mc-tile ${tone || ""}`.trim(), type: "button" }, el("b", { textContent: String(n) }), el("span", { textContent: label }));
    if (go) t.onclick = go;
    return t;
  };
  const jump = (filters) => () => { Object.assign(mem.filters, { type: "", status: "", agent: "", project_id: "", sensitivity: "", pinned: false, q: "" }, filters); mem.tab = "items"; repaint(); };
  pane.append(el("div", { className: "mc-tiles" },
    tile(o.total, "memories", "", jump({})),
    tile(o.by_status.active || 0, "active", "ok", jump({ status: "active" })),
    tile(o.stale_now, "stale right now", o.stale_now ? "warn" : "", jump({ status: "stale" })),
    tile(o.superseded, "superseded", "", jump({ status: "superseded" })),
    tile(o.private, "private", "", jump({ sensitivity: "private" })),
    tile(o.pinned, "pinned", "", jump({ pinned: true }))));

  const health = el("div", { className: "mc-health" });
  for (const h of o.health) health.append(el("div", {}, el("span", { className: "dot " + (h.ok ? "ok" : "bad") }), el("b", { textContent: h.name }), el("span", { className: "mc-hint", textContent: h.detail })));
  const enc = el("span", { className: "mc-hint", textContent: "not checked" });
  const encBtn = el("button", { className: "btn sm", type: "button", textContent: "Check" });
  encBtn.onclick = async () => {
    encBtn.disabled = true;
    enc.textContent = "checking...";
    const r = await mcSafe(() => MC().encryption());
    enc.textContent = r ? `${r.status.replace("_", " ")}: ${r.detail}` : "failed";
    encBtn.disabled = false;
  };

  const grid = el("div", { className: "mc-grid" });
  grid.append(
    mcCard("By type", "click to browse", mcBars(o.by_type, { onPick: (k) => jump({ type: k })() })),
    mcCard("By status", "", mcBars(o.by_status, { onPick: (k) => jump({ status: k })() })),
    mcCard("By agent", "", mcBars(o.by_agent, { onPick: (k) => jump({ agent: k })() })),
    mcCard("By project", "", mcBars(o.by_project, { label: mcProject, onPick: (k) => jump({ project_id: k === "none" ? "" : k })() })),
    mcCard("Profile and policy", "set in vesra.toml; changed under Super-admin", mcKv([
      ["Profile", mcChip(o.profile === "va_protected" ? "VA protected" : "Standard", o.profile === "va_protected" ? "ok" : "")],
      ["Redaction", mcChip(o.redaction + (o.redaction_locked ? " (locked)" : ""))],
      ["Search mode", o.search_mode],
      ["Curation", `${o.curation.mode}, consolidation ${o.curation.consolidation}`],
      ["Decay", `half-life ${o.decay.half_life_days} days, stale below ${o.decay.stale_below}`],
      ["Audit", o.audit_enabled ? `on, kept ${o.audit_retention_days} days` : "off"],
      ["Encryption", el("span", {}, enc, " ", encBtn)],
    ])),
    mcCard("Bundle", "", mcKv([
      ["Folder", el("code", { className: "wrap", textContent: o.bundle.dir })],
      ["Size", mcBytes(o.bundle.bytes)],
      ["Bundle id", el("code", { textContent: String(o.bundle.id || "").slice(0, 13) })],
      ["Created", mcAgo(o.bundle.created_at)],
      ["Last consolidation", o.last_consolidate ? mcAgo(o.last_consolidate) : "never"],
    ])),
    mcCard("Health", "", health),
    mcCard("Curation queue", "open Processes to work it", mcKv([
      ["Pending", String(o.jobs.pending)], ["Claimed", String(o.jobs.claimed)],
      ["Done", String(o.jobs.done)], ["Failed", String(o.jobs.failed)],
    ])));
  pane.append(grid);
}

// Items -----------------------------------------------------------------------

async function paintItems(pane, repaint) {
  const f = mem.filters;
  const o = mem.last.overview || await MC().overview();
  mem.last.overview = o;
  const bar = el("div", { className: "mc-toolbar" });
  const q = el("input", { className: "field mc-q", type: "search", placeholder: "Search the text or paste an id", value: f.q });
  q.setAttribute("aria-label", "Search memories");
  let timer = null;
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { f.q = q.value; mem.limit = 100; reload(); }, 220); };
  const ch = (key) => (v) => { f[key] = v; mem.limit = 100; reload(); };
  const opts = (all, items) => [["", all], ...items.map((x) => [x, x])];
  bar.append(q,
    mcSelect(opts("Any type", ["fact", "decision", "convention", "code_note", "summary", "episode"]), f.type, ch("type"), { label: "Type" }),
    mcSelect(opts("Any status", ["active", "stale", "superseded"]), f.status, ch("status"), { label: "Status" }),
    mcSelect(opts("Any agent", Object.keys(o.by_agent)), f.agent, ch("agent"), { label: "Agent" }),
    mcSelect([["", "Any project"], ...Object.keys(o.by_project).filter((k) => k !== "none").map((k) => [k, mcProject(k)])], f.project_id, ch("project_id"), { label: "Project" }),
    mcSelect([["", "Any visibility"], ["normal", "normal"], ["private", "private"]], f.sensitivity, ch("sensitivity"), { label: "Visibility" }),
    mcSelect([["created", "Newest"], ["confidence", "Confidence"], ["verified", "Last verified"], ["type", "Type"], ["agent", "Agent"]], f.sort, ch("sort"), { label: "Sort" }));
  const dirBtn = el("button", { className: "btn sm", type: "button", textContent: f.dir === "desc" ? "Desc" : "Asc", title: "Reverse the order" });
  dirBtn.onclick = () => { f.dir = f.dir === "desc" ? "asc" : "desc"; reload(); };
  const pin = el("button", { className: "chipf", type: "button", textContent: "Pinned only" });
  pin.setAttribute("aria-pressed", String(f.pinned));
  pin.onclick = () => { f.pinned = !f.pinned; reload(); };
  bar.append(dirBtn, pin);
  const bulk = el("div", { className: "mc-bulk" });
  const list = el("div", { className: "mc-table" });
  const foot = el("div", { className: "mc-foot" });
  pane.append(bar, bulk, list, foot);

  const paintBulk = () => {
    bulk.textContent = "";
    bulk.hidden = !mem.selected.size;
    if (bulk.hidden) return;
    const ids = [...mem.selected];
    bulk.append(el("b", { textContent: `${ids.length} selected` }));
    const act = (label, action, cls = "") => {
      const b = el("button", { className: `btn sm ${cls}`.trim(), type: "button", textContent: label });
      b.onclick = async () => {
        let approved;
        if (action === "forget") { approved = await mcApproveForget(ids.length); if (!approved) return; }
        const r = await mcSafe(() => MC().bulk({ action, ids, approved_by_user: approved === true }));
        if (r) { notify(`${label}: ${action === "forget" ? `${r.removed} removed` : `${r.count} done`}`); if (action === "forget") mem.selected.clear(); mem.last.overview = null; reload(); }
      };
      return b;
    };
    bulk.append(act("Verify", "verify"), act("Pin", "pin"), act("Unpin", "unpin"), act("Mark private", "private"), act("Mark normal", "normal"), act("Forget", "forget", "danger"));
    const clear = el("button", { className: "btn sm", type: "button", textContent: "Clear" });
    clear.onclick = () => { mem.selected.clear(); reload(); };
    bulk.append(clear);
  };

  async function reload() {
    const r = await mcSafe(() => MC().list({ ...f, limit: mem.limit }));
    if (!r) return;
    for (const id of [...mem.selected]) if (!r.rows.some((x) => x.id === id)) mem.selected.delete(id);
    list.textContent = "";
    pin.setAttribute("aria-pressed", String(f.pinned));
    dirBtn.textContent = f.dir === "desc" ? "Desc" : "Asc";
    const head = el("div", { className: "mc-row head" });
    const all = el("input", { type: "checkbox", checked: r.rows.length > 0 && r.rows.every((x) => mem.selected.has(x.id)) });
    all.setAttribute("aria-label", "Select every row shown");
    all.onchange = () => { for (const x of r.rows) (all.checked ? mem.selected.add(x.id) : mem.selected.delete(x.id)); reload(); };
    head.append(all, el("span", { textContent: "Memory" }), el("span", { textContent: "Project" }), el("span", { textContent: "Agent" }), el("span", { textContent: "Confidence" }), el("span", { textContent: "Added" }));
    list.append(head);
    if (!r.rows.length) list.append(el("div", { className: "mc-empty big", textContent: "No memory matches these filters." }));
    for (const it of r.rows) {
      const row = el("div", { className: "mc-row" + (it.status !== "active" ? ` ${it.status}` : ""), tabIndex: 0, role: "button" });
      row.dataset.inspect = `memory:${it.id}`;
      const cb = el("input", { type: "checkbox", checked: mem.selected.has(it.id) });
      cb.setAttribute("aria-label", "Select");
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => { (cb.checked ? mem.selected.add(it.id) : mem.selected.delete(it.id)); paintBulk(); };
      const main = el("span", { className: "m" },
        el("span", { className: "tx", textContent: it.content.split("\n")[0] }),
        el("span", { className: "meta" }, mcChip(it.type), mcChip(it.status, mcStatusTone[it.status] || ""),
          it.sensitivity === "private" ? mcChip("private", "warn") : null, it.pinned ? mcChip("pinned", "acc") : null,
          it.valid_until ? mcChip(`until ${mcDay(it.valid_until)}`) : null));
      const conf = el("span", { className: "conf", title: String(it.confidence) }, el("i", { style: `width:${Math.round((it.confidence ?? 0) * 100)}%` }));
      row.append(cb, main, el("span", { className: "dim", textContent: mcProject(it.project_id) }), el("span", { className: "dim", textContent: it.agent || "none" }), conf, el("span", { className: "dim", textContent: mcAgo(it.created_at) }));
      const open = () => openMemoryItem(it.id, () => { mem.last.overview = null; reload(); });
      row.onclick = open;
      row.onkeydown = (e) => { if (e.key === "Enter") open(); };
      list.append(row);
    }
    foot.textContent = "";
    foot.append(el("span", { className: "mc-hint", textContent: `Showing ${r.rows.length} of ${r.total}` }));
    if (r.rows.length < r.total) {
      const more = el("button", { className: "btn sm", type: "button", textContent: "Show more" });
      more.onclick = () => { mem.limit += 100; reload(); };
      foot.append(more);
    }
    paintBulk();
  }
  await reload();
}

async function openMemoryItem(id, changed) {
  const drawer = mcDrawer("Memory", id);
  const paintDetail = async (nextId) => {
    drawer.body.textContent = "";
    drawer.body.append(el("div", { className: "mc-skeleton" }, el("i"), el("i")));
    let d;
    try { d = await MC().detail(nextId); } catch (error) { drawer.body.textContent = ""; drawer.body.append(el("div", { className: "mc-error", textContent: String(error.message || error) })); return; }
    const it = d.item;
    const b = drawer.body;
    b.textContent = "";
    const reload = async () => { await paintDetail(it.id); if (changed) changed(); };

    b.append(el("div", { className: "mc-meta" }, mcChip(it.type), mcChip(it.status, mcStatusTone[it.status] || ""), it.sensitivity === "private" ? mcChip("private", "warn") : null,
      it.pinned ? mcChip("pinned", "acc") : null, mcChip(it.modality), el("code", { textContent: it.id })));
    b.append(el("pre", { className: "mc-content", textContent: it.content }));

    const live = el("div", { className: "mc-live " + (d.live.stale ? "stale" : "fresh") },
      el("b", { textContent: d.live.stale ? "Stale" : "Fresh" }),
      el("span", { textContent: d.live.stale ? d.live.stale : `Confidence now ${d.live.confidence.toFixed(2)}. Nothing it depends on has changed.` }));
    b.append(live);

    // Actions
    const actions = el("div", { className: "mc-actions" });
    const verify = el("button", { className: "btn sm", type: "button", textContent: "Verify now" });
    verify.onclick = async () => { verify.disabled = true; const r = await mcSafe(() => MC().verify({ item_id: it.id })); if (r) notify(`Verified: ${r.items[0].result}${r.items[0].reasons.length ? ` (${r.items[0].reasons[0]})` : ""}`); await reload(); };
    const pinBtn = el("button", { className: "btn sm", type: "button", textContent: it.pinned ? "Unpin" : "Pin" });
    pinBtn.onclick = async () => { await mcSafe(() => MC().edit({ item_id: it.id, pinned: !it.pinned })); await reload(); };
    const priv = el("button", { className: "btn sm", type: "button", textContent: it.sensitivity === "private" ? "Make normal" : "Make private" });
    priv.onclick = async () => { await mcSafe(() => MC().edit({ item_id: it.id, sensitivity: it.sensitivity === "private" ? "normal" : "private" })); await reload(); };
    const forget = el("button", { className: "btn sm danger", type: "button", textContent: "Forget" });
    forget.onclick = async () => {
      if (!await mcApproveForget(1, it.content.slice(0, 240))) return;
      const r = await mcSafe(() => MC().forget({ ids: [it.id], hard: true, approved_by_user: true }));
      if (r) { notify("Forgotten."); drawer.close(); if (changed) changed(); }
    };
    const readOnly = it.status === "superseded" || it.status === "deleted";
    actions.append(verify, pinBtn, priv, forget);
    b.append(actions);

    // Edit
    const edit = el("details", { className: "mc-edit" }, el("summary", { textContent: "Edit" }));
    if (!readOnly) {
      const ta = el("textarea", { className: "field", rows: 5, value: it.content });
      ta.setAttribute("aria-label", "Improved text");
      const why = el("input", { className: "field", type: "text", placeholder: "Why is this better? (recorded as provenance)" });
      const save = el("button", { className: "btn sm primary", type: "button", textContent: "Save as a new version" });
      save.onclick = async () => {
        save.disabled = true;
        const r = await mcSafe(() => MC().improve({ item_id: it.id, new_content: ta.value, reason: why.value }));
        if (r) { notify("Saved. The old text is kept as history."); await paintDetail(r.id); if (changed) changed(); } else save.disabled = false;
      };
      edit.append(el("p", { className: "mc-hint", textContent: "An edit never overwrites: it makes a new version, redacted the same way as anything agents write, and the old one stays in the history below." }), ta, why, el("div", { className: "mc-actions" }, save));
    }
    const range = el("input", { type: "range", min: 0, max: 1, step: 0.05, value: it.confidence ?? 0.7 });
    const rv = el("b", { textContent: Number(it.confidence ?? 0.7).toFixed(2) });
    range.oninput = () => { rv.textContent = Number(range.value).toFixed(2); };
    const saveC = el("button", { className: "btn sm", type: "button", textContent: "Set confidence" });
    saveC.onclick = async () => { await mcSafe(() => MC().edit({ item_id: it.id, confidence: Number(range.value) })); await reload(); };
    const until = el("input", { className: "field", type: "date", value: it.valid_until ? it.valid_until.slice(0, 10) : "" });
    const saveU = el("button", { className: "btn sm", type: "button", textContent: "Set valid until" });
    saveU.onclick = async () => { await mcSafe(() => MC().edit({ item_id: it.id, valid_until: until.value || null })); await reload(); };
    edit.append(el("div", { className: "mc-form" }, el("label", {}, "Confidence ", rv), range, saveC),
      el("div", { className: "mc-form" }, el("label", { textContent: "Valid until (empty clears it)" }), until, saveU));
    b.append(edit);

    // Anchors
    const sec = (title, ...kids) => b.append(el("section", { className: "mc-sec" }, el("h4", { textContent: title }), ...kids));
    sec(`Anchors (${d.anchors.length})`, d.anchors.length ? el("div", { className: "mc-list" }, d.anchors.map((a) => el("div", { className: "mc-li" },
      el("span", { className: "dot " + (a.state === "stale" ? "bad" : "ok") }), el("b", { textContent: a.kind }), el("code", { textContent: a.target }),
      el("span", { className: "mc-hint", textContent: a.state === "stale" ? (a.reason || "changed") : a.state || "ok" })))) : el("div", { className: "mc-empty", textContent: "No anchors: nothing it says can go out of date by itself, only by age." }));
    sec("Provenance", d.provenance.length ? el("div", { className: "mc-list" }, d.provenance.map((p) => el("div", { className: "mc-li" }, el("b", { textContent: p.source || "unknown" }), el("span", { className: "mc-hint", textContent: p.source_ref || "" }), el("span", { className: "mc-hint r", textContent: mcAgo(p.captured_at) })))) : el("div", { className: "mc-empty", textContent: "None recorded." }));
    const tally = {};
    for (const f of d.feedback) tally[f.signal] = (tally[f.signal] || 0) + 1;
    sec("Feedback", Object.keys(tally).length ? el("div", { className: "mc-meta" }, Object.entries(tally).map(([k, n]) => mcChip(`${k} ${n}`, k === "wrong" ? "bad" : k === "ignored" ? "mute" : "ok"))) : el("div", { className: "mc-empty", textContent: "No agent has said how this worked out." }),
      d.feedback.length ? el("div", { className: "mc-list" }, d.feedback.slice(0, 8).map((f) => el("div", { className: "mc-li" }, el("b", { textContent: f.signal }), el("span", { className: "mc-hint", textContent: f.agent || "" }), el("span", { className: "mc-hint r", textContent: mcAgo(f.at) })))) : null);
    sec(`Connections (${d.edges.length})`, d.edges.length ? el("div", { className: "mc-list" }, d.edges.map((e) => {
      const li = el("div", { className: "mc-li" + (e.other_info.kind === "item" ? " pick" : "") },
        mcChip(e.rel), el("span", { className: "mc-hint", textContent: e.direction === "out" ? "to" : "from" }), el("span", { textContent: e.other_info.label }), mcChip(e.other_info.kind));
      if (e.other_info.kind === "item") { li.tabIndex = 0; li.onclick = () => paintDetail(e.other); }
      return li;
    })) : el("div", { className: "mc-empty", textContent: "Not connected to anything yet." }));
    sec("Version history", d.history.length > 1 ? el("ol", { className: "mc-history" }, d.history.map((h) => {
      const li = el("li", { className: h.current ? "cur" : "" }, el("div", { className: "mc-meta" }, mcChip(h.status, mcStatusTone[h.status] || ""), el("span", { className: "mc-hint", textContent: mcDay(h.created_at) }), h.current ? mcChip("this one", "acc") : null), el("div", { textContent: h.content }));
      if (!h.current) { li.tabIndex = 0; li.onclick = () => paintDetail(h.id); }
      return li;
    })) : el("div", { className: "mc-empty", textContent: "Never improved: this is the only version." }));
    sec("Dates", mcKv([["Added", it.created_at], ["Verified", it.verified_at || "never"], ["Valid until", it.valid_until || "no limit"], ["Project", mcProject(it.project_id)], ["Agent", it.agent || "none"]]));
  };
  await paintDetail(id);
}

// Graph -----------------------------------------------------------------------

const GRAPH_COLOURS = { fact: "#5b8def", decision: "#e0793c", convention: "#3fa574", code_note: "#9a6be0", summary: "#c9a227", episode: "#8a8f98", entity: "#d4667f", project: "#2aa3b0", task: "#7a8699", unknown: "#8a8f98" };

/**
 * Every footprint as a lane of paw prints, grouped by project. A path agents keep
 * walking is a thick, solid, warm line with crisp prints; one nobody has walked
 * in a while thins to a dotted line with faint prints and grass over it. So wear
 * is read from the picture, not from a number: you see which routes are trusted
 * before you read a word.
 */
async function paintTrails(pane) {
  let list = [];
  try { list = (await MC().footprintsAvailable()) ? (await FP().list({})) || [] : []; } catch { list = []; }
  if (!list.length) {
    pane.append(el("div", { className: "mc-empty big", textContent: "No trails yet. A path appears here once an agent has recorded and walked it." }));
    return;
  }
  const byProject = new Map();
  for (const fp of list) { const k = fp.project_id || "none"; if (!byProject.has(k)) byProject.set(k, []); byProject.get(k).push(fp); }
  const W = 900, laneH = 74, head = 26;
  const lanes = [];
  for (const [project, fps] of byProject) { lanes.push({ project }); for (const fp of fps) lanes.push({ fp }); }
  const H = lanes.reduce((n, l) => n + (l.fp ? laneH : head + 8), 12);
  const svg = mcSvg("svg", { viewBox: `0 0 ${W} ${H}`, class: "mc-svg mc-trails", role: "img", "aria-label": "Footprint trails, thicker and warmer where a path is well worn" });
  let y = 8;
  for (const lane of lanes) {
    if (!lane.fp) {
      const t = mcSvg("text", { x: 8, y: y + 16, class: "lane-title" });
      t.textContent = lane.project === "none" ? "No project" : mcProject(lane.project);
      svg.append(t, mcSvg("line", { x1: 8, y1: y + 22, x2: W - 8, y2: y + 22, class: "lane-rule" }));
      y += head + 8;
      continue;
    }
    const fp = lane.fp;
    const worn = Math.max(0, Math.min(1, Number(fp.worn_score ?? 0)));
    const steps = Array.isArray(fp.steps) && fp.steps.length ? fp.steps : [{}];
    const n = Math.min(steps.length, 14);
    const x0 = 250, span = W - x0 - 30, mid = y + laneH / 2;
    const pt = (i) => ({ x: x0 + (i * span) / Math.max(1, n - 1), y: mid + Math.sin(i * 1.15) * 15 });
    const label = mcSvg("text", { x: 12, y: mid - 2, class: "trail-title" });
    label.textContent = (fp.title || fp.id).length > 30 ? `${(fp.title || fp.id).slice(0, 29)}...` : fp.title || fp.id;
    const meta = mcSvg("text", { x: 12, y: mid + 15, class: "trail-meta" });
    meta.textContent = `${Math.round(worn * 100)}% worn, ${steps.length} steps, ${fp.last_walked_at ? `walked ${mcAgo(fp.last_walked_at)}` : "never walked"}`;
    let d = "";
    for (let i = 0; i < n; i++) { const p = pt(i); d += `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`; }
    svg.append(label, meta, mcSvg("path", { d, class: "trail-line", "stroke-width": (1.5 + worn * 6).toFixed(1), "stroke-dasharray": worn > 0.5 ? "none" : "2 7", opacity: (0.25 + worn * 0.65).toFixed(2) }));
    for (let i = 0; i < n; i++) {
      const p = pt(i);
      const g = mcSvg("g", { transform: `translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${i % 2 ? -14 : 14})`, class: "print", opacity: (0.3 + worn * 0.7).toFixed(2) });
      g.append(mcSvg("ellipse", { rx: 5, ry: 7, cx: 0, cy: 1 }), mcSvg("circle", { r: 1.6, cx: -3.2, cy: -7.5 }), mcSvg("circle", { r: 1.6, cx: 0, cy: -9 }), mcSvg("circle", { r: 1.6, cx: 3.2, cy: -7.5 }));
      const tip = mcSvg("title"); tip.textContent = fpStepText(steps[i], i);
      g.append(tip);
      svg.append(g);
      if (worn < 0.5) for (let t = 0; t < Math.round((1 - worn) * 3); t++) svg.append(mcSvg("path", { d: `M${(p.x + 7 + t * 3).toFixed(1)} ${(p.y + 10).toFixed(1)} q-1 -7 ${t % 2 ? 3 : -2} -11`, class: "grass" }));
    }
    y += laneH;
  }
  pane.append(el("div", { className: "mc-trails-wrap" }, svg,
    el("p", { className: "mc-hint", textContent: "Thick, solid lines with sharp prints are well worn and safe to follow. Thin dotted lines with grass have not been walked lately and are verified before an agent follows them." })));
}

async function paintGraph(pane, repaint) {
  const o = mem.last.overview || await MC().overview();
  mem.last.overview = o;
  const bar = el("div", { className: "mc-toolbar" });
  const seg = el("div", { className: "seg-sm", role: "group" });
  for (const [k, t] of [["bank", "Memory graph"], ["trails", "Footprint trails"], ["map", "Notes and tasks map"]]) {
    const b = el("button", { type: "button", textContent: t });
    b.setAttribute("aria-pressed", String(mem.graphMode === k));
    b.onclick = () => { mem.graphMode = k; repaint(); };
    seg.append(b);
  }
  bar.append(seg);
  pane.append(bar);
  if (mem.graphMode === "trails") { await paintTrails(pane); return; }
  if (mem.graphMode === "map") {
    const holder = el("div");
    pane.append(holder);
    await renderMindMap(holder);
    return;
  }
  bar.append(mcSelect([["", "All projects"], ...Object.keys(o.by_project).filter((k) => k !== "none").map((k) => [k, mcProject(k)])], mem.graphProject, (v) => { mem.graphProject = v; mem.graphFocus = null; repaint(); }, { label: "Project" }));
  const g = await MC().graph({ project_id: mem.graphProject || undefined });
  const wrap = el("div", { className: "mc-graph" });
  const side = el("aside", { className: "mc-gside" });
  const W = 900; const H = 560;
  const svg = mcSvg("svg", { viewBox: `0 0 ${W} ${H}`, class: "mc-svg", role: "img", "aria-label": "Memory graph" });
  wrap.append(svg, side);
  pane.append(wrap);
  if (!g.nodes.length) { svg.replaceWith(el("div", { className: "mc-empty big", textContent: "No memories to draw yet." })); return; }

  // A plain spring layout, settled before the first paint so nothing jitters in.
  const idx = new Map(g.nodes.map((n, i) => [n.id, i]));
  const pts = g.nodes.map((n, i) => ({ n, x: W / 2 + Math.cos(i * 2.4) * (40 + i * 2.2), y: H / 2 + Math.sin(i * 2.4) * (40 + i * 2.2), vx: 0, vy: 0 }));
  const links = g.edges.filter((e) => idx.has(e.src) && idx.has(e.dst)).map((e) => ({ a: pts[idx.get(e.src)], b: pts[idx.get(e.dst)], e }));
  const step = (alpha) => {
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const p = pts[i]; const q = pts[j];
      let dx = p.x - q.x; let dy = p.y - q.y; let d2 = dx * dx + dy * dy || 0.01;
      if (d2 > 90000) continue;
      const f = (1800 / d2) * alpha; const d = Math.sqrt(d2);
      dx = (dx / d) * f; dy = (dy / d) * f;
      p.vx += dx; p.vy += dy; q.vx -= dx; q.vy -= dy;
    }
    for (const l of links) {
      const dx = l.b.x - l.a.x; const dy = l.b.y - l.a.y; const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = (d - 70) * 0.02 * alpha;
      l.a.vx += (dx / d) * f; l.a.vy += (dy / d) * f; l.b.vx -= (dx / d) * f; l.b.vy -= (dy / d) * f;
    }
    for (const p of pts) {
      p.vx += (W / 2 - p.x) * 0.004 * alpha; p.vy += (H / 2 - p.y) * 0.004 * alpha;
      p.x = Math.min(W - 20, Math.max(20, p.x + p.vx)); p.y = Math.min(H - 20, Math.max(20, p.y + p.vy));
      p.vx *= 0.6; p.vy *= 0.6;
    }
  };
  for (let i = 0; i < 260; i++) step(1 - i / 300);

  const lineEls = links.map((l) => { const ln = mcSvg("line", { class: "mc-edge" }); ln.append(mcSvg("title")); ln.firstChild.textContent = l.e.rel; svg.append(ln); return ln; });
  const nodeEls = pts.map((p) => {
    const gEl = mcSvg("g", { class: "mc-node" + (p.n.status === "stale" ? " stale" : ""), tabindex: 0 });
    const r = p.n.kind === "item" ? 7 : 9;
    gEl.append(mcSvg("circle", { r, fill: GRAPH_COLOURS[p.n.kind === "item" ? p.n.type : p.n.kind] || GRAPH_COLOURS.unknown }));
    const t = mcSvg("text", { x: r + 4, y: 4 });
    t.textContent = p.n.label.length > 28 ? `${p.n.label.slice(0, 27)}...` : p.n.label;
    gEl.append(t);
    svg.append(gEl);
    return gEl;
  });
  const place = () => {
    links.forEach((l, i) => { lineEls[i].setAttribute("x1", l.a.x); lineEls[i].setAttribute("y1", l.a.y); lineEls[i].setAttribute("x2", l.b.x); lineEls[i].setAttribute("y2", l.b.y); });
    pts.forEach((p, i) => nodeEls[i].setAttribute("transform", `translate(${p.x},${p.y})`));
  };
  place();

  const focus = (id) => {
    mem.graphFocus = id;
    const near = new Set([id]);
    if (id) for (const l of links) { if (l.a.n.id === id) near.add(l.b.n.id); if (l.b.n.id === id) near.add(l.a.n.id); }
    svg.classList.toggle("focused", !!id);
    pts.forEach((p, i) => nodeEls[i].classList.toggle("near", near.has(p.n.id)));
    links.forEach((l, i) => lineEls[i].classList.toggle("near", !!id && (l.a.n.id === id || l.b.n.id === id)));
    side.textContent = "";
    if (!id) {
      side.append(el("h4", { textContent: "Memory graph" }), el("p", { className: "mc-hint", textContent: "Click a node to focus on it and what it touches. Drag to move it. Scroll to zoom." }));
      const legend = el("div", { className: "mc-legend" });
      for (const k of ["fact", "decision", "convention", "code_note", "summary", "episode", "entity", "project", "task"]) legend.append(el("span", {}, el("i", { style: `background:${GRAPH_COLOURS[k]}` }), k.replace("_", " ")));
      side.append(legend, el("p", { className: "mc-hint", textContent: `${g.nodes.length} nodes, ${g.edges.length} connections${g.truncated ? ", newest memories only" : ""}.` }));
      return;
    }
    const p = pts[idx.get(id)];
    side.append(el("h4", { textContent: p.n.label }), mcChip(p.n.kind === "item" ? p.n.type : p.n.kind)); if (p.n.status === "stale") side.append(mcChip("stale", "warn"));
    side.append(el("p", { className: "mc-hint", textContent: `${near.size - 1} connected` }));
    const list = el("div", { className: "mc-list" });
    for (const l of links) {
      if (l.a.n.id !== id && l.b.n.id !== id) continue;
      const other = l.a.n.id === id ? l.b.n : l.a.n;
      const li = el("div", { className: "mc-li pick", tabIndex: 0 }, mcChip(l.e.rel), el("span", { textContent: other.label }));
      li.onclick = () => focus(other.id);
      list.append(li);
    }
    side.append(list);
    if (p.n.kind === "item") {
      const open = el("button", { className: "btn sm primary", type: "button", textContent: "Open memory" });
      open.onclick = () => openMemoryItem(id, repaint);
      side.append(el("div", { className: "mc-actions" }, open));
    }
    const clear = el("button", { className: "btn sm", type: "button", textContent: "Clear focus" });
    clear.onclick = () => focus(null);
    side.append(el("div", { className: "mc-actions" }, clear));
  };
  let dragging = null; let moved = false; let view = { x: 0, y: 0, w: W, h: H };
    {
      // Frame the settled cloud so a small graph is not a speck in a big box.
      const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
      const x0 = Math.min(...xs) - 90; const x1 = Math.max(...xs) + 150; const y0 = Math.min(...ys) - 40; const y1 = Math.max(...ys) + 40;
      const k = Math.max((x1 - x0) / W, (y1 - y0) / H);
      view = { x: (x0 + x1) / 2 - (W * k) / 2, y: (y0 + y1) / 2 - (H * k) / 2, w: W * k, h: H * k };
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    }
  const toSvg = (e) => { const r = svg.getBoundingClientRect(); return { x: view.x + ((e.clientX - r.left) / r.width) * view.w, y: view.y + ((e.clientY - r.top) / r.height) * view.h }; };
  nodeEls.forEach((n, i) => {
    n.onpointerdown = (e) => { dragging = pts[i]; moved = false; n.setPointerCapture(e.pointerId); e.stopPropagation(); };
    n.onpointermove = (e) => { if (dragging !== pts[i]) return; moved = true; const c = toSvg(e); dragging.x = c.x; dragging.y = c.y; place(); };
    n.onpointerup = () => { if (!moved) focus(pts[i].n.id); dragging = null; };
    n.onkeydown = (e) => { if (e.key === "Enter") focus(pts[i].n.id); };
  });
  svg.onwheel = (e) => {
    e.preventDefault();
    const c = toSvg(e); const k = e.deltaY > 0 ? 1.15 : 0.87;
    view = { x: c.x - (c.x - view.x) * k, y: c.y - (c.y - view.y) * k, w: view.w * k, h: view.h * k };
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  };
  let pan = null;
  svg.onpointerdown = (e) => { pan = { x: e.clientX, y: e.clientY, v: { ...view } }; };
  svg.onpointermove = (e) => {
    if (!pan || dragging) return;
    const r = svg.getBoundingClientRect();
    view = { ...pan.v, x: pan.v.x - ((e.clientX - pan.x) / r.width) * pan.v.w, y: pan.v.y - ((e.clientY - pan.y) / r.height) * pan.v.h };
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  };
  svg.onpointerup = () => { pan = null; };
  focus(mem.graphFocus && idx.has(mem.graphFocus) ? mem.graphFocus : null);
}

// Processes -------------------------------------------------------------------

function mcJobSummary(job) {
  const i = job.input || {};
  if (i.note) return i.note;
  if (i.item_id) return `item ${String(i.item_id).slice(-8)}`;
  if (Array.isArray(i.item_ids)) return `${i.item_ids.length} items`;
  if (i.text) return String(i.text).slice(0, 80);
  return JSON.stringify(i).slice(0, 90);
}

async function paintProcesses(pane, repaint) {
  const [j, c, o, last] = await Promise.all([MC().jobs({ status: mem.jobFilter || undefined }), MC().cache(), MC().overview(), MC().lastConsolidate()]);
  mem.last.overview = o;
  const grid = el("div", { className: "mc-grid wide" });

  // Queue
  const q = el("div", { className: "mc-queue" });
  const filters = el("div", { className: "mc-meta" });
  for (const [k, t] of [["", "All"], ["pending", "Pending"], ["claimed", "Claimed"], ["done", "Done"], ["failed", "Failed"]]) {
    const b = el("button", { className: "chipf", type: "button" }, t, " ", el("b", { textContent: String(k ? j.status[k] || 0 : Object.values({ a: j.status.pending, b: j.status.claimed, c: j.status.done, d: j.status.failed }).reduce((x, y) => x + y, 0)) }));
    b.setAttribute("aria-pressed", String(mem.jobFilter === k));
    b.onclick = () => { mem.jobFilter = k; repaint(); };
    filters.append(b);
  }
  const claimNext = el("button", { className: "btn sm", type: "button", textContent: "Claim next" });
  claimNext.onclick = async () => { const r = await mcSafe(() => MC().claim({})); if (r) notify(r.job ? `Claimed ${r.job.kind}` : "Nothing pending"); repaint(); };
  filters.append(el("span", { className: "grow" }), claimNext);
  q.append(filters);
  if (!j.rows.length) q.append(el("div", { className: "mc-empty big", textContent: "No curation jobs here. Jobs appear when an agent stores something that needs a judgment: merging duplicates, extracting entities, re-checking a stale memory." }));
  for (const job of j.rows.slice(0, 60)) {
    const row = el("div", { className: "mc-job" });
    row.append(el("div", { className: "mc-meta" }, mcChip(job.status, job.status === "failed" ? "bad" : job.status === "done" ? "ok" : job.status === "claimed" ? "warn" : ""), el("b", { textContent: job.kind }), el("span", { className: "mc-hint", textContent: `${mcAgo(job.created_at)}${job.claimed_by ? `, claimed by ${job.claimed_by}` : ""}` })),
      el("div", { className: "mc-hint", textContent: mcJobSummary(job) }));
    const acts = el("div", { className: "mc-actions" });
    const btn = (t, fn, cls = "") => { const b = el("button", { className: `btn sm ${cls}`.trim(), type: "button", textContent: t }); b.onclick = async () => { b.disabled = true; await mcSafe(fn); repaint(); }; acts.append(b); };
    if (job.status === "pending") btn("Claim", () => MC().claim({ job_id: job.id }));
    if (job.status === "claimed" && job.claimed_by === "window") {
      const s = el("button", { className: "btn sm primary", type: "button", textContent: "Submit result" });
      s.onclick = () => submitJobDialog(job, repaint);
      acts.append(s);
    }
    if (job.status === "pending" || job.status === "claimed") btn("Fail", () => MC().fail({ job_id: job.id }));
    if (job.status === "failed" || job.status === "claimed") btn("Retry", () => MC().retry({ job_id: job.id }));
    const view = el("button", { className: "btn sm", type: "button", textContent: "Details" });
    view.onclick = () => { const d = mcDrawer(`${job.kind} job`, job.id); d.body.append(el("h4", { textContent: "Input" }), el("pre", { className: "mc-content", textContent: JSON.stringify(job.input, null, 2) }), el("h4", { textContent: "Answer must match" }), el("pre", { className: "mc-content", textContent: JSON.stringify(job.output_schema, null, 2) }), job.result ? el("h4", { textContent: "Result" }) : null, job.result ? el("pre", { className: "mc-content", textContent: JSON.stringify(job.result, null, 2) }) : null); };
    acts.append(view);
    row.append(acts);
    q.append(row);
  }
  if (j.rows.length > 60) q.append(el("div", { className: "mc-hint", textContent: `${j.rows.length - 60} older jobs not shown.` }));
  grid.append(mcCard("Curation queue", "claim, answer, fail or retry jobs yourself", q));

  // Consolidation
  const cons = el("div");
  const result = el("div", { className: "mc-result" });
  const showReport = (r, when) => {
    result.textContent = "";
    if (!r) { result.append(el("div", { className: "mc-empty", textContent: "No consolidation has been run from here yet." })); return; }
    result.append(el("div", { className: "mc-hint", textContent: `${r.dry_run ? "Dry run" : "Last run"}${when ? ` ${mcAgo(when)}` : ""}` }),
      mcKv([["Merged", String((r.merged || []).length)], ["Merge jobs queued", String(r.merge_jobs || 0)], ["Decayed", String(r.decayed || 0)], ["Co-used pairs", String(r.co_used || 0)], ["Checked", String(r.checked || 0)], ["Found stale", String(r.stale || 0)], ["Repointed", String(r.repointed || 0)], ["Re-embedded", String(r.embedded || 0)], ["Active", `${r.active_before} to ${r.active_after}`], ["Weights", r.tune ? (r.tune.tuned ? "retuned" : r.tune.reverted ? "reverted" : r.tune.reason || "unchanged") : "unchanged"]]));
  };
  showReport(last && last.report, last && last.at);
  const run = (label, args, cls = "") => {
    const b = el("button", { className: `btn sm ${cls}`.trim(), type: "button", textContent: label });
    b.onclick = async () => { b.disabled = true; const r = await mcSafe(() => MC().consolidate(args)); if (r) { showReport(r, new Date().toISOString()); if (!args.dry_run) mem.last.overview = null; } b.disabled = false; };
    return b;
  };
  cons.append(el("p", { className: "mc-hint", textContent: `Merges duplicates, fades what was never used, re-checks anchors and retunes the search weights. Runs on its own: ${o.curation.consolidation}.` }),
    el("div", { className: "mc-actions" }, run("Dry run", { dry_run: true }), run("Run now", {}, "primary"), run("Force", { force: true })), result);
  grid.append(mcCard("Consolidation", "last run and results", cons));

  // Sweep
  const sweepOut = el("div", { className: "mc-result" });
  const sweep = el("button", { className: "btn sm primary", type: "button", textContent: "Sweep everything" });
  sweep.onclick = async () => { sweep.disabled = true; const r = await mcSafe(() => MC().sweepStale()); sweep.disabled = false; if (r) { sweepOut.textContent = ""; sweepOut.append(mcKv([["Checked", String(r.checked)], ["Still fresh", String(r.fresh)], ["Now stale", String(r.stale)], ["Repointed", String(r.updated)]])); mem.last.overview = null; } };
  grid.append(mcCard("Staleness sweep", "re-check every active memory against what it points at", el("p", { className: "mc-hint", textContent: "Reads each anchor (files, lockfiles, commits, task status) and marks what no longer matches. It never deletes anything." }), el("div", { className: "mc-actions" }, sweep), sweepOut));

  // Tuning
  const tuning = o.tuning || {};
  const w = o.weights || {};
  const prev = tuning.weights_previous || null;
  const tbox = el("div", { className: "mc-bars" });
  for (const k of Object.keys(w)) {
    const row = el("div", { className: "mc-bar" }, el("span", { className: "l", textContent: k }), el("span", { className: "t" }, el("i", { style: `width:${Math.round(w[k] * 100)}%` }), prev && prev[k] !== undefined ? el("u", { style: `left:${Math.round(prev[k] * 100)}%`, title: `before: ${prev[k]}` }) : null), el("b", { textContent: Number(w[k]).toFixed(2) }));
    tbox.append(row);
  }
  const revert = el("button", { className: "btn sm", type: "button", textContent: "Revert to previous weights" });
  revert.disabled = !prev;
  revert.onclick = async () => { const ok = await mcConfirm({ title: "Revert the search weights?", message: "Goes back to the weights before the last automatic tune. Recall results may reorder.", confirm: "Revert" }); if (!ok) return; const r = await mcSafe(() => MC().revertTuning()); if (r) notify(r.reverted ? "Reverted." : r.reason); repaint(); };
  grid.append(mcCard("Tuning weights", tuning.last_at ? `retuned ${mcAgo(tuning.last_at)}` : "never retuned", tbox, el("div", { className: "mc-actions" }, revert)));

  // Cache
  const cbox = el("div", { className: "mc-list" });
  if (!c.rows.length) cbox.append(el("div", { className: "mc-empty", textContent: "The cache is empty." }));
  for (const r of c.rows) {
    const left = r.expires_at ? Math.max(0, Math.round((Date.parse(r.expires_at) - Date.now()) / 1000)) : null;
    const del = el("button", { className: "btn sm", type: "button", textContent: "Clear" });
    del.onclick = async () => { await mcSafe(() => MC().cacheClear({ key: r.key })); repaint(); };
    cbox.append(el("div", { className: "mc-li" }, el("code", { textContent: r.key }), el("span", { className: "mc-hint", textContent: r.expires_at ? (left ? `${left}s left` : "expired") : "no expiry" }), el("span", { className: "mc-hint r", textContent: mcBytes(r.size) }), del));
  }
  const clearAll = el("button", { className: "btn sm danger", type: "button", textContent: "Clear all" });
  clearAll.onclick = async () => { if (!await mcConfirm({ title: "Clear the whole cache?", message: "Cached values are scratch space for agents and can be rebuilt. Memories are not touched.", confirm: "Clear", danger: true })) return; await mcSafe(() => MC().cacheClear({})); repaint(); };
  const sweepC = el("button", { className: "btn sm", type: "button", textContent: "Drop expired" });
  sweepC.onclick = async () => { const r = await mcSafe(() => MC().cacheSweep()); if (r) notify(`${r.removed} expired`); repaint(); };
  grid.append(mcCard("Cache", `default life ${c.ttl_seconds}s`, cbox, el("div", { className: "mc-actions" }, sweepC, clearAll)));
  pane.append(grid);
}

function submitJobDialog(job, repaint) {
  const { box, finish } = openModal({ className: "mc-confirm wide", label: "Submit a result" });
  const ta = el("textarea", { className: "field mono-in", rows: 10, spellcheck: false });
  ta.value = "{}";
  const err = el("div", { className: "mc-error", hidden: true });
  const go = el("button", { className: "btn primary", type: "button", textContent: "Submit" });
  const cancel = el("button", { className: "btn", type: "button", textContent: "Cancel" });
  cancel.onclick = () => finish(null);
  go.onclick = async () => {
    let parsed;
    try { parsed = JSON.parse(ta.value); } catch { err.hidden = false; err.textContent = "That is not valid JSON."; return; }
    go.disabled = true;
    try { await MC().submit({ job_id: job.id, result: parsed }); finish(true); notify("Result accepted."); repaint(); }
    catch (e) { err.hidden = false; err.textContent = String(e.message || e); go.disabled = false; }
  };
  box.append(el("h3", { textContent: `Answer the ${job.kind} job` }), el("p", { className: "mc-hint", textContent: "The bank checks the answer against the schema and redacts it before applying it." }),
    el("pre", { className: "mc-content", textContent: JSON.stringify(job.output_schema, null, 2) }), ta, err, el("div", { className: "ask-actions" }, cancel, go));
  ta.focus();
}

// Audit -----------------------------------------------------------------------

async function paintAudit(pane, repaint) {
  const a = mem.audit;
  const data = await MC().auditShow({ agent: a.agent || undefined, action: a.action || undefined, project: a.project || undefined, from: a.from || undefined, to: a.to || undefined, limit: 300 });
  pane.append(el("p", { className: "mc-hint", textContent: "Every read, write and change is chained to the one before it with a hash, so an edit or a removed row shows up as a break. It records what happened and who did it, never the text of a memory." }));
  const verdict = el("div", { className: "mc-verdict", hidden: true });
  const verify = el("button", { className: "btn sm primary", type: "button", textContent: "Verify the chain" });
  verify.onclick = async () => {
    verify.disabled = true;
    const r = await mcSafe(() => MC().auditVerify());
    verify.disabled = false;
    if (!r) return;
    verdict.hidden = false;
    verdict.className = "mc-verdict " + (r.ok ? "ok" : "bad");
    verdict.textContent = r.ok ? `Unbroken: ${r.rows} rows chain from the first to the last.` : `Broken at ${r.broken.id || "the start"}: ${r.broken.reason}.`;
  };
  const bar = el("div", { className: "mc-toolbar" });
  const set = (key) => (v) => { a[key] = v; repaint(); };
  bar.append(verify,
    mcSelect([["", "Any agent"], ...data.agents.map((x) => [x, x])], a.agent, set("agent"), { label: "Agent" }),
    mcSelect([["", "Any action"], ...data.actions.map((x) => [x, x])], a.action, set("action"), { label: "Action" }));
  const from = el("input", { className: "field mc-date", type: "date", value: a.from });
  const to = el("input", { className: "field mc-date", type: "date", value: a.to });
  from.setAttribute("aria-label", "From"); to.setAttribute("aria-label", "To");
  from.onchange = () => { a.from = from.value; repaint(); };
  to.onchange = () => { a.to = to.value; repaint(); };
  bar.append(from, to, el("span", { className: "grow" }));
  for (const fmt of ["jsonl", "csv"]) {
    const b = el("button", { className: "btn sm", type: "button", textContent: `Export ${fmt}` });
    b.onclick = async () => { const r = await mcSafe(() => MC().auditExport({ format: fmt, from: a.from || undefined, to: a.to || undefined })); if (r) notify(r.saved ? `Exported ${r.rows} rows to ${r.file}` : "Export cancelled."); };
    bar.append(b);
  }
  pane.append(bar, verdict);
  if (!data.enabled) pane.append(el("div", { className: "mc-note", textContent: "Auditing is off in vesra.toml, so nothing new is being recorded. Existing rows are kept." }));
  const table = el("div", { className: "mc-table audit" });
  table.append(el("div", { className: "mc-row head" }, ...["When", "Who", "Action", "Memory", "Project", "Detail", "Hash"].map((t) => el("span", { textContent: t }))));
  if (!data.rows.length) table.append(el("div", { className: "mc-empty big", textContent: "No audit rows match." }));
  for (const r of data.rows.slice().reverse()) {
    table.append(el("div", { className: "mc-row" },
      el("span", { className: "dim", title: r.at, textContent: mcAgo(r.at) }), el("span", { textContent: r.agent }), el("span", {}, mcChip(r.action)),
      el("span", { className: "dim mono", textContent: r.item_id ? r.item_id.slice(-8) : "" }), el("span", { className: "dim", textContent: r.project_id ? mcProject(r.project_id) : "" }),
      el("span", { className: "dim mono tx", textContent: r.detail ? JSON.stringify(r.detail) : "" }), el("span", { className: "dim mono", textContent: r.row_hash.slice(0, 8) })));
  }
  pane.append(table);
}

// Footprints ------------------------------------------------------------------

const FP_STATUS_TONE = { new: "", worn: "ok", faded: "warn", overgrown: "bad" };

const fpStepText = (s, i) => (typeof s === "string" ? s : [s.kind, s.target, s.note].filter(Boolean).join(" ") || `Step ${i + 1}`);

/** A path of footprints: crisp and warm when well worn, thin and grassed over when not. */
function mcPath(fp) {
  const worn = Math.max(0, Math.min(1, Number(fp.worn_score ?? 0)));
  const steps = Array.isArray(fp.steps) && fp.steps.length ? fp.steps : [{ title: "start" }];
  const n = Math.min(steps.length, 12);
  const w = 360; const h = 74;
  const svg = mcSvg("svg", { viewBox: `0 0 ${w} ${h}`, class: "mc-fp-path", role: "img", "aria-label": `${steps.length} steps, ${Math.round(worn * 100)} percent worn` });
  const pt = (i) => ({ x: 22 + (i * (w - 44)) / Math.max(1, n - 1), y: h / 2 + Math.sin(i * 1.3) * 16 });
  let d = "";
  for (let i = 0; i < n; i++) { const p = pt(i); d += `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`; }
  svg.append(mcSvg("path", { d, class: "trail", "stroke-dasharray": worn > 0.55 ? "none" : "2 6", opacity: 0.25 + worn * 0.6 }));
  for (let i = 0; i < n; i++) {
    const p = pt(i);
    const g = mcSvg("g", { transform: `translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${i % 2 ? -14 : 14})`, class: "print", opacity: (0.3 + worn * 0.7).toFixed(2) });
    g.append(mcSvg("ellipse", { rx: 5, ry: 7, cx: 0, cy: 1 }), mcSvg("circle", { r: 1.6, cx: -3.2, cy: -7.5 }), mcSvg("circle", { r: 1.6, cx: 0, cy: -9 }), mcSvg("circle", { r: 1.6, cx: 3.2, cy: -7.5 }));
    const title = mcSvg("title"); title.textContent = fpStepText(steps[i], i);
    g.append(title);
    svg.append(g);
    // Grass grows over a path that has not been walked.
    if (worn < 0.5) for (let t = 0; t < Math.round((1 - worn) * 3); t++) {
      svg.append(mcSvg("path", { d: `M${(p.x + 6 + t * 3).toFixed(1)} ${(p.y + 9).toFixed(1)} q-1 -7 ${t % 2 ? 3 : -2} -11`, class: "grass" }));
    }
  }
  return svg;
}

async function paintFootprints(pane, repaint) {
  const available = await MC().footprintsAvailable();
  if (!available) {
    pane.append(el("div", { className: "mc-hero soon" },
      mcSvg("svg", { viewBox: "0 0 160 70", width: 220, class: "mc-soon-art", "aria-hidden": "true" },
        mcSvg("path", { d: "M8 48 C40 8 70 70 100 30 S140 20 152 14", class: "trail", "stroke-dasharray": "3 7" }),
        mcSvg("ellipse", { cx: 40, cy: 38, rx: 5, ry: 7, class: "ghost" }), mcSvg("ellipse", { cx: 98, cy: 34, rx: 5, ry: 7, class: "ghost" }), mcSvg("ellipse", { cx: 148, cy: 17, rx: 5, ry: 7, class: "ghost" })),
      el("h2", { textContent: "Footprints are coming soon" }),
      el("p", { textContent: "A footprint is a path an agent has walked before: the steps, what each one relied on, and how well worn it is. A path nobody has walked in a while grows over, and Vesra tells you before an agent follows it. This build does not have the footprints module yet; this tab lights up on its own when it does." })));
    return;
  }
  const o = mem.last.overview || await MC().overview();
  const bar = el("div", { className: "mc-toolbar" });
  bar.append(mcSelect([["", "All projects"], ...Object.keys(o.by_project).filter((k) => k !== "none").map((k) => [k, mcProject(k)])], mem.fpProject, (v) => { mem.fpProject = v; repaint(); }, { label: "Project" }));
  pane.append(bar);
  const list = (await FP().list(mem.fpProject ? { project_id: mem.fpProject } : {})) || [];
  if (!list.length) { pane.append(el("div", { className: "mc-empty big", textContent: "No footprints yet. They appear after an agent walks a path more than once." })); return; }
  const grid = el("div", { className: "mc-fps" });
  for (const fp of list) {
    const worn = Math.max(0, Math.min(1, Number(fp.worn_score ?? 0)));
    const card = el("article", { className: "mc-fp" + (worn < 0.35 ? " overgrown" : "") });
    card.append(el("header", {}, el("h3", { textContent: fp.title || fp.id }), mcChip(fp.status || "new", FP_STATUS_TONE[fp.status] || "")),
      mcPath(fp),
      el("div", { className: "mc-wear", title: `${Math.round(worn * 100)}% worn` }, el("i", { style: `width:${Math.round(worn * 100)}%` })),
      el("div", { className: "mc-hint", textContent: `${(fp.steps || []).length} steps, ${(fp.anchors || []).length} anchors, ${worn < 0.35 ? "overgrown" : worn < 0.7 ? "fading" : "well worn"}. Last walked ${fp.last_walked_at ? mcAgo(fp.last_walked_at) : "never"}${fp.project_id ? `, ${mcProject(fp.project_id)}` : ""}.` }));
    const out = el("div", { className: "mc-verdict", hidden: true });
    const acts = el("div", { className: "mc-actions" });
    const verify = el("button", { className: "btn sm", type: "button", textContent: "Is it safe?" });
    verify.onclick = async () => { const r = await mcSafe(() => FP().verify(fp.id)); if (!r) return; out.hidden = false; out.className = "mc-verdict " + (r.safe ? "ok" : "bad"); out.textContent = r.safe ? "Safe to follow." : `Not safe: ${(r.reasons || []).join("; ")}${r.suggestion ? `. Suggested: ${r.suggestion}.` : ""}`; };
    const walk = el("button", { className: "btn sm", type: "button", textContent: "Record a walk" });
    walk.onclick = async () => {
      const outcome = await mcOutcome();
      if (!outcome) return;
      if (await mcSafe(() => FP().walk(fp.id, { outcome }))) { notify("Walk recorded."); repaint(); }
    };
    const forget = el("button", { className: "btn sm danger", type: "button", textContent: "Forget" });
    forget.onclick = async () => { if (!await mcConfirm({ title: "Forget this footprint?", message: "The path is removed. The memories it was made from are not touched.", confirm: "Forget", danger: true })) return; if (await mcSafe(() => FP().forget(fp.id)) !== undefined) repaint(); };
    const view = el("button", { className: "btn sm", type: "button", textContent: "Steps" });
    view.onclick = async () => {
      const full = (await mcSafe(() => FP().get(fp.id))) || fp;
      const d = mcDrawer(full.title || full.id, full.id);
      d.body.append(el("ol", { className: "mc-history" }, (full.steps || []).map((s, i) => el("li", {}, fpStepText(s, i), s.expected ? el("div", { className: "mc-hint", textContent: `Expect: ${s.expected}` }) : null))), el("h4", { textContent: "Anchors" }),
        (full.anchors || []).length ? el("div", { className: "mc-list" }, full.anchors.map((a) => el("div", { className: "mc-li" }, el("b", { textContent: a.kind || "" }), el("code", { textContent: a.target || JSON.stringify(a) })))) : el("div", { className: "mc-empty", textContent: "None." }));
      if ((full.drift || []).length) d.body.append(el("h4", { textContent: "Drifted" }), el("div", { className: "mc-list" }, full.drift.map((x) => el("div", { className: "mc-li" }, el("b", { textContent: x.kind || "" }), el("code", { textContent: x.target || "" }), el("span", { className: "mc-hint", textContent: x.reason || "" })))));
      if ((full.walks || []).length) d.body.append(el("h4", { textContent: "Walks" }), el("div", { className: "mc-list" }, full.walks.map((w) => el("div", { className: "mc-li" }, el("b", { textContent: w.outcome }), el("span", { className: "mc-hint", textContent: `${mcAgo(w.at)}${w.agent ? `, ${w.agent}` : ""}${w.notes ? `: ${w.notes}` : ""}` })))));
    };
    acts.append(view, verify, walk, forget);
    card.append(acts, out);
    grid.append(card);
  }
  pane.append(grid);
}

function mcOutcome() {
  return new Promise((resolve) => {
    const { box, finish } = openModal({ className: "mc-confirm", label: "How did the walk go?" });
    box.append(el("h3", { textContent: "How did the walk go?" }));
    const row = el("div", { className: "ask-actions" });
    for (const [v, t] of [["success", "It worked"], ["partial", "Partly"], ["failure", "It did not"]]) {
      const b = el("button", { className: "btn", type: "button", textContent: t });
      b.onclick = () => { finish(v); resolve(v); };
      row.append(b);
    }
    const c = el("button", { className: "btn", type: "button", textContent: "Cancel" });
    c.onclick = () => { finish(null); resolve(null); };
    row.append(c);
    box.append(row);
  });
}

// Super-admin -----------------------------------------------------------------

async function paintAdmin(pane, repaint) {
  const [o, phrases] = await Promise.all([MC().overview(), MC().phrases()]);
  mem.last.overview = o;
  const grid = el("div", { className: "mc-grid" });

  const choose = (title, current, options, phraseOf, apply, locked) => {
    const box = el("div", { className: "mc-actions" });
    for (const v of options) {
      const b = el("button", { className: "btn sm", type: "button", textContent: v.replace("_", " ") });
      b.setAttribute("aria-pressed", String(v === current));
      b.disabled = v === current || (locked && v !== "strict");
      b.onclick = async () => {
        // The phrase is shown and has to be typed; the main process checks it again.
        const typed = await mcConfirm({ title: `${title}: switch to ${v}?`, message: "This changes how every agent's writes are checked from now on, and is recorded in the audit log.", confirm: "Change", danger: true, typed: phraseOf(v) });
        if (!typed) return;
        if (await mcSafe(() => apply(v, typed))) { notify("Changed."); mem.last.overview = null; repaint(); }
      };
      box.append(b);
    }
    return box;
  };
  grid.append(
    mcCard("Profile", "who the bank protects against", mcKv([["Current", mcChip(o.profile === "va_protected" ? "VA protected" : "Standard", o.profile === "va_protected" ? "ok" : "")]]),
      el("p", { className: "mc-hint", textContent: "VA protected keeps everything on this machine: no network embedders, no URL anchors, strict redaction and a mandatory audit log. Standard allows those." }),
      choose("Profile", o.profile, ["va_protected", "standard"], (v) => phrases.profile[v], (v, typed) => MC().setProfile({ profile: v, confirmation: typed }))),
    mcCard("Redaction level", o.redaction_locked ? "locked by the VA profile" : "what is scrubbed before it is stored", mcKv([["Current", mcChip(o.redaction)]]),
      el("p", { className: "mc-hint", textContent: "Standard blocks secrets. Strict also masks emails, addresses, phone numbers and identifiers." }),
      choose("Redaction", o.redaction, ["standard", "strict"], (v) => phrases.redaction[v], (v, typed) => MC().setRedaction({ level: v, confirmation: typed }), o.redaction_locked)));

  // Bundles
  const exportSel = mcSelect([["", "Choose a project"], ...Object.keys(o.by_project).filter((k) => k !== "none").map((k) => [k, mcProject(k)])], "", () => {}, { label: "Project to export" });
  const exportBtn = el("button", { className: "btn sm", type: "button", textContent: "Export project..." });
  exportBtn.onclick = async () => { if (!exportSel.value) { notify("Choose a project first.", { error: true }); return; } const r = await mcSafe(() => MC().bundleExport({ project_id: exportSel.value })); if (r) notify(r.saved ? `Exported ${r.items} memories to ${r.file}` : "Export cancelled."); };
  const importBtn = el("button", { className: "btn sm", type: "button", textContent: "Import bundle..." });
  importBtn.onclick = async () => { const r = await mcSafe(() => MC().bundleImport()); if (r) { notify(r.imported ? `Imported ${r.imported_items ?? r.items ?? 0} memories.` : "Import cancelled."); mem.last.overview = null; } };
  grid.append(mcCard("Bundles", "share a project's memory as a .vesra file",
    el("p", { className: "mc-hint", textContent: "Exports are redacted at strict level and leave out anything marked private." }),
    el("div", { className: "mc-form" }, exportSel, exportBtn), el("div", { className: "mc-actions" }, importBtn)));

  // Maintenance
  const out = el("div", { className: "mc-result" });
  const tool = (label, fn, show) => { const b = el("button", { className: "btn sm", type: "button", textContent: label }); b.onclick = async () => { b.disabled = true; const r = await mcSafe(fn); b.disabled = false; if (r) { out.textContent = ""; out.append(show(r)); } }; return b; };
  grid.append(mcCard("Maintenance", "",
    el("div", { className: "mc-actions" },
      tool("Integrity check", () => MC().integrity(), (r) => el("div", { className: "mc-verdict " + (r.ok ? "ok" : "bad"), textContent: r.ok ? "Database, links, files and audit chain are all sound." : `Problem: ${[r.database.join(", "), r.foreign_key_problems ? `${r.foreign_key_problems} broken links` : "", r.missing_blobs ? `${r.missing_blobs} missing files` : "", r.audit.ok ? "" : r.audit.broken.reason].filter(Boolean).join("; ")}` })),
      tool("Vacuum", () => MC().vacuum(), (r) => el("div", { className: "mc-verdict ok", textContent: `Compacted, ${mcBytes(r.before)} to ${mcBytes(r.after)}, ${r.blobs_removed} orphan files removed.` })),
      tool("Reset cache", () => MC().cacheClear({}), (r) => el("div", { className: "mc-verdict ok", textContent: `${r.removed} cache entries cleared.` }))), out));

  // Danger zone
  const danger = el("section", { className: "mc-card danger" }, el("header", {}, el("h3", { textContent: "Danger zone" }), el("span", { className: "mc-hint", textContent: "none of this can be undone" })));
  const dz = (title, text, label, make) => {
    const b = el("button", { className: "btn sm danger", type: "button", textContent: label });
    b.onclick = make;
    danger.append(el("div", { className: "mc-dz" }, el("div", {}, el("b", { textContent: title }), el("div", { className: "mc-hint", textContent: text })), b));
  };
  dz("Forget superseded versions", "Deletes the history of every improved memory, keeping only the current versions.", "Forget history...", async () => {
    const l = await MC().list({ status: "superseded", limit: 500 });
    if (!l.total) { notify("There is no superseded history."); return; }
    if (!await mcConfirm({ title: `Forget ${l.total} old versions?`, message: "The current versions stay. The text they replaced is deleted for good.", confirm: "Forget", danger: true, typed: "forget history" })) return;
    const r = await mcSafe(() => MC().forget({ ids: l.rows.map((x) => x.id), hard: true, approved_by_user: true }));
    if (r) { notify(`${r.removed} removed.`); mem.last.overview = null; repaint(); }
  });
  dz("Forget every private memory", "Anything marked private is deleted, for example before sharing the machine.", "Forget private...", async () => {
    const l = await MC().list({ sensitivity: "private", limit: 500 });
    if (!l.total) { notify("Nothing is marked private."); return; }
    if (!await mcConfirm({ title: `Forget ${l.total} private memories?`, message: "They are deleted for good.", confirm: "Forget", danger: true, typed: "forget private" })) return;
    const r = await mcSafe(() => MC().forget({ ids: l.rows.map((x) => x.id), hard: true, approved_by_user: true }));
    if (r) { notify(`${r.removed} removed.`); mem.last.overview = null; repaint(); }
  });
  dz("Erase the whole bank", "Every memory, its history, feedback and cache. The audit log keeps the record that it happened.", "Erase everything...", async () => {
    const typed = await mcConfirm({ title: "Erase all memory?", message: `This deletes all ${o.total} memories for good.`, confirm: "Erase", danger: true, typed: phrases.erase });
    if (!typed) return;
    const r = await mcSafe(() => MC().erase({ confirmation: typed }));
    if (r) { notify(`${r.removed} memories erased.`); mem.last.overview = null; repaint(); }
  });
  pane.append(grid, danger);
}

const TAB_PAINT = { overview: paintOverview, items: paintItems, graph: paintGraph, processes: paintProcesses, audit: paintAudit, footprints: paintFootprints, admin: paintAdmin };

/**
 * The Memory bank section of the Settings page. Read-only on purpose: changing
 * the profile or the redaction level needs the typed phrase, and that dialog
 * lives on the console's Super-admin tab, so there is one place it can happen.
 */
async function renderMemorySettings(box) {
  const open = (tab) => { mem.tab = tab; goTo({ view: "memory" }); };
  let status = null;
  try { status = await MC().status(); } catch (error) { box.append(el("p", { className: "err-msg", textContent: String(error.message || error) })); return; }
  if (!status.active) {
    box.append(el("p", { className: "hint", textContent: "No memory bank exists yet. Create it from the Memory page; nothing is stored until you do." }));
    const go = el("button", { className: "btn sm primary", type: "button", textContent: "Open Memory" });
    go.onclick = () => open("overview");
    box.append(el("div", { className: "mc-actions" }, go));
    return;
  }
  const o = await MC().overview();
  box.append(mcKv([
    ["Profile", mcChip(o.profile === "va_protected" ? "VA protected" : "Standard", o.profile === "va_protected" ? "ok" : "")],
    ["Search", o.search_mode],
    ["Curation", `${o.curation.mode}`],
    ["Consolidation", `${o.curation.consolidation}${o.last_consolidate ? `, last run ${mcAgo(o.last_consolidate)}` : ""}`],
    ["Decay", `half-life ${o.decay.half_life_days} days, stale below ${o.decay.stale_below}`],
    ["Redaction", `${o.redaction}${o.redaction_locked ? " (locked by the profile)" : ""}`],
    ["Audit log", `${o.audit_enabled ? "on" : "off"}, kept ${o.audit_retention_days ? `${o.audit_retention_days} days` : "indefinitely"}`],
    ["Bundle", el("code", { className: "wrap", textContent: o.bundle.dir })],
  ]));
  box.append(el("p", { className: "hint", textContent: "Schedules, decay and retention are read from vesra.toml in the bundle folder. The profile and redaction level change only with a typed confirmation." }));
  const admin = el("button", { className: "btn sm", type: "button", textContent: "Profile and redaction..." });
  admin.onclick = () => open("admin");
  const console_ = el("button", { className: "btn sm primary", type: "button", textContent: "Open Memory console" });
  console_.onclick = () => open("overview");
  box.append(el("div", { className: "mc-actions" }, console_, admin));
}
