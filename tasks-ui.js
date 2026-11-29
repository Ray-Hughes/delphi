/* Task layouts, surfaced: a visible view switcher on every task page, group by
   for the list, and select mode for bulk actions. The layouts themselves (list,
   board, table, calendar) live in app.js; this file only chooses between them
   and arranges the list. */

const TV = {
  modes: [["list", "List", "rows"], ["board", "Board", "board"], ["table", "Table", "grid"], ["calendar", "Calendar", "cal"]],
  groups: [["none", "No grouping"], ["status", "Group by status"], ["project", "Group by project"], ["due", "Group by due date"], ["priority", "Group by priority"]],
  select: false,
};

const tvGet = (key, fallback, allowed) => {
  const v = localStorage.getItem(key);
  return allowed.includes(v) ? v : fallback;
};

/** Without a project there is no per-project setting, so All work remembers its own layout. */
function tvAllMode() {
  return tvGet("vesra.allview", "list", TV.modes.map((m) => m[0]));
}

function tvGroupBy() {
  return tvGet("vesra.groupby", "none", TV.groups.map((g) => g[0]));
}

function taskViewSwitcher(mode) {
  const box = el("div", { className: "tv-switch", role: "group", "aria-label": "Task layout" });
  for (const [id, label, glyph] of TV.modes) {
    const b = el("button", { type: "button", className: "tv-seg" + (id === mode ? " on" : ""), title: label }, viewGlyph(glyph), el("span", { textContent: label }));
    b.setAttribute("aria-pressed", String(id === mode));
    b.onclick = () => { if (id !== mode) setTaskViewMode(id); };
    box.append(b);
  }
  return box;
}

function taskGroupSelect() {
  const sel = el("select", { className: "tv-group", title: "Group the list" });
  sel.setAttribute("aria-label", "Group by");
  for (const [id, label] of TV.groups) sel.append(el("option", { value: id, textContent: label, selected: id === tvGroupBy() }));
  sel.onchange = () => { localStorage.setItem("vesra.groupby", sel.value); refresh(); };
  return sel;
}

function taskSelectToggle() {
  const b = el("button", { type: "button", className: "btn tv-select" + (TV.select ? " on" : ""), textContent: TV.select ? "Done selecting" : "Select" });
  b.setAttribute("aria-pressed", String(TV.select));
  b.onclick = () => { TV.select = !TV.select; clearSelection(); refresh(); };
  return b;
}

const tvBuckets = {
  status: (t) => (BOARD_COLUMNS.find((c) => c[0] === statusOf(t)) || [0, "To do"])[1],
  project: (t) => t.project_name || "No project",
  priority: (t) => ({ high: "High", med: "Medium", low: "Low" }[t.priority] || "Medium"),
  due: (t) => {
    if (!t.due) return "No date";
    const s = TIME.dueState(t.due);
    return { overdue: "Overdue", today: "Today" }[s] || "Later";
  },
};
const TV_ORDER = {
  status: ["To do", "In progress", "Blocked", "Done"],
  priority: ["High", "Medium", "Low"],
  due: ["Overdue", "Today", "Later", "No date"],
};

/** One row per task, in sections when grouped; select mode swaps the done tick for a select box. */
function renderTaskList(root, tasks) {
  const by = tvGroupBy();
  const paint = (list, rows) => rows.forEach((t) => {
    const row = taskRow(t);
    if (TV.select) {
      row.classList.add("sel-mode");
      row.prepend(selectBox(t, row));
    }
    list.append(row);
  });
  if (by === "none" || !tvBuckets[by]) {
    const list = el("section", { className: "card" });
    paint(list, tasks);
    root.append(list);
    return;
  }
  const buckets = new Map();
  for (const t of tasks) {
    const k = tvBuckets[by](t);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(t);
  }
  const order = TV_ORDER[by] || [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of order) {
    const rows = buckets.get(name);
    if (!rows) continue;
    const head = el("div", { className: "tv-head" }, el("span", { textContent: name }), el("span", { className: "tv-n", textContent: String(rows.length) }));
    const list = el("section", { className: "card" });
    paint(list, rows);
    root.append(head, list);
  }
}
