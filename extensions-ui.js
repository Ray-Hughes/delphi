// The Extensions page: what is installed and on, the library, and the
// confirmation that stands between a package and the machine. Everything goes
// through window.delphi.extensions (docs/extensions.md); the main process checks
// permissions and requirements again, so nothing here is the gate.

const EXT = () => window.delphi.extensions;
const exs = { tab: "installed", rows: null, library: null, search: "", busy: new Set(), listening: false, root: null };

const EXT_STATUS = {
  active: ["Running", "ok"], enabled: ["On", "ok"], disabled: ["Off", "mute"], blocked: ["Needs another extension", "warn"],
  incompatible: ["Not compatible", "bad"], invalid: ["Invalid", "bad"], restarting: ["Restarting", "warn"], failed: ["Failed", "bad"],
};

/** The sidebar badge. Reads the list once in the background if nobody has yet. */
function exEnabledCount() {
  if (exs.rows === null && !exs.priming && window.delphi && window.delphi.extensions) {
    exs.priming = true;
    window.delphi.extensions.list().then((rows) => { exs.rows = rows; sidebarSig = null; renderSidebar(); }).catch(() => { exs.rows = []; });
  }
  return (exs.rows || []).filter((r) => r.enabled).length;
}

function exListen() {
  if (exs.listening || !EXT() || typeof EXT().onEvent !== "function") return;
  exs.listening = true;
  EXT().onEvent((ev) => {
    if (!ev) return;
    if (ev.type === "notice") notify(ev.message || `${ev.name || ev.id}: notice`, { error: ev.change === "auto-disabled" });
    if ((ev.type === "changed" || ev.type === "notice") && state.view === "extensions" && !state.projectId && exs.root && exs.root.isConnected) exReload();
  });
}

async function exReload() {
  try { exs.rows = await EXT().list(); } catch (error) { notifyError(error); exs.rows = exs.rows || []; }
  if (exs.root && exs.root.isConnected) exPaint();
  if (typeof sidebarSig !== "undefined") { sidebarSig = null; renderSidebar(); }
}

async function renderExtensionsPage(root) {
  exs.root = root;
  root.className += " ex-page";
  if (!EXT()) {
    root.append(emptyState ? emptyState("Extensions are not in this build.", "Update Delphi to manage extensions here.") : el("div", { textContent: "Extensions are not in this build." }));
    return;
  }
  exListen();
  root.append(el("div", { className: "ex-skel" }, el("div", { className: "skel" }), el("div", { className: "skel" }), el("div", { className: "skel" })));
  await exReload();
}

function exPaint() {
  const root = exs.root;
  root.textContent = "";
  const rows = exs.rows || [];
  const tabs = el("div", { className: "ex-tabs", role: "tablist" });
  for (const [id, label, n] of [["installed", "Installed", rows.length], ["library", "Library", null]]) {
    const b = el("button", { className: "ex-tab" + (exs.tab === id ? " on" : ""), type: "button", role: "tab", textContent: label });
    b.setAttribute("aria-selected", String(exs.tab === id));
    if (n !== null) b.append(el("span", { className: "count", textContent: String(n) }));
    b.onclick = () => { exs.tab = id; exPaint(); };
    tabs.append(b);
  }
  const fromFile = el("button", { className: "btn sm", type: "button", textContent: "Install from file..." });
  fromFile.onclick = async () => {
    const file = await askText({ title: "Install from a package file", label: "Path to a .tgz", placeholder: "C:\\path\\to\\extension-1.0.0.tgz", confirmLabel: "Review" });
    if (file) exReview({ file });
  };
  root.append(el("div", { className: "ex-head" }, tabs, el("span", { className: "grow" }), fromFile));
  const body = el("div", { className: "ex-body" });
  root.append(body);
  if (exs.tab === "installed") exInstalled(body, rows);
  else exLibrary(body);
}

// Installed ---------------------------------------------------------------------

function exInstalled(body, rows) {
  const on = rows.filter((r) => r.enabled).length;
  body.append(el("p", { className: "ex-lede", textContent: `${on} of ${rows.length} on. Features such as Memory, Worktrees and the Planner are extensions: turn one off and its pages, tools and commands leave with it.` }));
  const grid = el("div", { className: "ex-grid" });
  for (const r of rows) grid.append(exCard(r));
  body.append(grid);
}

function exSwitch(r) {
  const locked = r.core || r.forcedOn;
  const b = el("button", { className: "ex-switch" + (r.enabled ? " on" : ""), type: "button", role: "switch" });
  b.setAttribute("aria-checked", String(!!r.enabled));
  b.setAttribute("aria-label", `${r.name} ${r.enabled ? "on" : "off"}`);
  b.disabled = locked || exs.busy.has(r.id);
  b.title = r.core ? "Core: cannot be turned off" : r.forcedOn ? "Forced on in VA mode" : r.enabled ? "Turn off" : "Turn on";
  b.append(el("i"));
  b.onclick = () => exToggle(r, !r.enabled);
  return b;
}

async function exToggle(r, want, options = {}) {
  exs.busy.add(r.id);
  exPaint();
  try {
    await EXT().toggle(r.id, want, options);
    notify(`${r.name} is ${want ? "on" : "off"}.`);
  } catch (error) {
    const msg = String(error && error.message || error);
    if (want && /require/i.test(msg) && !options.enableRequires) {
      const ok = await mcConfirm({ title: `Turn on what ${r.name} needs?`, message: `${msg} Turn on ${(r.requires || []).join(", ") || "those"} as well?`, confirm: "Turn on both" });
      exs.busy.delete(r.id);
      if (ok) return exToggle(r, want, { enableRequires: true });
    } else if (!want && /depend|cascade|requires/i.test(msg) && !options.cascade) {
      const ok = await mcConfirm({ title: `Turn off the extensions that need ${r.name}?`, message: msg, confirm: "Turn off all", danger: true });
      exs.busy.delete(r.id);
      if (ok) return exToggle(r, want, { cascade: true });
    } else notifyError(error);
  }
  exs.busy.delete(r.id);
  await exReload();
}

function exCard(r) {
  const [word, tone] = EXT_STATUS[r.status] || [r.status, ""];
  const card = el("article", { className: "ex-card" + (r.enabled ? " on" : "") });
  const perms = (r.permissions || []).map((p) => el("span", { className: "ex-perm" + ((r.granted || []).includes(p) ? " granted" : ""), textContent: p }));
  put(card,
    el("header", {},
      el("div", { className: "ex-title" }, el("h3", { textContent: r.name }), el("span", { className: "mc-hint", textContent: `v${r.version}${r.author ? ` by ${r.author}` : ""}` })),
      exSwitch(r)),
    el("p", { className: "ex-desc", textContent: r.description || "No description." }),
    el("div", { className: "ex-chips" }, mcChip(word, tone), mcChip(r.kind === "builtin" ? "Built in" : "Installed", ""), r.core ? mcChip("Core", "") : null, r.autoDisabled ? mcChip("Turned off after crashes", "bad") : null),
    r.reason && r.status !== "active" && r.status !== "enabled" ? el("div", { className: "ex-reason", textContent: r.reason }) : null,
    perms.length ? el("div", { className: "ex-perms" }, el("span", { className: "mc-hint", textContent: "Can:" }), ...perms) : el("div", { className: "mc-hint", textContent: "Asks for no permissions." }));
  const acts = el("div", { className: "mc-actions" });
  const logs = el("button", { className: "btn sm", type: "button", textContent: "Logs" });
  logs.onclick = () => exLogs(r);
  acts.append(logs);
  if ((r.settings || []).length) {
    const s = el("button", { className: "btn sm", type: "button", textContent: "Settings" });
    s.onclick = () => exSettings(r);
    acts.append(s);
  }
  if (r.kind !== "builtin") {
    const up = el("button", { className: "btn sm", type: "button", textContent: "Check for update" });
    up.onclick = () => exUpdate(r);
    acts.append(up);
    if (r.previousVersion) {
      const rb = el("button", { className: "btn sm", type: "button", textContent: `Roll back to ${r.previousVersion}` });
      rb.onclick = async () => { if (await mcConfirm({ title: `Roll ${r.name} back?`, message: `Return to version ${r.previousVersion}.`, confirm: "Roll back" })) { await mcSafe(() => EXT().rollback(r.id)); exReload(); } };
      acts.append(rb);
    }
    const rm = el("button", { className: "btn sm danger", type: "button", textContent: "Remove" });
    rm.onclick = () => exRemove(r);
    acts.append(rm);
  }
  card.append(acts);
  return card;
}

async function exUpdate(r) {
  let out;
  try { out = await EXT().update(r.id, false); } catch (error) {
    // A new permission is the one thing an update must ask about first.
    if (!/permission|confirm/i.test(String(error && error.message))) return notifyError(error);
    if (!await mcConfirm({ title: `${r.name} wants more access`, message: String(error.message), confirm: "Allow and update" })) return;
    out = await mcSafe(() => EXT().update(r.id, true));
  }
  if (!out) return;
  notify(out.upToDate ? `${r.name} is up to date.` : `${r.name} updated to ${out.version}.`);
  exReload();
}

async function exRemove(r) {
  const keep = el("label", { className: "ex-keep" }, el("input", { type: "checkbox" }), el("span", { textContent: "Keep its data (settings, storage, log)" }));
  const ok = await mcConfirm({ title: `Remove ${r.name}?`, message: "Its code is deleted and its tools and commands go away.", confirm: "Remove", danger: true, detail: keep });
  if (!ok) return;
  const keepData = keep.querySelector("input").checked;
  try { await EXT().remove(r.id, { keepData }); } catch (error) {
    if (!/cascade|depend|require/i.test(String(error && error.message))) return notifyError(error);
    if (!await mcConfirm({ title: "Other extensions need it", message: String(error.message), confirm: "Remove all", danger: true })) return;
    await mcSafe(() => EXT().remove(r.id, { keepData, cascade: true }));
  }
  notify(`${r.name} removed.`);
  exReload();
}

async function exLogs(r) {
  const d = mcDrawer(`${r.name} log`, "The tail of extension.log");
  const pre = el("pre", { className: "ex-log", textContent: "Loading..." });
  d.body.append(pre);
  try {
    const text = await EXT().logs(r.id);
    pre.textContent = (typeof text === "string" ? text : (text && text.text) || "").trim() || "Nothing logged yet.";
    pre.scrollTop = pre.scrollHeight;
  } catch (error) { pre.textContent = String(error && error.message || error); }
}

async function exSettings(r) {
  const d = mcDrawer(`${r.name} settings`, "Declared by the extension");
  let values = {};
  try { values = (await EXT().getSettings(r.id)) || {}; } catch (error) { notifyError(error); }
  const kv = Array.isArray(values) ? Object.fromEntries(values.map((s) => [s.key, s.value])) : values;
  for (const s of r.settings) {
    const cur = kv[s.key] !== undefined ? kv[s.key] : s.default;
    const input = s.type === "boolean"
      ? el("input", { type: "checkbox", checked: !!cur })
      : el("input", { className: "field", type: s.type === "number" ? "number" : "text", value: cur === undefined ? "" : String(cur) });
    input.onchange = async () => {
      const v = s.type === "boolean" ? input.checked : s.type === "number" ? Number(input.value) : input.value;
      if (await mcSafe(() => EXT().setSetting(r.id, s.key, v)) !== undefined) notify("Saved.");
    };
    d.body.append(el("label", { className: "ex-set" }, el("span", {}, el("b", { textContent: s.key }), s.description ? el("div", { className: "mc-hint", textContent: s.description }) : null), input));
  }
}

// Library -----------------------------------------------------------------------

async function exLoadLibrary() {
  try { exs.library = await EXT().library(exs.search || undefined); } catch (error) { exs.library = []; exs.libraryError = String(error && error.message || error); }
  if (exs.root && exs.root.isConnected && exs.tab === "library") exPaint();
}

function exLibrary(body) {
  const search = el("input", { className: "field", type: "search", placeholder: "Search the library", value: exs.search });
  search.setAttribute("aria-label", "Search the library");
  let t = null;
  search.oninput = () => { exs.search = search.value; clearTimeout(t); t = setTimeout(() => exLoadLibrary().then(() => { const s = exs.root.querySelector(".ex-body input[type=search]"); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }), 250); };
  const addr = el("button", { className: "btn sm", type: "button", textContent: "Library address..." });
  addr.onclick = async () => {
    const url = await askText({ title: "Library address", label: "A registry.json URL, or empty for the default", allowEmpty: true, confirmLabel: "Save" });
    if (url === null) return;
    await mcSafe(() => EXT().setLibrary(url || null));
    exs.library = null;
    exPaint();
  };
  body.append(el("div", { className: "ex-bar" }, search, addr));
  if (!exs.library) {
    body.append(el("div", { className: "ex-skel" }, el("div", { className: "skel" }), el("div", { className: "skel" })));
    exLoadLibrary();
    return;
  }
  if (exs.libraryError) {
    body.append(el("div", { className: "ex-reason", textContent: `Could not read the library: ${exs.libraryError}` }));
    exs.libraryError = null;
  }
  if (!exs.library.length) {
    body.append(el("div", { className: "mc-empty big", textContent: "Nothing in the library matches." }));
    return;
  }
  const grid = el("div", { className: "ex-grid" });
  for (const e of exs.library) {
    const card = el("article", { className: "ex-card" });
    const btn = el("button", { className: "btn sm " + (e.installed ? "" : "primary"), type: "button", textContent: e.updateAvailable ? "Update" : e.installed ? "Installed" : "Install" });
    btn.disabled = e.installed && !e.updateAvailable;
    btn.onclick = () => (e.installed ? exUpdate({ id: e.id, name: e.name }) : exReview({ id: e.id }));
    card.append(
      el("header", {}, el("div", { className: "ex-title" }, el("h3", { textContent: e.name }), el("span", { className: "mc-hint", textContent: `${e.latest ? `v${e.latest}` : ""}${e.author ? ` by ${e.author}` : ""}` })), btn),
      el("p", { className: "ex-desc", textContent: e.description || "" }),
      el("div", { className: "ex-chips" }, e.vaApproved ? mcChip("VA approved", "ok") : null, e.updateAvailable ? mcChip("Update available", "warn") : null, e.delphi ? mcChip(`Delphi ${e.delphi}`, "") : null));
    grid.append(card);
  }
  body.append(grid);
}

/** Plan first, so what is shown is exactly what would be installed, then confirm. */
async function exReview(source) {
  const plan = await mcSafe(() => EXT().plan(source));
  if (!plan) return;
  const { box, finish } = openModal({ className: "ex-confirm", label: `Install ${plan.name}` });
  const perms = plan.permissions || [];
  const fresh = new Set(plan.newPermissions || []);
  box.append(
    el("h3", { textContent: `${plan.current ? "Update" : "Install"} ${plan.name} ${plan.version}` }),
    el("p", { className: "mc-hint", textContent: plan.author ? `by ${plan.author}` : "Author not stated" }),
    el("div", { className: "ex-sha" }, mcChip(plan.checksumVerified ? "Checksum verified" : "Checksum not verified", plan.checksumVerified ? "ok" : "warn"), el("code", { textContent: String(plan.sha256 || "").slice(0, 16) })),
    el("h4", { textContent: perms.length ? "It will be able to:" : "It asks for no permissions." }));
  const list = el("ul", { className: "ex-plist" });
  for (const p of perms) list.append(el("li", { className: fresh.has(p.permission) ? "new" : "" }, el("code", { textContent: p.permission }), el("span", { textContent: p.description || "" }), fresh.has(p.permission) ? mcChip("new", "warn") : null));
  box.append(list);
  box.append(el("p", { className: "mc-hint", textContent: "Extensions run as code on this machine. Permissions are enforced for what they ask Delphi to do, not for the rest of the system. Install only what you trust." }));
  const missing = plan.missingRequires || [];
  let withRequires = false;
  if (missing.length) {
    const cb = el("input", { type: "checkbox" });
    cb.onchange = () => { withRequires = cb.checked; };
    box.append(el("label", { className: "ex-keep" }, cb, el("span", { textContent: `Also turn on ${missing.join(", ")}, which it needs` })));
  }
  const cancel = el("button", { className: "btn", type: "button", textContent: "Cancel" });
  const go = el("button", { className: "btn primary", type: "button", textContent: plan.current ? "Update" : "Install" });
  cancel.onclick = () => { finish(null); EXT().cancel(plan.token).catch(() => {}); };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const out = await EXT().install(plan.token, true, { enableRequires: withRequires });
      finish(true);
      notify(`${plan.name} ${out && out.version ? out.version : ""} installed.`);
      exs.tab = "installed";
      exs.library = null;
      exReload();
    } catch (error) { go.disabled = false; notifyError(error); }
  };
  box.append(el("div", { className: "ask-actions" }, cancel, go));
  go.focus();
}
