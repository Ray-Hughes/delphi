// vesra.toml: the bundle's settings, a small TOML reader, and what the network
// profile locks.
//
// Only the TOML this file needs is read: [tables] and [a.b] tables, strings,
// numbers, booleans and flat arrays, with # comments. No new dependency, and a
// line it cannot read is an error that names the line rather than a silent skip,
// because a security setting that is quietly ignored is worse than a refusal.
//
// The settings are read from disk, never taken from a call. The profile and the
// redaction level are deliberately not arguments of anything in the memory API:
// the only code that writes them is memory/admin.js, which the command line uses
// and the MCP server must never require. No requires beyond fs and path.

const fs = require("fs");
const path = require("path");

const CONFIG_FILE = "vesra.toml";
/** The bundle's config: vesra.toml, or the delphi.toml a bundle from before 2.0 still has. */
const configFile = (dir) => require("../agent/locate").pick(dir, CONFIG_FILE, "delphi.toml"); // legacy: delphi, remove in 2.2
const PROFILES = ["va_protected", "standard"];
const REDACTION_LEVELS = ["standard", "strict"];
// Providers that cannot make a network call. Anything else is only allowed
// outside the VA protected profile, and only when the caller supplies it.
const OFFLINE_EMBEDDERS = ["none", "lexical"];

const DEFAULTS = {
  // The strictest profile when nothing was chosen: forgetting to configure
  // refuses a risky write, where the other way round would store it.
  profile: "va_protected",
  redaction: { level: "strict", internal: true },
  embedding: { provider: "none", model: "", dims: 0 },
  dedupe: { threshold: 0.92 },
  recall: { half_life_days: 90 },
  // Confidence halves for every half_life_days since a memory was last confirmed
  // (written, verified, or used); under stale_below it comes back flagged stale.
  decay: { half_life_days: 365, stale_below: 0.25 },
  weights: { semantic: 0.55, keyword: 0.15, recency: 0.10, confidence: 0.10, feedback: 0.10 },
  curation: { queue_entity_extraction: true, mode: "none", consolidation: "session_start" },
  consolidate: {
    interval_hours: 24, unused_after_days: 30, decay_factor: 0.95, confidence_floor: 0.4,
    episode_chain: 5, near_jaccard: 0.8,
  },
  // Weights are tuned from the feedback log within [0.5x, 2x] of the defaults, a step at a time.
  tune: { enabled: true, min_positive: 10, min_negative: 5, max_step: 0.05 },
  cache: { ttl_seconds: 3600 },
  // A footprint's wear halves for every half_life_days since it was last walked.
  // Under faded_below the path is faded and under overgrown_below it is overgrown.
  footprints: { half_life_days: 60, faded_below: 0.35, overgrown_below: 0.1 },
  // enabled is forced on by va_protected. retention_days 0 means the profile's
  // default (365 days VA, 90 standard). recall also logs recall and context calls.
  audit: { enabled: false, recall: false, retention_days: 0 },
};

// Weights the server tunes live here, not in vesra.toml, so the server never
// rewrites the file a person edits.
const TUNING_FILE = "tuning.json";

function readTuning(dir) {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(dir, TUNING_FILE), "utf8"));
    return t && typeof t === "object" ? t : {};
  } catch { return {}; }
}

function writeTuning(dir, tuning) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, TUNING_FILE), JSON.stringify(tuning, null, 2) + "\n");
}

function parseValue(raw, lineNo) {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^[+-]?\d+$/.test(v)) return parseInt(v, 10);
  if (/^[+-]?\d*\.\d+$/.test(v)) return parseFloat(v);
  let m = v.match(/^"((?:[^"\\]|\\.)*)"$/);
  if (m) return m[1].replace(/\\(["\\nt])/g, (_, c) => ({ n: "\n", t: "\t" }[c] || c));
  m = v.match(/^'([^']*)'$/);
  if (m) return m[1];
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((p) => p.trim()).filter(Boolean).map((p) => parseValue(p, lineNo));
  }
  throw new Error(`vesra.toml line ${lineNo}: cannot read the value ${JSON.stringify(v)}`);
}

/** Drops a trailing comment, leaving a # inside a quoted string alone. */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote && line[i - 1] !== "\\") quote = null; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

function parseToml(textIn) {
  const out = {};
  let table = out;
  String(textIn).split(/\r?\n/).forEach((original, i) => {
    const line = stripComment(original).trim();
    if (!line) return;
    const head = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (head) {
      table = out;
      for (const part of head[1].split(".")) {
        if (typeof table[part] !== "object" || table[part] === null || Array.isArray(table[part])) table[part] = {};
        table = table[part];
      }
      return;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) throw new Error(`vesra.toml line ${i + 1}: cannot read ${JSON.stringify(original.trim())}`);
    table[kv[1]] = parseValue(kv[2], i + 1);
  });
  return out;
}

function tomlValue(v) {
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(", ")}]`;
  if (typeof v === "string") return JSON.stringify(v);
  return String(v);
}

function stringifyToml(obj) {
  const lines = [];
  const walk = (o, prefix) => {
    const scalars = Object.entries(o).filter(([, v]) => typeof v !== "object" || v === null || Array.isArray(v));
    const tables = Object.entries(o).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v));
    if (prefix && scalars.length) lines.push("", `[${prefix}]`);
    for (const [k, v] of scalars) lines.push(`${k} = ${tomlValue(v)}`);
    for (const [k, v] of tables) walk(v, prefix ? `${prefix}.${k}` : k);
  };
  walk(obj, "");
  return lines.join("\n") + "\n";
}

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : v;
  return out;
}

/**
 * Settings after the profile has had its say. Under va_protected the redaction
 * level and internal-detail redaction cannot be lowered and a network-capable
 * embedder cannot be named, whatever the file says.
 */
function effective(raw) {
  const cfg = merge(DEFAULTS, raw);
  if (!PROFILES.includes(cfg.profile)) throw new Error(`vesra.toml: profile must be one of ${PROFILES.join(", ")}`);
  if (!REDACTION_LEVELS.includes(cfg.redaction.level)) throw new Error(`vesra.toml: redaction.level must be one of ${REDACTION_LEVELS.join(", ")}`);
  cfg.locked = [];
  if (cfg.profile === "va_protected") {
    if (cfg.redaction.level !== "strict") cfg.locked.push("redaction.level");
    if (!cfg.redaction.internal) cfg.locked.push("redaction.internal");
    if (!OFFLINE_EMBEDDERS.includes(cfg.embedding.provider)) cfg.locked.push("embedding.provider");
    cfg.redaction = { ...cfg.redaction, level: "strict", internal: true };
    if (!OFFLINE_EMBEDDERS.includes(cfg.embedding.provider)) cfg.embedding = { ...cfg.embedding, provider: "none" };
    cfg.network = false;
    if (!cfg.audit.enabled) cfg.locked.push("audit.enabled");
    cfg.audit = { ...cfg.audit, enabled: true };
  } else {
    cfg.network = !OFFLINE_EMBEDDERS.includes(cfg.embedding.provider);
  }
  return cfg;
}

/**
 * A config that follows vesra.toml on disk: it is re-read when the file changes,
 * so the profile a person sets from the command line applies to a server that is
 * already running.
 */
function watchConfig(dir) {
  const file = configFile(dir);
  let stamp = null;
  let current = null;
  return {
    file,
    get() {
      let key = "absent";
      try { const st = fs.statSync(file); key = `${st.mtimeMs}:${st.size}`; } catch {}
      try { const st = fs.statSync(path.join(dir, TUNING_FILE)); key += `|${st.mtimeMs}:${st.size}`; } catch {}
      if (key !== stamp || !current) {
        const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
        current = effective(text === null ? {} : parseToml(text));
        const tuned = readTuning(dir);
        if (tuned.weights) current.weights = { ...current.weights, ...tuned.weights };
        stamp = key;
      }
      return current;
    },
  };
}

module.exports = {
  CONFIG_FILE, configFile, PROFILES, REDACTION_LEVELS, OFFLINE_EMBEDDERS, DEFAULTS,
  TUNING_FILE, readTuning, writeTuning,
  parseToml, stringifyToml, effective, watchConfig, merge,
};
