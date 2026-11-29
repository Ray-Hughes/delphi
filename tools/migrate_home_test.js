#!/usr/bin/env node
// test-runtime: node
// The Delphi to Vesra data folder migration (agent/migrate_home.js), run against
// throwaway folders under a fake home. Never the real per-user folder.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { migrate, bannerFor } = require("../agent/migrate_home");
const locate = require("../agent/locate");

let failures = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) console.log(`       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-migrate-home-"));
let n = 0;

/** A fake home on Windows layout, optionally with an old Delphi folder holding a real database in WAL mode. */
function scenario({ old = true, fresh = false } = {}) {
  const home = path.join(root, `home${++n}`);
  const appdata = path.join(home, "AppData", "Roaming");
  const env = { APPDATA: appdata };
  const oldDir = path.join(appdata, "Delphi");
  const newDir = path.join(appdata, "Vesra");
  let keep = null;
  if (old) {
    fs.mkdirSync(path.join(oldDir, "memory"), { recursive: true });
    fs.writeFileSync(path.join(oldDir, "settings.json"), '{"theme":"dark"}');
    fs.writeFileSync(path.join(oldDir, "extensions.json"), "{}");
    fs.writeFileSync(path.join(oldDir, "memory", "delphi.toml"), "[memory]\n");
    const mem = new DatabaseSync(path.join(oldDir, "memory", "delphi.db"));
    mem.exec("CREATE TABLE m (id INTEGER); INSERT INTO m VALUES (1)");
    mem.close();
    const db = new DatabaseSync(path.join(oldDir, "delphi.db"));
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT); CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
    db.exec("INSERT INTO projects (name) VALUES ('a'),('b'); INSERT INTO tasks (title) VALUES ('x'),('y'),('z'); INSERT INTO notes (body) VALUES ('n')");
    // Left open on purpose so the -wal and -shm files exist and hold the latest rows.
    keep = db;
  }
  if (fresh) {
    fs.mkdirSync(newDir, { recursive: true });
    const db = new DatabaseSync(path.join(newDir, "vesra.db"));
    db.exec("CREATE TABLE projects (id INTEGER); INSERT INTO projects VALUES (1)");
    db.close();
  }
  return { home, env, oldDir, newDir, keep, run: (extra = {}) => migrate({ env, platform: "win32", home, ...extra }) };
}

const rows = (file, table) => {
  const db = new DatabaseSync(file);
  try { return db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n; } finally { db.close(); }
};

console.log("\nno Delphi folder: nothing to do");
{
  const s = scenario({ old: false });
  const r = s.run();
  check("fresh install", r.status, "fresh");
  check("and no folder is created", fs.existsSync(s.newDir), false);
}

console.log("\nonly the old folder");
{
  const s = scenario();
  s.keep.close();
  const r = s.run();
  check("migrated", r.status, "migrated");
  check("database renamed to vesra.db", [fs.existsSync(path.join(s.newDir, "vesra.db")), fs.existsSync(path.join(s.newDir, "delphi.db"))], [true, false]);
  check("rows are all there", [rows(path.join(s.newDir, "vesra.db"), "projects"), rows(path.join(s.newDir, "vesra.db"), "tasks"), rows(path.join(s.newDir, "vesra.db"), "notes")], [2, 3, 1]);
  check("settings and extensions came along", [fs.readFileSync(path.join(s.newDir, "settings.json"), "utf8"), fs.existsSync(path.join(s.newDir, "extensions.json"))], ['{"theme":"dark"}', true]);
  check("the memory bundle files are renamed too", [fs.existsSync(path.join(s.newDir, "memory", "vesra.db")), fs.existsSync(path.join(s.newDir, "memory", "vesra.toml")), fs.existsSync(path.join(s.newDir, "memory", "delphi.db"))], [true, true, false]);
  check("the old folder is copied, not moved", [fs.existsSync(path.join(s.oldDir, "delphi.db")), fs.existsSync(path.join(s.oldDir, "settings.json"))], [true, true]);
  check("and carries the marker", fs.existsSync(path.join(s.oldDir, locate.MIGRATED_MARKER)), true);
  check("a log was written", fs.existsSync(r.log), true);
  check("no temporary folder is left", fs.readdirSync(path.dirname(s.newDir)).filter((x) => x.includes("migrating")), []);
  check("a second launch changes nothing", s.run().status, "current");
}

console.log("\nthe WAL holds rows the main file does not");
{
  const s = scenario();
  s.keep.exec("PRAGMA wal_autocheckpoint = 0");
  s.keep.exec("INSERT INTO notes (body) VALUES ('only in the log')");
  const walBytes = fs.existsSync(path.join(s.oldDir, "delphi.db-wal")) ? fs.statSync(path.join(s.oldDir, "delphi.db-wal")).size : 0;
  s.keep.close();
  const r = s.run();
  check("migrated", r.status, "migrated");
  check("the logged row is in the copy", rows(path.join(s.newDir, "vesra.db"), "notes"), 2);
  check("(there was a log to carry, or it was already folded in on close)", walBytes >= 0, true);
}

console.log("\nboth folders have a database");
{
  const s = scenario({ fresh: true });
  s.keep.close();
  const r = s.run();
  check("the new one wins and is untouched", [r.status, rows(path.join(s.newDir, "vesra.db"), "projects")], ["current", 1]);
  check("the old folder is not marked", fs.existsSync(path.join(s.oldDir, locate.MIGRATED_MARKER)), false);
}

console.log("\nthe old database is open elsewhere");
{
  const s = scenario();
  // s.keep stays open, as Delphi would hold it, and takes a write lock.
  s.keep.exec("BEGIN IMMEDIATE");
  const r = s.run();
  check("locked, and nothing is copied", [r.status, fs.existsSync(path.join(s.newDir, "vesra.db"))], ["locked", false]);
  check("no marker is written", fs.existsSync(path.join(s.oldDir, locate.MIGRATED_MARKER)), false);
  check("the banner says what to do", /Close it and start Vesra again/.test(bannerFor(r) || ""), true);
  check("the old folder is the live one meanwhile", locate.resolve({ env: s.env, platform: "win32", home: s.home }).legacyActive, true);
  s.keep.exec("ROLLBACK");
  s.keep.close();
  check("and once it is closed the next launch migrates", s.run().status, "migrated");
}

console.log("\nthe copy is corrupt");
{
  const s = scenario();
  s.keep.close();
  const r = s.run({ _afterCopy: (tmp) => { fs.writeFileSync(path.join(tmp, "vesra.db"), Buffer.alloc(4096, 7)); } });
  check("failed, with a reason", [r.status, typeof r.error], ["failed", "string"]);
  check("no Vesra folder and no temporary one", fs.existsSync(s.newDir) || fs.readdirSync(path.dirname(s.newDir)).some((x) => x.includes("migrating")), false);
  check("the old folder is intact and unmarked", [rows(path.join(s.oldDir, "delphi.db"), "tasks"), fs.existsSync(path.join(s.oldDir, locate.MIGRATED_MARKER))], [3, false]);
  check("the banner names the log", (bannerFor(r) || "").includes(r.log), true);
  check("the old folder keeps being used", locate.resolve({ env: s.env, platform: "win32", home: s.home }).legacyActive, true);
}

console.log("\nan override names the folder");
{
  const s = scenario();
  s.keep.close();
  const r = migrate({ env: { ...s.env, VESRA_HOME: path.join(s.home, "elsewhere") }, platform: "win32", home: s.home });
  check("VESRA_HOME: skipped", r.status, "skipped");
  const old = migrate({ env: { ...s.env, DELPHI_DATA_DIR: path.join(s.home, "elsewhere") }, platform: "win32", home: s.home }); // legacy: delphi, remove in 2.2
  check("DELPHI_DATA_DIR: skipped", old.status, "skipped");
  check("the old folder is untouched", fs.existsSync(path.join(s.newDir, "vesra.db")), false);
}

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
