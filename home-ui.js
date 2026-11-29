// The Home page: a command centre rather than a list. One glance answers what is
// late, what is due, who is working, what waits on you, how healthy the memory
// is and which paths agents have worn in. Every widget is a doorway to the page
// that holds the detail. Loaded after chrome-ui.js; app.js calls renderHome()
// from the view table at call time. Markup is built with el() and mcSvg() only.

const HM_DAYS = 14;

const hmDay = (offset) => { const d = new Date(); d.setDate(d.getDate() - offset); return d.toISOString().slice(0, 10); };
const hmSeries = (rows, field) => {
  const keys = Array.from({ length: HM_DAYS }, (_, i) => hmDay(HM_DAYS - 1 - i));
  const counts = new Map(keys.map((k) => [k, 0]));
  for (const r of rows) { const k = String(r[field] || "").slice(0, 10); if (counts.has(k)) counts.set(k, counts.get(k) + 1); }
  return keys.map((k) => counts.get(k));
};

function hmSpark(values, label) {
  const w = 120, h = 34, max = Math.max(1, ...values);
  const x = (i) => (i * w) / (values.length - 1);
  const y = (v) => h - 3 - (v / max) * (h - 8);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  return mcSvg("svg", { viewBox: `0 0 ${w} ${h}`, class: "hm-spark", role: "img", "aria-label": label, preserveAspectRatio: "none" },
    mcSvg("path", { d: `${line}L${w} ${h}L0 ${h}Z`, class: "fill" }),
    mcSvg("path", { d: line, class: "line" }));
}

function hmDonut(parts, centre, sub) {
  const r = 38, c = 2 * Math.PI * r;
  const total = parts.reduce((n, p) => n + p.value, 0) || 1;
  const svg = mcSvg("svg", { viewBox: "0 0 100 100", class: "hm-donut", role: "img", "aria-label": `${centre} ${sub}` },
    mcSvg("circle", { cx: 50, cy: 50, r, class: "bg" }));
  let offset = 0;
  for (const p of parts) {
    const len = (p.value / total) * c;
    if (len > 0) svg.append(mcSvg("circle", { cx: 50, cy: 50, r, class: "seg", stroke: p.colour, "stroke-dasharray": `${Math.max(0, len - 2).toFixed(1)} ${(c - len + 2).toFixed(1)}`, "stroke-dashoffset": (-offset).toFixed(1), transform: "rotate(-90 50 50)" }));
    offset += len;
  }
  const t1 = mcSvg("text", { x: 50, y: 52, class: "big", "text-anchor": "middle" }); t1.textContent = centre;
  const t2 = mcSvg("text", { x: 50, y: 66, class: "small", "text-anchor": "middle" }); t2.textContent = sub;
  svg.append(t1, t2);
  return svg;
}

/** A card with a title, an optional doorway, and a body. */
function hmCard(title, { hint = "", go = null, className = "" } = {}, ...kids) {
  const head = el("header", { className: "hm-head" }, el("h2", { textContent: title }), hint ? el("span", { className: "hm-hint", textContent: hint }) : null);
  if (go) {
    const b = el("button", { className: "hm-go", type: "button", textContent: "Open" });
    b.setAttribute("aria-label", `Open ${title}`);
    b.onclick = go;
    head.append(b);
  }
  return el("section", { className: `hm-card ${className}`.trim() }, head, ...kids);
}

function hmEmpty(art, line) {
  return el("div", { className: "hm-empty" }, art, el("p", { textContent: line }));
}

const hmArt = {
  check: () => mcSvg("svg", { viewBox: "0 0 80 56", "aria-hidden": "true" },
    mcSvg("circle", { cx: 40, cy: 28, r: 20, class: "a" }), mcSvg("path", { d: "M30 29l7 7 14-15", class: "b" })),
  agent: () => mcSvg("svg", { viewBox: "0 0 80 56", "aria-hidden": "true" },
    mcSvg("rect", { x: 22, y: 14, width: 36, height: 28, rx: 8, class: "a" }), mcSvg("circle", { cx: 33, cy: 28, r: 3, class: "b f" }), mcSvg("circle", { cx: 47, cy: 28, r: 3, class: "b f" }), mcSvg("path", { d: "M40 14V8", class: "b" })),
  trail: () => mcSvg("svg", { viewBox: "0 0 80 56", "aria-hidden": "true" },
    mcSvg("path", { d: "M8 44C22 8 38 52 52 24S68 14 74 12", class: "a", "stroke-dasharray": "3 6" }),
    mcSvg("ellipse", { cx: 24, cy: 30, rx: 4, ry: 6, class: "b f" }), mcSvg("ellipse", { cx: 50, cy: 28, rx: 4, ry: 6, class: "b f" })),
  memory: () => mcSvg("svg", { viewBox: "0 0 80 56", "aria-hidden": "true" },
    mcSvg("path", { d: "M20 38L40 14L62 32", class: "a" }), mcSvg("circle", { cx: 20, cy: 38, r: 5, class: "b f" }), mcSvg("circle", { cx: 40, cy: 14, r: 5, class: "b f" }), mcSvg("circle", { cx: 62, cy: 32, r: 5, class: "b f" })),
};

const hmGreeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Burning the midnight oil" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

function hmStat(label, value, tone, series, go) {
  const b = el("button", { className: `hm-stat ${tone || ""}`.trim(), type: "button" },
    el("span", { className: "hm-stat-n", textContent: String(value) }),
    el("span", { className: "hm-stat-l", textContent: label }),
    series ? hmSpark(series, `${label}, last ${HM_DAYS} days`) : null);
  b.onclick = go;
  return b;
}

function hmFocus(items) {
  if (!items.length) return hmEmpty(hmArt.check(), "Nothing is due or under way. A clear day.");
  const list = el("div", { className: "box hm-list" });
  const order = (t) => (isOverdue(t) ? 0 : TIME.dueState(t.due) === "today" ? 1 : 2);
  for (const t of [...items].sort((a, b) => order(a) - order(b)).slice(0, 7)) list.append(taskRow(t));
  if (items.length > 7) {
    const more = el("button", { className: "hm-more", type: "button", textContent: `${items.length - 7} more in All work` });
    more.onclick = () => navigate({ projectId: null, view: "new", query: "" });
    list.append(more);
  }
  return list;
}

function hmAgents(running, waiting) {
  if (!running.length && !waiting.length) return hmEmpty(hmArt.agent(), "No agent is running. Hand a task to one from its drawer.");
  const box = el("div", { className: "box hm-list" });
  for (const r of waiting.slice(0, 3)) box.append(waitingRow(r));
  for (const r of running.slice(0, 4)) box.append(runningRow(r));
  return box;
}

function hmProjects() {
  const box = el("div", { className: "hm-projects" });
  const ps = [...state.projects].filter((p) => p.status !== "archived").sort((a, b) => (b.open_count || 0) - (a.open_count || 0)).slice(0, 6);
  if (!ps.length) return hmEmpty(hmArt.check(), "No projects yet.");
  for (const p of ps) {
    const total = p.total_count || 0, open = p.open_count || 0;
    const pct = total ? Math.round(((total - open) / total) * 100) : 0;
    const row = el("button", { className: "hm-proj", type: "button" },
      el("i", { className: "hm-dot", style: `background:${safeColour(p.colour)}` }),
      el("span", { className: "hm-proj-n", textContent: p.name }),
      el("span", { className: "hm-bar", role: "img", "aria-label": `${pct} percent done` }, el("i", { style: `width:${pct}%;background:${safeColour(p.colour)}` })),
      el("span", { className: "hm-proj-c", textContent: `${open} open` }));
    row.onclick = () => navigate({ projectId: p.id, view: "overview", query: "" });
    box.append(row);
  }
  return box;
}

const HM_TYPE_COLOURS = ["#e8803a", "#4f86d6", "#4aa36d", "#a06bd8", "#d4a21f", "#cf3f6a", "#2ba7a7"];

async function hmMemory(host) {
  try {
    const status = await window.vesra.memory.status();
    if (!status || !status.active) { host.replaceChildren(hmEmpty(hmArt.memory(), "The memory bank is off. Turn it on in Settings.")); return; }
    const o = await window.vesra.memory.overview();
    const types = Object.entries(o.by_type || {}).sort((a, b) => b[1] - a[1]);
    const fresh = (o.by_status && o.by_status.active) || 0;
    const parts = types.map(([, v], i) => ({ value: v, colour: HM_TYPE_COLOURS[i % HM_TYPE_COLOURS.length] }));
    const legend = el("ul", { className: "hm-legend" });
    types.slice(0, 5).forEach(([k, v], i) => legend.append(el("li", {}, el("i", { style: `background:${HM_TYPE_COLOURS[i % HM_TYPE_COLOURS.length]}` }), el("span", { textContent: k.replace(/_/g, " ") }), el("b", { textContent: String(v) }))));
    const health = el("div", { className: "hm-health" },
      el("span", { className: o.stale_now ? "warn" : "ok", textContent: o.stale_now ? `${o.stale_now} going stale` : "All fresh" }),
      o.superseded ? el("span", { textContent: `${o.superseded} superseded` }) : null);
    host.replaceChildren(el("div", { className: "hm-mem" }, hmDonut(parts, String(o.total), fresh === o.total ? "all active" : `${fresh} active`), el("div", { className: "hm-mem-side" }, legend, health)));
  } catch {
    host.replaceChildren(hmEmpty(hmArt.memory(), "The memory bank is not available."));
  }
}

async function hmTrails(host) {
  try {
    const list = (await window.vesra.footprints.list({})) || [];
    if (!list.length) { host.replaceChildren(hmEmpty(hmArt.trail(), "No trails yet. A path appears once an agent has walked it.")); return; }
    const rows = [...list].sort((a, b) => Number(b.worn_score || 0) - Number(a.worn_score || 0)).slice(0, 4);
    const box = el("div", { className: "hm-trails" });
    for (const fp of rows) {
      const worn = Math.max(0, Math.min(1, Number(fp.worn_score ?? 0)));
      const row = el("button", { className: "hm-trail" + (worn < 0.35 ? " grown" : ""), type: "button" },
        el("span", { className: "hm-trail-t", textContent: fp.title || fp.id }),
        el("span", { className: "hm-wear", role: "img", "aria-label": `${Math.round(worn * 100)} percent worn` }, el("i", { style: `width:${Math.round(worn * 100)}%` })),
        el("span", { className: "hm-trail-c", textContent: `${(fp.steps || []).length} steps` }));
      row.onclick = () => navigate({ projectId: null, view: "memory", query: "" });
      box.append(row);
    }
    host.replaceChildren(box);
  } catch {
    host.replaceChildren(hmEmpty(hmArt.trail(), "Footprints are not available in this build."));
  }
}

function hmActivity() {
  const made = hmSeries(state.everyTask, "created_at");
  const done = hmSeries(state.everyTask.filter((t) => t.completed_at), "completed_at");
  const max = Math.max(1, ...made, ...done);
  const w = 280, h = 84, slot = w / HM_DAYS;
  const svg = mcSvg("svg", { viewBox: `0 0 ${w} ${h}`, class: "hm-bars", role: "img", "aria-label": `Tasks added and finished over the last ${HM_DAYS} days`, preserveAspectRatio: "none" });
  made.forEach((v, i) => {
    const hh = Math.max(2, (v / max) * (h - 10)), hd = Math.max(0, (done[i] / max) * (h - 10));
    svg.append(mcSvg("rect", { x: (i * slot + 2).toFixed(1), y: (h - hh).toFixed(1), width: (slot / 2 - 2).toFixed(1), height: hh.toFixed(1), rx: 2, class: "made" }));
    svg.append(mcSvg("rect", { x: (i * slot + slot / 2).toFixed(1), y: (h - hd).toFixed(1), width: (slot / 2 - 2).toFixed(1), height: hd.toFixed(1), rx: 2, class: "done" }));
  });
  return el("div", { className: "hm-activity" }, svg,
    el("div", { className: "hm-key" }, el("span", { className: "made", textContent: "Added" }), el("span", { className: "done", textContent: "Finished" }), el("span", { className: "when", textContent: `last ${HM_DAYS} days` })));
}

function renderHome(root) {
  const items = todayItems();
  const late = items.filter(isOverdue);
  const dueToday = items.filter((t) => !isOverdue(t) && TIME.dueState(t.due) === "today");
  const waiting = waitingRuns().filter((r) => !isAnswered(r)).sort(byWaitAge);
  const running = runsIn(["running"]);
  const open = state.everyTask.filter((t) => t.status !== "done");
  const go = (view) => () => navigate({ projectId: null, view, query: "" });

  const date = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const summary = late.length ? `${late.length} late` : dueToday.length ? `${dueToday.length} due today` : "nothing due today";
  const hero = el("div", { className: "hm-hero" },
    el("div", {}, el("p", { className: "hm-date", textContent: date }), el("h2", { className: "hm-hello", textContent: hmGreeting() }),
      el("p", { className: "hm-sum", textContent: `${summary}${running.length ? `, ${running.length} agent${running.length === 1 ? "" : "s"} working` : ""}${waiting.length ? `, ${waiting.length} waiting on you` : ""}.` })));
  const ask = el("button", { className: "hm-ask", type: "button" }, el("span", { textContent: "Ask, search or jump anywhere" }), el("kbd", { textContent: "Ctrl K" }));
  ask.onclick = () => { const s = document.getElementById("search-key"); if (s) s.click(); };
  hero.append(ask);

  const stats = el("div", { className: "hm-stats" },
    hmStat("Open", open.length, "", hmSeries(state.everyTask, "created_at"), go("new")),
    hmStat("Late", late.length, late.length ? "bad" : "", null, go("new")),
    hmStat("Finished", state.everyTask.filter((t) => t.status === "done").length, "good", hmSeries(state.everyTask.filter((t) => t.completed_at), "completed_at"), go("new")),
    hmStat("Working", running.length, running.length ? "live" : "", null, go("runs")),
    hmStat("Needs you", waiting.length, waiting.length ? "warn" : "", null, go("inbox")));

  const memHost = el("div", { className: "hm-load" }, el("i"), el("i"), el("i"));
  const trailHost = el("div", { className: "hm-load" }, el("i"), el("i"), el("i"));
  hmMemory(memHost);
  hmTrails(trailHost);

  const grid = el("div", { className: "hm-grid" },
    hmCard("Focus", { hint: "late, due today and under way", go: go("new"), className: "span-2" }, hmFocus(items)),
    hmCard("Agents", { hint: "working and waiting", go: go(waiting.length ? "inbox" : "runs") }, hmAgents(running, waiting)),
    hmCard("Memory health", { hint: "the bank agents write to", go: go("memory") }, memHost),
    hmCard("Footprints", { hint: "paths worn in by agents", go: go("memory") }, trailHost),
    hmCard("Projects", { hint: "how far each has come", go: go("new") }, hmProjects()),
    hmCard("Activity", { hint: "tasks added and finished" }, hmActivity()));

  root.append(el("div", { className: "hm" }, hero, stats, grid));
}
