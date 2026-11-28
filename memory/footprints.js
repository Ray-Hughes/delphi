// Footprints: paths taken before. A footprint is a recorded route through work
// (a title, a goal, ordered steps, the things the route depended on) and how it
// went each time it was walked.
//
// A path can be worn, which is to say walked often and walked well and not long
// ago, or new, or faded, or overgrown. It decays, because the ground moves: the
// files it read are edited, the lockfile changes, the task it served is closed.
// So a footprint is never trusted from the page. verify() re-reads its anchors
// (the same fingerprints memory_anchors holds for a memory) and says whether the
// path is still safe, needs walking again with checks, or needs a new trek.
//
// Wear is a number in 0..1, 1 being well worn and fresh:
//
//   base       (1 - 0.5^walks) * success rate, a partial walk counting half
//   recency    0.5^(days since last walked / half_life_days)
//   drift      0.6 for every anchor that changed
//
// The score is kept on the row by verify and the consolidation sweep, so list
// answers from the database alone. Drift is the one input only a check can
// supply, which is why list shows what the last check found and says when that was.
//
// Text goes through the same redaction as a memory, and what the audit log gets
// is counts and outcomes, never a title or a step.

const { ulid } = require("./store");
const schema = require("./schema");
const { redact } = require("./redact");

const DAY_MS = 86400000;
const MAX_STEPS = 60;
const MAX_AUTO_FILE_ANCHORS = 10;
const MAX_LIST = 500;
const WALK_HISTORY = 20;
const DRIFT_FACTOR = 0.6;
const LIMITS = { title: 200, goal: 1000, target: 500, note: 300, expected: 300, walk_notes: 1000 };

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const round = (x) => Math.round(x * 10000) / 10000;

/**
 * Wear from counts and time. Pure, so the decay math is testable without a bank.
 * @returns {{score: number, status: "new"|"worn"|"faded"|"overgrown", recency: number, base: number}}
 */
function wear(fp, cfg, nowMs, driftCount = 0) {
  const walks = Math.max(1, fp.walk_count || 1);
  const credit = (fp.success_count || 0) + 0.5 * (fp.partial_count || 0);
  const base = (1 - Math.pow(0.5, walks)) * Math.min(1, credit / walks);
  const last = Date.parse(fp.last_walked_at) || Date.parse(fp.created_at) || nowMs;
  const half = cfg.footprints.half_life_days;
  const recency = half > 0 ? Math.pow(0.5, Math.max(0, nowMs - last) / DAY_MS / half) : 1;
  const score = clamp01(base * recency * Math.pow(DRIFT_FACTOR, driftCount));
  let status;
  // More failures than successes is overgrown however fresh: the route does not lead anywhere.
  if (score < cfg.footprints.overgrown_below || (walks >= 2 && (fp.failed_count || 0) > credit)) status = "overgrown";
  else if (driftCount > 0 || score < cfg.footprints.faded_below) status = "faded";
  else if (walks < 2) status = "new";
  else status = "worn";
  return { score: round(score), status, recency: round(recency), base: round(base) };
}

const GONE = /is gone|no longer exists/;

function makeFootprints({ store, getConfig, checker, now = Date.now, actor, audit, prepareAnchors, refuse, resolvers = {} }) {
  const db = store.db;
  const iso = () => new Date(now()).toISOString();

  // Redacted like a memory. A blocked text refuses the whole call and is never kept.
  function clean(text, max, cfg, redactions) {
    if (text === undefined || text === null) return null;
    const trimmed = String(text).trim().slice(0, max);
    if (!trimmed) return null;
    const verdict = redact(trimmed, cfg);
    if (verdict.blocked) throw refuse(verdict.blocked);
    for (const r of verdict.redactions) redactions.push(r);
    return verdict.text;
  }

  function cleanSteps(list, cfg, redactions) {
    if (!Array.isArray(list) || !list.length) throw new Error("steps is a non-empty list of {kind, target, note, expected}");
    if (list.length > MAX_STEPS) throw new Error(`a footprint has at most ${MAX_STEPS} steps; record the route in outline`);
    return list.map((s, i) => {
      if (!s || typeof s !== "object") throw new Error(`step ${i + 1} must be an object {kind, target, note, expected}`);
      const kind = s.kind ?? s.action;
      if (!schema.STEP_KINDS.includes(kind)) throw new Error(`step ${i + 1}: kind must be one of ${schema.STEP_KINDS.join(", ")}`);
      return {
        kind,
        target: clean(s.target, LIMITS.target, cfg, redactions),
        note: clean(s.note, LIMITS.note, cfg, redactions),
        expected: clean(s.expected, LIMITS.expected, cfg, redactions),
      };
    });
  }

  // What the route depended on, when the caller did not say: the files it read
  // or edited that exist now, the checkout it ran in, the task it served.
  async function deriveAnchors(steps, taskId, cfg) {
    const out = [];
    const tries = [];
    const seen = new Set();
    for (const s of steps) {
      if ((s.kind === "read_file" || s.kind === "edit_file") && s.target && !seen.has(s.target) && seen.size < MAX_AUTO_FILE_ANCHORS) {
        seen.add(s.target);
        tries.push({ kind: "file_hash", target: s.target });
      }
    }
    tries.push({ kind: "git_commit", target: "." });
    if (taskId !== null) tries.push({ kind: "task_status", target: taskId });
    for (const a of tries) {
      try { out.push(...(await prepareAnchors([a], cfg))); } catch (error) { if (error.code === "refused") throw error; }
    }
    return out;
  }

  const stepsOf = (id) => db.prepare("SELECT seq, kind, target, note, expected FROM memory_footprint_steps WHERE footprint_id = ? ORDER BY seq").all(id)
    .map((s) => ({ seq: s.seq, kind: s.kind, target: s.target, note: s.note, expected: s.expected }));
  const anchorsOf = (id) => db.prepare("SELECT rowid AS rid, kind, target, fingerprint FROM memory_footprint_anchors WHERE footprint_id = ? ORDER BY rowid").all(id);
  const driftOf = (row) => { try { return row.drift_json ? JSON.parse(row.drift_json) : []; } catch { return []; } };

  function shape(row, steps, anchors, { walks = false } = {}) {
    const cfg = getConfig();
    const drift = driftOf(row);
    const w = wear(row, cfg, now(), drift.length);
    const out = {
      id: row.id, title: row.title, goal: row.goal, project_id: row.project_id, task_id: row.task_id, agent: row.agent,
      steps, anchors: anchors.map((a) => ({ kind: a.kind, target: a.target, fingerprint: a.fingerprint })),
      worn_score: w.score, status: w.status, outcome: row.outcome,
      walk_count: row.walk_count, success_count: row.success_count, partial_count: row.partial_count, failed_count: row.failed_count,
      last_walked_at: row.last_walked_at, created_at: row.created_at,
      drift, checked_at: row.checked_at,
    };
    if (walks) {
      out.walks = db.prepare("SELECT at, agent, outcome, notes, rebaselined FROM memory_footprint_walks WHERE footprint_id = ? ORDER BY at DESC, id DESC LIMIT ?").all(row.id, WALK_HISTORY)
        .map((r) => ({ ...r, rebaselined: !!r.rebaselined }));
    }
    return out;
  }

  function get(id) {
    const row = db.prepare("SELECT * FROM memory_footprints WHERE id = ?").get(String(id || ""));
    if (!row) throw new Error(`no footprint with id ${id}`);
    return shape(row, stepsOf(row.id), anchorsOf(row.id), { walks: true });
  }

  function list(args = {}) {
    if (args.status !== undefined && !schema.FOOTPRINT_STATUSES.includes(args.status)) throw new Error(`status must be one of ${schema.FOOTPRINT_STATUSES.join(", ")}`);
    const where = [];
    const params = [];
    if (args.project_id !== undefined && args.project_id !== null) { where.push("project_id = ?"); params.push(String(args.project_id)); }
    if (args.task_id !== undefined && args.task_id !== null) { where.push("task_id = ?"); params.push(String(args.task_id)); }
    const rows = db.prepare(`SELECT * FROM memory_footprints${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`).all(...params);
    let out = rows.map((r) => shape(r, stepsOf(r.id), anchorsOf(r.id)));
    if (args.status) out = out.filter((f) => f.status === args.status);
    out.sort((a, b) => b.worn_score - a.worn_score || (a.last_walked_at < b.last_walked_at ? 1 : -1));
    return out.slice(0, Math.max(1, Math.min(MAX_LIST, Number(args.limit) || MAX_LIST)));
  }

  const counts = (outcome) => ({ success: outcome === "success" ? 1 : 0, partial: outcome === "partial" ? 1 : 0, failed: outcome === "failed" ? 1 : 0 });
  const checkOutcome = (outcome) => {
    if (!schema.FOOTPRINT_OUTCOMES.includes(outcome)) throw new Error(`outcome must be one of ${schema.FOOTPRINT_OUTCOMES.join(", ")}`);
    return outcome;
  };

  function addWalk(id, t, outcome, notes, rebaselined) {
    db.prepare("INSERT INTO memory_footprint_walks (id, footprint_id, at, agent, outcome, notes, rebaselined) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(ulid(now()), id, t, actor(), outcome, notes, rebaselined ? 1 : 0);
  }

  async function record(args = {}) {
    const cfg = getConfig();
    const redactions = [];
    const title = clean(args.title, LIMITS.title, cfg, redactions);
    if (!title) throw new Error("title is required");
    const goal = clean(args.goal, LIMITS.goal, cfg, redactions);
    const notes = clean(args.notes, LIMITS.walk_notes, cfg, redactions);
    const outcome = checkOutcome(args.outcome === undefined ? "success" : args.outcome);
    const steps = cleanSteps(args.steps, cfg, redactions);
    const taskId = args.task_id === undefined || args.task_id === null ? null : String(args.task_id);
    let projectId = args.project_id === undefined || args.project_id === null ? null : String(args.project_id);
    if (projectId === null && taskId !== null && resolvers.task) {
      const task = await resolvers.task(taskId);
      if (task && task.project_id !== null && task.project_id !== undefined) projectId = String(task.project_id);
    }
    const anchors = args.anchors === undefined ? await deriveAnchors(steps, taskId, cfg) : await prepareAnchors(args.anchors, cfg);
    const t = iso();
    const c = counts(outcome);

    const result = store.transaction(() => {
      // Recording a route that is already on the map is walking it again, with
      // the steps and anchors as they are now.
      const existing = db.prepare("SELECT * FROM memory_footprints WHERE project_id IS ? AND lower(title) = lower(?) LIMIT 1").get(projectId, title);
      let id;
      if (existing) {
        id = existing.id;
        db.prepare("DELETE FROM memory_footprint_steps WHERE footprint_id = ?").run(id);
        db.prepare("DELETE FROM memory_footprint_anchors WHERE footprint_id = ?").run(id);
        const next = {
          ...existing, outcome, walk_count: existing.walk_count + 1, success_count: existing.success_count + c.success,
          partial_count: existing.partial_count + c.partial, failed_count: existing.failed_count + c.failed, last_walked_at: t,
        };
        const w = wear(next, cfg, now(), 0);
        db.prepare(`UPDATE memory_footprints SET goal = COALESCE(?, goal), task_id = COALESCE(?, task_id), agent = ?, outcome = ?, walk_count = ?, success_count = ?,
                    partial_count = ?, failed_count = ?, last_walked_at = ?, worn_score = ?, status = ?, drift_json = NULL, checked_at = ? WHERE id = ?`)
          .run(goal, taskId, actor(), outcome, next.walk_count, next.success_count, next.partial_count, next.failed_count, t, w.score, w.status, t, id);
      } else {
        id = ulid(now());
        const first = { walk_count: 1, success_count: c.success, partial_count: c.partial, failed_count: c.failed, last_walked_at: t, created_at: t };
        const w = wear(first, cfg, now(), 0);
        db.prepare(`INSERT INTO memory_footprints (id, title, goal, project_id, task_id, agent, outcome, walk_count, success_count, partial_count, failed_count,
                    created_at, last_walked_at, worn_score, status, drift_json, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
          .run(id, title, goal, projectId, taskId, actor(), outcome, c.success, c.partial, c.failed, t, t, w.score, w.status, t);
      }
      const addStep = db.prepare("INSERT INTO memory_footprint_steps (footprint_id, seq, kind, target, note, expected) VALUES (?, ?, ?, ?, ?, ?)");
      steps.forEach((s, i) => addStep.run(id, i + 1, s.kind, s.target, s.note, s.expected));
      const addAnchor = db.prepare("INSERT INTO memory_footprint_anchors (footprint_id, kind, target, fingerprint) VALUES (?, ?, ?, ?)");
      for (const a of anchors) addAnchor.run(id, a.kind, a.target, a.fingerprint);
      addWalk(id, t, outcome, notes, false);
      return { id, replaced: !!existing };
    });
    audit.append({ action: "footprint_record", item_id: result.id, project_id: projectId, detail: { steps: steps.length, anchors: anchors.length, outcome, replaced: result.replaced } });
    return { ...get(result.id), replaced: result.replaced, redactions };
  }

  /**
   * Is the path still there? Re-reads every anchor and says what moved.
   * @param {{memo?: Map, persist?: boolean}} [options] memo shares checks between
   *   footprints in one call; persist false looks without writing the result down.
   */
  async function verify(id, { memo = new Map(), persist = true } = {}) {
    const row = db.prepare("SELECT * FROM memory_footprints WHERE id = ?").get(String(id || ""));
    if (!row) throw new Error(`no footprint with id ${id}`);
    const cfg = getConfig();
    const drifted = [];
    const unchecked = [];
    for (const a of anchorsOf(row.id)) {
      const key = `${a.kind}\u0000${a.target}\u0000${a.fingerprint}`;
      if (!memo.has(key)) memo.set(key, checker.check({ kind: a.kind, target: a.target, fingerprint: a.fingerprint }, cfg));
      const r = await memo.get(key);
      if (r.state === "stale") drifted.push({ kind: a.kind, target: a.target, reason: r.reason, ...(r.renamed_to ? { renamed_to: r.renamed_to } : {}) });
      else if (r.state === "unchecked") unchecked.push({ kind: a.kind, target: a.target, reason: r.reason });
    }
    const w = wear(row, cfg, now(), drifted.length);
    const reasons = drifted.map((d) => d.reason);
    const idleDays = Math.round(Math.max(0, now() - (Date.parse(row.last_walked_at) || now())) / DAY_MS);
    if (w.status === "overgrown") reasons.push(`overgrown: worn score ${w.score}${row.failed_count > row.success_count ? `, ${row.failed_count} failed walks` : `, last walked ${idleDays} days ago`}`);
    else if (w.status === "faded" && !drifted.length) reasons.push(`faded: worn score ${w.score} is below ${cfg.footprints.faded_below}, last walked ${idleDays} days ago`);
    const safe = !drifted.length && (w.status === "new" || w.status === "worn");
    let suggestion = "walk";
    if (!safe) suggestion = w.status === "overgrown" || drifted.some((d) => GONE.test(d.reason)) ? "new trek" : "re-walk with checks";
    if (persist) {
      db.prepare("UPDATE memory_footprints SET worn_score = ?, status = ?, drift_json = ?, checked_at = ? WHERE id = ?")
        .run(w.score, w.status, drifted.length ? JSON.stringify(drifted) : null, iso(), row.id);
    }
    return { id: row.id, safe, reasons, drifted_anchors: drifted, suggestion, status: w.status, worn_score: w.score, ...(unchecked.length ? { unchecked_anchors: unchecked } : {}) };
  }

  async function walk(id, args = {}) {
    const row = db.prepare("SELECT * FROM memory_footprints WHERE id = ?").get(String(id || ""));
    if (!row) throw new Error(`no footprint with id ${id}`);
    const cfg = getConfig();
    const outcome = checkOutcome(args.outcome);
    const redactions = [];
    const notes = clean(args.notes, LIMITS.walk_notes, cfg, redactions);
    const rebaseline = args.rebaseline === true;
    // The person or agent says the changes were looked at and the route still holds.
    // A failed walk says the opposite, so it cannot bless them.
    if (rebaseline && outcome === "failed") throw new Error("a failed walk cannot re-baseline the anchors; walk it again, or record a new trek");

    const fresh = [];
    const dropped = [];
    if (rebaseline) {
      for (const a of anchorsOf(row.id)) {
        try { fresh.push({ rid: a.rid, fingerprint: await checker.fingerprint(a) }); } catch { dropped.push({ kind: a.kind, target: a.target, rid: a.rid }); }
      }
    }
    const t = iso();
    const c = counts(outcome);
    store.transaction(() => {
      const next = {
        ...row, outcome, walk_count: row.walk_count + 1, success_count: row.success_count + c.success,
        partial_count: row.partial_count + c.partial, failed_count: row.failed_count + c.failed, last_walked_at: t,
      };
      const drift = rebaseline ? [] : driftOf(row);
      const w = wear(next, cfg, now(), drift.length);
      for (const f of fresh) db.prepare("UPDATE memory_footprint_anchors SET fingerprint = ? WHERE rowid = ?").run(f.fingerprint, f.rid);
      for (const d of dropped) db.prepare("DELETE FROM memory_footprint_anchors WHERE rowid = ?").run(d.rid);
      db.prepare(`UPDATE memory_footprints SET outcome = ?, walk_count = ?, success_count = ?, partial_count = ?, failed_count = ?, last_walked_at = ?,
                  worn_score = ?, status = ?, drift_json = ?, checked_at = ? WHERE id = ?`)
        .run(outcome, next.walk_count, next.success_count, next.partial_count, next.failed_count, t, w.score, w.status,
          drift.length ? JSON.stringify(drift) : null, rebaseline ? t : row.checked_at, row.id);
      addWalk(row.id, t, outcome, notes, rebaseline);
    });
    audit.append({ action: "footprint_walk", item_id: row.id, project_id: row.project_id, detail: { outcome, rebaselined: rebaseline } });
    return { ...get(row.id), rebaselined: fresh.length, dropped_anchors: dropped.map(({ kind, target }) => ({ kind, target })), redactions };
  }

  function forget(id, args = {}) {
    if (args.approved_by_user !== true) {
      throw new Error("footprint_forget deletes for good, and an agent does not decide that. Ask the person; once they say yes, call it again with approved_by_user: true.");
    }
    const row = db.prepare("SELECT id, project_id FROM memory_footprints WHERE id = ?").get(String(id || ""));
    if (!row) throw new Error(`no footprint with id ${id}`);
    const removed = {
      steps: db.prepare("SELECT COUNT(*) AS n FROM memory_footprint_steps WHERE footprint_id = ?").get(row.id).n,
      anchors: db.prepare("SELECT COUNT(*) AS n FROM memory_footprint_anchors WHERE footprint_id = ?").get(row.id).n,
      walks: db.prepare("SELECT COUNT(*) AS n FROM memory_footprint_walks WHERE footprint_id = ?").get(row.id).n,
    };
    store.transaction(() => db.prepare("DELETE FROM memory_footprints WHERE id = ?").run(row.id));
    audit.append({ action: "footprint_forget", item_id: row.id, project_id: row.project_id, detail: removed });
    return { ok: true, id: row.id, removed };
  }

  /**
   * The decay half of consolidation: every footprint is checked against the
   * ground as it is now and its wear brought up to date. Nothing is deleted;
   * an overgrown path is reported and stays until a person forgets it.
   */
  async function sweep({ dry = false } = {}) {
    const memo = new Map();
    const report = { checked: 0, drifted: 0, faded: 0, overgrown: 0 };
    for (const { id } of db.prepare("SELECT id FROM memory_footprints").all()) {
      const v = await verify(id, { memo, persist: !dry });
      report.checked++;
      if (v.drifted_anchors.length) report.drifted++;
      if (v.status === "faded") report.faded++;
      if (v.status === "overgrown") report.overgrown++;
    }
    return report;
  }

  return { record, list, get, verify, walk, forget, sweep };
}

module.exports = { makeFootprints, wear };
