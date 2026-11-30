/* The context sidebar. The icon rail on the far left chooses the place; this
   column then shows what belongs to that place: Home its pinned views and
   shortcuts, Inbox its filters, Runs its states and agents, All work its saved
   views and layouts, Memory its console tabs, Extensions what is installed,
   Settings every section with a scroll-spy. paintSidebar in app.js builds the
   projects part and calls sbContext here for the rest.

   Everything is fixed markup or text through el(), never database strings as
   HTML. Loaded before app.js; helpers it borrows are read at call time. */

const SB_ICONS = {
  today: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none"/>',
  upcoming: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17M10 15h5M13 13l2 2-2 2"/>',
  overdue: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  unassigned: '<circle cx="12" cy="9" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  flag: '<path d="M6 21V4M6 5h11l-2 4 2 4H6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  rows: '<rect x="4" y="5" width="16" height="3.5" rx="1"/><rect x="4" y="10.5" width="16" height="3.5" rx="1"/><rect x="4" y="16" width="16" height="3.5" rx="1"/>',
  board: '<rect x="4" y="4" width="4.6" height="16" rx="1.2"/><rect x="9.7" y="4" width="4.6" height="10" rx="1.2"/><rect x="15.4" y="4" width="4.6" height="13" rx="1.2"/>',
  grid: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 14.5h16M10 4v16"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17M8 14h2M14 14h2M8 17h2"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  keys: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
  command: '<path d="M9 9h6v6H9zM9 9V6.5A2.5 2.5 0 1 0 6.5 9H9zm6 0V6.5A2.5 2.5 0 1 1 17.5 9H15zM9 15v2.5A2.5 2.5 0 1 1 6.5 15H9zm6 0v2.5a2.5 2.5 0 1 0 2.5-2.5H15z"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  hourglass: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9"/>',
  check: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  xcircle: '<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
  queue: '<path d="M4 7h11M4 12h11M4 17h7"/><path d="m17 14 3 3-3 3"/>',
  shield: '<path d="M12 3 5 6v5.5c0 4.3 2.8 7.6 7 9.5 4.2-1.9 7-5.2 7-9.5V6z"/><path d="m9 12 2.2 2.2L15 10"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.8M12 17h.01"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  overview: '<rect x="3.5" y="3.5" width="7.5" height="9" rx="1.8"/><rect x="13" y="3.5" width="7.5" height="5" rx="1.8"/><rect x="13" y="10.5" width="7.5" height="10" rx="1.8"/><rect x="3.5" y="14.5" width="7.5" height="6" rx="1.8"/>',
  items: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
  graph: '<circle cx="6" cy="7" r="2.3"/><circle cx="18" cy="6" r="2.3"/><circle cx="12" cy="18" r="2.3"/><path d="m8 8 8-1.5M7 9l4 7M17 8l-4 8"/>',
  pulse: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>',
  scroll: '<path d="M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 0 3-3V4"/><path d="M7 4a3 3 0 0 0-3 3v1h3M11 9h4M11 13h4"/>',
  steps: '<path d="M7 5c2 0 3 1.5 3 3.5S9 12 7 12 4 10.5 4 8.5 5 5 7 5zM8 15.5h-2M17 12c2 0 3 1.5 3 3.5s-1 3.5-3 3.5-3-1.5-3-3.5 1-3.5 3-3.5zM18 8h-2"/>',
  admin: '<path d="M12 3 5 6v5.5c0 4.3 2.8 7.6 7 9.5 4.2-1.9 7-5.2 7-9.5V6z"/><circle cx="12" cy="11" r="2"/><path d="M12 13v3"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  book: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4"/>',
  term: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m7 10 3 2-3 2M12 15h5"/>',
  bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5h4"/>',
  db: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-4M4 5v3h3M4 13a8 8 0 0 0 14 4M20 19v-3h-3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>',
  group: '<rect x="4" y="4" width="16" height="6" rx="1.5"/><rect x="4" y="14" width="16" height="6" rx="1.5"/>',
  sort: '<path d="M7 5v14M4 16l3 3 3-3M17 19V5M14 8l3-3 3 3"/>',
};

const sbSwap = { place: undefined };

function sbIcon(name, cls = "") {
  if (!SB_ICONS[name]) return homeIcon(name, cls);
  const holder = document.createElement("span");
  holder.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SB_ICONS[name]}</svg>`;
  return holder.firstChild;
}

/** A link: icon, label, and a count or badge on the right. */
function sbLink({ icon, label, count, badge, live, active, kbd, title, go, key }) {
  const row = el("div", { className: "sb-link" + (active ? " active" : ""), tabIndex: 0, role: "button" });
  if (key) row.dataset.row = "sb-" + key;
  row.title = title || label;
  if (active) row.setAttribute("aria-current", "true");
  row.append(el("span", { className: "sb-ico" }, sbIcon(icon)), el("span", { className: "sb-name", textContent: label }));
  if (kbd) row.append(el("span", { className: "sb-kbd" }, ...kbd.map((k) => el("kbd", { textContent: k }))));
  if (live) row.append(el("span", { className: "sb-badge live" }, el("span", { className: "live-dot" }), String(live)));
  else if (badge) row.append(el("span", { className: "sb-badge hot", textContent: String(badge) }));
  else if (count !== undefined && count !== null && count !== "") row.append(el("span", { className: "sb-count", textContent: String(count) }));
  const open = () => { $("search").value = ""; go(); };
  row.onclick = open;
  row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
  return row;
}

/** A caps section label with an optional action button at its right. */
function sbHead(label, { icon, action } = {}) {
  const head = el("div", { className: "sb-head" });
  if (icon) head.append(el("span", { className: "sb-ico" }, sbIcon(icon)));
  head.append(el("span", { className: "sb-title", textContent: label }), el("span", { className: "grow" }));
  if (action) {
    const b = el("button", { className: "sb-add", type: "button", title: action.title });
    b.setAttribute("aria-label", action.title);
    b.append(sbIcon(action.icon || "plus"));
    b.onclick = (e) => { e.stopPropagation(); action.go(); };
    head.append(b);
  }
  return head;
}

function sbSection(label, rows, opts) {
  return el("section", { className: "sb-sec" }, sbHead(label, opts), el("div", { className: "sb-list" }, ...rows));
}

const SB_TITLES = {
  today: ["house", "Home", "Your day at a glance"],
  inbox: ["inbox", "Inbox", "What is waiting on you"],
  runs: ["runs", "Agents", "Runs and who is working"],
  all: ["layers", "All work", "Every project, one list"],
  memory: ["memory", "Memory", "What agents remember"],
  extensions: ["puzzle", "Extensions", "Add-ons and their views"],
  settings: ["gear", "Settings", "How Vesra behaves"],
  project: ["folder", "Projects", "Open a project"],
  projects: ["folder", "Projects", "Open a project"],
};

/** The settings sections, in the order the page lists them. */
const SB_SETTINGS = [
  ["general", "General and appearance", "sliders"], ["ai", "AI and agents", "spark"], ["integrations", "Integrations", "plug"],
  ["memory", "Memory bank", "memory"], ["projects", "Projects and workbenches", "folder"], ["terminal", "Terminal", "term"],
  ["notifications", "Notifications", "bell"], ["safety", "Safety guard", "shield"], ["data", "Data and backups", "db"],
  ["shortcuts", "Keyboard shortcuts", "keys"], ["extensions", "Extensions", "puzzle"], ["about", "Advanced and about", "info"],
];

const sbGo = (view, extra = {}) => () => navigate({ projectId: null, view, query: "", ...extra });

/** Opens All work narrowed to a saved view. A filter belongs to the trip that set it. */
async function sbTaskView(filter) {
  if (state.projectId || state.view !== "tasks") await navigate({ projectId: null, view: "tasks", query: "" });
  state.taskFilter = filter;
  if (filter === "done") state.showDone = true;
  refresh();
}

const sbToday = () => (typeof todayItems === "function" ? todayItems().length : 0);
const sbOpen = () => state.everyTask.filter((t) => t.status !== "done");

const SB_VIEWS = {
  all: ["Open work", "layers", () => sbOpen().length, null],
  today: ["Today", "today", () => sbToday(), "today"],
  upcoming: ["Upcoming", "upcoming", (t) => sbOpen().filter(sbIsUpcoming).length, "upcoming"],
  overdue: ["Overdue", "overdue", () => sbOpen().filter(isOverdue).length, "overdue"],
  unassigned: ["Unassigned", "unassigned", () => sbOpen().filter((t) => !t.assignee).length, "unassigned"],
  high: ["High priority", "flag", () => sbOpen().filter((t) => t.priority === "high").length, "high"],
  doing: ["In progress", "bolt", () => sbOpen().filter((t) => statusOf(t) === "doing").length, "doing"],
  blocked: ["Blocked", "xcircle", () => sbOpen().filter((t) => t.status === "blocked").length, "blocked"],
  done: ["Done", "check", () => state.everyTask.filter((t) => t.status === "done").length, "done"],
};

function sbIsUpcoming(t) {
  if (!t.due || t.status === "done") return false;
  const s = TIME.dueState(t.due);
  return s !== "overdue" && s !== "today";
}

/**
 * The context nodes for a place. `ctx.projectRows(list)` builds project rows
 * the way the project list does, `ctx.touched` maps project id to last touch.
 */
function sbContext(place, ctx) {
  const key = String(place || "project").startsWith("ext:") ? "extensions" : place || "project";
  const [icon, title, sub] = SB_TITLES[key] || SB_TITLES.all;
  const out = [];
  const head = el("header", { className: "sb-top" },
    el("span", { className: "sb-top-ico" }, sbIcon(icon)),
    el("div", { className: "sb-top-txt" }, el("strong", { textContent: title }), el("small", { textContent: sub })));
  out.push(head);

  if (key === "today") {
    const waiting = needsYouTotal();
    const running = runsIn(["running"]).length;
    out.push(sbSection("Pinned views", [
      sbLink({ icon: "today", label: "Today", count: sbToday() || "", active: true, go: sbGo("today"), key: "home-today" }),
      sbLink({ icon: "inbox", label: "Needs you", badge: waiting, go: sbGo("inbox"), key: "home-inbox" }),
      sbLink({ icon: "bolt", label: "Running agents", live: running, go: sbGo("runs"), key: "home-runs" }),
      sbLink({ icon: "overdue", label: "Overdue", count: sbOpen().filter(isOverdue).length || "", go: () => sbTaskView("overdue"), key: "home-overdue" }),
      sbLink({ icon: "pulse", label: "Memory health", go: () => { mem.tab = "overview"; sbGo("memory")(); }, key: "home-mem" }),
    ], { icon: "pin" }));
    const recent = [...state.projects].sort((a, b) => String(ctx.touched.get(b.id) || "").localeCompare(String(ctx.touched.get(a.id) || ""))).slice(0, 5);
    out.push(sbSection("Recent projects", recent.length ? recent.flatMap((p) => ctx.projectRows(p)) : [el("div", { className: "sb-empty", textContent: "No projects yet." })],
      { icon: "clock", action: { title: "New project", go: () => createProject() } }));
    out.push(sbSection("Shortcuts", [
      sbLink({ icon: "command", label: "Command bar", kbd: ["Ctrl", "K"], go: () => openPalette(), key: "sc-palette" }),
      sbLink({ icon: "search", label: "Search and ask", kbd: ["Ctrl", "F"], go: () => { const s = $("search"); if (s) s.focus(); }, key: "sc-search" }),
      sbLink({ icon: "keys", label: "All shortcuts", kbd: ["?"], go: () => openShortcuts(), key: "sc-keys" }),
    ], { icon: "keys" }));
  } else if (key === "inbox") {
    const all = waitingRuns();
    const flags = typeof flagRowsNow === "function" ? flagRowsNow() : [];
    const reviews = reviewRuns();
    const f = state.inboxFilter || "all";
    const pick = (v) => () => { state.inboxFilter = v; render(); };
    const rows = [
      ["all", "Needs you", "inbox", all.length + reviews.length + flags.length],
      ["proposals", "Proposals", "spark", flags.length],
      ["approvals", "Approvals", "shield", all.filter((r) => r.state === "needs_approval").length],
      ["questions", "Questions", "question", all.filter((r) => r.state === "waiting_on_human").length],
      ...(reviewOn() ? [["reviews", "Reviews", "eye", reviews.length]] : []),
    ].map(([k, label, ic, n]) => sbLink({ icon: ic, label, count: n, active: f === k, go: pick(k), key: "inbox-" + k }));
    out.push(sbSection("Filters", rows, { icon: "group" }));
    out.push(sbSection("Group by", [
      sbLink({ icon: "sort", label: "Urgency", active: state.inboxGroup !== "project", go: () => { state.inboxGroup = "urgency"; render(); }, key: "inbox-g-urgency" }),
      sbLink({ icon: "folder", label: "Project", active: state.inboxGroup === "project", go: () => { state.inboxGroup = "project"; render(); }, key: "inbox-g-project" }),
    ], { icon: "layers" }));
    out.push(sbSection("Also", [
      sbLink({ icon: "bell", label: "Reminders", go: sbGo("reminders"), key: "inbox-reminders" }),
      sbLink({ icon: "runs", label: "Run history", go: sbGo("runs"), key: "inbox-runs" }),
    ], { icon: "bell" }));
  } else if (key === "runs") {
    const f = state.runsFilter || "all";
    const n = (states) => runsIn(states).length;
    const pick = (v) => () => { state.runsFilter = v; render(); };
    const rows = [
      ["all", "Everything", "runs", state.runs.length],
      ["running", "Running", "bolt", n(["running"])],
      ["queued", "Queued", "queue", n(["queued"])],
      ["waiting", "Waiting on you", "hourglass", needsYouTotal()],
      ["done", "Done", "check", n(["done"])],
      ["failed", "Failed", "xcircle", n(["failed", "stopped"])],
    ].map(([k, label, ic, c]) => sbLink({ icon: ic, label, count: c, live: k === "running" ? c : 0, active: f === k, go: pick(k), key: "runs-" + k }));
    out.push(sbSection("Runs", rows, { icon: "runs" }));
    const agents = enabledAgents().map((h) => {
      const mine = state.runs.filter((r) => r.harness === h.key);
      const live = mine.filter((r) => r.state === "running").length;
      return sbLink({ icon: "cpu", label: h.label, count: mine.length, live, active: state.runsAgent === h.key,
        go: () => { state.runsAgent = state.runsAgent === h.key ? "" : h.key; render(); }, title: `${h.label}: click again to show every agent`, key: "agent-" + h.key });
    });
    out.push(sbSection("Agents", agents.length ? agents : [el("div", { className: "sb-empty", textContent: "No agents are switched on. Settings has them." })], { icon: "cpu" }));
  } else if (key === "memory") {
    const tabs = [
      ["overview", "Overview", "overview"], ["items", "Items", "items"], ["graph", "Graph", "graph"], ["processes", "Processes", "pulse"],
      ["audit", "Audit", "scroll"], ["footprints", "Footprints", "steps"], ["admin", "Super-admin", "admin"],
    ];
    out.push(sbSection("Console", tabs.map(([k, label, ic]) => sbLink({
      icon: ic, label, active: mem.tab === k, key: "mem-" + k,
      go: () => { mem.tab = k; if (state.view === "memory") render(); else sbGo("memory")(); },
    })), { icon: "memory" }));
    out.push(sbSection("Bank", [
      sbLink({ icon: "items", label: "Notes across projects", count: state.projects.reduce((n, p) => n + (p.note_count || 0), 0), go: () => { mem.tab = "items"; sbGo("memory")(); }, key: "mem-notes" }),
      sbLink({ icon: "sliders", label: "Memory settings", go: () => { sbGo("settings")(); setTimeout(() => sbScrollSettings("memory"), 300); }, key: "mem-settings" }),
    ], { icon: "db" }));
  } else if (key === "extensions") {
    const rows = exs.rows || [];
    const tab = exs.tab || "installed";
    const pick = (t) => () => { exs.tab = t; if (state.view === "extensions") render(); else sbGo("extensions")(); };
    out.push(sbSection("Browse", [
      sbLink({ icon: "box", label: "Installed", count: rows.length, active: state.view === "extensions" && tab === "installed", go: pick("installed"), key: "ext-installed" }),
      sbLink({ icon: "book", label: "Library", active: state.view === "extensions" && tab === "library", go: pick("library"), key: "ext-library" }),
    ], { icon: "puzzle" }));
    const views = exViewList();
    if (views.length) {
      out.push(sbSection("Views from extensions", views.map((v) => sbLink({
        icon: "puzzle", label: v.title || v.id, active: state.view === `ext:${v.id}`, go: sbGo(`ext:${v.id}`), key: "extview-" + v.id,
      })), { icon: "layers" }));
    }
    const on = rows.filter((r) => r.enabled);
    out.push(sbSection("Enabled", on.length ? on.map((r) => sbLink({
      icon: "plug", label: r.name || r.id, title: `${r.name || r.id}: open Installed`, go: pick("installed"), key: "ext-" + r.id,
    })) : [el("div", { className: "sb-empty", textContent: "Nothing is switched on yet." })], { icon: "check" }));
  } else if (key === "settings") {
    out.push(sbSection("Sections", SB_SETTINGS.map(([id, label, ic]) => {
      const link = sbLink({ icon: ic, label, active: (state.sxActive || "general") === id, go: () => sbScrollSettings(id), key: "sx-" + id });
      link.dataset.sx = id;
      return link;
    }), { icon: "sliders" }));
  } else if (key === "all") {
    const f = state.taskFilter || "all";
    const onTasks = !state.projectId && state.view === "tasks";
    out.push(sbSection("Saved views", Object.entries(SB_VIEWS).map(([k, [label, ic, count, filter]]) => {
      const c = count();
      return sbLink({ icon: ic, label, count: c || "", active: onTasks && (filter || "all") === f, go: () => sbTaskView(filter), key: "view-" + k });
    }), { icon: "layers" }));
    const mode = tvAllMode();
    out.push(sbSection("Layout", TV.modes.map(([id, label, ic]) => sbLink({
      icon: ic, label, active: mode === id, key: "layout-" + id,
      go: async () => { if (!onTasks) await navigate({ projectId: null, view: "tasks", query: "" }); setTaskViewMode(id); refresh(); },
    })), { icon: "board" }));
    out.push(ctx.projectsSection());
  } else {
    out.push(ctx.projectsSection());
  }
  return out;
}

/** Scrolls the settings page to a section; the page's own scroll-spy takes over from there. */
function sbScrollSettings(id) {
  state.sxActive = id;
  sbMarkSettings(id);
  const target = document.getElementById(`sx-${id}`);
  if (target) target.scrollIntoView({ behavior: motionOff() ? "auto" : "smooth", block: "start" });
}

/** Moves the highlight without repainting, so a scroll never rebuilds the sidebar. */
function sbMarkSettings(id) {
  state.sxActive = id;
  for (const l of document.querySelectorAll("#projects .sb-link[data-sx]")) {
    const on = l.dataset.sx === id;
    l.classList.toggle("active", on);
    if (on) l.setAttribute("aria-current", "true"); else l.removeAttribute("aria-current");
  }
}
