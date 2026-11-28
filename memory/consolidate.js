// Consolidation: the housekeeping a memory bank needs so it does not rot, done
// with no model. Run by `delphi mem consolidate`, or by an agent when
// memory_context reports a consolidate job.
//
//   1. fold exact duplicates (same words, same type, same project)
//   2. fold near duplicates that only add words, queue a merge_duplicates job for
//      the rest (similar, but one might say something different)
//   3. decay confidence of memories nobody has found useful, at most daily
//   4. strengthen the edges between memories agents used together
//   5. re-check every anchored memory, queue verify_stale for what is still doubtful
//   6. queue summarize_session for long chains of episodes
//   7. embed what has no vector yet, when an embedder is configured
//   8. remove blob files nothing points at
//   9. tune the ranking weights from the feedback log
//
// A fold never loses a fact: the kept memory has the same words or more, takes the
// folded one's provenance, feedback and anchors, and the folded one stays on file as
// superseded. Anything that is not clearly the same goes to a job instead.

const { tuneWeights, revertTune } = require("./tune");

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const MAX_GROUP = 400;
const NEGATIONS = new Set(["not", "never", "no", "dont", "don", "t", "avoid", "instead", "but", "without", "cannot", "cant", "stop", "except", "unless"]);

const normalize = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
const tokensOf = (s) => new Set(normalize(s).split(" ").filter(Boolean));
const stamp = (r) => Math.max(Date.parse(r.created_at) || 0, Date.parse(r.verified_at) || 0);

function jaccard(a, b) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared || 1);
}

function makeConsolidator({ store, getConfig, life, jobs, now = Date.now, currentEmbedder, trackModel, footprints = null }) {
  const iso = () => new Date(now()).toISOString();
  const activeItems = () => store.db.prepare("SELECT * FROM memory_items WHERE status = 'active' ORDER BY created_at, id").all();

  // The one to keep: most confident, then the oldest.
  const pickKeeper = (rows) => [...rows].sort((a, b) => (b.confidence ?? 0.7) - (a.confidence ?? 0.7) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0];

  function foldGroup(rows, t, report, dry) {
    let keep = pickKeeper(rows);
    for (const dup of rows) {
      if (dup.id === keep.id) continue;
      if (!dry) keep = jobs.foldInto(store.getItem(keep.id), dup, t);
      report.merged.push({ kept: keep.id, folded: dup.id });
    }
  }

  function exactDuplicates(t, report, dry) {
    const groups = new Map();
    for (const r of activeItems()) {
      if (r.blob_sha) continue;
      const key = `${r.project_id}\u0001${r.type}\u0001${normalize(r.content)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const rows of groups.values()) if (rows.length > 1) foldGroup(rows, t, report, dry);
  }

  const covered = (a, b) => store.db.prepare(
    `SELECT 1 FROM curation_jobs WHERE kind = 'merge_duplicates'
       AND EXISTS (SELECT 1 FROM json_each(input, '$.item_ids') WHERE value = ?)
       AND EXISTS (SELECT 1 FROM json_each(input, '$.item_ids') WHERE value = ?) LIMIT 1`
  ).get(a, b);

  function queueMerge(a, b, report, dry) {
    if (covered(a.id, b.id)) return;
    report.merge_jobs++;
    if (dry) return;
    jobs.queue("merge_duplicates", {
      item_ids: [a.id, b.id], items: [a, b].map((r) => ({ id: r.id, content: r.content })), project_id: a.project_id,
    });
  }

  function nearDuplicates(cfg, t, report, dry) {
    const groups = new Map();
    for (const r of activeItems()) {
      if (r.blob_sha) continue;
      const key = `${r.project_id}\u0001${r.type}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ row: r, tokens: tokensOf(r.content) });
    }
    const folded = new Set();
    const pairs = [];
    for (const group of groups.values()) {
      const items = group.filter((g) => g.tokens.size >= 4).slice(0, MAX_GROUP);
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) pairs.push([items[i], items[j]]);
    }
    // Conflicts first: a pair that differs by a negation must reach a person even
    // if one of them is about to be folded into a third.
    const clean = [];
    for (const [a, b] of pairs) {
      const [small, big] = a.tokens.size <= b.tokens.size ? [a, b] : [b, a];
      if ([...small.tokens].every((x) => big.tokens.has(x))) {
        const extra = [...big.tokens].filter((x) => !small.tokens.has(x));
        if (extra.some((x) => NEGATIONS.has(x))) queueMerge(a.row, b.row, report, dry);
        else clean.push([small, big]);
      } else if (jaccard(a.tokens, b.tokens) >= cfg.consolidate.near_jaccard) {
        queueMerge(a.row, b.row, report, dry);
      }
    }
    for (const [small, big] of clean) {
      if (folded.has(small.row.id) || folded.has(big.row.id)) continue;
      if (!dry) jobs.foldInto(store.getItem(big.row.id), store.getItem(small.row.id), t);
      report.merged.push({ kept: big.row.id, folded: small.row.id, near: true });
      folded.add(small.row.id);
    }    // Same meaning in different words, when there are vectors to say so.
    const live = store.db.prepare("SELECT i.* FROM memory_items i JOIN memory_vectors v ON v.item_id = i.id WHERE i.status = 'active' AND v.dirty = 0 AND i.blob_sha IS NULL LIMIT 2000").all();
    for (const r of live) {
      if (folded.has(r.id)) continue;
      const v = store.vectors.get(r.id);
      if (!v) continue;
      for (const hit of store.vectors.search(v.vector, 4, { model: v.model })) {
        if (hit.itemId === r.id || hit.score <= cfg.dedupe.threshold) continue;
        const other = store.getItem(hit.itemId);
        if (other && other.status === "active" && other.project_id === r.project_id && other.type === r.type && !folded.has(other.id)) queueMerge(r, other, report, dry);
      }
    }
  }

  function decayUnused(cfg, report, dry, force) {
    const last = Date.parse(store.metaGet("consolidate_decay_run") || "") || 0;
    if (!force && now() - last < DAY_MS) { report.decayed = 0; return; }
    const c = cfg.consolidate;
    const cutoff = now() - c.unused_after_days * DAY_MS;
    const rows = store.db.prepare(
      `SELECT * FROM memory_items WHERE status = 'active' AND confidence > ?
         AND id NOT IN (SELECT item_id FROM memory_feedback WHERE signal IN ('used','helpful'))`
    ).all(c.confidence_floor);
    // A pin (set from the console) is the person saying this one stays as it is.
    let pinned = [];
    try { pinned = JSON.parse(store.metaGet("pinned") || "[]"); } catch {}
    let n = 0;
    for (const r of rows) {
      if (pinned.includes(r.id) || stamp(r) >= cutoff) continue;
      n++;
      if (!dry) store.db.prepare("UPDATE memory_items SET confidence = ? WHERE id = ?").run(Math.max(c.confidence_floor, Math.round((r.confidence ?? 0.7) * c.decay_factor * 10000) / 10000), r.id);
    }
    if (!dry) store.metaSet("consolidate_decay_run", iso());
    report.decayed = n;
  }

  function coUsed(t, report, dry) {
    const rows = store.db.prepare(
      `SELECT f.item_id, f.agent, f.at FROM memory_feedback f JOIN memory_items i ON i.id = f.item_id
         WHERE f.signal IN ('used','helpful') AND i.status = 'active' ORDER BY f.agent, f.at DESC LIMIT 5000`
    ).all();
    const byAgent = new Map();
    for (const r of rows) {
      if (!byAgent.has(r.agent)) byAgent.set(r.agent, []);
      byAgent.get(r.agent).push({ id: r.item_id, at: Date.parse(r.at) || 0 });
    }
    const pairs = new Map();
    for (const events of byAgent.values()) {
      events.sort((a, b) => a.at - b.at);
      for (let i = 0; i < events.length; i++) {
        for (let j = i + 1; j < events.length && events[j].at - events[i].at <= HOUR_MS; j++) {
          if (events[i].id === events[j].id) continue;
          const key = [events[i].id, events[j].id].sort().join("\u0001");
          pairs.set(key, (pairs.get(key) || 0) + 1);
        }
      }
    }
    report.co_used = pairs.size;
    if (dry) return;
    for (const [key, count] of pairs) {
      const [a, b] = key.split("\u0001");
      // Recomputed from the log each run, so running twice does not count twice.
      const weight = Math.min(3, 1 + 0.1 * count);
      const upd = store.db.prepare("UPDATE memory_edges SET weight = ? WHERE src = ? AND dst = ? AND rel = 'co_used'").run(weight, a, b);
      if (!upd.changes) store.db.prepare("INSERT INTO memory_edges (src, dst, rel, weight, created_at) VALUES (?, ?, 'co_used', ?, ?)").run(a, b, weight, t);
    }
  }

  const hasOpenJob = (kind, itemId) => !!store.db.prepare(
    "SELECT 1 FROM curation_jobs WHERE kind = ? AND json_extract(input, '$.item_id') = ? AND (status IN ('pending','claimed') OR created_at > ?) LIMIT 1"
  ).get(kind, itemId, new Date(now() - 7 * DAY_MS).toISOString());

  async function stalenessSweep(report, dry) {
    const rows = store.db.prepare(
      `SELECT * FROM memory_items WHERE status IN ('active','stale')
         AND (status = 'stale' OR valid_until IS NOT NULL OR EXISTS (SELECT 1 FROM memory_anchors a WHERE a.item_id = memory_items.id))`
    ).all();
    report.checked = rows.length;
    let stale = [];
    if (dry) {
      const verdicts = await life.assess(rows, { ignoreMarked: true });
      stale = rows.filter((r) => verdicts.get(r.id).stale).map((r) => ({ id: r.id, reasons: [verdicts.get(r.id).stale] }));
    } else {
      for (const r of rows) {
        const out = (await life.verify({ item_id: r.id })).items[0];
        if (out.changes.length) report.repointed++;
        if (out.result === "stale") stale.push({ id: r.id, reasons: out.reasons });
      }
    }
    report.stale = stale.length;
    for (const s of stale) {
      if (dry || hasOpenJob("verify_stale", s.id)) continue;
      const item = store.getItem(s.id);
      jobs.queue("verify_stale", { item_id: s.id, content: item.content, reasons: s.reasons });
      report.verify_jobs++;
    }
    // A memory somebody called wrong after it was last confirmed deserves a second look.
    const wrong = store.db.prepare(
      `SELECT DISTINCT i.id, f.agent FROM memory_feedback f JOIN memory_items i ON i.id = f.item_id
         WHERE f.signal = 'wrong' AND i.status = 'active' AND f.at > COALESCE(i.verified_at, i.created_at)`
    ).all();
    for (const w of wrong) {
      if (dry || hasOpenJob("verify_stale", w.id)) continue;
      jobs.queue("verify_stale", { item_id: w.id, content: store.getItem(w.id).content, reasons: [`marked wrong by ${w.agent}`] });
      report.verify_jobs++;
    }
  }

  function episodeChains(cfg, report, dry) {
    const groups = new Map();
    for (const r of activeItems().filter((x) => x.type === "episode")) {
      const key = `${r.project_id}\u0001${r.task_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const rows of groups.values()) {
      if (rows.length < cfg.consolidate.episode_chain) continue;
      const first = rows[0];
      const open = store.db.prepare(
        `SELECT 1 FROM curation_jobs WHERE kind = 'summarize_session' AND status IN ('pending','claimed')
           AND json_extract(input, '$.project_id') IS ? AND json_extract(input, '$.task_id') IS ? LIMIT 1`
      ).get(first.project_id, first.task_id);
      if (open) continue;
      report.summary_jobs++;
      if (dry) continue;
      const chosen = rows.slice(0, 40);
      jobs.queue("summarize_session", {
        item_ids: chosen.map((r) => r.id), items: chosen.map((r) => ({ id: r.id, content: r.content })),
        project_id: first.project_id, task_id: first.task_id,
      });
    }
  }

  async function reembed(cfg, report) {
    const embedder = currentEmbedder(cfg);
    if (!embedder) return;
    const rows = store.db.prepare(
      `SELECT i.id, i.content FROM memory_items i LEFT JOIN memory_vectors v ON v.item_id = i.id
         WHERE i.status = 'active' AND (v.item_id IS NULL OR v.dirty = 1) LIMIT 500`
    ).all();
    for (let i = 0; i < rows.length; i += 32) {
      const batch = rows.slice(i, i + 32);
      let vectors;
      try { vectors = await embedder.embed(batch.map((r) => r.content)); } catch { return; }
      trackModel(embedder);
      batch.forEach((r, k) => { store.vectors.upsert(r.id, vectors[k], embedder.name); report.embedded++; });
    }
  }

  /**
   * @param {{dry_run?: boolean, revert_tune?: boolean, force?: boolean}} args
   */
  async function consolidate(args = {}) {
    const cfg = getConfig();
    const dir = store.dir;
    if (args.revert_tune) return { tune: revertTune({ dir, now }) };
    const dry = !!args.dry_run;
    const t = iso();
    const before = store.db.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE status = 'active'").get().n;
    const report = { dry_run: dry, merged: [], merge_jobs: 0, decayed: 0, co_used: 0, checked: 0, stale: 0, repointed: 0, verify_jobs: 0, summary_jobs: 0, embedded: 0, blobs_removed: 0 };

    store.transaction(() => {
      exactDuplicates(t, report, dry);
      nearDuplicates(cfg, t, report, dry);
      decayUnused(cfg, report, dry, !!args.force);
      coUsed(t, report, dry);
    });
    await stalenessSweep(report, dry);
    // Footprints decay too: their wear and drift are brought up to date here.
    if (footprints) report.footprints = await footprints.sweep({ dry });
    store.transaction(() => episodeChains(cfg, report, dry));
    if (!dry) {
      await reembed(cfg, report);
      report.blobs_removed = store.sweepBlobs();
      report.tune = tuneWeights({ store, cfg, dir: store.dir, now });
      store.metaSet("consolidate_last_run", iso());
    } else {
      report.tune = tuneWeights({ store, cfg, dir: store.dir, now, dryRun: true });
    }
    report.active_before = before;
    report.active_after = store.db.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE status = 'active'").get().n;
    return report;
  }

  return { consolidate };
}

module.exports = { makeConsolidator, normalize };
