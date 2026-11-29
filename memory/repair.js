/**
 * Moves an IDE's `delphi` MCP server entry to `vesra`.
 *
 * Before 2.0 the server was registered under the name delphi in each editor's
 * config. Left alone, those entries keep working until the old install is
 * removed, then break with no message. This renames them in place.
 *
 * The files: VS Code (user and the current repo), Visual Studio, Claude Code
 * (user level and per project), Claude Desktop and the Copilot CLI. Each is
 * read as JSON with comments, changed only where a `delphi` entry is, and
 * written back once with the original kept beside it as <file>.bak (the first
 * backup is never overwritten). Running it again changes nothing and writes
 * nothing, which is also what lets it run on every first launch and every
 * `vesra setup`.
 *
 * What is kept: everything a person added to the entry, including extra env.
 * What changes: the name, DELPHI_* variables becoming VESRA_*, and a path into
 * an installed Delphi, which would stop working the day it is uninstalled,
 * becoming the installed Vesra when there is one.
 */

const fs = require("fs");
const path = require("path");
const conn = require("./connectors");

const OLD_NAME = "delphi"; // legacy: delphi, remove in 2.2
const NEW_NAME = conn.ENTRY_NAME;
const OLD_PREFIX = "DELPHI_"; // legacy: delphi, remove in 2.2

function targets(ctx) {
  const out = [];
  for (const c of conn.loadConnectors()) {
    for (const t of c.mcp || []) {
      const file = conn.expand(t.file, ctx);
      if (file) out.push({ id: t.id, ide: t.ide, label: t.label, file, keys: [t.key], perProject: t.id === "claude-user" });
    }
  }
  const desktop = conn.expand("{appdata}/Claude/claude_desktop_config.json", ctx);
  out.push({ id: "claude-desktop", ide: "Claude Desktop", label: "Claude Desktop config", file: desktop, keys: ["mcpServers"] });
  return out;
}

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

/** True when a path or command points into an installed Delphi rather than a checkout. */
const intoDelphiInstall = (p) => typeof p === "string" && /[\\/]Programs[\\/]Delphi[\\/]|[\\/]Delphi\.app[\\/]|[\\/]Delphi[\\/]Delphi\.exe$|[\\/]\.local[\\/]share[\\/]delphi[\\/]/i.test(p); // legacy: delphi, remove in 2.2

function renamedEntry(old, ctx) {
  const next = { ...old };
  if (isObject(old.env)) {
    next.env = {};
    for (const [k, v] of Object.entries(old.env)) {
      const renamed = k.startsWith(OLD_PREFIX) ? "VESRA_" + k.slice(OLD_PREFIX.length) : k;
      if (!(renamed in next.env) || renamed === k) next.env[renamed] = v;
    }
  }
  if (Array.isArray(old.args) && intoDelphiInstall(old.args[0])) {
    const server = conn.resolveServer(ctx);
    if (server.kind !== "checkout") next.args = [server.path, ...old.args.slice(1)];
  }
  if (intoDelphiInstall(old.command)) {
    const node = conn.resolveNode(ctx);
    if (!intoDelphiInstall(node.command) && fs.existsSync(node.command)) {
      next.command = node.command;
      next.env = { ...(next.env || {}), ...node.env };
    }
  }
  return next;
}

/** Renames in one servers object; returns a new object with the entry in the old one's position, or null when there is nothing to do. */
function renameIn(servers, ctx) {
  if (!isObject(servers) || !(OLD_NAME in servers)) return null;
  const out = {};
  for (const [name, value] of Object.entries(servers)) {
    if (name === OLD_NAME) {
      if (!(NEW_NAME in servers)) out[NEW_NAME] = isObject(value) ? renamedEntry(value, ctx) : value;
    } else out[name] = value;
  }
  return out;
}

function backupPath(file, ctx) {
  if (!fs.existsSync(file + ".bak")) return file + ".bak";
  const stamp = ctx.now().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  let target = `${file}.bak-${stamp}`;
  for (let n = 2; fs.existsSync(target); n++) target = `${file}.bak-${stamp}-${n}`;
  return target;
}

function repairFile(target, ctx, { dryRun = false } = {}) {
  const { file, keys } = target;
  const base = { id: target.id, ide: target.ide, file };
  if (!file) return { ...base, action: "skipped", reason: "no location here" };
  const read = conn.readJson(file);
  if (!read.exists) return { ...base, action: "absent" };
  if (read.error) return { ...base, action: "refused", reason: `${file} ${read.error}; it was not changed` };

  const data = read.data;
  let changed = 0;
  const fix = (holder, key) => {
    const next = renameIn(holder[key], ctx);
    if (next) { holder[key] = next; changed++; }
  };
  for (const key of keys) if (key in data) fix(data, key);
  if (target.perProject && isObject(data.projects)) {
    for (const project of Object.values(data.projects)) if (isObject(project) && "mcpServers" in project) fix(project, "mcpServers");
  }
  if (!changed) return { ...base, action: "unchanged" };
  if (dryRun) return { ...base, action: "repaired", dry_run: true, entries: changed };

  const backup = backupPath(file, ctx);
  fs.copyFileSync(file, backup);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  const result = { ...base, action: "repaired", entries: changed, backup };
  if (read.comments) result.note = "the file had comments, which JSON output does not keep; the .bak has them";
  return result;
}

/** A curator agent file Delphi wrote is set aside, because setup writes its Vesra replacement beside it. */
function retireCurators(ctx, { dryRun = false } = {}) {
  const out = [];
  const spots = [conn.expand("{repo}/.github/agents/delphi-curator.agent.md", ctx), conn.expand("{vscodeUser}/prompts/delphi-curator.agent.md", ctx)]; // legacy: delphi, remove in 2.2
  for (const file of spots) {
    if (!file || !fs.existsSync(file)) continue;
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    if (!/<!-- delphi:memory-bank:agent v\d+ -->/.test(text)) continue; // legacy: delphi, remove in 2.2
    if (dryRun) { out.push({ id: "curator", file, action: "repaired", dry_run: true }); continue; }
    const backup = backupPath(file, ctx);
    fs.renameSync(file, backup);
    out.push({ id: "curator", file, action: "repaired", backup });
  }
  return out;
}

/**
 * @param {object} ctx from connectors.resolveContext
 * @returns {{ok: boolean, changed: object[], unchanged: object[], refused: object[], results: object[]}}
 */
function repairAll(ctx, options = {}) {
  const results = targets(ctx).map((t) => repairFile(t, ctx, options));
  results.push(...retireCurators(ctx, options));
  return {
    ok: !results.some((r) => r.action === "refused"),
    dry_run: Boolean(options.dryRun),
    changed: results.filter((r) => r.action === "repaired"),
    unchanged: results.filter((r) => r.action === "unchanged"),
    refused: results.filter((r) => r.action === "refused"),
    results,
  };
}

module.exports = { repairAll, repairFile, targets, renamedEntry };
