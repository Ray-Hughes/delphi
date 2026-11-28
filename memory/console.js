// What the Memory page in the app is built on. The window is a person at a desk,
// not an agent: it opens the bank as the actor "window", so every change it
// makes lands in the audit chain under that name.
//
// Two rules matter here. A forget needs approved_by_user from the confirm dialog,
// because the bank itself trusts the caller. And the profile and the redaction
// level are changed only through memory/admin.js with the phrase the person
// typed; nothing here builds that phrase for them.

const fs = require("fs");
const path = require("path");
const { openMemoryBank } = require("./bank");
const { defaultBundleDir, DB_FILE } = require("./store");
const configs = require("./config");
const admin = require("./admin");
const schema = require("./schema");
const { makeLifecycle } = require("./lifecycle");
const { createChecker } = require("./anchors");
const { revertTune } = require("./tune");
const { exportBundle, importBundle } = require("./bundle");

const ACTOR = "window";
const SORTS = { created: "created_at", confidence: "confidence", verified: "verified_at", type: "type", agent: "agent" };
const ERASE_PHRASE = "erase all memory";

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    try { total += entry.isDirectory() ? dirSize(p) : fs.statSync(p).size; } catch {}
  }
  return total;
}

function createConsole({ dataDir, root, resolvers } = {}) {
  let bank = null;
  let opened = null;
  const dir = () => defaultBundleDir(dataDir);
  const exists = () => fs.existsSync(path.join(dir(), DB_FILE));

  const open = () => {
    const want = dir();
    if (bank && opened === want) return bank;
    if (bank) { try { bank.close(); } catch {} }
    bank = openMemoryBank(want, { actor: ACTOR, root: root || process.cwd(), resolvers });
    opened = want;
    return bank;
  };
  const close = () => { if (bank) { try { bank.close(); } catch {} } bank = null; opened = null; };
  const db = () => open().store.db;
  const life = () => {
    const b = open();
    return makeLifecycle({ store: b.store, getConfig: () => b.config(), checker: createChecker({ root: root || process.cwd(), resolvers }), actor: () => ACTOR });
  };
  const audit = (action, item, detail) => open().audit.append({ action, item_id: item || null, detail: detail || null });
  const need = (cond, message) => { if (!cond) throw new Error(message); };

  const pinnedIds = () => {
    try { return JSON.parse(open().store.metaGet("pinned") || "[]"); } catch { return []; }
  };
  const setPinned = (ids, on) => {
    const set = new Set(pinnedIds());
    for (const id of ids) (on ? set.add(id) : set.delete(id));
    open().store.metaSet("pinned", JSON.stringify([...set]));
  };

  function status() {
    return { active: exists(), dir: dir() };
  }

  function counts(sql) {
    const out = {};
    for (const r of db().prepare(sql).all()) out[r.k === null ? "none" : String(r.k)] = r.n;
    return out;
  }

  async function overview() {
    const b = open();
    const d = b.store.db;
    const cfg = b.config();
    const total = d.prepare("SELECT COUNT(*) AS n FROM memory_items").get().n;
    const projects = counts("SELECT project_id AS k, COUNT(*) AS n FROM memory_items WHERE status != 'deleted' GROUP BY project_id");
    const statusCounts = counts("SELECT status AS k, COUNT(*) AS n FROM memory_items GROUP BY status");
    const live = await life().assess(d.prepare("SELECT * FROM memory_items WHERE status IN ('active','stale')").all());
    let staleNow = 0;
    for (const v of live.values()) if (v.stale) staleNow++;
    const tune = configs.readTuning(b.store.dir);
    const audit = b.audit.verify();
    const health = [];
    const integrity = d.prepare("PRAGMA quick_check").get();
    health.push({ name: "Database", ok: Object.values(integrity)[0] === "ok", detail: String(Object.values(integrity)[0]) });
    health.push({ name: "Audit chain", ok: audit.ok, detail: audit.ok ? `${audit.rows} rows, unbroken` : audit.broken.reason });
    health.push({ name: "Journal", ok: b.store.journalMode === "wal", detail: b.store.journalMode });
    return {
      total,
      by_type: counts("SELECT type AS k, COUNT(*) AS n FROM memory_items WHERE status != 'deleted' GROUP BY type"),
      by_status: statusCounts,
      by_agent: counts("SELECT agent AS k, COUNT(*) AS n FROM memory_items WHERE status != 'deleted' GROUP BY agent"),
      by_project: projects,
      stale_now: staleNow,
      superseded: statusCounts.superseded || 0,
      private: d.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE sensitivity = 'private' AND status != 'deleted'").get().n,
      pinned: pinnedIds().length,
      profile: cfg.profile,
      redaction: cfg.redaction.level,
      redaction_locked: !!(cfg.locked && cfg.locked.redaction),
      search_mode: cfg.embedding && cfg.embedding.provider ? `${cfg.embedding.provider} embeddings plus keyword` : "keyword",
      embedding: cfg.embedding,
      curation: cfg.curation,
      audit_enabled: !!b.audit.enabled,
      audit_retention_days: cfg.audit.retention_days,
      decay: cfg.decay,
      weights: cfg.weights,
      tuning: tune,
      bundle: { dir: b.store.dir, bytes: dirSize(b.store.dir), id: b.store.metaGet("bundle_id"), created_at: b.store.metaGet("created_at") },
      last_consolidate: b.store.metaGet("consolidate_last_run"),
      jobs: b.curationStatus(),
      health,
    };
  }

  function list(args = {}) {
    const where = ["status != 'deleted'"];
    const params = [];
    for (const key of ["type", "status", "agent", "sensitivity", "modality"]) {
      if (args[key]) { where.push(`${key} = ?`); params.push(String(args[key])); }
    }
    if (args.project_id !== undefined && args.project_id !== "" && args.project_id !== null) {
      where.push("project_id = ?"); params.push(String(args.project_id));
    }
    if (args.q && String(args.q).trim()) {
      const like = `%${String(args.q).trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(content LIKE ? ESCAPE '\\' OR id = ?)");
      params.push(like, String(args.q).trim());
    }
    if (args.pinned) {
      const ids = pinnedIds();
      where.push(`id IN (${ids.map(() => "?").join(",") || "NULL"})`);
      params.push(...ids);
    }
    const column = SORTS[args.sort] || "created_at";
    const dirn = args.dir === "asc" ? "ASC" : "DESC";
    const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 500);
    const offset = Math.max(Number(args.offset) || 0, 0);
    const total = db().prepare(`SELECT COUNT(*) AS n FROM memory_items WHERE ${where.join(" AND ")}`).get(...params).n;
    const pins = new Set(pinnedIds());
    const rows = db().prepare(
      `SELECT id, type, modality, substr(content, 1, 400) AS content, project_id, task_id, agent, confidence, created_at, verified_at,
              valid_until, status, sensitivity, superseded_by
         FROM memory_items WHERE ${where.join(" AND ")} ORDER BY ${column} ${dirn}, id LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);
    return { total, rows: rows.map((r) => ({ ...r, pinned: pins.has(r.id) })) };
  }

  /** A label for the far end of an edge: an item's first words, an entity's name, or the project or task it names. */
  function labelFor(id) {
    const d = db();
    const item = d.prepare("SELECT type, substr(content, 1, 80) AS c FROM memory_items WHERE id = ?").get(id);
    if (item) return { kind: "item", label: item.c.split("\n")[0], type: item.type };
    const ent = d.prepare("SELECT name, kind FROM memory_entities WHERE id = ?").get(id);
    if (ent) return { kind: "entity", label: ent.name || id, type: ent.kind };
    if (id.startsWith("project:")) return { kind: "project", label: `Project ${id.slice(8)}` };
    if (id.startsWith("task:")) return { kind: "task", label: `Task ${id.slice(5)}` };
    return { kind: "unknown", label: id };
  }

  async function detail(id) {
    const d = db();
    const item = d.prepare("SELECT * FROM memory_items WHERE id = ?").get(String(id));
    need(item, `no memory with id ${id}`);
    const live = (await life().assess([item])).get(item.id);
    const edges = d.prepare("SELECT src, dst, rel, weight, created_at FROM memory_edges WHERE src = ? OR dst = ? ORDER BY created_at").all(item.id, item.id)
      .map((e) => {
        const other = e.src === item.id ? e.dst : e.src;
        return { ...e, direction: e.src === item.id ? "out" : "in", other, other_info: labelFor(other) };
      });
    // The chain both ways: what this replaced, and what replaced it.
    const history = [];
    const seen = new Set([item.id]);
    for (let cur = d.prepare("SELECT id FROM memory_items WHERE superseded_by = ?").get(item.id); cur && !seen.has(cur.id);
      cur = d.prepare("SELECT id FROM memory_items WHERE superseded_by = ?").get(cur.id)) {
      seen.add(cur.id);
      history.unshift(d.prepare("SELECT id, status, substr(content, 1, 300) AS content, created_at, superseded_by FROM memory_items WHERE id = ?").get(cur.id));
    }
    history.push({ id: item.id, status: item.status, content: item.content.slice(0, 300), created_at: item.created_at, current: true, superseded_by: item.superseded_by });
    for (let next = item.superseded_by; next && !seen.has(next);) {
      seen.add(next);
      const row = d.prepare("SELECT id, status, substr(content, 1, 300) AS content, created_at, superseded_by FROM memory_items WHERE id = ?").get(next);
      if (!row) break;
      history.push(row);
      next = row.superseded_by;
    }
    return {
      item: { ...item, pinned: pinnedIds().includes(item.id) },
      live: { stale: live.stale, confidence: live.confidence },
      anchors: live.anchors.map((a) => ({ kind: a.kind, target: a.target, state: a.state, reason: a.reason || null, fingerprint: a.fingerprint })),
      provenance: d.prepare("SELECT source, source_ref, captured_at FROM memory_provenance WHERE item_id = ? ORDER BY captured_at").all(item.id),
      feedback: d.prepare("SELECT agent, signal, at FROM memory_feedback WHERE item_id = ? ORDER BY at DESC LIMIT 100").all(item.id),
      edges,
      history,
    };
  }

  async function improve({ item_id, new_content, reason }) {
    const out = await open().improve({ item_id, new_content, reason });
    return { id: out.id, superseded: out.superseded };
  }

  async function verify({ item_id }) {
    return open().verify({ item_id });
  }

  function forget({ ids, hard, approved_by_user }) {
    need(approved_by_user === true, "forgetting needs the person's approval; confirm it in the dialog");
    need(Array.isArray(ids) && ids.length, "no memories chosen");
    let removed = 0;
    for (const id of ids) removed += open().forget({ item_id: String(id), hard: hard !== false }).removed;
    setPinned(ids, false);
    return { removed };
  }

  function edit({ item_id, confidence, valid_until, sensitivity, pinned }) {
    const d = db();
    need(d.prepare("SELECT 1 FROM memory_items WHERE id = ?").get(item_id), `no memory with id ${item_id}`);
    const changed = {};
    if (confidence !== undefined) {
      const c = Number(confidence);
      need(c >= 0 && c <= 1, "confidence must be between 0 and 1");
      d.prepare("UPDATE memory_items SET confidence = ? WHERE id = ?").run(c, item_id);
      changed.confidence = c;
    }
    if (valid_until !== undefined) {
      if (valid_until === null || valid_until === "") {
        d.prepare("UPDATE memory_items SET valid_until = NULL WHERE id = ?").run(item_id);
        changed.valid_until = null;
      } else {
        need(!Number.isNaN(Date.parse(valid_until)), "valid_until must be a date");
        const iso = new Date(valid_until).toISOString();
        d.prepare("UPDATE memory_items SET valid_until = ? WHERE id = ?").run(iso, item_id);
        changed.valid_until = iso;
      }
    }
    if (sensitivity !== undefined) {
      need(schema.SENSITIVITIES.includes(sensitivity), "sensitivity is normal or private");
      d.prepare("UPDATE memory_items SET sensitivity = ? WHERE id = ?").run(sensitivity, item_id);
      changed.sensitivity = sensitivity;
    }
    if (pinned !== undefined) { setPinned([item_id], !!pinned); changed.pinned = !!pinned; }
    audit("edit", item_id, changed);
    return changed;
  }

  async function bulk({ action, ids, approved_by_user }) {
    need(Array.isArray(ids) && ids.length, "no memories chosen");
    if (action === "forget") return forget({ ids, approved_by_user, hard: true });
    if (action === "verify") {
      let stale = 0;
      for (const id of ids) { const r = await open().verify({ item_id: id }); stale += r.stale; }
      return { count: ids.length, stale };
    }
    const map = { pin: { pinned: true }, unpin: { pinned: false }, private: { sensitivity: "private" }, normal: { sensitivity: "normal" } };
    need(map[action], `unknown bulk action ${action}`);
    for (const id of ids) edit({ item_id: id, ...map[action] });
    return { count: ids.length };
  }

  function graph({ project_id, limit } = {}) {
    const d = db();
    const cap = Math.min(Number(limit) || 250, 600);
    const items = d.prepare(
      `SELECT id, type, substr(content, 1, 80) AS label, project_id, status, confidence FROM memory_items
        WHERE status IN ('active','stale') ${project_id ? "AND project_id = ?" : ""} ORDER BY created_at DESC LIMIT ?`
    ).all(...(project_id ? [String(project_id), cap] : [cap]));
    const ids = new Set(items.map((i) => i.id));
    const nodes = new Map(items.map((i) => [i.id, { id: i.id, kind: "item", type: i.type, label: i.label.split("\n")[0], status: i.status, project_id: i.project_id }]));
    const edges = [];
    for (const e of d.prepare("SELECT src, dst, rel, weight FROM memory_edges").all()) {
      if (!ids.has(e.src)) continue;
      if (!nodes.has(e.dst)) {
        if (ids.has(e.dst)) continue;
        const info = labelFor(e.dst);
        if (info.kind === "item") continue;
        nodes.set(e.dst, { id: e.dst, kind: info.kind, type: info.type, label: info.label });
      }
      edges.push(e);
    }
    return { nodes: [...nodes.values()], edges, truncated: items.length >= cap };
  }

  // Processes ---------------------------------------------------------------

  function jobs({ status: st, limit } = {}) {
    const rows = db().prepare(
      `SELECT id, kind, input, output_schema, status, claimed_by, claimed_at, created_at, done_at, result FROM curation_jobs
        ${st ? "WHERE status = ?" : ""} ORDER BY created_at DESC, id LIMIT ?`
    ).all(...(st ? [st, Number(limit) || 100] : [Number(limit) || 100]));
    const parse = (s) => { try { return s === null ? null : JSON.parse(s); } catch { return null; } };
    return { status: open().curationStatus(), rows: rows.map((r) => ({ ...r, input: parse(r.input), output_schema: parse(r.output_schema), result: parse(r.result) })) };
  }

  function claim({ job_id } = {}) {
    if (!job_id) return open().curationNext({});
    const d = db();
    const row = d.prepare("SELECT status FROM curation_jobs WHERE id = ?").get(String(job_id));
    need(row, `no curation job ${job_id}`);
    need(row.status === "pending", `job ${job_id} is ${row.status}, not pending`);
    d.prepare("UPDATE curation_jobs SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ?").run(ACTOR, new Date().toISOString(), String(job_id));
    audit("curation_claim", null, { job_id });
    return { ok: true, job_id };
  }

  function submit({ job_id, result }) {
    return open().curationSubmit({ job_id, result });
  }

  function fail({ job_id }) {
    const r = db().prepare("UPDATE curation_jobs SET status = 'failed', done_at = ?, result = NULL WHERE id = ? AND status IN ('pending','claimed')").run(new Date().toISOString(), String(job_id));
    need(r.changes, "only a pending or claimed job can be failed");
    audit("curation_submit", null, { job_id, result: "fail", code: "by_person" });
    return { ok: true };
  }

  function retry({ job_id }) {
    const r = db().prepare("UPDATE curation_jobs SET status = 'pending', claimed_by = NULL, claimed_at = NULL, done_at = NULL, result = NULL WHERE id = ? AND status IN ('failed','claimed')").run(String(job_id));
    need(r.changes, "only a failed or claimed job can be retried");
    audit("curation_retry", null, { job_id });
    return { ok: true };
  }

  async function consolidate({ dry_run, force } = {}) {
    const report = await open().consolidate({ dry_run: !!dry_run, force: !!force });
    if (!dry_run) open().store.metaSet("console_last_consolidate", JSON.stringify({ at: new Date().toISOString(), report }));
    return report;
  }

  const lastConsolidate = () => {
    try { return JSON.parse(open().store.metaGet("console_last_consolidate") || "null"); } catch { return null; }
  };

  function revertTuning() {
    const out = revertTune({ dir: open().store.dir });
    if (out.reverted) audit("tune_revert", null, null);
    return out;
  }

  function cache() {
    const rows = db().prepare("SELECT key, substr(value, 1, 200) AS value, length(value) AS size, session_id, expires_at FROM memory_cache ORDER BY expires_at IS NULL, expires_at").all();
    return { ttl_seconds: open().config().cache.ttl_seconds, rows: rows.map((r) => ({ ...r, key: r.key.replace("\u001f", " / ") })) };
  }

  function cacheClear({ key } = {}) {
    if (key) {
      const raw = db().prepare("SELECT key FROM memory_cache").all().map((r) => r.key).find((k) => k.replace("\u001f", " / ") === key);
      need(raw, "no such cache entry");
      return { removed: db().prepare("DELETE FROM memory_cache WHERE key = ?").run(raw).changes };
    }
    return open().cacheClear({});
  }

  function cacheSweep() {
    return { removed: db().prepare("DELETE FROM memory_cache WHERE expires_at IS NOT NULL AND expires_at < ?").run(new Date().toISOString()).changes };
  }

  async function sweepStale() {
    const ids = db().prepare("SELECT id FROM memory_items WHERE status IN ('active','stale')").all().map((r) => r.id);
    let fresh = 0; let stale = 0; let updated = 0;
    for (const id of ids) {
      const r = await open().verify({ item_id: id });
      fresh += r.fresh; stale += r.stale; updated += r.updated;
    }
    audit("sweep", null, { checked: ids.length, stale });
    return { checked: ids.length, fresh, stale, updated };
  }

  // Audit -------------------------------------------------------------------

  const auditShow = (args = {}) => ({
    rows: open().audit.show({ ...args, limit: Math.min(Number(args.limit) || 200, 1000) }),
    agents: db().prepare("SELECT DISTINCT agent AS v FROM memory_audit").all().map((r) => r.v),
    actions: db().prepare("SELECT DISTINCT action AS v FROM memory_audit").all().map((r) => r.v),
    enabled: !!open().audit.enabled,
  });
  const auditVerify = () => open().audit.verify();
  const auditExport = (args = {}) => open().audit.exportRows(args);

  // Super-admin -------------------------------------------------------------

  function setProfile({ profile, confirmation }) {
    const out = admin.setProfile(dir(), profile, { confirmation });
    close();
    return out;
  }

  function setRedaction({ level, confirmation }) {
    const out = admin.setRedactionLevel(dir(), level, { confirmation });
    close();
    return out;
  }

  const phrases = () => ({
    profile: Object.fromEntries(configs.PROFILES.map((p) => [p, admin.phrase("profile", p)])),
    redaction: Object.fromEntries(configs.REDACTION_LEVELS.map((l) => [l, admin.phrase("redaction", l)])),
    erase: ERASE_PHRASE,
  });

  const bundleExport = ({ project_id, out }) => exportBundle(open(), { project: project_id, out });
  const bundleImport = ({ file }) => importBundle(open(), file);

  function integrity() {
    const d = db();
    const quick = d.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]);
    const fk = d.prepare("PRAGMA foreign_key_check").all().length;
    const a = open().audit.verify();
    const missing = d.prepare("SELECT DISTINCT blob_sha AS s FROM memory_items WHERE blob_sha IS NOT NULL").all().filter((r) => !open().store.hasBlob(r.s)).length;
    const ok = quick.length === 1 && quick[0] === "ok" && !fk && a.ok && !missing;
    return { ok, database: quick, foreign_key_problems: fk, audit: a, missing_blobs: missing };
  }

  function vacuum() {
    const before = dirSize(open().store.dir);
    db().exec("INSERT INTO memory_fts(memory_fts) VALUES ('optimize')");
    db().exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db().exec("VACUUM");
    const swept = open().store.sweepBlobs();
    audit("vacuum", null, { blobs_removed: swept });
    return { before, after: dirSize(open().store.dir), blobs_removed: swept };
  }

  function erase({ confirmation }) {
    need(confirmation === ERASE_PHRASE, `type the confirmation exactly: ${ERASE_PHRASE}`);
    const ids = db().prepare("SELECT id FROM memory_items").all().map((r) => r.id);
    const out = open().forget({ filter: undefined, item_id: undefined });
    return out;
  }

  const encryption = () => require("./doctor").encryption(dir(), { probeEncryption: true, platform: process.platform });

  /** Footprints are built by another module; this tab appears only when it is there. */
  function footprints() {
    // Named through a variable so the packaging check, which follows literal
    // requires, does not demand a file that may not exist yet.
    const optional = "./footprints";
    try { return require(optional); } catch (error) {
      if (error && error.code === "MODULE_NOT_FOUND" && /footprints/.test(String(error.message))) return null;
      throw error;
    }
  }
  const fp = () => {
    const m = footprints();
    return m && typeof m.list === "function" ? m : null;
  };
  async function footprintCall(name, ...args) {
    const m = fp();
    need(m, "footprints are not available in this build");
    need(typeof m[name] === "function", `footprints.${name} is not available`);
    return m[name](...args);
  }

  return {
    status, overview, list, detail, improve, verify, forget, edit, bulk, graph,
    jobs, claim, submit, fail, retry, consolidate, lastConsolidate, revertTuning,
    cache, cacheClear, cacheSweep, sweepStale,
    auditShow, auditVerify, auditExport,
    setProfile, setRedaction, phrases, encryption, bundleExport, bundleImport, integrity, vacuum, erase,
    footprintsAvailable: () => !!fp(),
    footprints: {
      list: (a) => footprintCall("list", a || {}),
      get: (id) => footprintCall("get", id),
      verify: (id) => footprintCall("verify", id),
      walk: (id, o) => footprintCall("walk", id, o || {}),
      forget: (id) => footprintCall("forget", id),
    },
    close,
  };
}

module.exports = { createConsole, ERASE_PHRASE, ACTOR };
