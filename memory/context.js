// memory_context: the brief an agent reads before it works a task.
//
// Active memories for the task and its project, ranked, plus the stale ones
// flagged so the agent re-checks them rather than trusting them, plus how much
// curation work is waiting. There is no query, so there is no semantic or keyword
// term: the recall formula's remaining terms are renormalized to sum to 1.
//
// Every active item here has just been checked against its anchors, expiry and
// decay, which is what "verified" means in the brief.

const DAY_MS = 86400000;
const MAX_ITEMS = 50;
const SNIPPET = 500;

const round = (x) => Math.round(x * 10000) / 10000;

async function buildContext(store, cfg, assess, now, args, resolvers = {}) {
  const taskId = args.task_id === undefined || args.task_id === null ? null : String(args.task_id);
  if (!taskId) throw new Error("task_id is required");
  let projectId = args.project_id === undefined || args.project_id === null ? null : String(args.project_id);
  if (projectId === null && resolvers.task) {
    const task = await resolvers.task(taskId);
    if (task && task.project_id !== null && task.project_id !== undefined) projectId = String(task.project_id);
  }
  const limit = Math.max(1, Math.min(MAX_ITEMS, Number(args.limit) || 12));

  const rows = store.db.prepare(
    `SELECT * FROM memory_items WHERE status IN ('active', 'stale') AND (task_id = ?${projectId !== null ? " OR project_id = ?" : ""})`
  ).all(...(projectId !== null ? [taskId, projectId] : [taskId]));
  const verdicts = await assess(rows);

  const w = cfg.weights;
  const total = w.recency + w.confidence + w.feedback || 1;
  const nowMs = now();
  const halfLifeMs = cfg.recall.half_life_days * DAY_MS;
  const feedback = new Map();
  for (const r of store.db.prepare("SELECT item_id, signal, COUNT(*) AS n FROM memory_feedback GROUP BY item_id, signal").all()) {
    const f = feedback.get(r.item_id) || { pos: 0, neg: 0 };
    if (r.signal === "used" || r.signal === "helpful") f.pos += r.n; else f.neg += r.n;
    feedback.set(r.item_id, f);
  }

  const shaped = rows.map((item) => {
    const v = verdicts.get(item.id);
    const touched = Math.max(Date.parse(item.created_at) || 0, Date.parse(item.verified_at) || 0);
    const recency = halfLifeMs > 0 ? Math.pow(0.5, Math.max(0, nowMs - touched) / halfLifeMs) : 0;
    const fb = feedback.get(item.id);
    const fbScore = fb ? (fb.pos + 1) / (fb.pos + fb.neg + 2) : 0.5;
    const score = (w.recency * recency + w.confidence * v.confidence + w.feedback * fbScore) / total;
    const text = item.content.length > SNIPPET ? `${item.content.slice(0, SNIPPET)}...` : item.content;
    return {
      id: item.id, type: item.type, content: text, truncated: item.content.length > SNIPPET,
      scope: item.task_id === taskId ? "task" : "project",
      score: round(score), confidence: round(v.confidence), agent: item.agent,
      verified_at: item.verified_at, created_at: item.created_at,
      status: v.stale ? "stale" : "active",
      staleness_reason: v.stale,
    };
  });
  // The task's own memories lead; within a scope, by score.
  const order = (a, b) => (a.scope === b.scope ? 0 : a.scope === "task" ? -1 : 1) || b.score - a.score;
  const active = shaped.filter((i) => i.status === "active").sort(order);
  const stale = shaped.filter((i) => i.status === "stale").sort(order).map((i) => ({ ...i, action: "re-check before relying on it (memory_verify), then memory_improve or memory_forget" }));
  const pending = store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE status = 'pending'").get().n;

  const lines = [`Task ${taskId}${projectId !== null ? `, project ${projectId}` : ""}: ${active.length} active, ${stale.length} stale.`];
  for (const i of active.slice(0, limit)) lines.push(`- [${i.type}] ${i.content.replace(/\s+/g, " ").slice(0, 160)} (${i.id})`);
  for (const i of stale.slice(0, Math.min(5, limit))) lines.push(`- STALE (${i.staleness_reason}): ${i.content.replace(/\s+/g, " ").slice(0, 120)} (${i.id})`);
  if (pending) lines.push(`${pending} curation job${pending === 1 ? "" : "s"} waiting (curation_next).`);

  return {
    task_id: taskId,
    project_id: projectId,
    active_count: active.length,
    stale_count: stale.length,
    items: active.slice(0, limit),
    stale: stale.slice(0, Math.min(5, limit)),
    pending_curation_jobs: pending,
    brief: lines.join("\n"),
  };
}

module.exports = { buildContext };
