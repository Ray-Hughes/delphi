/**
 * The first 2.0 run: copy Delphi's data folder to Vesra's, once, before the
 * database opens.
 *
 * Copy, never move. The old folder stays exactly where it was so a person can go
 * back to Delphi, and so a failure at any step costs nothing: the copy is built
 * beside the real destination under a temporary name, checked, and only then put
 * in place. Nothing ever sees a half-migrated folder.
 *
 *   1. The new folder already holds a database: use it, done.
 *   2. No old database, or the old folder is marked migrated: nothing to copy.
 *   3. Take an exclusive lock on the old database. If something else has it open
 *      (the Delphi app, an agent's server), stop with a message and change nothing.
 *   4. Copy the folder, with the database and its -wal and -shm renamed to
 *      vesra.db*, while the lock is held so no writer can slip between the files.
 *   5. Open the copy: PRAGMA integrity_check, and the same row counts in
 *      projects, tasks and notes as the original had.
 *   6. Put the copy in place and write MIGRATED_TO_VESRA into the old folder.
 *   7. On any failure the old folder stays the live one (agent/locate.js says so
 *      while the new one has no database) and the caller shows a banner with the
 *      log path.
 *
 * Plain Node. The lock and the checks need node:sqlite, which the app has; a
 * server under an older Node never calls this and just keeps using the old folder.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const locate = require("./locate");

const COUNTED = ["projects", "tasks", "notes"];
// Per-process and per-launch files that mean nothing in a copy.
const SKIP = /^(Singleton(Lock|Cookie|Socket)|lockfile|app\.alive.*\.json|vesra-migration\.log)$|\.migrating-/;
const LEGACY_DB_FILES = [locate.LEGACY_DB_FILE, locate.LEGACY_DB_FILE + "-wal", locate.LEGACY_DB_FILE + "-shm"]; // legacy: delphi, remove in 2.2

function openSqlite() {
  try { return require("node:sqlite").DatabaseSync; } catch { return null; }
}

function counts(db) {
  const out = {};
  for (const table of COUNTED) {
    try { out[table] = db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n; } catch { out[table] = null; }
  }
  return out;
}

const sameCounts = (a, b) => COUNTED.every((t) => a[t] === b[t]);

/** An exclusive hold on a database file. Throws with .busy = true when someone else has it open. */
function lockExclusive(file, DatabaseSync) {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    // The first read is what takes the lock in exclusive mode.
    db.prepare("SELECT count(*) FROM sqlite_master").get();
    return db;
  } catch (error) {
    try { db.close(); } catch {}
    error.busy = /locked|busy/i.test(String(error && error.message));
    throw error;
  }
}

function makeLog(file) {
  const lines = [];
  return {
    file,
    add(text) { lines.push(`${new Date().toISOString()} ${text}`); },
    flush() {
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, lines.join("\n") + "\n"); return true; } catch { return false; }
    },
  };
}

function copyFolder(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (src) => {
      const base = path.basename(src);
      if (SKIP.test(base) || base === locate.MIGRATED_MARKER) return false;
      // The database files are copied by name below, renamed, under the lock.
      return !(path.dirname(src) === from && LEGACY_DB_FILES.includes(base));
    },
  });
}

/** The memory bundle inside the copy: delphi.db (and its -wal/-shm) and delphi.toml become vesra.*. */
function renameBundleFiles(dir, log) {
  if (!fs.existsSync(dir)) return;
  for (const [from, to] of [["delphi.db", "vesra.db"], ["delphi.db-wal", "vesra.db-wal"], ["delphi.db-shm", "vesra.db-shm"], ["delphi.toml", "vesra.toml"]]) { // legacy: delphi, remove in 2.2
    const src = path.join(dir, from);
    if (!fs.existsSync(src) || fs.existsSync(path.join(dir, to))) continue;
    fs.renameSync(src, path.join(dir, to));
    log.add(`renamed memory/${from} to ${to}`);
  }
}

/** Where a non-Windows install kept its extensions, outside the data folder. */
function copyHomeExtensions({ platform, home }, log) {
  if (platform === "win32") return;
  const from = path.join(home, ".delphi", "extensions"); // legacy: delphi, remove in 2.2
  const to = path.join(home, ".vesra", "extensions");
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    log.add(`copied extensions ${from} -> ${to}`);
  } catch (error) {
    log.add(`could not copy extensions: ${error.message}`);
  }
}

/**
 * @returns {{status: string, from?: string, to?: string, log?: string, error?: string, reason?: string, counts?: object}}
 * status is "skipped" (an override names the folder), "current", "fresh",
 * "migrated", "locked" or "failed". Never throws.
 */
function migrate({ env = process.env, platform = process.platform, home = os.homedir(), now = () => new Date(), _afterCopy = null } = {}) {
  const resolved = locate.resolve({ env, platform, home });
  if (resolved.source !== "default") return { status: "skipped", reason: `${resolved.source} names the data folder` };
  const to = resolved.conventional;
  const from = resolved.legacyDir;
  if (locate.hasDatabase(to)) return { status: "current", to, from: fs.existsSync(from) ? from : null };
  if (!locate.hasDatabase(from)) return { status: "fresh", to };
  if (fs.existsSync(path.join(from, locate.MIGRATED_MARKER))) return { status: "fresh", to, reason: "the old folder is marked as migrated" };

  const log = makeLog(path.join(from, "vesra-migration.log"));
  const finish = (result) => {
    if (!log.flush() && result.status !== "migrated") log.file = path.join(os.tmpdir(), "vesra-migration.log"), log.flush();
    return { from, to, log: log.file, ...result };
  };

  const DatabaseSync = openSqlite();
  if (!DatabaseSync) {
    log.add("node:sqlite is not available, so the copy cannot be checked");
    return finish({ status: "failed", error: "node:sqlite is not available" });
  }

  const sourceDb = locate.dbIn(from);
  log.add(`migrating ${from} -> ${to}`);
  let lock;
  try {
    lock = lockExclusive(sourceDb, DatabaseSync);
  } catch (error) {
    log.add(`could not lock ${sourceDb}: ${error.message}`);
    return finish(error.busy
      ? { status: "locked", error: "Delphi, or an agent using it, has the old database open. Close it and start Vesra again." }
      : { status: "failed", error: error.message });
  }

  const tmp = `${to}.migrating-${process.pid}`;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    const before = counts(lock);
    log.add(`source rows ${JSON.stringify(before)}`);
    copyFolder(from, tmp);
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = sourceDb + suffix;
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, locate.DB_FILE + suffix), fs.constants.COPYFILE_EXCL);
    }
    if (_afterCopy) _afterCopy(tmp);
    renameBundleFiles(path.join(tmp, "memory"), log);

    const copy = new DatabaseSync(path.join(tmp, locate.DB_FILE));
    let after;
    try {
      const check = copy.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]);
      if (check.length !== 1 || check[0] !== "ok") throw new Error(`integrity_check on the copy said: ${check.slice(0, 3).join("; ")}`);
      after = counts(copy);
      log.add(`copy rows ${JSON.stringify(after)}`);
      if (!sameCounts(before, after)) throw new Error(`row counts differ: ${JSON.stringify(before)} then ${JSON.stringify(after)}`);
    } finally {
      try { copy.close(); } catch {}
    }

    // Put it in place. The new folder not existing is the normal case and one rename;
    // it existing (Electron makes its profile folder early) means filling it in.
    if (!fs.existsSync(to)) fs.renameSync(tmp, to);
    else {
      for (const name of fs.readdirSync(tmp)) {
        if (name.startsWith(locate.DB_FILE)) continue;
        if (!fs.existsSync(path.join(to, name))) fs.renameSync(path.join(tmp, name), path.join(to, name));
      }
      for (const name of [locate.DB_FILE + "-shm", locate.DB_FILE + "-wal", locate.DB_FILE]) {
        if (fs.existsSync(path.join(tmp, name))) { fs.rmSync(path.join(to, name), { force: true }); fs.renameSync(path.join(tmp, name), path.join(to, name)); }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    log.add("copy verified and in place");
    try { lock.close(); } catch {}
    lock = null;
    try {
      fs.writeFileSync(path.join(from, locate.MIGRATED_MARKER), `Copied to ${to} on ${now().toISOString()}. This folder is left in place so Delphi can still be used; delete it when you no longer need it.\n`);
    } catch (error) {
      log.add(`could not write ${locate.MIGRATED_MARKER}: ${error.message}`);
    }
    copyHomeExtensions({ platform, home }, log);
    return finish({ status: "migrated", counts: after });
  } catch (error) {
    log.add(`FAILED: ${error && error.stack ? error.stack : error}`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    return finish({ status: "failed", error: String(error && error.message || error) });
  } finally {
    if (lock) { try { lock.close(); } catch {} }
  }
}

/** The sentence a window shows when the old folder is still the live one, or null. */
function bannerFor(result) {
  if (!result) return null;
  if (result.status === "locked") return `${result.error} Vesra is using your Delphi data in the meantime. Details: ${result.log}`;
  if (result.status === "failed") return `Vesra could not copy your Delphi data, so it is still using the old folder and nothing was changed. Details: ${result.log}`;
  return null;
}

module.exports = { migrate, bannerFor, lockExclusive, SKIP };
