// The lifecycle of a memory after it is written: is it still true, was it
// corrected, was it forgotten, did anyone find it useful.
//
// Nothing here edits the meaning of a memory. Staleness is a verdict computed
// from anchors, expiry and decay at the moment it is asked for; memory_verify is
// the only thing that writes the verdict down, and memory_improve (bank.js) is
// the only way to change what a memory says.

const DAY_MS = 86400000;
const CHUNK = 400;
const FILTER_KEYS = ["project_id", "task_id", "type", "agent", "status", "before"];

const clamp01 = (x) => Math.max(0, Math.min(1, x));

function inList(db, sql, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = ids.slice(i, i + CHUNK);
    out.push(...db.prepare(sql.replace("(?)", `(${batch.map(() => "?").join(",")})`)).all(...batch));
  }
  return out;
}

/**
 * Confidence after decay. It falls with the time since the memory was last
 * confirmed, which is its creation, a verification, a dedupe hit or a positive
 * signal from an agent, so a memory that keeps being used does not fade.
 */
function decayed(item, cfg, nowMs, lastPositive) {
  const touched = Math.max(Date.parse(item.created_at) || 0, Date.parse(item.verified_at) || 0, lastPositive || 0);
  const ageDays = Math.max(0, nowMs - touched) / DAY_MS;
  const half = cfg.decay.half_life_days;
  const factor = half > 0 ? Math.pow(0.5, ageDays / half) : 1;
  return { value: clamp01((item.confidence ?? 0.7) * factor), ageDays };
}

function makeLifecycle({ store, getConfig, checker, now = Date.now, actor }) {
  /**
   * The live verdict for each item: anchors, expiry and decay. A persisted
   * 'stale' status counts too, until memory_verify clears it.
   * @returns {Promise<Map<string, {stale: string|null, confidence: number, anchors: object[]}>>}
   */
  async function assess(items, { ignoreMarked = false } = {}) {
    const cfg = getConfig();
    const nowMs = now();
    const ids = items.map((i) => i.id);
    const anchorsBy = new Map();
    for (const a of inList(store.db, "SELECT rowid AS rid, * FROM memory_anchors WHERE item_id IN (?)", ids)) {
      if (!anchorsBy.has(a.item_id)) anchorsBy.set(a.item_id, []);
      anchorsBy.get(a.item_id).push(a);
    }
    const positive = new Map();
    for (const r of inList(store.db, "SELECT item_id, MAX(at) AS at FROM memory_feedback WHERE signal IN ('used','helpful') AND item_id IN (?) GROUP BY item_id", ids)) {
      positive.set(r.item_id, Date.parse(r.at) || 0);
    }
    let pinned = [];
    try { pinned = JSON.parse(store.metaGet("pinned") || "[]"); } catch {}
    const out = new Map();
    for (const item of items) {
      const anchors = [];
      for (const a of anchorsBy.get(item.id) || []) {
        anchors.push({ ...a, ...(await checker.check(a, cfg)) });
      }
      const conf = pinned.includes(item.id)
        ? { value: item.confidence ?? 0.7, ageDays: 0 }
        : decayed(item, cfg, nowMs, positive.get(item.id));
      const reasons = [];
      const broken = anchors.filter((a) => a.state === "stale");
      if (broken.length) reasons.push(...broken.map((a) => a.reason));
      if (item.valid_until && Date.parse(item.valid_until) < nowMs) reasons.push("valid_until has passed");
      if (conf.value < cfg.decay.stale_below) {
        reasons.push(`confidence decayed to ${conf.value.toFixed(2)} (not confirmed for ${Math.round(conf.ageDays)} days)`);
      }
      if (!reasons.length && item.status === "stale" && !ignoreMarked) reasons.push("marked stale");
      out.set(item.id, { stale: reasons.length ? reasons.join("; ") : null, confidence: conf.value, anchors });
    }
    return out;
  }

  /**
   * Re-checks one or many memories and writes the verdict down.
   *   fresh    every anchor matches and nothing has expired
   *   stale    something changed; the reasons say what
   *   updated  an anchor was repointed because git recorded an exact rename
   */
  async function verify(args = {}) {
    const { item_id: itemId, project_id: projectId } = args;
    let items;
    if (itemId) {
      const row = store.getItem(String(itemId));
      if (!row) throw new Error(`no memory with id ${itemId}`);
      items = [row];
    } else if (projectId !== undefined && projectId !== null) {
      items = store.db.prepare("SELECT * FROM memory_items WHERE project_id = ? AND status IN ('active','stale') ORDER BY created_at, id").all(String(projectId));
    } else {
      throw new Error("item_id or project_id is required");
    }
    const t = new Date(now()).toISOString();
    const results = [];
    for (const item of items) {
      if (item.status === "superseded" || item.status === "deleted") {
        results.push({ id: item.id, result: "stale", reasons: [`${item.status}${item.superseded_by ? `; use ${item.superseded_by}` : ""}`], changes: [] });
        continue;
      }
      let verdict = (await assess([item], { ignoreMarked: true })).get(item.id);
      const changes = [];
      // Repointing happens before the verdict is written, so a moved file that git
      // can follow ends as updated, not stale.
      for (const a of verdict.anchors) {
        if (a.state === "stale" && a.renamed_to) {
          store.db.prepare("UPDATE memory_anchors SET target = ? WHERE rowid = ?").run(checker.portable(a.renamed_to), a.rid);
          changes.push({ kind: a.kind, from: a.target, to: a.renamed_to });
        }
      }
      if (changes.length) verdict = (await assess([item], { ignoreMarked: true })).get(item.id);
      const anchored = verdict.anchors.length > 0;
      if (verdict.stale) {
        if (item.status !== "stale") store.db.prepare("UPDATE memory_items SET status = 'stale' WHERE id = ?").run(item.id);
        results.push({ id: item.id, result: "stale", reasons: verdict.stale.split("; "), changes });
      } else {
        // An anchor that held is a confirmation; a memory with no anchors has
        // nothing to confirm, so its date is left alone.
        if (item.status === "stale" || (anchored && verdict.anchors.some((a) => a.state === "fresh"))) {
          store.db.prepare("UPDATE memory_items SET status = 'active', verified_at = ? WHERE id = ?").run(t, item.id);
        }
        results.push({ id: item.id, result: changes.length ? "updated" : "fresh", reasons: [], changes });
      }
    }
    const counts = { fresh: 0, stale: 0, updated: 0 };
    for (const r of results) counts[r.result]++;
    return { count: results.length, ...counts, items: results };
  }

  function feedback(args = {}) {
    const item = store.getItem(String(args.item_id || ""));
    if (!item) throw new Error(`no memory with id ${args.item_id}`);
    store.addFeedback(item.id, { agent: actor(), signal: args.signal, at: new Date(now()).toISOString() });
    return { ok: true };
  }

  function select(args) {
    if (args.item_id !== undefined && args.filter !== undefined) throw new Error("give item_id or filter, not both");
    if (args.item_id !== undefined) {
      return store.db.prepare("SELECT id FROM memory_items WHERE id = ?").all(String(args.item_id)).map((r) => r.id);
    }
    const f = args.filter;
    if (!f || typeof f !== "object" || Array.isArray(f)) throw new Error("item_id or a filter is required");
    for (const key of Object.keys(f)) if (!FILTER_KEYS.includes(key)) throw new Error(`filter keys are ${FILTER_KEYS.join(", ")}, not ${key}`);
    const where = [];
    const params = [];
    for (const key of ["project_id", "task_id", "type", "agent", "status"]) {
      if (f[key] !== undefined) { where.push(`${key} = ?`); params.push(String(f[key])); }
    }
    if (f.before !== undefined) {
      if (Number.isNaN(Date.parse(f.before))) throw new Error("filter.before must be a date");
      where.push("created_at < ?");
      params.push(new Date(f.before).toISOString());
    }
    if (!where.length) throw new Error("the filter is empty; refusing to match every memory");
    return store.db.prepare(`SELECT id FROM memory_items WHERE ${where.join(" AND ")}`).all(...params).map((r) => r.id);
  }

  /**
   * Hard (the default) leaves nothing: the row, its anchors, provenance, feedback,
   * vector and FTS entry, its edges, any curation job that carries its text, entities
   * only it mentioned, and the blob when nothing else uses it. Soft only tombstones.
   */
  function forget(args = {}) {
    const hard = args.hard !== false;
    const ids = select(args);
    if (!hard) {
      for (const id of ids) {
        store.db.prepare("UPDATE memory_items SET status = 'deleted' WHERE id = ?").run(id);
        store.vectors.remove(id);
      }
      return { removed: ids.length, hard: false, ids };
    }
    let blobs = 0;
    for (const id of ids) {
      store.db.prepare("DELETE FROM curation_jobs WHERE json_extract(input, '$.item_id') = ? OR EXISTS (SELECT 1 FROM json_each(curation_jobs.input, '$.item_ids') WHERE value = ?)").run(id, id);
      if (store.deleteItem(id).blobRemoved) blobs++;
    }
    if (ids.length) {
      store.db.exec(
        `DELETE FROM memory_entities WHERE id LIKE 'ent_%'
           AND id NOT IN (SELECT dst FROM memory_edges) AND id NOT IN (SELECT src FROM memory_edges)`
      );
      // FTS5 keeps a deleted row's words in its segments until they are merged,
      // and the WAL keeps old pages until it is checkpointed.
      store.db.exec("INSERT INTO memory_fts(memory_fts) VALUES ('optimize')");
      store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    return { removed: ids.length, hard: true, ids, blobs_removed: blobs };
  }

  /**
   * Records what is true now as the anchors' fingerprints, after someone with
   * judgment confirmed the memory still holds. Anchors that need a lookup
   * (task status, url) cannot be read synchronously and are reported, not touched.
   */
  function refreshAnchors(itemId) {
    let skipped = 0;
    for (const a of store.db.prepare("SELECT rowid AS rid, * FROM memory_anchors WHERE item_id = ?").all(itemId)) {
      let sha;
      try { sha = checker.fingerprintSync(a); } catch { sha = undefined; }
      if (sha === undefined) { skipped++; continue; }
      store.db.prepare("UPDATE memory_anchors SET fingerprint = ? WHERE rowid = ?").run(sha, a.rid);
    }
    return skipped;
  }

  return { assess, verify, feedback, forget, select, refreshAnchors, decayed: (item, nowMs, positive) => decayed(item, getConfig(), nowMs, positive) };
}

module.exports = { makeLifecycle, decayed };
