/* Sessions in the sidebar: the compact rows, the header with its + and the launcher.
 *
 * Loaded after app.js and used at call time. Every node is built with el(),
 * never from a string. The launcher makes sessions through the same calls the
 * old "+ New AI session" row did (sessions.create, workbench.start, then the
 * chat's own sendMessage), so nothing about what a session is has changed.
 */

const AGENT_KEY = "vesra.lastSessionAgent";
const SESSION_STATUS_WORD = {
  running: "Running", waiting: "Not started: waiting for a first message", done: "Done", failed: "Failed",
};

/** What a session is doing, as one of four words the dot is drawn from. */
function sessionStatus(sn) {
  if (sn.run_state === "running" || (state.streaming && sn.id === state.sessionId)) return "running";
  if (sn.run_state === "failed") return "failed";
  if (!sn.message_count) return "waiting";
  return "done";
}

/** "3h", "2d": a row has no room for "3 hours ago", and the tooltip has it in full. */
function sessionShortAgo(stamp) {
  const s = TIME.secondsSince(stamp);
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  const d = Math.round(s / 86400);
  if (d < 14) return `${d}d`;
  if (d < 60) return `${Math.round(d / 7)}w`;
  if (d < 365) return `${Math.round(d / 30)}mo`;
  return `${Math.round(d / 365)}y`;
}

const SS_ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  open: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  archive: '<path d="M4 7h16v3H4zM6 10v8a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-8M10 14h4"/>',
  branch: '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 8v8M18 10c0 4-6 3-12 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
};

function ssIcon(name, className = "") {
  const holder = document.createElement("span");
  holder.innerHTML = `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SS_ICONS[name]}</svg>`;
  return holder.firstChild;
}

/** An agent as a small tile: its mark on its own colour, or a spark for Vesra's chat. */
const AGENT_MARK = { "claude-code": "Cl", codex: "Cx", copilot: "Cp" };
function agentTile(key, label) {
  const tile = el("span", { className: `ss-ag ag-${key || "vesra"}` });
  if (!key) tile.append(ssIcon("spark"));
  else tile.textContent = AGENT_MARK[key] || String(label || key).trim().charAt(0).toUpperCase();
  tile.setAttribute("aria-hidden", "true");
  return tile;
}

/** The agents a session can be started with: Vesra's chat, and each CLI that is on and ready. */
function launchableAgents() {
  const out = [{ key: null, label: "Vesra chat" }];
  for (const h of state.harnesses || []) {
    if (h.enabled && h.ready) out.push({ key: h.key, label: h.label || h.key });
  }
  return out;
}

function lastAgentKey() {
  try { return localStorage.getItem(AGENT_KEY) || ""; } catch { return ""; }
}

/** One compact session row: dot, agent, title, age, and actions that appear on hover or focus. */
function sessionRowNode(sn) {
  const status = sessionStatus(sn);
  const on = sn.id === state.sessionId && state.view === "chat";
  const row = el("div", { className: `ss-row st-${status}` + (on ? " on" : ""), tabIndex: 0, role: "button" });
  row.dataset.row = "sess-" + sn.id;
  if (on) row.setAttribute("aria-current", "true");
  const when = sessionAgo(sessionLastActive(sn));
  const agent = sessionAgent(sn);
  row.title = `${sn.title || "Session"}\n${SESSION_STATUS_WORD[status]} \u00b7 ${agent}${when ? ` \u00b7 ${when}` : ""}`;
  row.setAttribute("aria-label", `${sn.title || "Session"}, ${agent}, ${SESSION_STATUS_WORD[status].split(":")[0]}${when ? `, ${when}` : ""}`);

  const dot = el("span", { className: `ss-dot ${status}` });
  const age = el("span", { className: "ss-age", textContent: sessionShortAgo(sessionLastActive(sn)) });
  const acts = el("span", { className: "ss-acts" });

  const openS = async () => {
    if (state.view !== "chat") { state.sessionId = sn.id; navigate({ view: "chat" }); return; }
    await openSession(sn.id);
  };
  const act = (icon, label, run) => {
    const b = el("button", { className: "ss-btn", type: "button", title: label });
    b.append(ssIcon(icon));
    b.setAttribute("aria-label", `${label}: ${sn.title || "session"}`);
    b.onclick = (e) => { e.stopPropagation(); run(); };
    b.onkeydown = (e) => e.stopPropagation();
    acts.append(b);
    return b;
  };
  act("open", "Open", openS);
  if (status === "running" && sn.harness) {
    act("stop", "Stop", async () => {
      try { await window.vesra.harnesses.stop(sn.id); } catch (error) { notifyError(error); }
      await refresh();
    });
  }
  act("archive", "Archive", () => archiveSession(sn));
  const more = el("button", { className: "ss-btn", type: "button", textContent: "\u22ef", title: "Rename, archive or delete" });
  more.setAttribute("aria-label", `Actions for ${sn.title || "this session"}`);
  more.setAttribute("aria-haspopup", "menu");
  more.onclick = (e) => { e.stopPropagation(); sessionMenu(sn, more, e.detail === 0); };
  more.onkeydown = (e) => e.stopPropagation();
  acts.append(more);

  row.append(dot, agentTile(sn.harness, agent), el("span", { className: "ss-title", textContent: sn.title || "Session" }), age, acts);
  row.onclick = openS;
  row.ondblclick = (e) => { e.preventDefault(); renameSession(sn); };
  row.onkeydown = (e) => {
    if (e.target !== row) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openS(); }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); sessionMenu(sn, more, true); }
  };
  row.oncontextmenu = (e) => { e.preventDefault(); sessionMenu(sn, more, false, e.clientX, e.clientY); };
  return row;
}

/** The section header: label, count, and the + that opens the launcher. */
function sessionHeadNode(count) {
  const label = el("span", { className: "ss-label", textContent: "Sessions", tabIndex: 0 });
  label.setAttribute("aria-label", `Sessions. ${SESSION_HELP}`);
  label.title = SESSION_HELP;
  const add = el("button", { className: "ss-add", type: "button", title: `New session (${MOD} Shift N)` });
  add.append(ssIcon("plus"));
  add.setAttribute("aria-label", "New session");
  add.setAttribute("aria-haspopup", "dialog");
  add.dataset.row = "sess-new";
  add.onclick = () => openSessionLauncher(add);
  const head = el("div", { className: "ss-head" }, label);
  if (count) head.append(el("span", { className: "ss-count", textContent: String(count) }));
  head.append(el("span", { className: "grow" }), add);
  return head;
}

/** A small drawing and one line, for a project with no sessions. */
function sessionEmptyNode() {
  const art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  art.setAttribute("viewBox", "0 0 48 32");
  art.setAttribute("class", "ss-art");
  art.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of [
    ["rect", { x: 5, y: 4, width: 38, height: 24, rx: 5, class: "a" }],
    ["path", { d: "M12 13h14M12 19h22", class: "b" }],
    ["circle", { cx: 38, cy: 8, r: 4, class: "c" }],
  ]) {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]);
    art.append(n);
  }
  return el("div", { className: "ss-empty" }, art, el("span", { textContent: "No sessions yet. Press + to start one." }));
}

// The launcher ---------------------------------------------------------------

let launcherOpen = null;

function closeSessionLauncher({ restore = true } = {}) {
  if (!launcherOpen) return;
  const { node, anchor, off } = launcherOpen;
  launcherOpen = null;
  off();
  node.remove();
  if (restore && anchor && anchor.isConnected) anchor.focus({ preventScroll: true });
}

/**
 * Starts a session from what the launcher holds. Order matters: the worktree is
 * made first, because the session's folder is the worktree, and the message is
 * sent last, through the chat's own path, so it is a normal first turn.
 */
async function startLaunchedSession({ agent, prompt, task, worktree }) {
  const project = currentProject();
  if (!project) return;
  let cwd = null;
  let wbWarn = null;
  if (task && worktree) {
    let opts = {};
    const list = await window.vesra.workbench.candidates(task.id);
    if (list.length > 1) {
      const pick = await pickRepo(list);
      if (!pick) return false;
      opts = pick.repo_id != null ? { repoId: pick.repo_id } : { path: pick.path };
    }
    const made = await window.vesra.workbench.start(task.id, opts);
    cwd = made.path || null;
    if (made.warnings && made.warnings.length) wbWarn = made.warnings.join(" ");
  }
  const title = task ? task.title : null;
  const created = await window.vesra.sessions.create(agent.key
    ? { projectId: project.id, title: title || agent.label, harness: agent.key, workspaceId: state.workspaceId,
        cwd: cwd || sessionFolder({ workspace_id: state.workspaceId }) }
    : { projectId: project.id, title, agent: "boss", provider: null, workspaceId: state.workspaceId, cwd });
  state.sessions = await window.vesra.sessions.list(project.id);
  if (agent.key) state.pane = `h:${agent.key}`;
  await openSession(created.id);
  navigate({ view: "chat" });
  if (wbWarn) notify(wbWarn);
  const text = [prompt, task && `Work on task #${task.id}: ${task.title}.`].filter(Boolean).join("\n\n");
  if (text) { state.draft = text; await sendMessage(); }
  return true;
}

function openSessionLauncher(anchor = null) {
  const project = currentProject();
  if (!project) { notify("Open a project first, then start a session in it."); return; }
  if (launcherOpen) { closeSessionLauncher(); return; }
  closeRowMenu();
  if (!anchor) anchor = document.querySelector('#projects [data-row="sess-new"]');

  const agents = launchableAgents();
  const remembered = lastAgentKey();
  let agent = agents.find((a) => (a.key || "") === remembered) || agents[0];
  let task = null;
  let worktree = false;
  let hi = -1;
  let matches = [];
  let busy = false;

  const node = el("div", { className: "ss-pop", role: "dialog" });
  node.setAttribute("aria-label", "New session");

  const seg = el("div", { className: "ss-seg", role: "radiogroup" });
  seg.setAttribute("aria-label", "Agent");
  const paintSeg = () => {
    seg.textContent = "";
    for (const a of agents) {
      const on = a === agent;
      const b = el("button", { className: "ss-segb" + (on ? " on" : ""), type: "button", role: "radio", tabIndex: on ? 0 : -1 });
      b.setAttribute("aria-checked", String(on));
      b.title = a.label;
      b.setAttribute("aria-label", a.label);
      b.append(agentTile(a.key, a.label), el("span", { className: "ss-segl", textContent: a.label.replace(/ chat$/, "") }));
      b.onclick = () => { agent = a; paintSeg(); seg.querySelector(".on").focus(); };
      b.onkeydown = (e) => {
        const at = agents.indexOf(agent);
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        agent = agents[(at + step + agents.length) % agents.length];
        paintSeg();
        seg.querySelector(".on").focus();
      };
      seg.append(b);
    }
  };
  paintSeg();

  const input = el("input", { className: "ss-input", type: "text", spellcheck: false, autocomplete: "off",
    placeholder: "What should it do? Or type to pick a task" });
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "Prompt or task");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-autocomplete", "list");
  const list = el("div", { className: "ss-sug", role: "listbox", hidden: true });
  list.id = "ss-sug";
  input.setAttribute("aria-controls", "ss-sug");
  const chip = el("div", { className: "ss-chip", hidden: true });

  const openTasks = () => (state.allTasks || state.tasks || [])
    .filter((t) => t.project_id === project.id && t.status !== "done");

  const paintSug = () => {
    const q = input.value.trim().toLowerCase();
    // Suggestions only once something is typed, so Enter on a bare prompt is always Start.
    matches = q && !task ? openTasks()
      .map((t) => ({ t, s: (t.title.toLowerCase().indexOf(q) + 1 || (String(t.id) === q.replace("#", "") ? 1 : 0)) }))
      .filter((x) => x.s).sort((a, b) => a.s - b.s).slice(0, 5).map((x) => x.t) : [];
    hi = Math.min(hi, matches.length - 1);
    list.textContent = "";
    list.hidden = !matches.length;
    input.setAttribute("aria-expanded", String(matches.length > 0));
    matches.forEach((t, i) => {
      const o = el("div", { className: "ss-opt" + (i === hi ? " on" : ""), role: "option", id: `ss-opt-${i}` },
        el("span", { className: "ss-optid", textContent: `#${t.id}` }), el("span", { className: "ss-opttl", textContent: t.title }));
      o.setAttribute("aria-selected", String(i === hi));
      o.onmousedown = (e) => { e.preventDefault(); pick(t); };
      list.append(o);
    });
    if (hi >= 0) input.setAttribute("aria-activedescendant", `ss-opt-${hi}`); else input.removeAttribute("aria-activedescendant");
  };

  const wt = el("input", { type: "checkbox", id: "ss-wt" });
  const wtLabel = el("label", { className: "ss-wt", htmlFor: "ss-wt" });
  const wtHint = el("span", { className: "ss-wthint" });
  const paintTask = () => {
    chip.hidden = !task;
    chip.textContent = "";
    if (task) {
      const x = el("button", { className: "ss-chipx", type: "button", title: "Remove the task" });
      x.append(ssIcon("x"));
      x.setAttribute("aria-label", "Remove the task");
      x.onclick = () => { task = null; worktree = false; wt.checked = false; paintTask(); paintSug(); input.focus(); };
      chip.append(el("span", { className: "ss-optid", textContent: `#${task.id}` }), el("span", { className: "ss-opttl", textContent: task.title }), x);
    }
    wt.disabled = !task;
    wtHint.textContent = task ? "own branch and folder" : "pick a task first";
    wtLabel.classList.toggle("off", !task);
  };
  const pick = (t) => { task = t; input.value = ""; hi = -1; paintTask(); paintSug(); input.focus(); };
  wt.onchange = () => { worktree = wt.checked; };
  wtLabel.append(wt, ssIcon("branch"), el("span", { textContent: "Worktree" }), wtHint);
  paintTask();

  const go = el("button", { className: "btn primary ss-go", type: "button", textContent: "Start" });
  const start = async () => {
    if (busy) return;
    busy = true;
    go.disabled = true;
    go.textContent = "Starting";
    try {
      try { localStorage.setItem(AGENT_KEY, agent.key || ""); } catch {}
      const ok = await startLaunchedSession({ agent, prompt: input.value.trim(), task, worktree });
      if (ok !== false) { closeSessionLauncher({ restore: false }); return; }
    } catch (error) { notifyError(error); }
    busy = false;
    go.disabled = false;
    go.textContent = "Start";
  };
  go.onclick = start;

  input.oninput = () => { hi = -1; paintSug(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" && matches.length) { e.preventDefault(); hi = (hi + 1) % matches.length; paintSug(); }
    else if (e.key === "ArrowUp" && matches.length) { e.preventDefault(); hi = (hi - 1 + matches.length) % matches.length; paintSug(); }
    else if ((e.key === "Enter" || e.key === "Tab") && hi >= 0 && matches[hi]) { e.preventDefault(); pick(matches[hi]); }
    else if (e.key === "Enter") { e.preventDefault(); start(); }
    else if (e.key === "Backspace" && !input.value && task) { task = null; worktree = false; wt.checked = false; paintTask(); }
    else if (e.key === "Escape" && matches.length) { e.stopPropagation(); hi = -1; matches = []; list.hidden = true; input.setAttribute("aria-expanded", "false"); }
  };

  node.append(
    el("div", { className: "ss-pop-title" }, el("span", { textContent: `New session in ${project.name}` }),
      el("span", { className: "ss-hint", textContent: "Enter to start" })),
    seg, chip, el("div", { className: "ss-field" }, input, list), el("div", { className: "ss-row2" }, wtLabel, go));

  const place = () => {
    const box = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
    const w = node.offsetWidth;
    const side = anchor && anchor.closest ? anchor.closest(".sidebar") : null;
    const edge = side ? side.getBoundingClientRect().left + 8 : null;
    const left = box ? Math.min(Math.max(8, edge != null ? edge : box.right - w + 8), window.innerWidth - w - 8) : 16;
    const top = box ? box.bottom + 6 : 48;
    node.style.left = `${left}px`;
    node.style.top = `${Math.min(top, Math.max(8, window.innerHeight - node.offsetHeight - 8))}px`;
  };
  document.body.append(node);
  place();

  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSessionLauncher(); return; }
    if (e.key === "Tab") {
      const f = [...node.querySelectorAll("button, input, [tabindex='0']")].filter((n) => !n.disabled && !n.hidden && n.tabIndex >= 0 && n.offsetParent);
      if (!f.length) return;
      const at = f.indexOf(document.activeElement);
      if (e.shiftKey && at <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && at === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  };
  const onAway = (e) => { if (!node.contains(e.target) && !(anchor && anchor.contains(e.target))) closeSessionLauncher({ restore: false }); };
  node.addEventListener("keydown", onKey);
  const bound = setTimeout(() => document.addEventListener("mousedown", onAway, true), 0);
  window.addEventListener("resize", place);
  launcherOpen = {
    node, anchor,
    off: () => { clearTimeout(bound); document.removeEventListener("mousedown", onAway, true); window.removeEventListener("resize", place); },
  };
  input.focus();
}
