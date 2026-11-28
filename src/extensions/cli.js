/**
 * delphi ext: the extension commands, and the dispatch of CLI subcommands that
 * running extensions register.
 *
 * Kept out of bin/delphi so the command line's file stays about Sheets. Nothing
 * here starts an installed extension's process: the command line changes state
 * (extensions.json) and the running app or MCP server notices and reconciles.
 */
const readline = require("node:readline");
const { createHost } = require("./index");
const state = require("./state");

const USAGE = [
  "delphi ext list                        what is installed and what is on",
  "delphi ext search [text]               browse the library",
  "delphi ext install <id|./file.tgz>     install from the library or a local package",
  "         [--sha256 <hex>] [--yes] [--with-requires]",
  "delphi ext enable <id> [--with-requires] [--yes]",
  "delphi ext disable <id> [--cascade]",
  "delphi ext update [id] [--yes]         update one extension, or all library-installed ones",
  "delphi ext rollback <id>               go back to the version before the last update",
  "delphi ext remove <id> [--keep-data]   uninstall",
  "delphi ext library [url|--reset]       show or set the library address",
  "",
  "--json prints machine-readable output. --yes accepts the permissions shown.",
  "",
].join("\n");

function parse(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--sha256") flags.sha256 = args[++i];
    else if (a === "--version") flags.version = args[++i];
    else if (a.startsWith("--")) flags[a.slice(2)] = true;
    else positional.push(a);
  }
  return { flags, positional };
}

function table(rows, columns) {
  const widths = columns.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)));
  const line = (get) => columns.map((c, i) => String(get(c)).padEnd(widths[i])).join("  ").trimEnd();
  return [line((c) => c.toUpperCase()), ...rows.map((r) => line((c) => r[c] ?? ""))].join("\n") + "\n";
}

async function ask(question) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(/^y(es)?$/i.test(a.trim())); }));
}

/** Builds the host the way every entry point does: seeded first, nothing activated. */
function openHost({ env = process.env, dbPath, dirs, fetchImpl } = {}) {
  const resolved = dirs || state.resolveDirs({ env });
  state.seed(resolved, { dbPath });
  return createHost({ dirs: resolved, env, fetchImpl });
}

function makeConfirm(flags, io) {
  return async (summary) => {
    io.err(`\n${summary.name} ${summary.version} by ${summary.author} wants to:\n`);
    for (const p of summary.permissions) io.err(`  - ${p.description || p.permission}\n`);
    if (!summary.permissions.length) io.err("  (no permissions)\n");
    if (summary.checksumVerified) io.err(`SHA-256 verified: ${summary.sha256}\n`);
    else io.err(`SHA-256 (not checked against a published value): ${summary.sha256}\n`);
    if (flags.yes) return true;
    return ask("Install it? [y/N] ");
  };
}

/**
 * Runs `delphi ext ...`. Returns the exit code. `io` is { out, err } for tests.
 */
async function runExt(args, { io, env = process.env, dbPath, dirs, fetchImpl, confirm } = {}) {
  io = io || { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) };
  const [verb, ...rest] = args;
  if (!verb || verb === "help" || verb === "--help") { io.out(USAGE); return 0; }
  const { flags, positional } = parse(rest);
  const { host, installer } = openHost({ env, dbPath, dirs, fetchImpl });
  const json = (value) => io.out(JSON.stringify(value, null, 2) + "\n");
  const ok = (message, value) => { if (flags.json) json(value ?? { ok: true }); else io.out(message + "\n"); return 0; };
  const ask_ = confirm || makeConfirm(flags, io);
  try {
    switch (verb) {
      case "list": {
        const rows = host.list();
        if (flags.json) { json(rows); return 0; }
        io.out(table(rows.map((e) => ({
          id: e.id, name: e.name, version: e.version, kind: e.kind,
          state: e.autoDisabled ? "off (crashed)" : e.forcedOn ? "on (VA)" : e.enabled ? (e.status === "blocked" || e.status === "incompatible" ? e.status : "on") : "off",
        })), ["id", "name", "version", "kind", "state"]));
        return 0;
      }
      case "search": {
        const rows = await installer.browse({ search: positional.join(" ") });
        if (flags.json) { json(rows); return 0; }
        if (!rows.length) { io.out("Nothing in the library matches.\n"); return 0; }
        io.out(table(rows.map((e) => ({ id: e.id, latest: e.latest, installed: e.installed || "", description: e.description })), ["id", "latest", "installed", "description"]));
        return 0;
      }
      case "install": {
        const target = positional[0];
        if (!target) throw new Error("Say what to install: an id from the library or a path to a .tgz.");
        const local = /[\\/]|\.tgz$|\.tar\.gz$/i.test(target);
        const result = await installer.install(local ? { file: target, sha256: flags.sha256 } : { id: target, version: flags.version }, {
          confirm: ask_, enableRequires: Boolean(flags["with-requires"]), actor: "cli",
        });
        return ok(`Installed ${result.id} ${result.version} and switched it on.`, result);
      }
      case "enable": {
        if (!positional[0]) throw new Error("Say which extension to enable.");
        host.enable(positional[0], { enableRequires: Boolean(flags["with-requires"]), actor: "cli" });
        return ok(`${positional[0]} is on.`);
      }
      case "disable": {
        if (!positional[0]) throw new Error("Say which extension to disable.");
        host.disable(positional[0], { cascade: Boolean(flags.cascade), actor: "cli" });
        return ok(`${positional[0]} is off.`);
      }
      case "update": {
        const ids = positional[0] ? [positional[0]] : host.list().filter((e) => e.kind === "installed" && e.source && e.source !== "local").map((e) => e.id);
        const results = [];
        for (const id of ids) {
          const r = await installer.update(id, { confirm: ask_, actor: "cli" });
          results.push(r);
          if (!flags.json) io.out(r.upToDate ? `${id} is up to date (${r.version}).\n` : `${id} updated to ${r.version}.\n`);
        }
        if (flags.json) json(results);
        else if (!ids.length) io.out("No library extensions are installed.\n");
        return 0;
      }
      case "rollback": {
        if (!positional[0]) throw new Error("Say which extension to roll back.");
        installer.rollback(positional[0], { actor: "cli" });
        return ok(`${positional[0]} is back on its previous version.`);
      }
      case "remove": {
        if (!positional[0]) throw new Error("Say which extension to remove.");
        installer.remove(positional[0], { keepData: Boolean(flags["keep-data"]), cascade: Boolean(flags.cascade), actor: "cli" });
        return ok(`${positional[0]} was removed${flags["keep-data"] ? ", and its data kept" : ""}.`);
      }
      case "library": {
        if (flags.reset) host.setLibraryUrl(null);
        else if (positional[0]) host.setLibraryUrl(positional[0]);
        return ok(host.libraryUrl(), { url: host.libraryUrl() });
      }
      default:
        io.err(`delphi ext: no command '${verb}'.\n\n${USAGE}`);
        return 1;
    }
  } catch (error) {
    io.err(`delphi: ${error.message}\n`);
    return 1;
  }
}

/**
 * The commands built-ins own, for refusing one whose extension is off. Returns
 * the sentence to print, or null when the command may run.
 */
function gate(command, host) {
  const owner = host.cliOwners().get(command);
  if (!owner || host.isEnabled(owner)) return null;
  return `delphi: ${command} is part of the ${owner} extension, which is off. Turn it on with: delphi ext enable ${owner}\n`;
}

/**
 * Runs a CLI subcommand an extension registered. Returns the exit code, or
 * null when no enabled extension has one by that name.
 */
async function runExtensionCommand(name, args, host) {
  const declared = host.contributions().cli.find((c) => c.name === name && host.record(c.extension).kind === "installed");
  if (!declared) return null;
  await host.reconcile();
  try {
    const out = await host.runCli(name, args);
    if (typeof out === "string") process.stdout.write(out.endsWith("\n") ? out : out + "\n");
    else if (out !== undefined && out !== null) process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    return 0;
  } catch (error) {
    process.stderr.write(`delphi: ${error.message}\n`);
    return 1;
  } finally {
    await host.shutdown().catch(() => {});
  }
}

module.exports = { runExt, openHost, gate, runExtensionCommand, USAGE };
