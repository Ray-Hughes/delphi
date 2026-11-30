// The window's own chrome: the places rail, the breadcrumb trail, the sidebar
// toggle, the minimise, maximise and close buttons, and the cross-fade between
// pages. Loaded after polish-ui.js and used by app.js at call time, so it reaches
// the app's helpers (el, state, navigate) as globals. Nothing here builds markup
// from a string: every node is made with el() or the SVG helper and text goes in
// through textContent.
//
// The window buttons are drawn here rather than by the system. The native
// overlay Windows offers is painted above the page, where a drawer cannot reach
// it, which is why a drawer used to be pushed down under it. Drawn by the page,
// the buttons are ordinary elements: the top bar carries them, and a drawer that
// reaches the top edge carries a set of its own in its header, so they stay in
// reach with the drawer open and nothing has to make room for them.

const CH = {
  mode: { platform: "", panel: false, overlay: false },
  max: false,
  full: false,
  railSig: "",
  crumbSig: "",
};

const chSvg = (...paths) => mcSvg("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
  ...paths.map((d) => mcSvg("path", { d })));

// Window buttons ------------------------------------------------------------

const WC_GLYPH = {
  minimize: () => mcSvg("svg", { viewBox: "0 0 10 10", "aria-hidden": "true" }, mcSvg("path", { d: "M0 5.5h10", stroke: "currentColor", "stroke-width": "1", fill: "none" })),
  maximize: () => mcSvg("svg", { viewBox: "0 0 10 10", "aria-hidden": "true" }, mcSvg("rect", { x: "0.5", y: "0.5", width: "9", height: "9", stroke: "currentColor", "stroke-width": "1", fill: "none" })),
  restore: () => mcSvg("svg", { viewBox: "0 0 10 10", "aria-hidden": "true" },
    mcSvg("rect", { x: "0.5", y: "2.5", width: "7", height: "7", stroke: "currentColor", "stroke-width": "1", fill: "none" }),
    mcSvg("path", { d: "M2.5 2.5V0.5h7v7h-2", stroke: "currentColor", "stroke-width": "1", fill: "none" })),
  close: () => mcSvg("svg", { viewBox: "0 0 10 10", "aria-hidden": "true" }, mcSvg("path", { d: "M0.5 0.5l9 9M9.5 0.5l-9 9", stroke: "currentColor", "stroke-width": "1", fill: "none" })),
};

const winButtonsOn = () => CH.mode.overlay && !CH.mode.panel && !!(window.vesra && window.vesra.win);

/** A set of minimise, maximise and close buttons. Every set repaints itself when the window changes state. */
function chromeWindowButtons(extra = "") {
  const box = el("div", { className: `wc ${extra}`.trim(), role: "group" });
  box.setAttribute("aria-label", "Window controls");
  const make = (action, label) => {
    const b = el("button", { className: `wc-btn wc-${action}`, type: "button", title: label });
    b.setAttribute("aria-label", label);
    b.dataset.wc = action;
    b.onclick = (e) => { e.stopPropagation(); window.vesra.win.control(action).then(chromeWindowState).catch(() => {}); };
    return b;
  };
  box.append(make("minimize", "Minimize"), make("maximize", "Maximize"), make("close", "Close window"));
  paintWindowButtons(box);
  return box;
}

function paintWindowButtons(box) {
  const max = box.querySelector(".wc-maximize");
  if (max) {
    const label = CH.max ? "Restore down" : "Maximize";
    max.textContent = "";
    max.append((CH.max ? WC_GLYPH.restore : WC_GLYPH.maximize)());
    max.title = label;
    max.setAttribute("aria-label", label);
  }
  for (const [action, make] of [["minimize", WC_GLYPH.minimize], ["close", WC_GLYPH.close]]) {
    const b = box.querySelector(`.wc-${action}`);
    if (b && !b.firstChild) b.append(make());
  }
}

function chromeWindowState(s) {
  if (!s || typeof s !== "object") return;
  CH.max = !!s.maximized;
  CH.full = !!s.fullscreen;
  document.body.classList.toggle("win-max", CH.max);
  document.body.classList.toggle("win-full", CH.full);
  for (const box of document.querySelectorAll(".wc")) paintWindowButtons(box);
}

/** For a drawer: a set to sit in its own header, or null where the system draws them. */
function chromeDrawerButtons() {
  return winButtonsOn() ? chromeWindowButtons("wc-in") : null;
}

function mountTopButtons() {
  const host = document.getElementById("wc");
  if (!host) return;
  host.textContent = "";
  host.hidden = !winButtonsOn();
  document.body.classList.toggle("win-controls", winButtonsOn());
  if (host.hidden) return;
  host.append(...chromeWindowButtons().childNodes);
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", "Window controls");
  paintWindowButtons(host);
}

// Places rail ---------------------------------------------------------------

/**
 * The places, listed here rather than read from the sidebar. The rail used to
 * clone the sidebar's own place rows, and when the sidebar became context
 * sensitive in 2.1.2 those rows went away and the rail was left empty with
 * nothing to say so. Each entry navigates exactly as the old row did, and
 * which one is lit comes from sidebarPlace(), the same answer the sidebar's
 * context is drawn from, so the two cannot disagree.
 */
function railPlaces() {
  const go = (view) => () => navigate({ projectId: null, view, query: "" });
  const waiting = typeof needsYouTotal === "function" ? needsYouTotal() : 0;
  const running = typeof runsIn === "function" ? runsIn(["running"]).length : 0;
  const out = [
    { key: "today", icon: "house", label: "Home", run: go("today") },
    { key: "inbox", icon: "inbox", label: "Needs you", badge: waiting ? { text: String(waiting), hot: true } : null, run: go("inbox") },
    { key: "runs", icon: "runs", label: "Runs", badge: running ? { text: String(running), hot: false } : null, run: go("runs") },
    { key: "projects", icon: "folder", label: "Projects", run: go("projects") },
    { key: "all", icon: "list", label: "All work", run: go("new") },
    { key: "memory", icon: "memory", label: "Memory", run: go("memory") },
  ];
  if (HOME_VIEWS.includes("extensions")) out.push({ key: "extensions", icon: "puzzle", label: "Extensions", run: go("extensions") });
  if (typeof exViewList === "function") {
    for (const v of exViewList()) out.push({ key: `ext:${v.id}`, icon: "puzzle", label: v.title || v.id, run: go(`ext:${v.id}`) });
  }
  out.push({ key: "settings", icon: "gear", label: "Settings", run: go("settings"), bottom: true });
  return out;
}

/** Up and down between the rail's buttons, Home and End to its ends. */
function railArrows(e) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const btns = [...e.currentTarget.querySelectorAll(".rail-btn")];
  const at = btns.indexOf(document.activeElement);
  if (at < 0) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? btns.length - 1
    : Math.max(0, Math.min(btns.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
  btns[next].focus();
}

function paintPlacesRail() {
  const rail = document.getElementById("rail");
  if (!rail) return;
  const place = (typeof sidebarPlace === "function" ? sidebarPlace() : null) || (state.projectId && !state.query ? "projects" : null);
  const places = railPlaces();
  const sig = JSON.stringify([places.map((p) => [p.key, p.label, p.badge]), place, state.theme]);
  if (sig === CH.railSig && rail.childNodes.length) return;
  CH.railSig = sig;
  const had = document.activeElement && rail.contains(document.activeElement) ? document.activeElement.dataset.rail : null;
  rail.textContent = "";
  rail.onkeydown = railArrows;
  const top = el("div", { className: "rail-group" });
  const bottom = el("div", { className: "rail-group bottom" });
  for (const p of places) {
    const active = p.key === place;
    const b = el("button", { className: "rail-btn" + (active ? " active" : ""), type: "button", title: p.label });
    b.dataset.rail = p.key;
    b.setAttribute("aria-label", p.badge ? `${p.label}, ${p.badge.text}` : p.label);
    if (active) b.setAttribute("aria-current", "page");
    b.append(homeIcon(p.icon));
    if (p.badge) b.append(el("span", { className: "rail-badge" + (p.badge.hot ? " hot" : " live"), textContent: p.badge.text }));
    b.onclick = () => { $("search").value = ""; p.run(); };
    (p.bottom ? bottom : top).append(b);
  }
  const theme = el("button", { className: "rail-btn", type: "button" });
  theme.dataset.rail = "theme";
  if (typeof paintThemeButton === "function") paintThemeButton(theme);
  theme.onclick = () => cycleTheme().then(() => { CH.railSig = ""; paintPlacesRail(); });
  bottom.prepend(theme);
  rail.append(top, bottom);
  if (had) { const back = rail.querySelector(`[data-rail="${CSS.escape(had)}"]`); if (back) back.focus({ preventScroll: true }); }
}
// Breadcrumbs ---------------------------------------------------------------

const CRUMB_VIEWS = {
  new: "What's new", oracle: "Oracle", overview: "Overview", chat: "Chat", tasks: "Tasks", pads: "Pads", notes: "Memory",
  links: "Links", queue: "Queue", graph: "Mind map", reminders: "Reminders", history: "History", activity: "History",
  project: "Settings", workspace: "Settings",
};

function crumbTrail() {
  const home = () => navigate({ projectId: null, view: "today", query: "" });
  const trail = [];
  const p = typeof currentProject === "function" ? currentProject() : null;
  if (state.query) {
    trail.push(["Search", null], [`\u201c${state.query}\u201d`, null]);
  } else if (p) {
    trail.push(["Projects", () => navigate({ projectId: null, view: "projects", query: "" })]);
    trail.push([p.name, state.view === "overview" ? null : () => navigate({ projectId: p.id, view: "overview", query: "" }), safeColour(p.colour)]);
    if (state.view !== "overview") trail.push([CRUMB_VIEWS[state.view] || state.view, null]);
  } else if (typeof HOME_PAGES !== "undefined" && HOME_PAGES[state.view]) {
    trail.push(["Vesra", state.view === "today" ? null : home], [HOME_PAGES[state.view][0], null]);
  } else if (typeof isExtView === "function" && isExtView(state.view)) {
    trail.push(["Vesra", home], [document.getElementById("title").textContent || "Extension", null]);
  } else {
    trail.push(["Vesra", home], ["All work", state.view === "new" ? null : () => navigate({ projectId: null, view: "new", query: "" })]);
    if (state.view !== "new") trail.push([CRUMB_VIEWS[state.view] || state.view, null]);
  }
  return trail;
}

function paintCrumbs() {
  const box = document.getElementById("crumbs");
  if (!box) return;
  const trail = crumbTrail();
  const sig = JSON.stringify(trail.map((t) => [t[0], !!t[1]]));
  if (sig === CH.crumbSig) return;
  CH.crumbSig = sig;
  box.textContent = "";
  trail.forEach(([label, go, colour], i) => {
    const last = i === trail.length - 1;
    if (i) box.append(el("span", { className: "crumb-sep", textContent: "/", "aria-hidden": "true" }));
    const node = go ? el("button", { className: "crumb", type: "button" }) : el("span", { className: "crumb now" });
    if (colour) node.append(el("i", { className: "crumb-dot", style: `background:${colour}` }));
    node.append(el("span", { className: "crumb-t", textContent: label }));
    if (go) node.onclick = go;
    if (last) node.setAttribute("aria-current", "page");
    box.append(node);
  });
}

function paintChrome() {
  paintCrumbs();
  paintPlacesRail();
}

// Sidebar -------------------------------------------------------------------

const narrowShell = () => window.innerWidth <= 900;

function sidebarToggle(next) {
  const body = document.body;
  if (narrowShell()) {
    body.classList.toggle("side-open", next === undefined ? !body.classList.contains("side-open") : next);
  } else {
    const collapsed = next === undefined ? !body.classList.contains("side-collapsed") : !next;
    body.classList.toggle("side-collapsed", collapsed);
    PL_STORE.set("vesra.sidebar.collapsed", collapsed ? "1" : "0");
  }
  const open = narrowShell() ? body.classList.contains("side-open") : !body.classList.contains("side-collapsed");
  const b = document.getElementById("tb-side");
  if (b) { b.setAttribute("aria-expanded", String(open)); b.classList.toggle("on", open); }
}

// Page transitions ----------------------------------------------------------

/**
 * Runs a repaint inside a view transition, so moving between pages cross-fades
 * instead of cutting. Where the browser has none, or motion is off, it just runs.
 * The transition holds the page still until the repaint settles, so it is capped:
 * a slow page must never leave the window unresponsive.
 */
function chromeTransition(paint) {
  const quiet = (typeof motionOff === "function" && motionOff()) || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (quiet || typeof document.startViewTransition !== "function") return paint();
  let settle;
  const finished = new Promise((r) => { settle = r; });
  const t = document.startViewTransition(async () => { await Promise.race([Promise.resolve(paint()).catch(() => {}), new Promise((r) => setTimeout(r, 450))]); settle(); });
  t.finished.catch(() => {});
  return finished;
}

// Install -------------------------------------------------------------------

function installChrome() {
  const body = document.body;
  if (PL_STORE.get("vesra.sidebar.collapsed", "0") === "1") body.classList.add("side-collapsed");
  const tbSide = document.getElementById("tb-side");
  if (tbSide) {
    tbSide.onclick = () => sidebarToggle();
    sidebarToggle(narrowShell() ? false : !body.classList.contains("side-collapsed"));
  }
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") { e.preventDefault(); sidebarToggle(); }
    if (e.key === "Escape" && narrowShell() && body.classList.contains("side-open") && !document.querySelector(".overlay, .mc-drawer")) sidebarToggle(false);
  });
  // A narrow window shows the sidebar over the page, so choosing something in it, or anywhere else, puts it away.
  document.addEventListener("click", (e) => {
    if (!narrowShell() || !body.classList.contains("side-open") || !e.target.closest) return;
    if (e.target.closest("#tb-side")) return;
    const choosing = e.target.closest("#sidebar .proj, #sidebar .sb-link, #sidebar .cust-row") && !e.target.closest(".proj-more");
    if (!e.target.closest("#sidebar") || choosing) sidebarToggle(false);
  }, true);
  window.addEventListener("resize", () => {
    if (!narrowShell()) body.classList.remove("side-open");
    sidebarToggle(narrowShell() ? body.classList.contains("side-open") : !body.classList.contains("side-collapsed"));
  });

  if (window.vesra && window.vesra.win) {
    window.vesra.win.onState(chromeWindowState);
    window.vesra.win.control("state").then(chromeWindowState).catch(() => {});
  }
  window.vesra.onMode((m) => {
    CH.mode = { platform: m.platform, panel: !!m.panelMode, overlay: m.overlay === true };
    chromeWindowState(m);
    mountTopButtons();
  });
}
