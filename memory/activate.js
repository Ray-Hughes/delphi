// project_activate: everything an agent needs to start work on a project, in one
// call and well under a second.
//
// "When told to perform a task, open the relevant project, look at the tasks and
// memories and be ready to go in 3 seconds, no more reading code to get context."
//
// It is a read of what is already known, composed rather than searched: the
// project and its open tasks (doing and blocked first), the decisions and gotchas
// filed on it, the memories worth knowing with the stale ones flagged, the
// footprints that apply with each already verified, the curation jobs waiting,
// who holds a lock and which workbenches are open, and a suggested next step.
//
// Two things keep it fast. Memories are chosen by one bounded query and only
// those are assessed, so a project with ten thousand of them costs what one with
// sixty does. And the anchor checks for every footprint share one memo, so a file
// five routes depend on is read once.
//
// The default answer is a text brief inside a token budget (about four
// characters a token); detail: "full" adds the same facts as JSON.

const { loadFeedback, feedbackScore } = require("./feedback");

const DAY_MS = 86400000;
const CHARS_PER_TOKEN = 4;
const DEFAULT_BUDGET = 900;
const CANDIDATES = 60;
const STALE_CANDIDATES = 8;

const round = (x) => Math.round(x * 10000) / 10000;
const oneLine = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 3)}...` : t;
};
const tokensOf = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);

// The tracker writes SQLite's datetime('now'), which is UTC without a zone.
const parseTime = (t) => Date.parse(/Z|[+-]\d\d:\d\d$/.test(String(t)) ? t : `${String(t).replace(" ", "T")}Z`) || null;

function ago(t, nowMs) {
  const at = parseTime(t);
  if (!at) return null;
  const mins = Math.max(0, Math.round((nowMs - at) / 60000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 2880) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

const words = (s) => new Set(String(s || "").toLowerCase().match(/[a-z0-9_]{4,}/g) || []);

async function buildActivation({ store, cfg, assess, footprints, tracker, now, args, resolvers = {} }) {
  const started = process.hrtime.bigint();
  const nowMs = now();
  const detail = args.detail === undefined ? "brief" : args.detail;
  if (detail !== "brief" && detail !== "full") throw new Error("detail must be brief or full");
  const budget = Math.max(200, Math.min(4000, Number(args.budget) || DEFAULT_BUDGET));

  // The project: from the tracker when this server has one, else the id as given.
  let project;
  let task = null;
  if (tracker) {
    ({ project, task } = tracker.resolve(args));
  } else {
    const id = args.project_id ?? args.name;
    if (id === undefined || id === null || id === "") throw new Error("Name a project: project_id.");
    project = { id, key: String(id), name: String(id), summary: null, status: null, path: null };
    if (args.task_id !== undefined && args.task_id !== null) task = { id: args.task_id, title: null, project_id: id };
  }
  const projectId = String(project.id);
  const taskId = task ? String(task.id) : null;

  const work = tracker ? tracker.tasks(project.id, 12) : { counts: {}, open: [] };
  const focus = task || work.open.find((t) => t.status === "doing") || null;
  const focusId = focus ? String(focus.id) : null;
  const notes = tracker ? tracker.notes(project.id, 5) : [];
  const locks = tracker ? tracker.locks(project.id) : [];
  const benches = tracker ? tracker.workbenches(project.id) : [];
  const last = tracker ? tracker.lastActivity(project.id) : null;

  // Memories: one bounded query, ranked like memory_context, assessed only for the few kept.
  const candidates = store.db.prepare(
    `SELECT * FROM memory_items WHERE status IN ('active', 'stale') AND (project_id = ?1 OR task_id = ?2)
     ORDER BY (task_id = ?2) DESC, CASE type WHEN 'decision' THEN 0 WHEN 'convention' THEN 1 WHEN 'code_note' THEN 2 WHEN 'fact' THEN 3 ELSE 4 END,
              confidence DESC, COALESCE(verified_at, created_at) DESC LIMIT ?3`
  ).all(projectId, focusId ?? taskId ?? "", CANDIDATES);
  const known = new Set(candidates.map((r) => r.id));
  for (const r of store.db.prepare("SELECT * FROM memory_items WHERE status = 'stale' AND project_id = ? ORDER BY created_at DESC LIMIT ?").all(projectId, STALE_CANDIDATES)) {
    if (!known.has(r.id)) candidates.push(r);
  }
  const memoryTotals = Object.fromEntries(store.db.prepare("SELECT status, COUNT(*) AS n FROM memory_items WHERE project_id = ? AND status IN ('active', 'stale') GROUP BY status").all(projectId).map((r) => [r.status, r.n]));
  const verdicts = await assess(candidates);
  const w = cfg.weights;
  const total = w.recency + w.confidence + w.feedback || 1;
  const halfMs = cfg.recall.half_life_days * DAY_MS;
  const feedback = loadFeedback(store, candidates.map((r) => r.id));
  const ranked = candidates.map((item) => {
    const v = verdicts.get(item.id);
    const touched = Math.max(Date.parse(item.created_at) || 0, Date.parse(item.verified_at) || 0);
    const recency = halfMs > 0 ? Math.pow(0.5, Math.max(0, nowMs - touched) / halfMs) : 0;
    const score = (w.recency * recency + w.confidence * v.confidence + w.feedback * feedbackScore(feedback.get(item.id))) / total;
    return {
      id: item.id, type: item.type, content: oneLine(item.content, 400), scope: item.task_id !== null && item.task_id === (focusId ?? taskId) ? "task" : "project",
      score: round(score), confidence: round(v.confidence), status: v.stale ? "stale" : "active", staleness_reason: v.stale,
    };
  });
  const order = (a, b) => (a.scope === b.scope ? 0 : a.scope === "task" ? -1 : 1) || b.score - a.score;
  const limit = Math.max(1, Math.min(30, Number(args.limit) || 6));
  const memories = ranked.filter((m) => m.status === "active").sort(order).slice(0, limit);
  const staleMemories = ranked.filter((m) => m.status === "stale").sort(order).slice(0, 3);

  // Footprints: the project's, the task's first, each checked against the ground as it is now.
  const memo = new Map();
  const focusWords = words(focus && focus.title);
  const all = footprints.list({ project_id: projectId });
  const scored = all.map((f) => {
    const overlap = [...words(`${f.title} ${f.goal || ""}`)].filter((x) => focusWords.has(x)).length;
    return { f, rank: (f.task_id !== null && f.task_id === (focusId ?? taskId) ? 2 : 0) + Math.min(overlap, 2) * 0.5 + f.worn_score };
  }).sort((a, b) => b.rank - a.rank);
  const overgrown = scored.filter((s) => s.f.status === "overgrown").length;
  const shown = [];
  for (const { f } of scored.filter((s) => s.f.status !== "overgrown").slice(0, 4)) {
    const v = await footprints.verify(f.id, { memo });
    shown.push({
      id: f.id, title: f.title, goal: f.goal, status: v.status, worn_score: v.worn_score, walk_count: f.walk_count, steps: f.steps.length,
      safe: v.safe, suggestion: v.suggestion, reasons: v.reasons, drifted_anchors: v.drifted_anchors, last_walked_at: f.last_walked_at,
    });
  }

  const pending = store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE status = 'pending'").get().n;

  // The next step: what a person picking this up would do first.
  let next;
  const safeFp = focus ? shown.find((f) => f.safe) : null;
  if (focus && safeFp) next = `Task #${focus.id} "${oneLine(focus.title, 60)}": walk footprint ${safeFp.id} (safe, ${safeFp.title}), then footprint_walk it.`;
  else if (focus) next = `${focus.status === "doing" ? "Continue" : "Start"} task #${focus.id} "${oneLine(focus.title, 60)}" (${focus.status}${focus.priority ? `, ${focus.priority}` : ""}).`;
  else if (work.open.length) {
    const t = work.open[0];
    next = t.status === "blocked" ? `Unblock #${t.id} "${oneLine(t.title, 60)}" (blocked) or take the next todo.` : `Start #${t.id} "${oneLine(t.title, 60)}" (${t.status}, ${t.priority}).`;
  } else next = tracker ? "No open tasks: add one (add_task) before starting." : "No tracker here: work from the memories below.";
  const held = locks.filter((l) => l.holder);
  if (held.length) next += ` Check the lock on ${held.map((l) => l.key).join(", ")} first.`;
  if (staleMemories.length) next += ` Re-check ${staleMemories.length} stale memor${staleMemories.length === 1 ? "y" : "ies"} (memory_verify) before relying on them.`;

  // Sections in priority order; fit() trims from the bottom up.
  const sections = [];
  const head = `PROJECT ${project.key || project.name} (#${project.id})${project.status ? ` ${project.status}` : ""}${project.summary ? ` - ${oneLine(project.summary, 140)}` : ""}.`;
  const lastLine = last ? ` Last activity ${ago(last.at, nowMs) || last.at}: ${oneLine(last.summary, 60)}${last.label ? ` (${oneLine(last.label, 40)})` : ""}.` : "";
  sections.push({ key: "head", lines: [head + lastLine] });
  sections.push({ key: "next", lines: [`NEXT: ${next}`] });
  if (tracker) {
    const c = work.counts;
    const openCount = (c.todo || 0) + (c.doing || 0) + (c.blocked || 0);
    sections.push({
      key: "tasks",
      lines: [`TASKS ${openCount} open (${c.doing || 0} doing, ${c.blocked || 0} blocked, ${c.todo || 0} todo):`,
        ...work.open.map((t) => `- #${t.id} ${t.status} ${t.priority}${t.assignee ? ` @${t.assignee}` : ""}${t.due ? ` due ${t.due}` : ""} ${oneLine(t.title, 90)}`)],
    });
  }
  if (all.length) {
    sections.push({
      key: "footprints",
      lines: [`FOOTPRINTS ${all.length}${overgrown ? ` (${overgrown} overgrown, hidden)` : ""}, verified just now:`,
        ...shown.map((f) => `- ${f.id} "${oneLine(f.title, 70)}" ${f.status} ${f.worn_score}, ${f.walk_count} walk${f.walk_count === 1 ? "" : "s"}: ${f.safe ? "SAFE, walk it" : `${f.suggestion.toUpperCase()}${f.reasons.length ? ` (${oneLine(f.reasons[0], 80)})` : ""}`}`)],
    });
  }
  const cautions = [
    ...held.map((l) => `lock ${l.key} held by ${l.holder} until ${l.expires_at}${l.note ? ` (${oneLine(l.note, 40)})` : ""}`),
    ...benches.map((b) => `workbench #${b.id} task ${b.task_id} on ${b.branch} (${b.state}${b.owner ? `, ${b.owner}` : ""})`),
  ];
  if (cautions.length) sections.push({ key: "caution", lines: ["IN PLAY:", ...cautions.map((c) => `- ${c}`)] });
  sections.push({
    key: "memory",
    lines: [`MEMORY ${memoryTotals.active || 0} active, ${memoryTotals.stale || 0} stale:`,
      ...memories.map((m) => `- [${m.type}] ${oneLine(m.content, 150)} (${m.id})`),
      ...staleMemories.map((m) => `- STALE (${oneLine(m.staleness_reason, 70)}) ${oneLine(m.content, 100)} (${m.id})`)],
  });
  if (notes.length) sections.push({ key: "notes", lines: ["NOTES:", ...notes.map((n) => `- [${n.kind}] ${oneLine(n.title, 60)}: ${oneLine(n.body, 140)}`)] });
  if (pending) sections.push({ key: "curation", lines: [`CURATION ${pending} job${pending === 1 ? "" : "s"} waiting (curation_next).`] });

  const { text: brief, truncated } = fit(sections, budget * CHARS_PER_TOKEN);
  const out = {
    project_id: projectId, project: project.key || project.name, task_id: taskId ?? focusId,
    brief, tokens: tokensOf(brief), budget_tokens: budget, truncated,
    ms: Math.round(Number(process.hrtime.bigint() - started) / 1e4) / 100,
  };
  if (detail === "full") {
    Object.assign(out, {
      detail: "full",
      project_info: project, focus_task: focus,
      tasks: { counts: work.counts, open: work.open },
      notes, memories, stale_memories: staleMemories, memory_totals: { active: memoryTotals.active || 0, stale: memoryTotals.stale || 0 },
      footprints: shown, footprints_total: all.length, footprints_overgrown: overgrown,
      pending_curation_jobs: pending, locks, workbenches: benches, last_activity: last, next_step: next,
    });
  }
  return out;
}

/** Joins the sections, dropping lines from the lowest priority upward until it fits. */
function fit(sections, maxChars) {
  const live = sections.map((s) => ({ ...s, lines: s.lines.slice(), dropped: 0 }));
  const render = () => live.filter((s) => s.lines.length).map((s) => [...s.lines, ...(s.dropped ? [`  (+${s.dropped} more)`] : [])].join("\n")).join("\n");
  let truncated = false;
  while (render().length > maxChars) {
    const target = [...live].reverse().find((s) => s.key !== "head" && s.key !== "next" && s.lines.length > 1) ||
      [...live].reverse().find((s) => s.key !== "head" && s.key !== "next" && s.lines.length);
    if (!target) break;
    truncated = true;
    if (target.lines.length > 1) { target.lines.pop(); target.dropped++; } else target.lines.length = 0;
  }
  let text = render();
  if (text.length > maxChars) { text = `${text.slice(0, maxChars - 3)}...`; truncated = true; }
  return { text, truncated };
}

module.exports = { buildActivation, ago, tokensOf };
