#!/usr/bin/env node
// The memory bank's storage: the bundle layout, every table and index, cascades,
// content-addressed blobs, the vector index and the legacy import.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_store_test.js
//
// Nothing here goes near a real database: each check opens a bundle in a temp
// folder, and the legacy import reads a tracker database built from schema.sql.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { openMemoryStore, ulid } = require("../memory/store");
const schema = require("../memory/schema");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-membank-"));
let failures = 0;
let checks = 0;
function check(what, got, want) {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else {
    console.log(`  ok   ${what}`);
  }
}
function throws(what, fn, pattern) {
  checks++;
  try { fn(); failures++; console.error(`  FAIL ${what}: did not throw`); }
  catch (err) {
    if (pattern.test(err.message)) console.log(`  ok   ${what}`);
    else { failures++; console.error(`  FAIL ${what}: threw ${err.message}`); }
  }
}

let n = 0;
const bundle = () => path.join(root, `bundle-${++n}`);
const count = (store, table) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

console.log("layout and schema");
{
  const dir = bundle();
  const store = openMemoryStore(dir);
  check("bundle has delphi.db, vectors/ and blobs/",
    [fs.existsSync(path.join(dir, "delphi.db")), fs.statSync(path.join(dir, "vectors")).isDirectory(), fs.statSync(path.join(dir, "blobs")).isDirectory()],
    [true, true, true]);
  const names = store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memory_%' OR name IN ('curation_jobs', 'meta')").all().map((r) => r.name);
  for (const t of ["memory_items", "memory_anchors", "memory_entities", "memory_edges", "memory_provenance",
    "memory_feedback", "memory_cache", "memory_audit", "memory_fts", "curation_jobs", "meta"]) {
    check(`table ${t}`, names.includes(t), true);
  }
  const indexes = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  for (const i of ["idx_memory_items_project_status", "idx_memory_items_task", "idx_memory_items_type",
    "idx_memory_edges_src", "idx_memory_edges_dst", "idx_memory_anchors_item", "idx_memory_anchors_target"]) {
    check(`index ${i}`, indexes.includes(i), true);
  }
  check("WAL mode", store.db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  check("foreign keys on", store.db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  check("project and status lookups use the composite index",
    /idx_memory_items_project_status/.test(store.db.prepare("EXPLAIN QUERY PLAN SELECT id FROM memory_items WHERE project_id = '1' AND status = 'active'").all().map((r) => r.detail).join(" ")), true);
  const id = store.metaGet("bundle_id");
  store.close();
  const again = openMemoryStore(dir);
  check("reopening keeps the bundle id and schema version", [again.metaGet("bundle_id"), again.metaGet("schema_version")], [id, String(schema.SCHEMA_VERSION)]);
  again.close();
}

console.log("ulid");
{
  const ids = Array.from({ length: 200 }, () => ulid());
  check("26 Crockford characters", ids.every((i) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(i)), true);
  check("sorted in creation order and unique", [ids.join() === [...ids].sort().join(), new Set(ids).size], [true, 200]);
}

console.log("items and validation");
{
  const store = openMemoryStore(bundle());
  const id = store.insertItem({ type: "convention", content: "Tabs, never spaces", project_id: "7", agent: "claude" });
  const row = store.getItem(id);
  check("defaults", [row.modality, row.status, row.sensitivity, row.confidence, row.agent], ["text", "active", "normal", 0.7, "claude"]);
  throws("unknown type refused", () => store.insertItem({ type: "rumour", content: "x" }), /type must be one of/);
  throws("unknown status refused", () => store.insertItem({ type: "fact", content: "x", status: "zombie" }), /status must be one of/);
  throws("confidence out of range refused", () => store.insertItem({ type: "fact", content: "x", confidence: 2 }), /confidence/);
  throws("anchor kind refused", () => store.addAnchor(id, { kind: "vibes", target: "x" }), /anchor kind/);
  throws("feedback signal refused", () => store.addFeedback(id, { signal: "meh" }), /signal/);
  throws("superseded_by must exist", () => store.insertItem({ type: "fact", content: "x", superseded_by: "nope" }), /FOREIGN KEY/);
  check("keyword search works through the FTS row",
    store.db.prepare("SELECT item_id FROM memory_fts WHERE memory_fts MATCH 'tabs'").all().map((r) => r.item_id), [id]);
  store.db.prepare("UPDATE memory_items SET content = 'Spaces, never tabs and semicolons' WHERE id = ?").run(id);
  check("an edit re-indexes",
    [count(store, "memory_fts"), store.db.prepare("SELECT item_id FROM memory_fts WHERE memory_fts MATCH 'semicolons'").all().length], [1, 1]);
  store.close();
}

console.log("forget leaves nothing behind");
{
  const store = openMemoryStore(bundle());
  const sha = store.putBlob(Buffer.from("pretend png"));
  const a = store.insertItem({ type: "episode", modality: "image", content: "a diagram", blob_sha: sha });
  const b = store.insertItem({ type: "episode", modality: "image", content: "the same diagram again", blob_sha: sha });
  const keep = store.insertItem({ type: "fact", content: "bystander" });
  for (const id of [a, b, keep]) {
    store.addAnchor(id, { kind: "file_hash", target: "src/x.js", fingerprint: "abc" });
    store.addProvenance(id, { source: "test", source_ref: id });
    store.addFeedback(id, { agent: "copilot", signal: "used" });
    store.vectors.upsert(id, [1, 0, 0], "fake");
  }
  store.db.prepare("INSERT INTO memory_edges (src, dst, rel) VALUES (?, ?, 'related')").run(a, keep);
  store.db.prepare("INSERT INTO memory_edges (src, dst, rel) VALUES (?, ?, 'related')").run(keep, a);
  store.db.prepare("INSERT INTO memory_edges (src, dst, rel) VALUES (?, ?, 'related')").run(keep, b);
  store.db.prepare("UPDATE memory_items SET superseded_by = ? WHERE id = ?").run(a, keep);

  const first = store.deleteItem(a);
  check("first delete keeps the blob another item still uses", [first, store.hasBlob(sha)], [{ removed: true, blobRemoved: false }, true]);
  check("its rows are gone",
    ["memory_anchors", "memory_provenance", "memory_feedback", "memory_vectors"].map((t) =>
      store.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE item_id = ?`).get(a).n), [0, 0, 0, 0]);
  check("its FTS row and edges are gone",
    [store.db.prepare("SELECT COUNT(*) AS n FROM memory_fts WHERE item_id = ?").get(a).n,
      store.db.prepare("SELECT COUNT(*) AS n FROM memory_edges WHERE src = ? OR dst = ?").get(a, a).n], [0, 0]);
  check("what it superseded survives with the pointer cleared", store.getItem(keep).superseded_by, null);
  check("other items keep their rows", [count(store, "memory_anchors"), count(store, "memory_edges")], [2, 1]);

  const second = store.deleteItem(b);
  check("last delete removes the blob file", [second, store.hasBlob(sha)], [{ removed: true, blobRemoved: true }, false]);
  check("deleting a missing item is a no-op", store.deleteItem("nope"), { removed: false, blobRemoved: false });
  store.close();
}

console.log("blobs");
{
  const store = openMemoryStore(bundle());
  const sha = store.putBlob("hello");
  check("addressed by SHA-256", sha, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  check("stored under a two-character shard", store.blobPath(sha), path.join(store.blobsDir, "2c", sha));
  check("same bytes, same file", [store.putBlob(Buffer.from("hello")), fs.readdirSync(path.join(store.blobsDir, "2c"))], [sha, [sha]]);
  check("round trip", store.readBlob(sha).toString(), "hello");
  throws("a path-like id is refused", () => store.blobPath("../../etc/passwd"), /SHA-256/);
  store.close();
}

console.log("vector index");
{
  const store = openMemoryStore(bundle());
  const near = store.insertItem({ type: "fact", content: "near" });
  const far = store.insertItem({ type: "fact", content: "far" });
  store.vectors.upsert(near, [1, 0.1, 0], "fake");
  store.vectors.upsert(far, [0, 1, 0], "fake");
  check("nearest first", store.vectors.search([1, 0, 0], 2).map((r) => r.itemId), [near, far]);
  store.vectors.upsert(near, [0, 0, 1], "fake");
  check("upsert replaces", [store.vectors.count(), store.vectors.get(near).vector.length], [2, 3]);
  check("a different dimension is not compared", store.vectors.search([1, 0], 5), []);
  store.vectors.markAllDirty();
  check("dirty vectors are skipped until re-embedded", store.vectors.search([0, 1, 0], 5), []);
  store.vectors.upsert(far, [0, 1, 0], "fake");
  check("re-embedding clears dirty", store.vectors.search([0, 1, 0], 5).map((r) => r.itemId), [far]);
  check("remove", [store.vectors.remove(far), store.vectors.remove(far)], [true, false]);
  store.close();
}

console.log("legacy import");
{
  const trackerPath = path.join(root, "tracker.db");
  const tracker = new DatabaseSync(trackerPath);
  tracker.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  const project = tracker.prepare("INSERT INTO projects (key, name) VALUES ('p', 'P') RETURNING id").get().id;
  const add = tracker.prepare("INSERT INTO notes (project_id, title, body, kind, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  add.run(project, "Use WAL", "Checkpoint before committing delphi.db", "decision", 1, "2026-01-02 03:04:05");
  add.run(project, "Beware of X", "It bites", "gotcha", 0, "2026-01-03 00:00:00");
  add.run(null, "Title only", "", "note", 0, "2026-01-04 00:00:00");

  const store = openMemoryStore(bundle());
  const first = store.importLegacy(trackerPath);
  check("first run imports every note", first, { ran: true, imported: 3, skipped: 0 });
  const items = store.db.prepare("SELECT * FROM memory_items ORDER BY created_at").all();
  check("agent legacy, status active", items.map((i) => [i.agent, i.status]), [["legacy", "active"], ["legacy", "active"], ["legacy", "active"]]);
  check("kind maps to type, pin to confidence", items.map((i) => [i.type, i.confidence]), [["decision", 0.9], ["fact", 0.7], ["fact", 0.7]]);
  check("content, project and time carried over",
    [items[0].content, items[0].project_id, items[0].created_at, items[2].content, items[2].project_id],
    ["Use WAL\n\nCheckpoint before committing delphi.db", String(project), "2026-01-02T03:04:05Z", "Title only", null]);
  check("each carries provenance back to its note",
    store.db.prepare("SELECT source, source_ref FROM memory_provenance ORDER BY source_ref").all().map((r) => [r.source, r.source_ref]),
    [["legacy:note:decision", "1"], ["legacy:note:gotcha", "2"], ["legacy:note:note", "3"]]);
  check("imported notes are searchable", store.db.prepare("SELECT COUNT(*) AS n FROM memory_fts WHERE memory_fts MATCH 'checkpoint'").get().n, 1);

  check("second run does nothing", store.importLegacy(trackerPath), { ran: false, imported: 0, skipped: 0 });
  store.db.prepare("DELETE FROM meta WHERE key = ?").run("legacy_import_v1");
  add.run(project, "Added later", "Body", "reference", 0, "2026-02-01 00:00:00");
  check("a lost flag re-runs without duplicating, and picks up the new note", store.importLegacy(trackerPath), { ran: true, imported: 1, skipped: 3 });
  check("four items in all", count(store, "memory_items"), 4);

  store.db.prepare("DELETE FROM memory_items").run();
  const handle = store.importLegacy(tracker, { force: true });
  check("a database handle works as the source", handle.imported, 4);
  check("the tracker is untouched", tracker.prepare("SELECT COUNT(*) AS n FROM notes").get().n, 4);

  const empty = openMemoryStore(bundle());
  const bare = new DatabaseSync(":memory:");
  check("a database with no notes table imports nothing", empty.importLegacy(bare), { ran: true, imported: 0, skipped: 0 });
  empty.close(); bare.close(); tracker.close(); store.close();
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
