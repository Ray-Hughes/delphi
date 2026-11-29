// The memory bank's storage: one bundle folder, one MemoryStore in front of it.
//
//   <bundle>/vesra.db   relational rows, provenance, the graph tables, FTS, vectors
//   <bundle>/vectors/    reserved for an external vector engine; empty today
//   <bundle>/blobs/      source files for non-text memories, named by SHA-256
//
// Copying the folder moves the whole memory bank. This module is storage only:
// no redaction, chunking, embedding or recall. Those sit on top of it.
//
// It opens its own database through node:sqlite, so it needs a Node that has it.
// The MCP server also has a route with no node:sqlite (the sqlite3 binary); the
// schema is a list of single statements (memory/schema.js) so that route can be
// added without changing the tables, but the store itself does not run on it yet.

const { env: getEnv } = require("../env");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const schema = require("./schema");

const DB_FILE = "vesra.db";
/** The bundle's database: vesra.db, or the delphi.db a bundle from before 2.0 still has. */
const dbFile = (dir) => require("../agent/locate").pick(dir, DB_FILE, "delphi.db"); // legacy: delphi, remove in 2.2
const LEGACY_AGENT = "legacy";
const LEGACY_MIGRATION_KEY = "legacy_import_v1";

// --- ids and time -----------------------------------------------------------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let lastTime = -1;
let lastRandom = null;

/** A ULID. Monotonic within one millisecond so ids made in a loop still sort in order. */
function ulid(now = Date.now()) {
  let random;
  if (now === lastTime && lastRandom) {
    random = lastRandom.slice();
    for (let i = random.length - 1; i >= 0; i--) {
      if (random[i] < 31) { random[i]++; break; }
      random[i] = 0;
    }
  } else {
    random = Array.from(crypto.randomBytes(16), (b) => b & 31);
  }
  lastTime = now;
  lastRandom = random;
  let time = "";
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  return time + random.map((n) => CROCKFORD[n]).join("");
}

const isoNow = () => new Date().toISOString();

/** The tracker stores UTC as "YYYY-MM-DD HH:MM:SS"; the bank stores ISO 8601. */
function toIso(sqliteTime) {
  if (!sqliteTime) return isoNow();
  return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(sqliteTime) ? sqliteTime.replace(" ", "T") + "Z" : sqliteTime;
}

// --- vectors ----------------------------------------------------------------

/**
 * What the rest of the bank talks to for similarity search. sqlite-vec cannot be
 * loaded under the Node the app ships (docs/memory-bank-discovery.md), so the one
 * implementation is TableVectorIndex: float32 BLOBs in memory_vectors, scored in
 * JS. Swapping in sqlite-vec or LanceDB means writing another class with these
 * methods, and nothing above it changes.
 *
 *   upsert(itemId, Float32Array|number[], model)   replaces any vector the item had
 *   remove(itemId)                                 true if there was one
 *   get(itemId)                                    {model, dims, dirty, vector} or null
 *   search(query, k, {model})                      [{itemId, score}] best first, cosine
 *   count()
 *   markAllDirty()                                 the embedding model changed
 */
class TableVectorIndex {
  constructor(db) { this.db = db; }

  upsert(itemId, vector, model) {
    const v = vector instanceof Float32Array ? vector : Float32Array.from(vector);
    if (!v.length) throw new Error("vector is empty");
    const blob = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    this.db.prepare(
      `INSERT INTO memory_vectors (item_id, model, dims, vector, dirty) VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(item_id) DO UPDATE SET model = excluded.model, dims = excluded.dims,
                                          vector = excluded.vector, dirty = 0`
    ).run(itemId, model, v.length, blob);
  }

  remove(itemId) {
    return this.db.prepare("DELETE FROM memory_vectors WHERE item_id = ?").run(itemId).changes > 0;
  }

  get(itemId) {
    const row = this.db.prepare("SELECT model, dims, dirty, vector FROM memory_vectors WHERE item_id = ?").get(itemId);
    return row ? { model: row.model, dims: row.dims, dirty: !!row.dirty, vector: decode(row.vector) } : null;
  }

  search(query, k = 10, { model } = {}) {
    const q = query instanceof Float32Array ? query : Float32Array.from(query);
    const qNorm = Math.sqrt(q.reduce((s, x) => s + x * x, 0));
    if (!qNorm) return [];
    const rows = model
      ? this.db.prepare("SELECT item_id, vector FROM memory_vectors WHERE dims = ? AND dirty = 0 AND model = ?").all(q.length, model)
      : this.db.prepare("SELECT item_id, vector FROM memory_vectors WHERE dims = ? AND dirty = 0").all(q.length);
    const scored = [];
    for (const row of rows) {
      const v = decode(row.vector);
      let dot = 0, norm = 0;
      for (let i = 0; i < v.length; i++) { dot += v[i] * q[i]; norm += v[i] * v[i]; }
      if (norm) scored.push({ itemId: row.item_id, score: dot / (Math.sqrt(norm) * qNorm) });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, k);
  }

  count() { return this.db.prepare("SELECT COUNT(*) AS n FROM memory_vectors").get().n; }

  markAllDirty() { return this.db.prepare("UPDATE memory_vectors SET dirty = 1").run().changes; }
}

function decode(blob) {
  // Copied, because a Buffer from sqlite is not guaranteed to be 4-byte aligned.
  const copy = new Uint8Array(blob).slice();
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

// --- validation -------------------------------------------------------------

function oneOf(what, value, allowed) {
  if (!allowed.includes(value)) throw new Error(`${what} must be one of ${allowed.join(", ")}, not ${JSON.stringify(value)}`);
  return value;
}

const text = (v) => (v === undefined || v === null ? null : String(v));

// --- the store --------------------------------------------------------------

/** Where a bundle goes when nobody said: beside the tracker's database. */
function defaultBundleDir(dataDir) {
  if (getEnv("MEMORY_DIR")) return path.resolve(getEnv("MEMORY_DIR"));
  if (!dataDir) throw new Error("defaultBundleDir needs the data folder");
  return path.join(dataDir, "memory");
}

/**
 * Opens the bundle in `dir`, creating the folder layout and tables on first use.
 * Safe to call on an existing bundle: every statement is IF NOT EXISTS.
 */
function openMemoryStore(dir, options = {}) {
  if (!dir) throw new Error("openMemoryStore needs a bundle folder");
  const DatabaseSync = options.DatabaseSync || require("node:sqlite").DatabaseSync;
  const root = path.resolve(dir);
  const blobsDir = path.join(root, "blobs");
  const vectorsDir = path.join(root, "vectors");
  fs.mkdirSync(blobsDir, { recursive: true });
  fs.mkdirSync(vectorsDir, { recursive: true });

  const dbPath = dbFile(root);
  const db = new DatabaseSync(dbPath);
  // Per connection, not per file, so it has to be set on every open. Without it
  // the cascades in the schema silently do nothing.
  db.exec("PRAGMA foreign_keys = ON");
  const journal = db.prepare("PRAGMA journal_mode = WAL").get();
  db.exec("PRAGMA busy_timeout = 5000");
  for (const statement of schema.STATEMENTS) db.exec(statement);
  // A bundle made before claimed_at existed gets the column; CREATE TABLE IF NOT EXISTS would not add it.
  if (!db.prepare("PRAGMA table_info(curation_jobs)").all().some((c) => c.name === "claimed_at")) {
    db.exec("ALTER TABLE curation_jobs ADD COLUMN claimed_at TEXT");
  }
  // Deleted rows are overwritten rather than left in free pages, so a hard forget
  // leaves no readable copy of the text in the database file.
  db.exec("PRAGMA secure_delete = ON");

  const metaGet = (key) => db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
  const metaSet = (key, value) =>
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value === null ? null : String(value));

  // OR IGNORE so a second open never rewrites what the first recorded.
  const seed = db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)");
  seed.run("schema_version", String(schema.SCHEMA_VERSION));
  // The statements above already created whatever a newer version added.
  if (Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value) < schema.SCHEMA_VERSION) {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(schema.SCHEMA_VERSION));
  }
  seed.run("bundle_id", crypto.randomUUID());
  seed.run("created_at", isoNow());

  function transaction(fn) {
    if (db.isTransaction) return fn();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  // Blobs are content-addressed: the same bytes are one file however many items
  // point at them, which is also why a forget has to count references first.
  function blobPath(sha) {
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("a blob id is a lowercase SHA-256");
    return path.join(blobsDir, sha.slice(0, 2), sha);
  }

  function putBlob(data) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    const target = blobPath(sha);
    if (fs.existsSync(target)) return sha;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Written beside the target and renamed, so a crash never leaves a short
    // file under a name that claims to be a hash of the whole thing.
    const partial = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, target);
    return sha;
  }

  const hasBlob = (sha) => fs.existsSync(blobPath(sha));
  const readBlob = (sha) => fs.readFileSync(blobPath(sha));

  function insertItem(item) {
    const id = item.id || ulid();
    const type = oneOf("type", item.type, schema.TYPES);
    const modality = oneOf("modality", item.modality || "text", schema.MODALITIES);
    const status = oneOf("status", item.status || "active", schema.STATUSES);
    const sensitivity = oneOf("sensitivity", item.sensitivity || "normal", schema.SENSITIVITIES);
    if (typeof item.content !== "string") throw new Error("content must be a string");
    const confidence = item.confidence === undefined ? 0.7 : Number(item.confidence);
    if (!(confidence >= 0 && confidence <= 1)) throw new Error("confidence must be between 0 and 1");
    db.prepare(
      `INSERT INTO memory_items (id, type, modality, content, blob_sha, project_id, task_id, agent, confidence,
                                 created_at, verified_at, valid_until, status, sensitivity, superseded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, type, modality, item.content, text(item.blob_sha), text(item.project_id), text(item.task_id),
      text(item.agent), confidence, item.created_at || isoNow(), text(item.verified_at), text(item.valid_until),
      status, sensitivity, text(item.superseded_by));
    return id;
  }

  const getItem = (id) => db.prepare("SELECT * FROM memory_items WHERE id = ?").get(id) || null;

  function addAnchor(itemId, { kind, target, fingerprint }) {
    oneOf("anchor kind", kind, schema.ANCHOR_KINDS);
    db.prepare("INSERT INTO memory_anchors (item_id, kind, target, fingerprint) VALUES (?, ?, ?, ?)")
      .run(itemId, kind, text(target), text(fingerprint));
  }

  function addProvenance(itemId, { source, source_ref, captured_at }) {
    db.prepare("INSERT INTO memory_provenance (item_id, source, source_ref, captured_at) VALUES (?, ?, ?, ?)")
      .run(itemId, text(source), text(source_ref), captured_at || isoNow());
  }

  function addFeedback(itemId, { agent, signal, at }) {
    oneOf("signal", signal, schema.SIGNALS);
    db.prepare("INSERT INTO memory_feedback (item_id, agent, signal, at) VALUES (?, ?, ?, ?)")
      .run(itemId, text(agent), signal, at || isoNow());
  }

  /**
   * Removes an item and everything hanging off it: anchors, provenance,
   * feedback and vectors by cascade, the FTS row and edges by trigger, and the
   * blob when nothing else points at it. Returns what was removed.
   */
  function deleteItem(id) {
    const outcome = transaction(() => {
      const row = db.prepare("SELECT blob_sha FROM memory_items WHERE id = ?").get(id);
      if (!row) return { removed: false, blobSha: null };
      db.prepare("DELETE FROM memory_items WHERE id = ?").run(id);
      return { removed: true, blobSha: row.blob_sha };
    });
    return { removed: outcome.removed, blobRemoved: outcome.blobSha ? pruneBlob(outcome.blobSha) : false };
  }

  /** Deletes the blob unless an item still points at it. True when a file was removed. */
  function pruneBlob(sha) {
    if (db.prepare("SELECT 1 FROM memory_items WHERE blob_sha = ? LIMIT 1").get(sha)) return false;
    try { fs.unlinkSync(blobPath(sha)); return true; } catch { return false; }
  }

  /** Removes blob files nothing points at, and half-written ones. Returns how many. */
  function sweepBlobs() {
    const used = new Set(db.prepare("SELECT DISTINCT blob_sha FROM memory_items WHERE blob_sha IS NOT NULL").all().map((r) => r.blob_sha));
    let removed = 0;
    for (const sub of fs.readdirSync(blobsDir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      for (const name of fs.readdirSync(path.join(blobsDir, sub.name))) {
        if (/^[0-9a-f]{64}$/.test(name) && used.has(name)) continue;
        try { fs.unlinkSync(path.join(blobsDir, sub.name, name)); removed++; } catch {}
      }
    }
    return removed;
  }

  /**
   * Imports the tracker's existing notes as memory items. The notes table is the
   * only memory the tracker keeps today (docs/memory-bank-discovery.md), and it is
   * only ever read, never changed.
   *
   * One-time and idempotent: a meta flag records that it ran, and underneath that
   * each note is matched by its provenance row, so a bundle whose flag was lost,
   * or a run that died halfway, picks up where it stopped rather than doubling.
   * `source` is a node:sqlite handle or the path of a tracker database.
   */
  function importLegacy(source, { force = false } = {}) {
    if (!force && metaGet(LEGACY_MIGRATION_KEY)) return { ran: false, imported: 0, skipped: 0 };
    let src = source;
    let opened = false;
    if (typeof source === "string") {
      src = new DatabaseSync(source, { readOnly: true });
      opened = true;
    }
    try {
      const hasNotes = src.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'").get();
      const notes = hasNotes ? src.prepare("SELECT id, project_id, title, body, kind, pinned, created_at FROM notes ORDER BY id").all() : [];
      const seen = db.prepare("SELECT 1 FROM memory_provenance WHERE source LIKE 'legacy:note%' AND source_ref = ?");
      let imported = 0;
      let skipped = 0;
      transaction(() => {
        for (const note of notes) {
          if (seen.get(String(note.id))) { skipped++; continue; }
          const body = (note.body || "").trim();
          const when = toIso(note.created_at);
          const id = insertItem({
            type: note.kind === "decision" ? "decision" : "fact",
            modality: "text",
            content: body ? `${note.title}\n\n${body}` : note.title,
            project_id: note.project_id === null ? null : String(note.project_id),
            agent: LEGACY_AGENT,
            // A pin is the person saying this one matters.
            confidence: note.pinned ? 0.9 : 0.7,
            created_at: when,
            status: "active",
          });
          addProvenance(id, { source: `legacy:note:${note.kind}`, source_ref: String(note.id), captured_at: when });
          imported++;
        }
        metaSet(LEGACY_MIGRATION_KEY, isoNow());
      });
      return { ran: true, imported, skipped };
    } finally {
      if (opened) src.close();
    }
  }

  return {
    dir: root, dbPath, blobsDir, vectorsDir,
    db,
    journalMode: String(journal.journal_mode).toLowerCase(),
    vectors: new TableVectorIndex(db),
    metaGet, metaSet, transaction,
    insertItem, getItem, addAnchor, addProvenance, addFeedback, deleteItem,
    putBlob, hasBlob, readBlob, blobPath, pruneBlob, sweepBlobs,
    importLegacy,
    close() { db.close(); },
  };
}

module.exports = {
  openMemoryStore, defaultBundleDir, TableVectorIndex, ulid,
  DB_FILE, dbFile, LEGACY_AGENT, LEGACY_MIGRATION_KEY,
};
