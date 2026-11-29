// Audit log: an append-only SHA-256 hash chain in memory_audit.
//
// It records who did what and to which item, never what was said. `detail` holds
// rule names, counts, job kinds, pass/fail, or an old and new setting value, and
// callers in this codebase pass nothing else. Each row's hash covers its fields
// and the previous row's hash, so changing a row breaks its own hash and removing
// one breaks the next row's link; the triggers in schema.js stop UPDATE and DELETE
// outright, and verify() is the evidence if someone gets around them.
//
// Always on in va_protected; elsewhere audit.enabled turns it on. Recall and
// context calls are logged only when audit.recall is set.

const { env: getEnv } = require("../env");
const crypto = require("crypto");
const { ulid } = require("./store");

const GENESIS = "0".repeat(64);
const DAY_MS = 86400000;
const FIELDS = ["id", "at", "agent", "ide", "action", "item_id", "project_id", "detail"];
const COLUMNS = ["id", "at", "agent", "ide", "action", "item_id", "project_id", "detail"];

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

function hashRow(prev, row) {
  return sha(JSON.stringify([prev, ...FIELDS.map((f) => row[f] ?? null)]));
}

const isOn = (cfg) => !!(cfg && cfg.audit && (cfg.profile === "va_protected" || cfg.audit.enabled));
const retentionDays = (cfg) => (cfg.audit.retention_days > 0 ? cfg.audit.retention_days : cfg.profile === "va_protected" ? 365 : 90);

// What the next row after a roll-up must link to: the roll-up stands in for the rows it replaced.
const chainTail = (row) => (row.action === "rollup" ? JSON.parse(row.detail).last_hash : row.row_hash);

/**
 * @param {{store: object, getConfig: () => object, now?: () => number, actor?: () => string, ide?: () => string|null}} deps
 */
function makeAudit({ store, getConfig, now = Date.now, actor = () => "agent", ide = () => getEnv("IDE") || null }) {
  const db = store.db;

  function append(event, { force = false } = {}) {
    if (!force && !isOn(getConfig())) return null;
    return store.transaction(() => {
      const last = db.prepare("SELECT row_hash, action, detail FROM memory_audit ORDER BY rowid DESC LIMIT 1").get();
      const row = {
        id: ulid(now()),
        at: new Date(now()).toISOString(),
        agent: event.agent || actor(),
        ide: event.ide === undefined ? ide() : event.ide,
        action: String(event.action),
        item_id: event.item_id === undefined ? null : event.item_id,
        project_id: event.project_id === undefined || event.project_id === null ? null : String(event.project_id),
        detail: event.detail === undefined ? null : JSON.stringify(event.detail),
      };
      const prev = last ? chainTail(last) : GENESIS;
      row.prev_hash = prev;
      row.row_hash = hashRow(prev, row);
      db.prepare(`INSERT INTO memory_audit (${COLUMNS.join(", ")}, prev_hash, row_hash) VALUES (${COLUMNS.map(() => "?").join(", ")}, ?, ?)`)
        .run(...COLUMNS.map((c) => row[c]), row.prev_hash, row.row_hash);
      store.metaSet("audit_head", row.row_hash);
      return row.id;
    });
  }

  /** @returns {{ok: boolean, rows: number, broken: null | {id: string|null, reason: string}}} */
  function verify() {
    const rows = db.prepare("SELECT * FROM memory_audit ORDER BY rowid").all();
    let expected = null;
    for (const [i, row] of rows.entries()) {
      if (i === 0 && row.action !== "rollup" && row.prev_hash !== GENESIS) {
        return { ok: false, rows: rows.length, broken: { id: row.id, reason: "the rows before this one were removed" } };
      }
      if (i > 0 && row.prev_hash !== expected) {
        return { ok: false, rows: rows.length, broken: { id: row.id, reason: "its link to the row before it is broken: a row was removed or changed" } };
      }
      if (hashRow(row.prev_hash, row) !== row.row_hash) {
        return { ok: false, rows: rows.length, broken: { id: row.id, reason: "this row was edited" } };
      }
      expected = chainTail(row);
    }
    const head = store.metaGet("audit_head");
    if (head) {
      const last = rows[rows.length - 1];
      if (!last) return { ok: false, rows: 0, broken: { id: null, reason: "every row was removed" } };
      if (last.row_hash !== head) return { ok: false, rows: rows.length, broken: { id: last.id, reason: "rows after this one were removed" } };
    }
    return { ok: true, rows: rows.length, broken: null };
  }

  function show({ from, to, agent, action, project, limit } = {}) {
    const where = [];
    const params = [];
    if (from) { where.push("at >= ?"); params.push(String(from)); }
    if (to) { where.push("at <= ?"); params.push(String(to).length === 10 ? `${to}T23:59:59.999Z` : String(to)); }
    if (agent) { where.push("agent = ?"); params.push(agent); }
    if (action) { where.push("action = ?"); params.push(action); }
    if (project !== undefined && project !== null) { where.push("project_id = ?"); params.push(String(project)); }
    const sql = `SELECT ${COLUMNS.join(", ")}, prev_hash, row_hash FROM memory_audit${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY rowid${limit ? ` LIMIT ${Number(limit) | 0}` : ""}`;
    return db.prepare(sql).all(...params).map((r) => ({ ...r, detail: r.detail === null ? null : JSON.parse(r.detail) }));
  }

  const csvCell = (v) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  function exportRows({ format = "jsonl", from, to } = {}) {
    if (format !== "jsonl" && format !== "csv") throw new Error("format must be jsonl or csv");
    const rows = show({ from, to });
    const cols = [...COLUMNS, "prev_hash", "row_hash"];
    const text = format === "jsonl"
      ? rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "")
      : [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
    // Logged after the rows are read, so an export lists the ones before it.
    append({ action: "audit_export", detail: { format, rows: rows.length, from: from || null, to: to || null } });
    return { format, rows: rows.length, text };
  }

  /**
   * The sanctioned way rows leave: everything older than the retention window
   * is replaced by one roll-up row holding a hash of what it replaced. The
   * triggers are lifted for this transaction only.
   */
  function rollup({ retention } = {}) {
    const cfg = getConfig();
    const days = retention || retentionDays(cfg);
    const cutoff = new Date(now() - days * DAY_MS).toISOString();
    const rows = db.prepare("SELECT rowid AS rid, * FROM memory_audit ORDER BY rowid").all();
    let n = 0;
    while (n < rows.length && rows[n].at < cutoff) n++;
    // A lone old roll-up row has nothing to fold in.
    if (n === 0 || (n === 1 && rows[0].action === "rollup")) return { rolled: 0, retention_days: days };
    const old = rows.slice(0, n);
    const last = old[n - 1];
    let count = 0;
    let from = old[0].at;
    for (const r of old) {
      if (r.action === "rollup") { const d = JSON.parse(r.detail); count += d.count; from = d.from < from ? d.from : from; }
      else count++;
    }
    const detail = { count, from, to: last.at, summary_hash: sha(old.map((r) => r.row_hash).join("")), last_hash: chainTail(last) };
    const row = { id: ulid(now()), at: new Date(now()).toISOString(), agent: "vesra", ide: null, action: "rollup", item_id: null, project_id: null, detail: JSON.stringify(detail) };
    row.prev_hash = old[0].prev_hash;
    row.row_hash = hashRow(row.prev_hash, row);
    store.transaction(() => {
      store.metaSet("audit_rollup", "1");
      try {
        db.prepare("DELETE FROM memory_audit WHERE rowid <= ?").run(last.rid);
        db.prepare(`INSERT INTO memory_audit (rowid, ${COLUMNS.join(", ")}, prev_hash, row_hash) VALUES (?, ${COLUMNS.map(() => "?").join(", ")}, ?, ?)`)
          .run(last.rid, ...COLUMNS.map((c) => row[c]), row.prev_hash, row.row_hash);
        const tail = db.prepare("SELECT row_hash FROM memory_audit ORDER BY rowid DESC LIMIT 1").get();
        store.metaSet("audit_head", tail.row_hash);
      } finally {
        db.prepare("DELETE FROM meta WHERE key = 'audit_rollup'").run();
      }
    });
    return { rolled: count, retention_days: days, summary_hash: detail.summary_hash };
  }

  return { append, verify, show, exportRows, rollup, enabled: () => isOn(getConfig()) };
}

/**
 * For code that runs outside a bank (setup, doctor, the profile command): opens
 * the bundle's store, writes one event, closes. Does nothing when the bundle is
 * not audited, unless force is set (a change away from the VA profile).
 */
function recordAt(dir, event, { force = false, now = Date.now } = {}) {
  const { openMemoryStore } = require("./store");
  const configs = require("./config");
  let store;
  try {
    store = openMemoryStore(dir);
    const watch = configs.watchConfig(store.dir);
    return makeAudit({ store, getConfig: () => watch.get(), now, actor: () => getEnv("ACTOR") || "cli" }).append(event, { force });
  } catch {
    // The bundle may not be readable yet (first setup); nothing to audit then.
    return null;
  } finally {
    if (store) store.close();
  }
}

module.exports = { makeAudit, recordAt, hashRow, isOn, retentionDays, GENESIS };
