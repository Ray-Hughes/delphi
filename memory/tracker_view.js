// The slice of the tracker that project activation reads: the project, its open
// tasks, its decisions and gotchas, who holds a lock, which workbenches are open,
// and what happened last.
//
// Handed the server's sql(query, params) in its :p1 style, never a database, so
// it is one implementation on both routes (see "Some modules are shared" in
// CLAUDE.md). It reads and never writes. No requires.

const TASK_ORDER = `CASE t.status WHEN 'doing' THEN 0 WHEN 'blocked' THEN 1 WHEN 'todo' THEN 2 ELSE 3 END,
                    CASE t.priority WHEN 'high' THEN 0 WHEN 'med' THEN 1 ELSE 2 END, t.updated_at DESC`;

function makeTrackerView(sql) {
  const one = (query, params) => (sql(query, params)[0] || null);

  /** A project by numeric id, key or name, or the project of a task. */
  function resolve({ project_id: projectId, name, task_id: taskId } = {}) {
    let task = null;
    if (taskId !== undefined && taskId !== null && /^\d+$/.test(String(taskId))) {
      task = one("SELECT id, project_id, title, status, priority, detail FROM tasks WHERE id = :p1", [Number(taskId)]);
      if (!task) throw new Error(`No task with the id ${taskId}.`);
    }
    const ref = projectId ?? name ?? (task ? task.project_id : null);
    if (ref === null || ref === undefined || ref === "") throw new Error("Name a project: project_id, name (its key, id or name), or task_id.");
    const text = String(ref);
    const cols = "id, key, name, summary, status, path";
    let project = /^\d+$/.test(text) ? one(`SELECT ${cols} FROM projects WHERE id = :p1`, [Number(text)]) : null;
    if (!project) project = one(`SELECT ${cols} FROM projects WHERE lower(key) = lower(:p1)`, [text]);
    if (!project) project = one(`SELECT ${cols} FROM projects WHERE lower(name) = lower(:p1)`, [text]);
    if (!project) project = one(`SELECT ${cols} FROM projects WHERE lower(name) LIKE '%' || lower(:p1) || '%' OR lower(key) LIKE '%' || lower(:p1) || '%' ORDER BY length(name) LIMIT 1`, [text]);
    if (!project) throw new Error(`No project matches '${text}'. Call list_projects to see them.`);
    return { project, task };
  }

  function tasks(projectId, limit) {
    const counts = sql("SELECT status, COUNT(*) AS n FROM tasks t WHERE project_id = :p1 AND parent_id IS NULL GROUP BY status", [projectId]);
    const open = sql(
      `SELECT t.id, t.title, t.status, t.priority, t.assignee, t.due, t.updated_at FROM tasks t
       WHERE t.project_id = :p1 AND t.status <> 'done' ORDER BY ${TASK_ORDER} LIMIT :p2`, [projectId, limit]);
    return { counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), open };
  }

  const notes = (projectId, limit) => sql(
    `SELECT id, kind, title, substr(body, 1, 240) AS body, pinned, updated_at FROM notes
     WHERE project_id = :p1 AND kind IN ('decision', 'gotcha') ORDER BY pinned DESC, updated_at DESC LIMIT :p2`, [projectId, limit]);

  const locks = (projectId) => sql(
    "SELECT key, holder, note, expires_at FROM locks WHERE project_id = :p1 AND expires_at > datetime('now') ORDER BY expires_at", [projectId]);

  const workbenches = (projectId) => sql(
    `SELECT w.id, w.task_id, w.branch, w.state, w.owner FROM workbenches w JOIN tasks t ON t.id = w.task_id
     WHERE t.project_id = :p1 AND w.closed_at IS NULL ORDER BY w.updated_at DESC LIMIT 10`, [projectId]);

  const lastActivity = (projectId) => one(
    `SELECT at, summary, label FROM audit
     WHERE (entity = 'task' AND entity_id IN (SELECT id FROM tasks WHERE project_id = :p1)) OR (entity = 'project' AND entity_id = :p1)
     ORDER BY id DESC LIMIT 1`, [projectId]);

  return { resolve, tasks, notes, locks, workbenches, lastActivity };
}

module.exports = { makeTrackerView };
