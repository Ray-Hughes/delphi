// Where Vesra keeps things.
//
// The database, settings.json and the Sheet run logs live in one data folder,
// and agent/locate.js is what decides which. It is shared with the MCP server
// and the vesra command line, so all three resolve the same file the same way.
// That folder is the per-user data folder whether or not the app is packaged:
// it used to be the checkout when run from source, and that is how `npm start`
// ended up reading one database while every agent wrote another. Developer
// isolation is now explicit, through VESRA_DATA_DIR.
//
// Electron is required lazily and optionally, because defaultVault wants the
// Documents folder and this file is also loaded by tools under a plain Node,
// where `require("electron")` is a path to a binary rather than a module.

const { env: getEnv } = require("./env");
const path = require("path");
const fs = require("fs");
const os = require("os");
const locate = require("./agent/locate");

const APP_NAME = locate.APP_NAME;
const conventionalDataDir = locate.conventionalDataDir;

/** The Electron app object, or null when this is not running under Electron. */
function electronApp() {
  try {
    const electron = require("electron");
    // Under a plain Node, requiring "electron" resolves to the npm package, whose
    // export is the path to the binary as a string rather than the API.
    return electron && typeof electron === "object" && electron.app ? electron.app : null;
  } catch {
    return null;
  }
}

// The first 2.0 run copies the Delphi data folder across, inside the app only: a
// server or the command line that starts first keeps using the old folder
// (locate.js) rather than creating an empty new one.
const MIGRATION = electronApp() ? require("./agent/migrate_home").migrate() : null;
const RESOLVED = locate.resolve();
const DATA_DIR = RESOLVED.dataDir;
const DB_PATH = RESOLVED.dbPath;
const SETTINGS_PATH = path.join(DATA_DIR, "settings.json");

/**
 * Where the markdown mirror goes.
 *
 * Documents rather than the data folder, because the whole point of the mirror
 * is that a person opens it in Obsidian or an editor, and nobody browses to
 * Application Support to do that. A data folder chosen by override keeps its
 * vault inside it instead, so a test or a dev copy never writes over the
 * mirror of the real database.
 */
/** Documents/Vesra, or the Documents/Delphi an earlier run made when there is no Vesra one yet. */
function preferExisting(documents) {
  const next = path.join(documents, APP_NAME);
  const old = path.join(documents, locate.LEGACY_APP_NAME); // legacy: delphi, remove in 2.2
  return !fs.existsSync(next) && fs.existsSync(old) ? old : next;
}

function defaultVault() {
  if (getEnv("VAULT_DIR")) return path.resolve(getEnv("VAULT_DIR"));
  if (RESOLVED.source !== "default") return path.join(DATA_DIR, "vault");
  const app = electronApp();
  try {
    if (app) return preferExisting(app.getPath("documents"));
  } catch {}
  return preferExisting(path.join(os.homedir(), "Documents"));
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return DATA_DIR;
}

/**
 * Brings a source install's database across on the first packaged run.
 *
 * Anyone using this before there were installers has their work in a checkout,
 * and installing the app would otherwise present them with an empty tracker and
 * no clue that their notes still exist. The write-ahead log is copied alongside
 * the database on purpose: recent rows can still be sitting in it, and copying
 * the database alone is how a migration silently loses the last session's work.
 *
 * Only ever runs when there is no database at the destination, not even a
 * stray -wal, so it can never put an old copy over a real one. Never when the
 * folder was chosen by override: that is someone pointing at a database on
 * purpose, a test's above all, and filling it with a legacy copy would be a
 * surprise at best. The checkout this is running from is not a candidate; that
 * one is reported (locate.ignoredNotice), never adopted. A failure is logged
 * rather than thrown: starting with an empty tracker beats not starting.
 */
function migrateLegacyDatabase() {
  if (RESOLVED.source !== "default" || RESOLVED.legacyActive) return null;
  if (fs.existsSync(DB_PATH) || fs.existsSync(DB_PATH + "-wal")) return null;

  const candidates = [
    path.join(os.homedir(), "vesra", "vesra.db"),
    path.join(os.homedir(), "delphi", "delphi.db"),       // legacy: delphi, remove in 2.2
    path.join(os.homedir(), "second-brain", "delphi.db"),  // the old repository name (legacy: delphi, remove in 2.2)
    path.join(os.homedir(), "second-brain", "brain.db"),   // and the old database name with it
  ];

  for (const source of candidates) {
    if (!fs.existsSync(source) || locate.samePath(source, DB_PATH)) continue;
    try {
      ensureDataDir();
      return placeCopy(source) ? source : null;
    } catch (error) {
      console.error(`Could not copy ${source}`, error);
      return null;
    }
  }
  return null;
}

/**
 * Copies one legacy database into place, all or nothing.
 *
 * The main file and its write-ahead log, never the -shm: that is an index into
 * the log for the processes that had it open, and a copy of one describes a log
 * that is no longer there. Both are copied under temporary names first, with
 * COPYFILE_EXCL, and only then put in place: the log first, then the database
 * by link, which like EXCL fails rather than replace a file that appeared in
 * the meantime. If any step fails, what this placed is taken back, because a
 * database without its log is the last session's work silently missing.
 */
function placeCopy(source) {
  const tag = `.migrating-${process.pid}`;
  const tmpDb = DB_PATH + tag;
  const tmpWal = DB_PATH + tag + "-wal";
  const hasWal = fs.existsSync(source + "-wal");
  let placedWal = false;
  try {
    fs.copyFileSync(source, tmpDb, fs.constants.COPYFILE_EXCL);
    if (hasWal) fs.copyFileSync(source + "-wal", tmpWal, fs.constants.COPYFILE_EXCL);
    if (hasWal) {
      fs.linkSync(tmpWal, DB_PATH + "-wal");
      placedWal = true;
    }
    fs.linkSync(tmpDb, DB_PATH);
    console.log(`Brought your existing database across from ${source}`);
    return true;
  } catch (error) {
    if (placedWal) { try { fs.rmSync(DB_PATH + "-wal", { force: true }); } catch {} }
    throw error;
  } finally {
    for (const t of [tmpDb, tmpWal]) { try { fs.rmSync(t, { force: true }); } catch {} }
  }
}

module.exports = {
  APP_NAME, DATA_DIR, DB_PATH, SETTINGS_PATH, RESOLVED, MIGRATION,
  defaultVault, ensureDataDir, migrateLegacyDatabase, conventionalDataDir,
};
