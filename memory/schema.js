// The memory bank's tables, as a list of single statements.
//
// A list rather than one string for the reason CLAUDE.md gives about the MCP
// server: on the node:sqlite route a multi-statement string silently runs only
// its first statement, and the triggers below contain semicolons of their own.
// No requires, so it loads under a plain Node from Resources/.
//
// This is a separate database from the tracker's delphi.db. A bundle is the
// thing that gets copied or exported, and it must carry memories, not every task
// and note the person has. Its own `meta` table is therefore the bundle's.
//
// No CHECK constraints on the text columns that name a vocabulary (type, status,
// kind, signal), following schema.sql: a CHECK cannot be altered on a bundle that
// already exists, so one would reject a value on a new bundle and accept it on an
// old one. memory/store.js validates them where every bundle behaves the same.

// 2 added the footprint tables. Every statement is IF NOT EXISTS, so an older
// bundle gets them on its next open and store.js records the new version.
const SCHEMA_VERSION = 2;

const TYPES = ["fact", "decision", "convention", "code_note", "summary", "episode"];
const MODALITIES = ["text", "image", "audio", "pdf", "code"];
const STATUSES = ["active", "stale", "superseded", "deleted"];
const SENSITIVITIES = ["normal", "private"];
const ANCHOR_KINDS = ["file_hash", "git_commit", "lockfile", "task_status", "url_etag"];
const SIGNALS = ["used", "ignored", "wrong", "helpful"];
const STEP_KINDS = ["read_file", "edit_file", "run_command", "query", "decision", "tool_call"];
const FOOTPRINT_OUTCOMES = ["success", "partial", "failed"];
const FOOTPRINT_STATUSES = ["new", "worn", "faded", "overgrown"];
const JOB_KINDS = ["extract_entities", "summarize_session", "merge_duplicates", "verify_stale", "consolidate", "describe_image", "transcribe_audio", "extract_pdf_text"];

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS memory_items (
    id            TEXT PRIMARY KEY,               -- ULID
    type          TEXT NOT NULL,                  -- fact | decision | convention | code_note | summary | episode
    modality      TEXT NOT NULL,                  -- text | image | audio | pdf | code
    content       TEXT NOT NULL,                  -- text, or extracted text/caption for non-text
    blob_sha      TEXT,                           -- points into blobs/ for non-text sources
    project_id    TEXT,
    task_id       TEXT,                           -- links into the Delphi task system
    agent         TEXT,                           -- claude | copilot | legacy | other connector name
    confidence    REAL DEFAULT 0.7,
    created_at    TEXT NOT NULL,
    verified_at   TEXT,
    valid_until   TEXT,
    status        TEXT DEFAULT 'active',          -- active | stale | superseded | deleted
    sensitivity   TEXT DEFAULT 'normal',          -- normal | private (private never exported)
    -- SET NULL so forgetting the newer version does not fail on, or silently
    -- delete, the history it superseded.
    superseded_by TEXT REFERENCES memory_items(id) ON DELETE SET NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_items_project_status ON memory_items(project_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_items_task ON memory_items(task_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_items_type ON memory_items(type)`,
  // Not in the plan's list: needed so the blob a forget leaves behind can be
  // found without scanning every item.
  `CREATE INDEX IF NOT EXISTS idx_memory_items_blob ON memory_items(blob_sha)`,

  `CREATE TABLE IF NOT EXISTS memory_anchors (      -- what makes a memory go stale
    item_id     TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
    kind        TEXT,                               -- file_hash | git_commit | lockfile | task_status | url_etag
    target      TEXT,                               -- path, repo, task id, url
    fingerprint TEXT                                -- value at time of writing
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_anchors_item ON memory_anchors(item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_anchors_target ON memory_anchors(target)`,

  `CREATE TABLE IF NOT EXISTS memory_entities (
    id         TEXT PRIMARY KEY,
    name       TEXT,
    kind       TEXT,
    project_id TEXT
  )`,

  // src and dst each name an item or an entity, so neither can be a foreign key.
  // The delete trigger below is what keeps a forgotten item from leaving edges.
  `CREATE TABLE IF NOT EXISTS memory_edges (
    src        TEXT,
    dst        TEXT,
    rel        TEXT,
    weight     REAL DEFAULT 1.0,
    created_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_edges_src ON memory_edges(src)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_edges_dst ON memory_edges(dst)`,

  `CREATE TABLE IF NOT EXISTS memory_provenance (
    item_id     TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
    source      TEXT,
    source_ref  TEXT,
    captured_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_provenance_item ON memory_provenance(item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_provenance_source ON memory_provenance(source, source_ref)`,

  `CREATE TABLE IF NOT EXISTS memory_feedback (     -- used | ignored | wrong | helpful
    item_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
    agent   TEXT,
    signal  TEXT,
    at      TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_feedback_item ON memory_feedback(item_id)`,

  `CREATE TABLE IF NOT EXISTS memory_cache (
    key        TEXT PRIMARY KEY,
    value      TEXT,
    session_id TEXT,
    expires_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_cache_expires ON memory_cache(expires_at)`,

  // Append-only hash chain (memory/audit.js). Never stores content.
  `CREATE TABLE IF NOT EXISTS memory_audit (
    id         TEXT PRIMARY KEY,
    at         TEXT,
    agent      TEXT,
    ide        TEXT,
    action     TEXT,
    item_id    TEXT,                                -- no foreign key: the event outlives a forgotten item
    project_id TEXT,
    detail     TEXT,
    prev_hash  TEXT,
    row_hash   TEXT
  )`,

  `CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(content, item_id UNINDEXED)`,

  `CREATE TABLE IF NOT EXISTS curation_jobs (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL,                    -- extract_entities | summarize_session | merge_duplicates | verify_stale | consolidate
    input         TEXT NOT NULL,                    -- JSON
    output_schema TEXT NOT NULL,
    status        TEXT DEFAULT 'pending',           -- pending | claimed | done | failed
    claimed_by    TEXT,
    claimed_at    TEXT,                             -- when it was claimed, so an abandoned claim can be given back
    created_at    TEXT,
    done_at       TEXT,
    result        TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_curation_jobs_status ON curation_jobs(status)`,

  `CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  )`,

  // The vector table behind the VectorIndex interface, used because sqlite-vec
  // cannot be loaded (see docs/memory-bank-discovery.md). Cascades like the
  // other per-item tables so a forget leaves no vector behind.
  `CREATE TABLE IF NOT EXISTS memory_vectors (
    item_id TEXT PRIMARY KEY REFERENCES memory_items(id) ON DELETE CASCADE,
    model   TEXT NOT NULL,
    dims    INTEGER NOT NULL,
    vector  BLOB NOT NULL,                          -- raw little-endian float32
    dirty   INTEGER NOT NULL DEFAULT 0              -- 1 when the model changed and it needs re-embedding
  )`,

  // Footprints: a recorded route through work (memory/footprints.js). Everything
  // hangs off the footprint by cascade, so a forget leaves no step, anchor or walk.
  // worn_score, status and drift_json are what the last verify or sweep computed;
  // list reads them without touching the disk.
  `CREATE TABLE IF NOT EXISTS memory_footprints (
    id             TEXT PRIMARY KEY,                -- ULID
    title          TEXT NOT NULL,
    goal           TEXT,
    project_id     TEXT,
    task_id        TEXT,
    agent          TEXT,
    outcome        TEXT NOT NULL,                   -- the outcome of the last walk: success | partial | failed
    walk_count     INTEGER NOT NULL DEFAULT 1,      -- recording the route is its first walk
    success_count  INTEGER NOT NULL DEFAULT 0,
    partial_count  INTEGER NOT NULL DEFAULT 0,
    failed_count   INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    last_walked_at TEXT NOT NULL,
    worn_score     REAL NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'new',     -- new | worn | faded | overgrown
    drift_json     TEXT,                            -- [{kind, target, reason}] from the last check
    checked_at     TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_footprints_project ON memory_footprints(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_footprints_task ON memory_footprints(task_id)`,
  `CREATE TABLE IF NOT EXISTS memory_footprint_steps (
    footprint_id TEXT NOT NULL REFERENCES memory_footprints(id) ON DELETE CASCADE,
    seq          INTEGER NOT NULL,
    kind         TEXT NOT NULL,                     -- read_file | edit_file | run_command | query | decision | tool_call
    target       TEXT,
    note         TEXT,
    expected     TEXT,
    PRIMARY KEY (footprint_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS memory_footprint_anchors (   -- memory_anchors, for a route
    footprint_id TEXT NOT NULL REFERENCES memory_footprints(id) ON DELETE CASCADE,
    kind         TEXT,
    target       TEXT,
    fingerprint  TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_footprint_anchors_fp ON memory_footprint_anchors(footprint_id)`,
  `CREATE TABLE IF NOT EXISTS memory_footprint_walks (
    id           TEXT PRIMARY KEY,
    footprint_id TEXT NOT NULL REFERENCES memory_footprints(id) ON DELETE CASCADE,
    at           TEXT NOT NULL,
    agent        TEXT,
    outcome      TEXT NOT NULL,
    notes        TEXT,
    rebaselined  INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_footprint_walks_fp ON memory_footprint_walks(footprint_id)`,

  // The FTS row and the edges are not reachable by a foreign key, so deleting an
  // item removes them here and every route that deletes an item gets it for free.
  `CREATE TRIGGER IF NOT EXISTS memory_items_fts_insert AFTER INSERT ON memory_items BEGIN
    INSERT INTO memory_fts (content, item_id) VALUES (new.content, new.id);
  END`,
  `CREATE TRIGGER IF NOT EXISTS memory_items_fts_update AFTER UPDATE OF content ON memory_items BEGIN
    DELETE FROM memory_fts WHERE item_id = old.id;
    INSERT INTO memory_fts (content, item_id) VALUES (new.content, new.id);
  END`,
  `CREATE TRIGGER IF NOT EXISTS memory_items_cleanup AFTER DELETE ON memory_items BEGIN
    DELETE FROM memory_fts WHERE item_id = old.id;
    DELETE FROM memory_edges WHERE src = old.id OR dst = old.id;
  END`,

  // Only the retention roll-up in audit.js lifts this, inside its own transaction,
  // by setting the meta flag. No memory API route can write meta.
  `CREATE TRIGGER IF NOT EXISTS memory_audit_no_update BEFORE UPDATE ON memory_audit
   WHEN COALESCE((SELECT value FROM meta WHERE key = 'audit_rollup'), '') <> '1' BEGIN
    SELECT RAISE(ABORT, 'memory_audit is append-only');
  END`,
  `CREATE TRIGGER IF NOT EXISTS memory_audit_no_delete BEFORE DELETE ON memory_audit
   WHEN COALESCE((SELECT value FROM meta WHERE key = 'audit_rollup'), '') <> '1' BEGIN
    SELECT RAISE(ABORT, 'memory_audit is append-only');
  END`,
];

module.exports = {
  SCHEMA_VERSION, STATEMENTS,
  TYPES, MODALITIES, STATUSES, SENSITIVITIES, ANCHOR_KINDS, SIGNALS, JOB_KINDS,
    STEP_KINDS, FOOTPRINT_OUTCOMES, FOOTPRINT_STATUSES,
};
