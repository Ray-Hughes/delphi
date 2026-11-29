/**
 * Where extensions live and what is switched on.
 *
 *   <dataDir>/extensions.json        the state: enabled, version, granted permissions
 *   <dataDir>/extension-data/<id>/   each extension's private data (ctx.storage)
 *   <extensionsDir>/<id>/<version>/  an installed package
 *
 * The extensions folder is %APPDATA%/Vesra/extensions on Windows and
 * ~/.vesra/extensions elsewhere. VESRA_EXTENSIONS_DIR overrides it, and so
 * does VESRA_DATA_DIR (to <dataDir>/extensions), so a test or a second data
 * folder never reaches into the real one.
 *
 * Every process (the app, the MCP server, the CLI) reads the same file, so a
 * toggle in one is seen by the others at their next read. Writes are by
 * replacement so a reader never sees half a file.
 */

const { env: getEnv } = require("../../env");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_LIBRARY_URL = "https://ray-hughes.github.io/vesra-extensions/registry.json";
const LEGACY_LIBRARY_URL = "https://ray-hughes.github.io/delphi-extensions/registry.json"; // legacy: delphi, remove in 2.2

// Ships with Vesra. Tasks is core and cannot be turned off.
const BUILTIN_DEFAULTS = {
  tasks: true, memory: false, worktrees: false, agent: false, github: false, planner: false, audit: false, "text-layer": false,
};
const CORE = new Set(["tasks"]);
// What an install that predates extensions already had. Seeded on first run so
// an upgrade does not take a feature away; also what the test runner turns on
// (VESRA_EXT_DEFAULTS=legacy) so the older tests keep seeing their tools.
const LEGACY_ON = ["memory", "worktrees", "agent", "planner", "audit"];

/** Resolves the folders. All arguments are injectable for tests. */
function resolveDirs({ env = process.env, platform = process.platform, home = os.homedir(), dataDir } = {}) {
  const data = dataDir || require("../../agent/locate").resolve({ env, platform, home }).dataDir;
  let extensionsDir;
  if (getEnv("EXTENSIONS_DIR", env)) extensionsDir = path.resolve(getEnv("EXTENSIONS_DIR", env));
  else if (getEnv("DATA_DIR", env) || dataDir) extensionsDir = path.join(data, "extensions");
  else if (platform === "win32") extensionsDir = path.join(data, "extensions"); // the data folder, which is still the Delphi one until the app has copied it
  else {
    extensionsDir = path.join(home, ".vesra", "extensions");
    const old = path.join(home, ".delphi", "extensions"); // legacy: delphi, remove in 2.2
    if (!fs.existsSync(extensionsDir) && fs.existsSync(old)) extensionsDir = old;
  }
  return {
    dataDir: data,
    extensionsDir,
    storageRoot: path.join(data, "extension-data"),
    stateFile: path.join(data, "extensions.json"),
    auditFile: path.join(data, "extensions-audit.jsonl"),
  };
}

function emptyState() {
  return { version: 1, vaMode: null, libraryUrl: null, seeded: null, extensions: {}, settings: {} };
}

function load(dirs) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(dirs.stateFile, "utf8")); } catch { return emptyState(); }
  if (!raw || typeof raw !== "object") return emptyState();
  return {
    ...emptyState(),
    ...raw,
    extensions: raw.extensions && typeof raw.extensions === "object" ? raw.extensions : {},
    settings: raw.settings && typeof raw.settings === "object" ? raw.settings : {},
  };
}

function save(dirs, state) {
  fs.mkdirSync(path.dirname(dirs.stateFile), { recursive: true });
  const tmp = `${dirs.stateFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  fs.renameSync(tmp, dirs.stateFile);
}

/** Reads, lets fn change the state, writes it back, returns fn's value. */
function mutate(dirs, fn) {
  const state = load(dirs);
  const out = fn(state);
  save(dirs, state);
  return out;
}

/**
 * On the first run only: an existing database means an upgrade, so the features
 * it already had stay on. A fresh install gets the spec's defaults. Call this
 * before anything creates the database, or every install looks like an upgrade.
 */
function seed(dirs, { dbPath } = {}) {
  if (fs.existsSync(dirs.stateFile)) return false;
  const existing = dbPath ? fs.existsSync(dbPath) : false;
  const state = emptyState();
  state.seeded = existing ? "upgrade" : "fresh";
  if (existing) for (const id of LEGACY_ON) state.extensions[id] = { enabled: true };
  try { save(dirs, state); } catch { /* read-only data folder: defaults apply */ }
  return true;
}

/** Whether a built-in is on, before any dependency or VA rule is applied. */
function builtinEnabled(state, id, env = process.env) {
  const entry = state.extensions[id];
  if (entry && typeof entry.enabled === "boolean") return CORE.has(id) ? true : entry.enabled;
  if (getEnv("EXT_DEFAULTS", env) === "legacy" && LEGACY_ON.includes(id)) return true;
  return Boolean(BUILTIN_DEFAULTS[id]);
}

/**
 * Whether this machine is on the VA network. An explicit answer in the state
 * wins, then VESRA_VA_MODE, then what `vesra setup` wrote to the memory
 * bundle's config (profile = "va_protected"), which is the one place the first
 * setup question is recorded.
 */
function vaMode(dirs, state = load(dirs), env = process.env) {
  if (typeof state.vaMode === "boolean") return state.vaMode;
  if (getEnv("VA_MODE", env) === "1") return true;
  if (getEnv("VA_MODE", env) === "0") return false;
  try {
    const bundle = getEnv("MEMORY_DIR", env) ? path.resolve(getEnv("MEMORY_DIR", env)) : path.join(dirs.dataDir, "memory");
    const toml = fs.readFileSync(require("../../memory/config").configFile(bundle), "utf8");
    return /^\s*profile\s*=\s*["']va_protected["']/m.test(toml);
  } catch {
    return false;
  }
}

function libraryUrl(state, env = process.env) {
  const url = getEnv("LIBRARY_URL", env) || state.libraryUrl || DEFAULT_LIBRARY_URL;
  // The old default is not a custom choice: it follows the default when the library moves.
  return url === LEGACY_LIBRARY_URL ? DEFAULT_LIBRARY_URL : url;
}

/** Appends one line to the extension audit log. Never throws: auditing must not break the thing audited. */
function appendAudit(dirs, entry) {
  try {
    fs.mkdirSync(path.dirname(dirs.auditFile), { recursive: true });
    fs.appendFileSync(dirs.auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    return true;
  } catch {
    return false;
  }
}

function readAudit(dirs, limit = 200) {
  try {
    const lines = fs.readFileSync(dirs.auditFile, "utf8").split("\n").filter(Boolean);
    return lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

module.exports = {
  DEFAULT_LIBRARY_URL, LEGACY_LIBRARY_URL, BUILTIN_DEFAULTS, CORE, LEGACY_ON,
  resolveDirs, load, save, mutate, seed, builtinEnabled, vaMode, libraryUrl, appendAudit, readAudit,
};
