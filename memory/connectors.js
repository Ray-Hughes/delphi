// What setup writes into other programs' files, and how it does that without
// hurting anything already there.
//
//   MCP registrations   a JSON file with a "servers" or "mcpServers" object. Only the
//                       `vesra` entry is added or updated; every other key is kept,
//                       and the original is copied aside before the first change.
//   Marked sections     a block between two comment markers in a Markdown file. Only
//                       the text between the markers is ever replaced.
//   Owned files         a file Vesra created whole (the curator agent), recognised
//                       by its marker. A file of that name without the marker is
//                       somebody else's and is left alone.
//
// Nothing here needs node:sqlite, so setup runs under any Node. Every location comes
// from a context object, so the tests point all of it at a temporary folder.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SECTION_VERSION = 2;
const ENTRY_NAME = "vesra";
// A section or file written by Delphi before 2.0 carries the old marker; it is found and rewritten in place.
const BEGIN_RE = /<!-- (?:vesra|delphi):memory-bank:begin v(\d+) -->/g; // legacy: delphi, remove in 2.2
const END_MARK = "<!-- vesra:memory-bank:end -->";
const END_RE = /<!-- (?:vesra|delphi):memory-bank:end -->/g; // legacy: delphi, remove in 2.2
const OWNED_RE = /<!-- (?:vesra|delphi):memory-bank:agent v(\d+) -->/; // legacy: delphi, remove in 2.2
const CONNECTORS_DIR = path.resolve(__dirname, "..", "connectors");

function gitTop(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch { return null; }
}

function findOnPath(name, env) {
  const exts = process.platform === "win32" ? (env.PATHEXT || ".EXE;.CMD").split(";") : [""];
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch {}
    }
  }
  return null;
}

/**
 * Everything setup needs to know about where it is, in one object.
 * Giving `home` makes every per-user folder come from it, never from the real
 * environment, which is what keeps a test away from the person's own config.
 */
function resolveContext(o = {}) {
  const env = o.env || process.env;
  const platform = o.platform || process.platform;
  const pinned = Boolean(o.home);
  const home = o.home || env.USERPROFILE || env.HOME || os.homedir();
  const fromEnv = (name) => (pinned ? undefined : env[name]);
  const appData = o.appData || fromEnv("APPDATA") ||
    (platform === "win32" ? path.join(home, "AppData", "Roaming")
      : platform === "darwin" ? path.join(home, "Library", "Application Support")
        : fromEnv("XDG_CONFIG_HOME") || path.join(home, ".config"));
  const localAppData = o.localAppData || fromEnv("LOCALAPPDATA") || path.join(home, "AppData", "Local");
  const cwd = path.resolve(o.cwd || process.cwd());
  const dataDir = o.dataDir || require("../agent/locate").resolve({ env: pinned ? {} : env }).dataDir;
  const copilotHome = o.copilotHome || fromEnv("COPILOT_HOME") || path.join(home, ".copilot");
  return {
    env, platform, home, appData, localAppData, copilotHome, cwd, dataDir,
    repo: "repo" in o ? o.repo : gitTop(cwd),
    nodePath: o.nodePath || null,
    serverPath: o.serverPath || null,
    probeEncryption: o.probeEncryption !== false,
    now: o.now || (() => new Date()),
  };
}

const vscodeUserDir = (ctx) => path.join(ctx.appData, "Code", "User");

function installedServers(ctx) {
  if (ctx.platform === "win32") return [path.join(ctx.localAppData, "Programs", "Vesra", "resources", "agent", "mcp_server.js")];
  if (ctx.platform === "darwin") {
    return ["/Applications/Vesra.app/Contents/Resources/agent/mcp_server.js", path.join(ctx.home, "Applications", "Vesra.app", "Contents", "Resources", "agent", "mcp_server.js")];
  }
  return [path.join(ctx.home, ".local", "share", "vesra", "resources", "agent", "mcp_server.js")];
}

/** The installed copy when there is one, because that is what keeps working after the checkout moves. */
function resolveServer(ctx) {
  if (ctx.serverPath) return { path: ctx.serverPath, kind: "override" };
  for (const candidate of installedServers(ctx)) if (fs.existsSync(candidate)) return { path: candidate, kind: "installed" };
  return { path: path.resolve(__dirname, "..", "agent", "mcp_server.js"), kind: "checkout" };
}

function resolveNode(ctx) {
  if (ctx.nodePath) return { command: ctx.nodePath, env: {} };
  const onPath = findOnPath("node", ctx.env);
  if (onPath) return { command: onPath, env: {} };
  const packagedExe = ctx.platform === "win32" ? path.join(ctx.localAppData, "Programs", "Vesra", "Vesra.exe") : null;
  if (packagedExe && fs.existsSync(packagedExe)) return { command: packagedExe, env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { command: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
}

/** The `vesra` entry as an editor launches it: a Node and the server, nothing resolved later. */
function serverEntry(ctx, { actor, memoryDir }) {
  const server = resolveServer(ctx);
  const node = resolveNode(ctx);
  return {
    type: "stdio",
    command: node.command,
    args: [server.path],
    env: { VESRA_ACTOR: actor, ...node.env, ...(memoryDir ? { VESRA_MEMORY_DIR: memoryDir } : {}) },
  };
}

// Variables Vesra sets on its own entry; anything else a person added is theirs.
const OWNED_ENV = ["VESRA_ACTOR", "VESRA_MEMORY_DIR", "ELECTRON_RUN_AS_NODE"];

// --- JSON with comments ----------------------------------------------------------

function stripJsonc(text) {
  let out = "";
  let i = 0;
  let comments = false;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      comments = true;
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      comments = true;
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return { text: out.replace(/,(\s*[}\]])/g, "$1"), comments };
}

function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return { exists: false, data: {}, raw: "" };
    return { exists: true, error: error.message };
  }
  const body = raw.replace(/^\uFEFF/, "");
  if (!body.trim()) return { exists: true, data: {}, raw };
  try {
    const { text, comments } = stripJsonc(body);
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return { exists: true, error: "the file is not a JSON object" };
    return { exists: true, data, raw, comments };
  } catch (error) {
    return { exists: true, error: `not valid JSON (${error.message})` };
  }
}

function backup(file, ctx) {
  const stamp = ctx.now().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  let target = `${file}.vesra-backup-${stamp}`;
  for (let n = 2; fs.existsSync(target); n++) target = `${file}.vesra-backup-${stamp}-${n}`;
  fs.copyFileSync(file, target);
  return target;
}

function writeText(file, text, ctx) {
  const existed = fs.existsSync(file);
  const kept = existed ? backup(file, ctx) : null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return kept;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What is registered under `vesra` in a file, and whether it is the entry setup would write. */
function inspectEntry(file, key, wanted) {
  const read = readJson(file);
  if (read.error) return { state: "unreadable", file, error: read.error };
  if (!read.exists) return { state: "missing", file, reason: "the file does not exist yet" };
  const entry = read.data[key] && read.data[key][ENTRY_NAME];
  if (!entry) return { state: "missing", file, reason: `no ${ENTRY_NAME} entry` };
  const problems = [];
  if (entry.command !== wanted.command) problems.push(`runs ${entry.command}, expected ${wanted.command}`);
  if (!same(entry.args, wanted.args)) problems.push(`server is ${(entry.args || [])[0]}, expected ${wanted.args[0]}`);
  for (const k of OWNED_ENV) {
    const have = (entry.env || {})[k];
    const want = wanted.env[k];
    if (have !== want) problems.push(want === undefined ? `${k} should not be set` : `${k} is ${have === undefined ? "unset" : have}, expected ${want}`);
  }
  if (entry.command && path.isAbsolute(entry.command) && !fs.existsSync(entry.command)) problems.push(`${entry.command} no longer exists`);
  const server = (entry.args || [])[0];
  if (server && path.isAbsolute(String(server)) && !fs.existsSync(server)) problems.push(`${server} no longer exists`);
  return problems.length ? { state: "outdated", file, problems, entry } : { state: "ok", file, entry };
}

/** Adds or updates the vesra entry in `file`, keeping everything else. */
function mergeEntry(file, key, wanted, ctx, { dryRun = false } = {}) {
  const read = readJson(file);
  if (read.error) return { action: "refused", file, reason: `${file} ${read.error}; it was not changed` };
  const data = read.data;
  const servers = data[key] && typeof data[key] === "object" && !Array.isArray(data[key]) ? data[key] : {};
  const old = servers[ENTRY_NAME];
  const keptEnv = Object.fromEntries(Object.entries((old && old.env) || {}).filter(([k]) => !OWNED_ENV.includes(k)));
  const entry = { ...(old || {}), ...wanted, env: { ...keptEnv, ...wanted.env } };
  if (old && same(old, entry)) return { action: "unchanged", file };
  const action = !read.exists ? "created" : old ? "updated" : "added";
  if (dryRun) return { action, file, dry_run: true };
  const next = { ...data, [key]: { ...servers, [ENTRY_NAME]: entry } };
  const kept = writeText(file, JSON.stringify(next, null, 2) + "\n", ctx);
  const result = { action, file };
  if (kept) result.backup = kept;
  if (read.comments) result.note = "the file had comments, which JSON output does not keep; the backup has them";
  return result;
}

// --- Marked sections ---------------------------------------------------------------

const eolOf = (text) => ((text.match(/\r\n/g) || []).length > (text.match(/(?<!\r)\n/g) || []).length ? "\r\n" : "\n");
const norm = (text) => text.replace(/\r\n/g, "\n");

function renderSection(body) {
  return `<!-- vesra:memory-bank:begin v${SECTION_VERSION} -->\n${norm(body).trim()}\n${END_MARK}`;
}

function findSection(text) {
  const begins = [...text.matchAll(BEGIN_RE)];
  const ends = [...text.matchAll(END_RE)];
  if (!begins.length && !ends.length) return { found: false };
  if (begins.length !== 1 || ends.length !== 1 || ends[0].index < begins[0].index) return { found: true, damaged: true };
  return { found: true, start: begins[0].index, end: ends[0].index + ends[0][0].length, version: Number(begins[0][1]) };
}

function sectionState(file, body) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    return error.code === "ENOENT" ? { state: "missing", file, reason: "the file does not exist yet" } : { state: "unreadable", file, error: error.message };
  }
  const at = findSection(norm(text));
  if (!at.found) return { state: "missing", file, reason: "no Vesra section" };
  if (at.damaged) return { state: "damaged", file, reason: "the Vesra markers are unpaired or repeated" };
  const current = norm(text).slice(at.start, at.end) === renderSection(body);
  if (current) return { state: "current", file, version: at.version };
  return { state: "outdated", file, version: at.version, reason: at.version < SECTION_VERSION ? `section is version ${at.version}, current is ${SECTION_VERSION}` : "section text differs from what setup would write" };
}

function applySection(file, body, ctx, { dryRun = false } = {}) {
  const state = sectionState(file, body);
  if (state.state === "current") return { action: "unchanged", file };
  if (state.state === "damaged" || state.state === "unreadable") return { action: "refused", file, reason: state.reason || state.error };
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch {}
  const eol = eolOf(text);
  const unix = norm(text);
  const block = renderSection(body);
  let next;
  if (state.state === "missing") next = unix.trim() ? `${unix.replace(/\s*$/, "")}\n\n${block}\n` : `${block}\n`;
  else {
    const at = findSection(unix);
    next = unix.slice(0, at.start) + block + unix.slice(at.end);
  }
  const action = text ? (state.state === "missing" ? "added" : "updated") : "created";
  if (dryRun) return { action, file, dry_run: true };
  const kept = writeText(file, next.replace(/\n/g, eol), ctx);
  return kept ? { action, file, backup: kept } : { action, file };
}

// --- Owned files -------------------------------------------------------------------

function ownedState(file, content) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    return error.code === "ENOENT" ? { state: "missing", file, reason: "the file does not exist yet" } : { state: "unreadable", file, error: error.message };
  }
  if (!OWNED_RE.test(text)) return { state: "foreign", file, reason: "a file with this name exists that Vesra did not write" };
  return norm(text) === norm(content) ? { state: "current", file } : { state: "outdated", file, reason: "the curator agent text is out of date" };
}

function applyOwned(file, content, ctx, { dryRun = false } = {}) {
  const state = ownedState(file, content);
  if (state.state === "current") return { action: "unchanged", file };
  if (state.state === "foreign" || state.state === "unreadable") return { action: "refused", file, reason: state.reason || state.error };
  const action = state.state === "missing" ? "created" : "updated";
  if (dryRun) return { action, file, dry_run: true };
  const kept = writeText(file, content, ctx);
  return kept ? { action, file, backup: kept } : { action, file };
}

// --- Connector folders -------------------------------------------------------------

/** connectors/<agent>/connector.json plus its templates. A new agent is a new folder. */
function loadConnectors(dir = CONNECTORS_DIR) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, "connector.json");
    if (!fs.existsSync(file)) continue;
    const spec = JSON.parse(fs.readFileSync(file, "utf8"));
    out.push({ ...spec, agent: spec.agent || entry.name, dir: path.join(dir, entry.name) });
  }
  return out;
}

function expand(template, ctx, extra = {}) {
  const vars = { home: ctx.home, appdata: ctx.appData, vscodeUser: vscodeUserDir(ctx), copilotHome: ctx.copilotHome, repo: ctx.repo, ...extra };
  let missing = false;
  const text = String(template).replace(/\{(\w+)\}/g, (m, name) => {
    if (vars[name] === null || vars[name] === undefined) { missing = true; return m; }
    return vars[name];
  });
  return missing ? null : path.normalize(text);
}

module.exports = {
  SECTION_VERSION, ENTRY_NAME, OWNED_ENV, CONNECTORS_DIR,
  resolveContext, resolveServer, resolveNode, serverEntry, vscodeUserDir, installedServers,
  readJson, inspectEntry, mergeEntry,
  sectionState, applySection, renderSection, ownedState, applyOwned,
  loadConnectors, expand, findOnPath,
};
