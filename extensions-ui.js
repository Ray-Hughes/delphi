// The Extensions page: what is installed and on, the library, and the
// confirmation that stands between a package and the machine. Everything goes
// through window.vesra.extensions (docs/extensions.md); the main process checks
// permissions and requirements again, so nothing here is the gate.

const EXT = () => window.vesra.extensions;
const exs = { tab: "installed", rows: null, contrib: null, library: null, search: "", busy: new Set(), listening: false, root: null, frames: new Map(), layer: null, anchor: null, bridging: false };

const EXT_STATUS = {
  active: ["Running", "ok"], enabled: ["On", "ok"], disabled: ["Off", "mute"], blocked: ["Needs another extension", "warn"],
  incompatible: ["Not compatible", "bad"], invalid: ["Invalid", "bad"], restarting: ["Restarting", "warn"], failed: ["Failed", "bad"],
};

/** The sidebar badge. Reads the list once in the background if nobody has yet. */
function exEnabledCount() {
  if (exs.rows === null && !exs.priming && window.vesra && window.vesra.extensions) {
    exs.priming = true;
    exLoad().then(() => { sidebarSig = null; renderSidebar(); }).catch(() => { exs.rows = exs.rows || []; });
  }
  return (exs.rows || []).filter((r) => r.enabled).length;
}

/** The list and what the enabled extensions contribute, fetched together so the sidebar never sees one without the other. */
async function exLoad() {
  const [rows, contrib] = await Promise.all([EXT().list(), EXT().contributions().catch(() => null)]);
  exs.rows = rows;
  exs.contrib = contrib;
  exSyncNav();
}

const isExtView = (view) => typeof view === "string" && view.startsWith("ext:");

/** Views of installed extensions that are on. The built-ins' views are screens Vesra already has. */
function exViewList() {
  const byId = new Map((exs.rows || []).map((r) => [r.id, r]));
  return ((exs.contrib && exs.contrib.views) || []).filter((v) => { const r = byId.get(v.extension); return r && r.kind === "installed" && r.enabled; });
}

const exViewKey = () => exViewList().map((v) => v.id).join(",");

/** Makes each such view a place of its own: a sidebar row, a title, a palette entry. */
function exSyncNav() {
  for (let i = HOME_VIEWS.length - 1; i >= 0; i--) if (isExtView(HOME_VIEWS[i])) HOME_VIEWS.splice(i, 1);
  for (const key of Object.keys(HOME_PAGES)) if (isExtView(key)) delete HOME_PAGES[key];
  const byId = new Map((exs.rows || []).map((r) => [r.id, r]));
  for (const v of exViewList()) {
    HOME_VIEWS.push(`ext:${v.id}`);
    HOME_PAGES[`ext:${v.id}`] = [v.title || v.id, ""];
  }
  const live = new Set(exViewList().map((v) => v.id));
  for (const [id, entry] of exs.frames) if (!live.has(id)) { entry.frame.remove(); exs.frames.delete(id); }
}

/** Sidebar rows for the extensions' views, drawn by paintSidebar with its own row builder. */
function exNavRows(navRow) {
  return exViewList().map((v) => navRow(`ext:${v.id}`, "puzzle", v.title || v.id, null, () => navigate({ projectId: null, view: `ext:${v.id}`, query: "" })));
}

/** Palette entries: each view to open, and each command an installed extension contributes. */
function exPaletteEntries(go) {
  const out = [];
  if (!exs.contrib) { exEnabledCount(); return out; }
  const names = new Map((exs.rows || []).map((r) => [r.id, r.name]));
  const installed = new Set((exs.rows || []).filter((r) => r.kind === "installed" && r.enabled).map((r) => r.id));
  for (const v of exViewList()) out.push({ kind: "Extensions", label: v.title || v.id, hint: names.get(v.extension), icon: "puzzle", run: go({ projectId: null, view: `ext:${v.id}` }) });
  for (const c of exs.contrib.commands || []) {
    if (!installed.has(c.extension)) continue;
    out.push({ kind: "Extensions", label: c.title || c.id, hint: names.get(c.extension), icon: "puzzle", run: () => exRunCommand(c.id) });
  }
  return out;
}

/** Runs an extension command. An answer of { navigate: "<view id>" } opens that view. */
async function exRunCommand(id, args) {
  const result = await EXT().runCommand(id, args);
  const target = result && typeof result.navigate === "string" ? result.navigate : null;
  if (!target) return result;
  const view = exViewList().find((v) => v.id === target);
  if (view) await navigate({ projectId: null, view: `ext:${view.id}`, query: "" });
  else if (/^[a-z]+\.main$/.test(target) && ["memory", "tasks"].includes(target.split(".")[0])) await navigate({ projectId: null, view: target === "memory.main" ? "memory" : "new", query: "" });
  return result;
}

function exListen() {
  if (exs.listening || !EXT() || typeof EXT().onEvent !== "function") return;
  exs.listening = true;
  EXT().onEvent((ev) => {
    if (!ev) return;
    if (ev.type === "notice") notify(ev.message || `${ev.name || ev.id}: notice`, { error: ev.change === "auto-disabled" });
    if ((ev.type === "changed" || ev.type === "notice") && !state.projectId) exReload();
  });
}

async function exReload() {
  try { await exLoad(); } catch (error) { notifyError(error); exs.rows = exs.rows || []; }
  if (exs.root && exs.root.isConnected) exPaint();
  if (typeof sidebarSig !== "undefined") { sidebarSig = null; renderSidebar(); }
  // The view being looked at was turned off or removed: leave it rather than show a stale frame.
  if (isExtView(state.view) && !exViewList().some((v) => `ext:${v.id}` === state.view)) { exHideFrames(); refresh(); }
}

async function renderExtensionsPage(root) {
  exs.root = root;
  root.className += " ex-page";
  if (!EXT()) {
    root.append(emptyState ? emptyState("Extensions are not in this build.", "Update Vesra to manage extensions here.") : el("div", { textContent: "Extensions are not in this build." }));
    return;
  }
  exListen();
  root.append(el("div", { className: "ex-skel" }, el("div", { className: "skel" }), el("div", { className: "skel" }), el("div", { className: "skel" })));
  await exReload();
}

function exPaint() {
  const root = exs.root;
  if (typeof renderSidebar === "function") renderSidebar();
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
  put(card,
    el("header", {},
      el("div", { className: "ex-title" }, el("h3", { textContent: r.name }), el("span", { className: "mc-hint", textContent: `v${r.version}${r.author ? ` by ${r.author}` : ""}` })),
      exSwitch(r)),
    el("p", { className: "ex-desc", textContent: r.description || "No description." }),
    el("div", { className: "ex-chips" }, mcChip(word, tone), mcChip(r.kind === "builtin" ? "Built in" : "Installed", ""), r.core ? mcChip("Core", "") : null, r.autoDisabled ? mcChip("Turned off after crashes", "bad") : null),
    el("div", { className: "ex-permline mc-hint", textContent: exPermSummary((r.permissions || []).length) }),
    el("div", { className: "ex-foot" }, exMoreButton(r.id, () => exDetails(r))));
  return card;
}

const exPermSummary = (n) => (n ? `${n} permission${n === 1 ? "" : "s"}` : "Asks for no permissions");

// The sentences the host shows at install (src/extensions/permissions.js), for
// packages already installed, whose rows carry the permission names only.
const EXT_PERMS = {
  "tasks:read": "Read your tasks", "tasks:write": "Create and change your tasks", "projects:read": "See your projects and the folders attached to them",
  "memory:read": "Search Vesra memory", "memory:write": "Save to Vesra memory", "fs:workspace": "Create, list and remove git worktrees",
  "agent:session": "Start and resume agent sessions", "github:read": "Read from GitHub", "github:review": "Comment on and submit reviews on GitHub",
};

function exPermWords(p) {
  if (EXT_PERMS[p]) return EXT_PERMS[p];
  if (p === "net:github") return "Talk to the configured GitHub host";
  return p.startsWith("net:") ? `Make network requests to ${p.slice(4)}` : p;
}

function exMoreButton(id, open) {
  const b = el("button", { className: "btn sm", type: "button", textContent: "See more" });
  b.dataset.exMore = id;
  b.setAttribute("aria-haspopup", "dialog");
  b.onclick = open;
  return b;
}

/** Keeps Tab inside the dialog: openModal handles Escape and the scrim but not focus. */
function exTrap(event, box) {
  if (event.key !== "Tab") return;
  const found = [...box.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]')].filter((n) => !n.disabled && n.offsetParent !== null);
  if (!found.length) return;
  const first = found[0];
  const last = found[found.length - 1];
  const at = document.activeElement;
  if (!box.contains(at)) { event.preventDefault(); first.focus(); }
  else if (event.shiftKey && at === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && at === last) { event.preventDefault(); first.focus(); }
}

/** The modal both kinds of card open: a header, a body that scrolls inside itself, and a footer of actions. */
function exDialog({ id, title, sub, chips }) {
  const modal = openModal({ className: "ex-detail", label: title, onKey: (e) => exTrap(e, modal.box) });
  const x = el("button", { className: "btn sm", type: "button", textContent: "Close" });
  x.onclick = () => modal.finish(null);
  const body = el("div", { className: "ex-d-body" });
  const foot = el("div", { className: "ex-d-foot" });
  modal.box.append(
    el("header", { className: "ex-d-head" }, el("div", { className: "ex-d-title" }, el("h3", { textContent: title }), sub ? el("div", { className: "mc-hint", textContent: sub }) : null, chips && chips.length ? el("div", { className: "ex-chips" }, ...chips) : null), x),
    body, foot);
  // Whatever repainted the page behind the dialog replaced the button focus would go back to.
  modal.promise.then(() => {
    const again = document.querySelector(`[data-ex-more="${CSS.escape(id)}"]`);
    if (again && (!document.activeElement || document.activeElement === document.body)) again.focus({ preventScroll: true });
  });
  x.focus();
  return { ...modal, body, foot };
}

const exSection = (title, ...kids) => el("section", { className: "ex-sec" }, el("h4", { textContent: title }), ...kids);

function exLink(url) {
  if (!/^https?:\/\//i.test(String(url || ""))) return el("code", { textContent: String(url || "") });
  const a = el("a", { href: url, textContent: url, className: "ex-link" });
  a.onclick = (e) => { e.preventDefault(); window.vesra.openExternal(url); };
  return a;
}

function exPermList(items) {
  const list = el("ul", { className: "ex-plist" });
  for (const p of items) list.append(el("li", {}, el("code", { textContent: p.permission }), el("span", { textContent: p.description }), p.chip || null));
  return list;
}

const exSourceRows = (rows) => el("dl", { className: "ex-facts" }, ...rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", {}, v)]));

/** Everything the card leaves out, for an installed or built-in extension. */
function exDetails(r) {
  const [word, tone] = EXT_STATUS[r.status] || [r.status, ""];
  const d = exDialog({
    id: r.id, title: r.name, sub: `v${r.version}${r.author ? ` by ${r.author}` : ""}`,
    chips: [mcChip(word, tone), mcChip(r.kind === "builtin" ? "Built in" : "Installed", ""), r.core ? mcChip("Core", "") : null, r.autoDisabled ? mcChip("Turned off after crashes", "bad") : null],
  });
  d.body.append(el("p", { className: "ex-d-desc", textContent: r.description || "No description." }));
  if (r.reason && r.status !== "active" && r.status !== "enabled") d.body.append(el("div", { className: "ex-reason", textContent: r.reason }));
  const perms = r.permissions || [];
  d.body.append(exSection(perms.length ? "Permissions" : "Permissions: none", perms.length
    ? exPermList(perms.map((p) => ({ permission: p, description: exPermWords(p), chip: (r.granted || []).includes(p) ? mcChip("Allowed", "ok") : mcChip("Not allowed", "warn") })))
    : el("p", { className: "mc-hint", textContent: "It asks for no permissions." })));
  if ((r.requires || []).length) d.body.append(exSection("Requires", el("div", { className: "ex-chips" }, ...r.requires.map((id) => mcChip(id, "")))));
  if ((r.settings || []).length) d.body.append(exSettings(r));
  if (r.kind !== "builtin") {
    const rows = [];
    if (r.repo) rows.push(["Source", exLink(r.repo)]);
    if (r.sha256) rows.push(["Checksum", el("code", { className: "ex-sha256", textContent: r.sha256 })]);
    if (r.source && r.source !== "builtin") rows.push(["Installed from", el("span", { textContent: String(r.source) })]);
    if (rows.length) d.body.append(exSection("Package", exSourceRows(rows)));
  }
  const pre = el("pre", { className: "ex-log", tabIndex: 0, textContent: "Loading..." });
  d.body.append(exSection("Log", pre));
  exLogInto(pre, r);
  const act = (label, cls, run) => {
    const b = el("button", { className: `btn sm ${cls}`.trim(), type: "button", textContent: label });
    b.onclick = run;
    d.foot.append(b);
  };
  if (r.kind !== "builtin") {
    for (const v of exViewList().filter((x) => x.extension === r.id)) {
      act(exViewList().filter((x) => x.extension === r.id).length > 1 ? `Open ${v.title || v.id}` : "Open", "primary", () => { d.finish(null); navigate({ projectId: null, view: `ext:${v.id}`, query: "" }); });
    }
    act("Check for update", "", async () => { if (await exUpdate(r)) d.finish(null); });
    if (r.previousVersion) {
      act(`Roll back to ${r.previousVersion}`, "", async () => {
        if (await mcConfirm({ title: `Roll ${r.name} back?`, message: `Return to version ${r.previousVersion}.`, confirm: "Roll back" })) { d.finish(null); await mcSafe(() => EXT().rollback(r.id)); exReload(); }
      });
    }
    act("Remove", "danger", async () => { if (await exRemove(r)) d.finish(null); });
  }
  if (!d.foot.children.length) d.foot.remove();
}

/** A library entry: what is known up front, then what the package itself says once it has been fetched and checked. */
async function exLibraryDetails(e) {
  const d = exDialog({
    id: e.id, title: e.name, sub: `${e.latest ? `v${e.latest}` : ""}${e.author ? ` by ${e.author}` : ""}`,
    chips: [e.vaApproved ? mcChip("VA approved", "ok") : null, e.updateAvailable ? mcChip("Update available", "warn") : null, e.installed && !e.updateAvailable ? mcChip("Installed", "") : null],
  });
  d.body.append(el("p", { className: "ex-d-desc", textContent: e.description || "No description." }));
  const facts = [["Compatibility", el("span", { textContent: e.vesra ? `Vesra ${e.vesra}` : "Not stated" })]];
  if (e.repo) facts.push(["Source", exLink(e.repo)]);
  d.body.append(exSection("Package", exSourceRows(facts)));
  const slot = el("div", { className: "ex-sec-slot" }, el("p", { className: "mc-hint", textContent: "Checking the package for what it asks for..." }));
  d.body.append(slot);
  const install = el("button", { className: "btn sm " + (e.installed && !e.updateAvailable ? "" : "primary"), type: "button", textContent: e.updateAvailable ? "Update" : e.installed ? "Installed" : "Install" });
  install.disabled = e.installed && !e.updateAvailable;
  install.onclick = () => { d.finish(null); if (e.installed) exUpdate({ id: e.id, name: e.name }); else exReview({ id: e.id }); };
  d.foot.append(install);
  let plan = null;
  // The plan is how a library entry's permissions are known: they live in the package, not the registry.
  d.promise.then(() => { if (plan) EXT().cancel(plan.token).catch(() => {}); });
  try { plan = await EXT().plan({ id: e.id }); } catch (error) {
    slot.textContent = "";
    slot.append(el("div", { className: "ex-reason", textContent: `Could not read the package: ${String(error && error.message || error)}` }));
    return;
  }
  if (!slot.isConnected) { EXT().cancel(plan.token).catch(() => {}); plan = null; return; }
  const perms = plan.permissions || [];
  slot.textContent = "";
  slot.append(
    exSection(perms.length ? "Permissions it will ask for" : "Permissions: none", perms.length ? exPermList(perms) : el("p", { className: "mc-hint", textContent: "It asks for no permissions." })),
    ...((plan.requires || []).length ? [exSection("Requires", el("div", { className: "ex-chips" }, ...plan.requires.map((id) => mcChip(id, (plan.missingRequires || []).includes(id) ? "warn" : ""))), (plan.missingRequires || []).length ? el("p", { className: "mc-hint", textContent: `${plan.missingRequires.join(", ")} would need to be turned on too.` }) : null)] : []),
    exSection("Checksum", el("div", { className: "ex-sha" }, mcChip(plan.checksumVerified ? "Verified" : "Not verified", plan.checksumVerified ? "ok" : "warn"), el("code", { className: "ex-sha256", textContent: plan.sha256 || "" }))));
}

async function exUpdate(r) {
  let out;
  try { out = await EXT().update(r.id, false); } catch (error) {
    // A new permission is the one thing an update must ask about first.
    if (!/permission|confirm/i.test(String(error && error.message))) return notifyError(error);
    if (!await mcConfirm({ title: `${r.name} wants more access`, message: String(error.message), confirm: "Allow and update" })) return;
    out = await mcSafe(() => EXT().update(r.id, true));
  }
  if (!out) return false;
  notify(out.upToDate ? `${r.name} is up to date.` : `${r.name} updated to ${out.version}.`);
  exReload();
  return !out.upToDate;
}

async function exRemove(r) {
  const keep = el("label", { className: "ex-keep" }, el("input", { type: "checkbox" }), el("span", { textContent: "Keep its data (settings, storage, log)" }));
  const ok = await mcConfirm({ title: `Remove ${r.name}?`, message: "Its code is deleted and its tools and commands go away.", confirm: "Remove", danger: true, detail: keep });
  if (!ok) return false;
  const keepData = keep.querySelector("input").checked;
  try { await EXT().remove(r.id, { keepData }); } catch (error) {
    if (!/cascade|depend|require/i.test(String(error && error.message))) { notifyError(error); return false; }
    if (!await mcConfirm({ title: "Other extensions need it", message: String(error.message), confirm: "Remove all", danger: true })) return false;
    await mcSafe(() => EXT().remove(r.id, { keepData, cascade: true }));
  }
  notify(`${r.name} removed.`);
  exReload();
  return true;
}

async function exLogInto(pre, r) {
  try {
    const text = await EXT().logs(r.id);
    pre.textContent = (typeof text === "string" ? text : (text && text.text) || "").trim() || "Nothing logged yet.";
    pre.scrollTop = pre.scrollHeight;
  } catch (error) { pre.textContent = String(error && error.message || error); }
}

/** The settings an extension declares, as fields in its own card. Each saves as it changes. */
function exSettings(r) {
  const box = el("div", { className: "ex-settings" }, el("h4", { textContent: "Settings" }));
  for (const s of r.settings) {
    const cur = s.value !== undefined && s.value !== null ? s.value : s.default;
    const id = `exset-${r.id}-${s.key}`;
    const input = s.type === "boolean"
      ? el("input", { type: "checkbox", id, checked: !!cur })
      : el("input", { className: "field", id, type: s.type === "number" ? "number" : "text", value: cur === undefined || cur === null ? "" : String(cur) });
    input.onchange = async () => {
      const v = s.type === "boolean" ? input.checked : s.type === "number" ? Number(input.value) : input.value;
      if (s.type === "number" && !Number.isFinite(v)) { input.value = String(cur ?? ""); return; }
      if (await mcSafe(() => EXT().setSetting(r.id, s.key, v)) !== undefined) { s.value = v; notify("Saved."); }
    };
    const label = el("label", { className: "ex-set", htmlFor: id }, el("span", {}, el("b", { textContent: s.key }), s.description ? el("div", { className: "mc-hint", textContent: s.description }) : null), input);
    box.append(label);
  }
  return box;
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
    const more = exMoreButton(e.id, () => exLibraryDetails(e));
    card.append(
      el("header", {}, el("div", { className: "ex-title" }, el("h3", { textContent: e.name }), el("span", { className: "mc-hint", textContent: `${e.latest ? `v${e.latest}` : ""}${e.author ? ` by ${e.author}` : ""}` }))),
      el("p", { className: "ex-desc", textContent: e.description || "" }),
      el("div", { className: "ex-chips" }, e.vaApproved ? mcChip("VA approved", "ok") : null, e.updateAvailable ? mcChip("Update available", "warn") : null, e.vesra ? mcChip(`Vesra ${e.vesra}`, "") : null),
      el("div", { className: "ex-permline mc-hint", textContent: "Permissions are listed under See more" }),
      el("div", { className: "ex-foot" }, btn, more));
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
  box.append(el("p", { className: "mc-hint", textContent: "Extensions run as code on this machine. Permissions are enforced for what they ask Vesra to do, not for the rest of the system. Install only what you trust." }));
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

// Mounting a view ------------------------------------------------------------------
// The page an extension's view returns is shown in a sandboxed iframe (ext-frame.js
// has the document, the policy and the bridge rules). One frame per view is kept
// in a layer of its own, shown over the content pane and hidden elsewhere, because
// a frame that is detached and attached again reloads and drops whatever the
// person was in the middle of.

/** What the frame is painted with: the host's tokens as they are now, and whether that is dark. */
function exTokens() {
  const style = getComputedStyle(document.documentElement);
  const tokens = {};
  for (const name of FRAME_TOKENS) {
    const value = style.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  const probe = el("i", { style: "position:fixed;visibility:hidden;background:var(--bg)" });
  document.body.append(probe);
  const rgb = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(getComputedStyle(probe).backgroundColor) || [0, 255, 255, 255];
  probe.remove();
  const dark = (0.2126 * rgb[1] + 0.7152 * rgb[2] + 0.0722 * rgb[3]) < 128;
  return { tokens, scheme: dark ? "dark" : "light" };
}

function exLayer() {
  if (!exs.layer) {
    exs.layer = el("div", { className: "ext-layer", hidden: true });
    document.body.append(exs.layer);
    window.addEventListener("resize", exPlace);
    window.addEventListener("message", exOnMessage);
    new MutationObserver(exRetheme).observe(document.documentElement, { attributes: true });
    if (window.matchMedia) window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", exRetheme);
  }
  return exs.layer;
}

function exHideFrames() {
  if (exs.layer) exs.layer.hidden = true;
  if (exs.anchorObserver) { exs.anchorObserver.disconnect(); exs.anchorObserver = null; }
  exs.anchor = null;
}

/** Puts the layer exactly over the content pane, and shows only the frame in view. */
function exPlace() {
  const anchor = exs.anchor;
  if (!exs.layer || !anchor || !anchor.isConnected) return;
  const r = anchor.getBoundingClientRect();
  Object.assign(exs.layer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}

let exThemeKey = "";
function exRetheme() {
  if (!exs.frames.size) return;
  const { tokens, scheme } = exTokens();
  const key = JSON.stringify([tokens, scheme]);
  if (key === exThemeKey) return;
  exThemeKey = key;
  for (const { frame } of exs.frames.values()) {
    if (frame.contentWindow) frame.contentWindow.postMessage({ vesraBridge: 1, type: "theme", css: tokenCss(tokens, scheme), scheme }, "*");
  }
}

/** What the host knows about the extension behind a view: the only things its frame may ask for. */
function exWho(view) {
  const row = (exs.rows || []).find((r) => r.id === view.extension) || {};
  const mine = (list) => ((exs.contrib && exs.contrib[list]) || []).filter((x) => x.extension === view.extension).map((x) => x.id);
  return { extension: view.extension, name: row.name || view.extension, views: mine("views"), commands: mine("commands"), permissions: row.permissions || [] };
}

async function exCreateFrame(view) {
  const { tokens, scheme } = exTokens();
  const out = await EXT().runView(view.id, { action: "ui", theme: scheme });
  const html = out && (typeof out.html === "string" ? out.html : out.result && out.result.html);
  if (typeof html !== "string" || !html) throw new Error(`${view.title || view.id} did not return a page. A view that answers { action: "ui" } with { html } can be opened here.`);
  const frame = el("iframe", { className: "ext-frame", title: view.title || view.id });
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  // The page is fetched from the host's own scheme, which carries the frame's policy; see main.js.
  const page = await EXT().frame(buildSrcdoc(html, { tokens, scheme }));
  frame.src = page.url;
  exLayer().append(frame);
  exThemeKey = JSON.stringify([tokens, scheme]);
  const entry = { viewId: view.id, frame, who: exWho(view) };
  exs.frames.set(view.id, entry);
  return entry;
}

async function renderExtensionView(root) {
  const viewId = state.view.slice(4);
  root.className += " ext-view";
  if (!EXT()) { exHideFrames(); root.append(emptyState("Extensions are not in this build.")); return; }
  if (!exs.contrib) await exLoad();
  const view = exViewList().find((v) => v.id === viewId);
  if (!view) {
    exHideFrames();
    const back = el("button", { className: "btn sm", type: "button", textContent: "Open Extensions" });
    back.onclick = () => navigate({ projectId: null, view: "extensions", query: "" });
    root.append(el("div", { className: "empty" }, el("strong", { textContent: "That view is not available" }), "Its extension is off or has been removed. ", back));
    return;
  }
  let entry = exs.frames.get(viewId);
  if (!entry) {
    root.append(el("div", { className: "ex-skel" }, el("div", { className: "skel" })));
    try { entry = await exCreateFrame(view); } catch (error) {
      if (!root.isConnected) return;
      exHideFrames();
      root.textContent = "";
      const retry = el("button", { className: "btn sm", type: "button", textContent: "Try again" });
      retry.onclick = () => refresh();
      root.append(el("div", { className: "empty" }, el("strong", { textContent: `${view.title || view.id} could not be opened` }), String(error && error.message || error), " ", retry));
      return;
    }
  }
  // The render may have moved on while the page was being fetched.
  if (!root.isConnected || state.view !== `ext:${viewId}`) return;
  root.textContent = "";
  const layer = exLayer();
  for (const other of exs.frames.values()) other.frame.hidden = other.viewId !== viewId;
  exs.anchor = root;
  if (exs.anchorObserver) exs.anchorObserver.disconnect();
  exs.anchorObserver = new ResizeObserver(exPlace);
  exs.anchorObserver.observe(root);
  layer.hidden = false;
  exPlace();
  exRetheme();
}

/** A message from a frame. Anything not from a frame this module made is ignored. */
async function exOnMessage(event) {
  const m = event.data;
  if (!m || m.vesraBridge !== 1 || m.type || typeof m.method !== "string") return;
  const entry = [...exs.frames.values()].find((x) => x.frame.contentWindow === event.source);
  if (!entry) return;
  const reply = (body) => { if (entry.frame.contentWindow) entry.frame.contentWindow.postMessage({ vesraBridge: 1, id: m.id, ...body }, "*"); };
  try {
    entry.who = exWho({ extension: entry.who.extension });
    reply({ ok: true, result: (await exBridgeCall(entry, authorize(entry.who, m.method, m.args))) ?? null });
  } catch (error) {
    reply({ ok: false, error: { message: String((error && error.message) || error), code: error && error.code } });
  }
}

async function exBridgeCall(entry, call) {
  switch (call.run) {
    case "runView": return EXT().runView(call.id, call.args);
    case "runCommand": return exRunCommand(call.id, call.args);
    case "notify": notify(`${entry.who.name}: ${call.message}`); return true;
    case "openExternal": window.vesra.openExternal(call.url); return true;
    case "key":
      if (call.key === "k") openPalette();
      else if (call.key === "[") goBack();
      else if (call.key === "]") goForward();
      else if (call.key === ",") navigate({ projectId: null, view: "settings", query: "" });
      return true;
    default: return null;
  }
}
