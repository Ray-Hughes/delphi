// `vesra mem <verb>`: the memory API from the shell. JSON out, the same arguments
// as the MCP tools (the table is memory/api.js, shared with the server).
//
//   vesra mem remember "Use pnpm here" --type convention --anchor file_hash:package.json
//   vesra mem recall "pnpm" --mode keyword --limit 5
//   vesra mem forget <id> --yes
//
// Verbs go to the MCP server like every other command, so one process writes the
// bank. Flags are the argument names with dashes (--include-stale), or --json
// takes the whole argument object. Positionals fill the first arguments in order.
//
// A few verbs are never tools and never reach the server: `config`, `profile` and
// `redaction` read and change vesra.toml directly, from here only. This file is
// loaded under any Node, so it requires nothing that needs node:sqlite.

const { env: getEnv } = require("../env");
const api = require("./api");
const configs = require("./config");

const LOCAL = ["config", "profile", "redaction"];

class MemUsageError extends Error {}

const byVerb = new Map(api.VERBS.map((v) => [v.verb, v]));

/** "cache put" and "cache-put" are the same verb. */
function splitVerb(argv) {
  const [first, second, ...rest] = argv;
  if ((first === "cache" || first === "curation" || first === "footprint") && second && byVerb.has(`${first}-${second}`)) return [`${first}-${second}`, rest];
  return [first, argv.slice(1)];
}

function coerce(name, spec, raw) {
  const type = spec && spec.type;
  if (type === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new MemUsageError(`--${name} needs a number, not '${raw}'.`);
    return n;
  }
  if (type === "array" || type === "object") {
    try { return JSON.parse(raw); } catch { throw new MemUsageError(`${name} takes JSON, and '${raw}' is not.`); }
  }
  return raw;
}

/**
 * @returns {{args: object, yes: boolean, help: boolean}} the tool's arguments as the server expects them
 */
function parseVerbArgs(entry, argv) {
  const args = {};
  const positional = [];
  const anchors = [];
  const steps = [];
  let yes = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    if (word === "--") { positional.push(...argv.slice(i + 1)); break; }
    if (!word.startsWith("--") || word.length === 2) { positional.push(word); continue; }
    const eq = word.indexOf("=");
    const flag = eq > 0 ? word.slice(2, eq) : word.slice(2);
    const inline = eq > 0 ? word.slice(eq + 1) : undefined;
    const name = flag.replace(/-/g, "_");
    const take = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new MemUsageError(`--${flag} needs a value.`);
      return argv[++i];
    };
    if (name === "yes") { yes = true; continue; }
    if (name === "help") { help = true; continue; }
    if (name === "json") {
      let parsed;
      try { parsed = JSON.parse(take()); } catch { throw new MemUsageError("--json takes a JSON object."); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new MemUsageError("--json takes a JSON object.");
      Object.assign(args, parsed);
      continue;
    }
    if (name === "anchor" && entry.properties.anchors) {
      const text = take();
      const cut = text.indexOf(":");
      if (cut < 1) throw new MemUsageError("--anchor is kind:target, for example file_hash:src/db.js");
      anchors.push({ kind: text.slice(0, cut), target: text.slice(cut + 1) });
      continue;
    }
    if (name === "step" && entry.properties.steps) {
      const text = take();
      const cut = text.indexOf(":");
      if (cut < 1) throw new MemUsageError("--step is kind:target, for example edit_file:src/db.js");
      steps.push({ kind: text.slice(0, cut), target: text.slice(cut + 1) });
      continue;
    }
    const spec = entry.properties[name];
    if (!spec) throw new MemUsageError(`${entry.verb} has no argument --${flag}. Its arguments: ${Object.keys(entry.properties).join(", ") || "none"}.`);
    if (spec.type === "boolean") args[name] = inline === undefined ? true : inline !== "false";
    else args[name] = coerce(flag, spec, take());
  }
  if (anchors.length) args.anchors = [...(args.anchors || []), ...anchors];
  if (steps.length) args.steps = [...(args.steps || []), ...steps];
  if (positional.length > entry.positional.length) {
    throw new MemUsageError(`${entry.verb} takes ${entry.positional.length || "no"} positional argument${entry.positional.length === 1 ? "" : "s"}; quote text that has spaces.`);
  }
  entry.positional.forEach((name, i) => {
    if (positional[i] !== undefined) args[name] = coerce(name, entry.properties[name], positional[i]);
  });
  for (const name of entry.required || []) {
    if (args[name] === undefined) throw new MemUsageError(`${entry.verb} needs ${name} (--${name.replace(/_/g, "-")}${entry.positional.includes(name) ? " or as a positional argument" : ""}).`);
  }
  return { args, yes, help };
}

function helpText(verb) {
  if (verb && byVerb.has(verb)) {
    const e = byVerb.get(verb);
    const lines = [`vesra mem ${e.verb}${e.positional.map((p) => ` <${p}>`).join("")} [options]`, e.description, ""];
    for (const [name, spec] of Object.entries(e.properties)) {
      const need = (e.required || []).includes(name) ? " (required)" : "";
      lines.push(`  --${name.replace(/_/g, "-")} <${spec.type || "value"}>${need}  ${spec.description || ""}`);
    }
    if (e.properties.anchors) lines.push("  --anchor <kind:target>  Repeatable shorthand for anchors.");
    if (e.properties.steps) lines.push("  --step <kind:target>  Repeatable shorthand for steps.");
    lines.push("  --json '<object>'  The whole argument object as JSON.");
    if (e.verb === "forget" || e.verb === "footprint-forget") lines.push("  --yes  Confirms the deletion. Needed, and refused in an agent's session.");
    return lines.join("\n") + "\n";
  }
  const lines = ["vesra mem <verb>: the memory bank. JSON out; the same arguments as the MCP tools.", ""];
  for (const e of api.VERBS) lines.push(`  ${e.verb.padEnd(17)} ${e.tool}`);
  lines.push(
    "",
    "  config          Show the effective settings and what the profile locks.",
    "  profile <va_protected|standard> --confirm \"change profile to <name>\"",
    "  redaction <standard|strict> --confirm \"change redaction to <level>\"",
    "",
    "The profile and redaction level change here only, never through a tool. vesra mem help <verb> for a verb's arguments.",
    ""
  );
  return lines.join("\n");
}

function localConfig(bundleDir) {
  const fs = require("fs");
  const path = require("path");
  const file = configs.configFile(bundleDir);
  const raw = fs.existsSync(file) ? configs.parseToml(fs.readFileSync(file, "utf8")) : {};
  return configs.effective(raw);
}

function refuseAgent(what) {
  if (getEnv("AUTHOR_TYPE") === "agent") {
    throw new MemUsageError(`${what} is for a person to decide, and this is an agent's session. Nothing was changed.`);
  }
}

/**
 * @param {string[]} argv everything after `vesra mem`
 * @param {{connect: () => object, bundleDir: () => string, out: (text: string) => void, pretty?: boolean}} io
 * @returns {Promise<number>} the exit code
 */
async function run(argv, io) {
  if (!argv.length || argv[0] === "help" || argv[0] === "--help") {
    if (argv.includes("--json")) {
      io.out(JSON.stringify(api.VERBS.map((v) => ({ verb: v.verb, tool: v.tool, positional: v.positional, arguments: Object.keys(v.properties), required: v.required || [] })), null, 2) + "\n");
    } else {
      io.out(helpText(argv[1]));
    }
    return 0;
  }
  const [verb, rest] = splitVerb(argv);

  if (LOCAL.includes(verb)) {
    if (verb === "config") {
      const cfg = localConfig(io.bundleDir());
      io.out(JSON.stringify({ profile: cfg.profile, redaction: cfg.redaction, network: cfg.network, locked: cfg.locked, embedding: cfg.embedding, decay: cfg.decay, bundle: io.bundleDir() }, null, 2) + "\n");
      return 0;
    }
    refuseAgent(`Changing the ${verb}`);
    const admin = require("./admin");
    const at = rest.findIndex((w) => w === "--confirm" || w.startsWith("--confirm="));
    const confirmation = at < 0 ? undefined : rest[at].includes("=") ? rest[at].slice(rest[at].indexOf("=") + 1) : rest[at + 1];
    const value = rest.find((w, i) => !w.startsWith("--") && !(at >= 0 && i === at + 1 && !rest[at].includes("=")));
    if (!value) throw new MemUsageError(`${verb} needs the new value.`);
    const result = verb === "profile"
      ? admin.setProfile(io.bundleDir(), value, { confirmation })
      : admin.setRedactionLevel(io.bundleDir(), value, { confirmation });
    io.out(JSON.stringify(result, null, 2) + "\n");
    return 0;
  }

  const entry = byVerb.get(verb);
  if (!entry) throw new MemUsageError(`no memory verb '${verb}'. vesra mem help lists them.`);
  const { args, yes, help } = parseVerbArgs(entry, rest);
  if (help) { io.out(helpText(verb)); return 0; }

  if (entry.verb === "forget" || entry.verb === "footprint-forget") {
    refuseAgent("Forgetting");
    if (!yes) throw new MemUsageError(`${entry.verb} removes things for good. Add --yes to confirm.`);
    if (entry.verb === "forget" && args.item_id === undefined && args.filter === undefined) throw new MemUsageError("forget needs an item id or --filter.");
    args.approved_by_user = true;
  }

  const client = io.connect();
  try {
    await client.start();
    const result = await client.call(entry.tool, args);
    // Activation is read by a person or pasted into a prompt: the brief as text, unless detail is full.
    if (entry.verb === "activate" && io.text && args.detail !== "full" && result && typeof result.brief === "string") {
      io.out(`${result.brief}\n`);
      return 0;
    }
    io.out((io.pretty ? JSON.stringify(result, null, 2) : JSON.stringify(result)) + "\n");
    return 0;
  } finally {
    client.close();
  }
}

module.exports = { run, parseVerbArgs, helpText, MemUsageError, VERBS: api.VERBS };
