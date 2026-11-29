/**
 * Where the database is. One answer, worked out the same way by every process.
 *
 * There used to be two rules. paths.js said "run from a checkout, the database
 * is beside the source", and the MCP server said "the installed copy wins when
 * it exists". Both were reasonable alone. Together they meant `npm start` read
 * one file while every agent and the vesra command wrote another, nothing
 * errored, and work written by an agent simply never appeared in the window. A
 * person running the checkout and the installed app at once had two trackers,
 * two schedulers and two handoff dispatchers, and a handoff went to whichever
 * one happened to look first.
 *
 * So there is one rule, and it lives here, shared rather than twinned for the
 * reason CLAUDE.md gives: two copies of a rule disagree within a month, and the
 * disagreement surfaces as lost work rather than as an error.
 *
 *   1. VESRA_DB names the file. The data folder is VESRA_DATA_DIR if that is
 *      set too, otherwise the folder the file is in.
 *   2. VESRA_DATA_DIR names the folder, and the file is vesra.db inside it (or the
 *      delphi.db an old folder still has). VESRA_HOME does the same; the legacy
 *      DELPHI_* spellings of all three are read when the new ones are not set.
 *   3. Otherwise the per-user data folder, packaged or not.
 *
 * A checkout's neighbouring vesra.db is never chosen by this. It is only
 * reported, so the app, the server and `vesra doctor` can say it is being
 * ignored instead of leaving someone to wonder where their tasks went.
 *
 * Plain Node, fs/path/os only, so the server can run it under whatever Node an
 * editor launched it with, and it can be read from outside app.asar.
 */

const { env: getEnv } = require("../env");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const APP_NAME = "Vesra";
const DB_FILE = "vesra.db";
const LEGACY_APP_NAME = "Delphi"; // legacy: delphi, remove in 2.2
const LEGACY_DB_FILE = "delphi.db"; // legacy: delphi, remove in 2.2
/** Written into the old data folder once a copy of it has been verified. */
const MIGRATED_MARKER = "MIGRATED_TO_VESRA";

/**
 * The per-user data folder, worked out without Electron.
 *
 * The same places `app.getPath("userData")` returns for an app named Vesra,
 * which is what lets a plain Node process find the database the app is using.
 * Arguments are injectable so the tests can ask about another platform without
 * pretending to be on it.
 */
function dataDirNamed(name, { env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (platform === "darwin") return path.join(home, "Library", "Application Support", name);
  if (platform === "win32") {
    return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), name);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), name);
}

function conventionalDataDir(opts = {}) {
  return dataDirNamed(APP_NAME, opts);
}

/** Where Delphi kept its data, which a first 2.0 run copies from. */
function legacyDataDir(opts = {}) {
  return dataDirNamed(LEGACY_APP_NAME, opts); // legacy: delphi, remove in 2.2
}

/** The database inside a data folder: vesra.db, or the delphi.db an older folder still has. */
function dbIn(dir) {
  const current = path.join(dir, DB_FILE);
  if (fs.existsSync(current) || fs.existsSync(current + "-wal")) return current;
  const old = path.join(dir, LEGACY_DB_FILE); // legacy: delphi, remove in 2.2
  return fs.existsSync(old) ? old : current;
}

/** A file in a folder under its Vesra name, or the Delphi name an older folder still has. */
function pick(dir, name, legacyName) {
  const current = path.join(dir, name);
  if (fs.existsSync(current)) return current;
  const old = path.join(dir, legacyName); // legacy: delphi, remove in 2.2
  return fs.existsSync(old) ? old : current;
}

function hasDatabase(dir) {
  const file = dbIn(dir);
  return fs.existsSync(file) || fs.existsSync(file + "-wal");
}

/** The checkout this file belongs to. Inside an installed app this is Resources/, which has no database. */
const CHECKOUT_DIR = path.resolve(__dirname, "..");

/** Compared through realpath where the file exists, so /var and /private/var are one place. */
function samePath(a, b) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(a) === real(b);
}

/**
 * Resolves the data folder and the database.
 *
 * Returns { dataDir, dbPath, source, conventional, checkoutDb, checkoutDbIgnored }.
 * source says which rule decided ("VESRA_DB", "VESRA_DATA_DIR" or "default").
 * checkoutDbIgnored is the path of a checkout database that exists and is not
 * the one in use, or null.
 */
function resolve({ env = process.env, platform = process.platform, home = os.homedir(), checkoutDir = CHECKOUT_DIR } = {}) {
  const conventional = conventionalDataDir({ env, platform, home });
  const legacyDir = legacyDataDir({ env, platform, home });
  let dataDir;
  let dbPath;
  let source;
  let legacyActive = false;
  if (getEnv("DB", env)) {
    dbPath = path.resolve(getEnv("DB", env));
    dataDir = getEnv("DATA_DIR", env) ? path.resolve(getEnv("DATA_DIR", env)) : path.dirname(dbPath);
    source = "VESRA_DB";
  } else if (getEnv("DATA_DIR", env)) {
    dataDir = path.resolve(getEnv("DATA_DIR", env));
    dbPath = dbIn(dataDir);
    source = "VESRA_DATA_DIR";
  } else if (getEnv("HOME", env)) {
    dataDir = path.resolve(getEnv("HOME", env));
    dbPath = dbIn(dataDir);
    source = "VESRA_HOME";
  } else {
    dataDir = conventional;
    // The old folder stays in use until the app has copied it across: a server or
    // the command line that starts first must not make an empty new one.
    legacyActive = !hasDatabase(conventional) && hasDatabase(legacyDir) && !fs.existsSync(path.join(legacyDir, MIGRATED_MARKER));
    if (legacyActive) dataDir = legacyDir;
    dbPath = dbIn(dataDir);
    source = "default";
  }
  const checkoutDb = path.join(checkoutDir, DB_FILE);
  let checkoutDbIgnored = null;
  try {
    if (fs.existsSync(checkoutDb) && !samePath(checkoutDb, dbPath)) checkoutDbIgnored = checkoutDb;
  } catch {}
  return { dataDir, dbPath, source, conventional, legacyDir, legacyActive, checkoutDb, checkoutDbIgnored };
}

/**
 * The sentence every process prints about an ignored checkout database.
 *
 * One wording, so the app, the server and the command line read the same and a
 * search for it finds all three.
 */
function ignoredNotice(resolved) {
  if (!resolved.checkoutDbIgnored) return null;
  // Never "delete it". The checkout copy is where an unpackaged app wrote for
  // months, so it holds work the other one does not have.
  return `vesra: a database exists beside the source at ${resolved.checkoutDbIgnored}, and it is not used. ` +
    `Vesra uses ${resolved.dbPath}. Merge it into this one (vesra merge, coming) before removing it. ` +
    `It holds work this one doesn't have.`;
}

/**
 * Where Electron keeps its own profile (cookies, local storage, the
 * single-instance lock) for this data folder.
 *
 * null means the per-user folder itself, for the per-user database however it
 * was named. Any other database gets a profile of its own in its data folder,
 * named by a hash of the database's path rather than by the folder, so the
 * single-instance lock is per database: two apps on one file cannot run, while
 * a test's hidden app, a dev copy, or VESRA_DB naming a second file in the
 * same folder never collides with the app in use.
 */
function electronProfileDir(resolved) {
  const real = (p) => {
    try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch { return path.resolve(p); }
  };
  const dbPath = real(resolved.dbPath);
  if (resolved.legacyActive || dbPath === real(dbIn(resolved.conventional))) return null;
  const hash = crypto.createHash("sha1").update(dbPath).digest("hex").slice(0, 10);
  return path.join(resolved.dataDir, `electron-profile-${hash}`);
}

module.exports = {
  APP_NAME, DB_FILE, LEGACY_APP_NAME, LEGACY_DB_FILE, MIGRATED_MARKER, CHECKOUT_DIR, conventionalDataDir, legacyDataDir, dbIn, hasDatabase, pick, resolve, ignoredNotice, electronProfileDir, samePath };
