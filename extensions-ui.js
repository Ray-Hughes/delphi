// The Extensions page: what is installed and on, the library, and the
// confirmation that stands between a package and the machine. Everything goes
// through window.delphi.extensions (docs/extensions.md); the main process checks
// permissions and requirements again, so nothing here is the gate.

const EXT = () => window.delphi.extensions;
const exs = { tab: "installed", rows: null, contrib: null, library: null, search: "", busy: new Set(), listening: false, root: null, frames: new Map(), layer: null, anchor: null, bridging: false };

const EXT_STATUS = {
  active: ["Running", "ok"], enabled: ["On", "ok"], disabled: ["Off", "mute"], blocked: ["Needs another extension", "warn"],
  incompatible: ["Not compatible", "bad"], invalid: ["Invalid", "bad"], restarting: ["Restarting", "warn"], failed: ["Failed", "bad"],
};

/** The sidebar badge. Reads the list once in the background if nobody has yet. */
function exEnabledCount() {
  if (exs.rows === null && !exs.priming && window.delphi && window.delphi.extensions) {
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

/** Views of installed extensions that are on. The built-ins' views are screens Delphi already has. */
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
  const views = r.kind === "builtin" ? [] : exViewList().filter((v) => v.extension === r.id);
  for (const v of views) {
    const open = el("button", { className: "btn sm primary", type: "button", textContent: views.length > 1 ? `Open ${v.title || v.id}` : "Open" });
    open.onclick = () => navigate({ projectId: null, view: `ext:${v.id}`, query: "" });
    acts.append(open);
  }
  const logs = el("button", { className: "btn sm", type: "button", textContent: "Logs" });
  logs.onclick = () => exLogs(r);
  acts.append(logs);
  if ((r.settings || []).length) card.insertBefore(exSettings(r), null);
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
    if (frame.contentWindow) frame.contentWindow.postMessage({ delphiBridge: 1, type: "theme", css: tokenCss(tokens, scheme), scheme }, "*");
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
  if (!m || m.delphiBridge !== 1 || m.type || typeof m.method !== "string") return;
  const entry = [...exs.frames.values()].find((x) => x.frame.contentWindow === event.source);
  if (!entry) return;
  const reply = (body) => { if (entry.frame.contentWindow) entry.frame.contentWindow.postMessage({ delphiBridge: 1, id: m.id, ...body }, "*"); };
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
    case "openExternal": window.delphi.openExternal(call.url); return true;
    case "key":
      if (call.key === "k") openPalette();
      else if (call.key === "[") goBack();
      else if (call.key === "]") goForward();
      else if (call.key === ",") navigate({ projectId: null, view: "settings", query: "" });
      return true;
    default: return null;
  }
}
