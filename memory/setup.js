// `vesra setup`: what Copilot (or a person) is asked, what is already set up, and
// the files Vesra writes once the answers are in.
//
//   questions   the list, with options and a recommended answer for each
//   status      what exists now: bundle, registrations, instruction sections
//   apply       write vesra.toml and the connector files; safe to run again
//
// Vesra writes every file itself, so the output is always valid, and a second
// run with the same answers changes nothing. It edits another program's file only
// by adding or updating its own entry or marked section (memory/connectors.js).
//
// Nothing here needs node:sqlite, so it runs under any Node.

const { env: getEnv } = require("../env");
const fs = require("fs");
const path = require("path");
const configs = require("./config");
const conn = require("./connectors");

const SETUP_VERSION = 1;

/** Recommended answers differ only where the VA profile locks or leans on a choice. */
const QUESTIONS = [
  {
    id: "network", key: "network",
    question: "Are you on the VA network (or a VA GFE)?",
    explain: "A yes turns on the VA protected profile: no network calls at all, strict redaction that cannot be lowered, and protected data blocked from storage. Vesra may guess from this machine, but you confirm.",
    options: [
      { value: "va", label: "VA network / GFE (VA protected profile)" },
      { value: "other", label: "Other network (standard profile)" },
    ],
    recommended: "va", recommended_standard: "other",
  },
  {
    id: "curation", key: "curation",
    question: "Who curates memory?",
    explain: "Vesra has no AI of its own. Curation (entity extraction, merging duplicates) is done by an agent you already use, from a queue.",
    options: [
      { value: "main_agent", label: "Main agent (Copilot curates inline)" },
      { value: "curator_subagent", label: "Curator subagent (a Vesra Curator agent in VS Code drains the queue)" },
      { value: "mcp_sampling", label: "MCP sampling (Vesra asks the editor's model; optional, not every client supports it)" },
      { value: "local_model", label: "Local model (not allowed in the VA protected profile)" },
    ],
    recommended: "curator_subagent", recommended_standard: "curator_subagent",
  },
  {
    id: "search", key: "search",
    question: "Search type",
    explain: "Keyword search needs nothing installed and works fully. Embeddings add meaning-based matching but need a model.",
    options: [
      { value: "keyword", label: "Keyword only (zero install)" },
      { value: "builtin_model", label: "Built-in small embedding model (off by default; not approved on VA equipment today)" },
      { value: "local_model", label: "Local model embeddings (not allowed in the VA protected profile)" },
    ],
    recommended: "keyword", recommended_standard: "keyword",
  },
  {
    id: "bundle", key: "bundle",
    question: "Where does the memory bundle live?",
    explain: "The bundle is your memories. The default is inside your user profile, which is what VA device encryption covers. Uninstalling Vesra never deletes it.",
    options: [
      { value: "default", label: "Default user folder" },
      { value: "custom", label: "Custom path (also give bundle_path)" },
    ],
    recommended: "default", recommended_standard: "default",
  },
  {
    id: "scope", key: "scope",
    question: "Scope",
    explain: "This decides where the curator agent and Claude's instructions go: one repository, or every workspace.",
    options: [
      { value: "repo", label: "This repo only" },
      { value: "all", label: "All workspaces, filtered by project" },
    ],
    recommended: "all", recommended_standard: "all",
  },
  {
    id: "import_existing", key: "import_existing",
    question: "Import existing Vesra memories?",
    explain: "Brings your current Vesra notes into the memory bank, once, marked as legacy.",
    options: [{ value: true, label: "Yes" }, { value: false, label: "No" }],
    recommended: true, recommended_standard: true,
  },
  {
    id: "redaction", key: "redaction",
    question: "Redaction level",
    explain: "Standard removes secrets. Strict also blocks anything resembling PII or PHI. The VA protected profile locks this at strict.",
    options: [
      { value: "standard", label: "Standard secrets" },
      { value: "strict", label: "Strict (secrets plus anything resembling PII or PHI)" },
    ],
    recommended: "strict", recommended_standard: "standard",
  },
  {
    id: "consolidation", key: "consolidation",
    question: "When to run consolidation",
    explain: "Without a local model nothing runs overnight, because no agent is running. At session start, the agent is told how many curation jobs are pending.",
    options: [
      { value: "session_start", label: "At session start" },
      { value: "nightly", label: "Nightly (local model only)" },
      { value: "manual", label: "Manual" },
    ],
    recommended: "session_start", recommended_standard: "session_start",
  },
  {
    id: "claude_code", key: "claude_code",
    question: "Also connect Claude Code?",
    explain: "VS Code and Visual Studio are always both connected, so they are not asked. Claude Code is the only optional add.",
    options: [{ value: true, label: "Yes" }, { value: false, label: "No" }],
    recommended: false, recommended_standard: false,
  },
];

const byKey = new Map(QUESTIONS.map((q) => [q.key, q]));
const BOOLEAN = new Set(["import_existing", "claude_code"]);

class SetupError extends Error {
  constructor(message, extra = {}) { super(message); this.name = "SetupError"; Object.assign(this, extra); }
}

function vaHint(ctx) {
  const dns = String((ctx.env || {}).USERDNSDOMAIN || "");
  if (/\bva\.gov$/i.test(dns)) return { suggested: "va", because: `this machine's DNS suffix is ${dns}` };
  return { suggested: null, because: null };
}

function questions(ctx) {
  const found = bundleFor(ctx);
  const saved = found.conflict ? null : readSetup(found.dir).answers;
  const hint = vaHint(ctx);
  return {
    version: SETUP_VERSION,
    first: "network",
    answers_file: "Write the answers as a JSON object keyed by `key`, then run: vesra setup apply answers.json",
    questions: QUESTIONS.map((q) => ({
      id: q.id, key: q.key, question: q.question, explain: q.explain, options: q.options,
      recommended: q.recommended, recommended_standard: q.recommended_standard,
      ...(q.id === "network" ? { hint: hint.suggested, hint_because: hint.because } : {}),
      ...(saved && saved[q.key] !== undefined ? { current: saved[q.key] } : {}),
    })),
  };
}

// --- The bundle --------------------------------------------------------------------

const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const hasBundle = (dir) => fs.existsSync(configs.configFile(dir)) || fs.existsSync(require("./store").dbFile(dir));
const defaultBundle = (ctx) => (getEnv("MEMORY_DIR", ctx.env) ? path.resolve(getEnv("MEMORY_DIR", ctx.env)) : path.join(ctx.dataDir, "memory"));

function readSetup(dir) {
  const file = configs.configFile(dir);
  if (!fs.existsSync(file)) return { file, raw: {}, answers: null, exists: false };
  const raw = configs.parseToml(fs.readFileSync(file, "utf8"));
  const saved = raw.setup && raw.setup.version ? { ...raw.setup, network: raw.profile === "standard" ? "other" : "va" } : null;
  return { file, raw, answers: saved, exists: true };
}

/** Every bundle setup can see: the default, the environment's, and any a registration points at. */
function discoverBundles(ctx, designated) {
  const found = new Map();
  const add = (dir, via) => {
    if (!dir || !hasBundle(dir)) return;
    const key = realOr(dir);
    if (!found.has(key)) found.set(key, { dir: path.resolve(dir), via: [] });
    found.get(key).via.push(via);
  };
  add(path.join(ctx.dataDir, "memory"), "default folder");
  if (getEnv("MEMORY_DIR", ctx.env)) add(getEnv("MEMORY_DIR", ctx.env), "VESRA_MEMORY_DIR");
  if (designated) add(designated, "chosen in this setup");
  for (const c of conn.loadConnectors()) {
    for (const t of c.mcp || []) {
      const file = conn.expand(t.file, ctx);
      if (!file) continue;
      const read = conn.readJson(file);
      const entry = !read.error && read.data[t.key] && read.data[t.key][conn.ENTRY_NAME];
      if (entry && entry.env && getEnv("MEMORY_DIR", entry.env)) add(getEnv("MEMORY_DIR", entry.env), `${t.label} registration`);
    }
  }
  return [...found.values()];
}

function bundleFor(ctx) {
  const bundles = discoverBundles(ctx);
  if (bundles.length > 1) return { dir: null, bundles, conflict: true };
  return { dir: bundles.length ? bundles[0].dir : defaultBundle(ctx), bundles, conflict: false };
}

// --- Answers -------------------------------------------------------------------------

function normalize(provided) {
  const out = {};
  const unknown = [];
  for (const [key, value] of Object.entries(provided || {})) {
    if (["bundle_path", "confirm", "keep_bundle"].includes(key)) { out[key] = value; continue; }
    if (!byKey.has(key)) { unknown.push(key); continue; }
    let v = value;
    if (BOOLEAN.has(key)) {
      if (typeof v === "string") v = { yes: true, no: false, true: true, false: false }[v.toLowerCase()];
      if (typeof v !== "boolean") throw new SetupError(`${key} must be yes or no`);
    } else if (key === "network") {
      v = { va_protected: "va", standard: "other" }[v] || v;
    }
    if (!byKey.get(key).options.some((o) => o.value === v)) {
      throw new SetupError(`${key} must be one of ${byKey.get(key).options.map((o) => JSON.stringify(o.value)).join(", ")} (got ${JSON.stringify(value)})`);
    }
    out[key] = v;
  }
  return { answers: out, unknown };
}

/** The VA profile and the lack of a local model make some choices impossible; say so rather than store them. */
function constrain(a) {
  const adjusted = [];
  const set = (key, to, why) => { if (a[key] !== to) { adjusted.push({ key, asked: a[key], used: to, because: why }); a[key] = to; } };
  if (a.network === "va") {
    set("search", "keyword", "the VA protected profile makes no network calls and has no approved embedding model");
    if (a.curation === "local_model") set("curation", "curator_subagent", "only Copilot, through the curation queue or sampling, is approved in the VA protected profile");
    set("redaction", "strict", "the VA protected profile locks redaction at strict");
  }
  if (a.consolidation === "nightly" && a.curation !== "local_model") set("consolidation", "session_start", "nothing runs overnight without a local model, because no agent is running");
  return adjusted;
}

function resolveAnswers(provided, saved) {
  const { answers: given, unknown } = normalize(provided);
  const network = given.network || (saved && saved.network);
  if (!network) throw new SetupError("The first question has not been answered: are you on the VA network? Run vesra setup questions --json, ask it, and put network in the answers.");
  const merged = {};
  const defaulted = [];
  for (const q of QUESTIONS) {
    if (given[q.key] !== undefined) merged[q.key] = given[q.key];
    else if (saved && saved[q.key] !== undefined) merged[q.key] = saved[q.key];
    else { merged[q.key] = network === "va" ? q.recommended : q.recommended_standard; defaulted.push(q.key); }
  }
  merged.network = network;
  if (merged.bundle === "custom") {
    merged.bundle_path = given.bundle_path || (saved && saved.bundle_path);
    if (!merged.bundle_path) throw new SetupError("bundle is custom, so bundle_path is needed");
  }
  const adjusted = constrain(merged);
  return { answers: merged, given, unknown, defaulted, adjusted };
}

// --- What gets written ----------------------------------------------------------------

function profileRules(profile) {
  if (profile === "va_protected") {
    return "Protected-data rules (VA profile): never store veteran data, claim data, credentials, or anything from a production system. Store only engineering knowledge, such as code conventions, design decisions and how-tos. If `memory_remember` is blocked, rephrase it without the sensitive detail; do not retry the same text.";
  }
  return "If `memory_remember` refuses a write, read the reason and rephrase without the flagged detail; do not retry the same text. Secrets are redacted automatically, but do not put them in memory anyway.";
}

function curationRules(mode) {
  const drain = "drain them yourself with `curation_next`, then `curation_submit` with a result that matches the job's schema";
  switch (mode) {
    case "curator_subagent":
      return `Pending curation jobs: \`memory_context\` reports how many. In VS Code, hand them to the Vesra Curator agent. Where custom agents are unavailable (Visual Studio), ${drain}, between tasks.`;
    case "main_agent":
      return `Pending curation jobs: \`memory_context\` reports how many. When there are some and you have a moment, ${drain}.`;
    case "mcp_sampling":
      return `Pending curation jobs: Vesra may ask your editor to curate through MCP sampling; approve it if you are asked. If jobs stay pending, ${drain}.`;
    default:
      return "Curation is done by a local model. You do not need to process curation jobs unless asked.";
  }
}

const render = (text, vars) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m)).replace(/\n{3,}/g, "\n\n");

function tomlFor(existing, a) {
  const raw = JSON.parse(JSON.stringify(existing || {}));
  const va = a.network === "va";
  raw.profile = va ? "va_protected" : "standard";
  raw.redaction = { ...(raw.redaction || {}), level: a.redaction };
  if (raw.redaction.internal === undefined || va) raw.redaction.internal = va;
  raw.embedding = { ...(raw.embedding || {}), provider: a.search === "keyword" ? "none" : a.search === "builtin_model" ? "lexical" : "ollama" };
  raw.curation = { ...(raw.curation || {}), mode: a.curation, consolidation: a.consolidation };
  const setup = {
    version: SETUP_VERSION, search: a.search, curation: a.curation, scope: a.scope, import_existing: a.import_existing,
    redaction: a.redaction, consolidation: a.consolidation, claude_code: a.claude_code, bundle: a.bundle,
  };
  if (a.bundle === "custom") setup.bundle_path = a.bundle_path;
  raw.setup = setup;
  return raw;
}

function ideAsking(env) {
  if (env.VSCODE_PID || env.TERM_PROGRAM === "vscode" || env.VSCODE_IPC_HOOK_CLI) return "VS Code";
  if (env.VisualStudioVersion || env.VSAPPIDNAME || env.VSINSTALLDIR) return "Visual Studio";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "Claude Code";
  return "a terminal";
}

const whenHolds = (when, a) => !when || Object.entries(when).every(([k, v]) => a[k] === v);

/** The work: every registration, section and file for the connectors in play. */
function buildPlan(ctx, a, bundleDir, { agent = null } = {}) {
  const connectors = conn.loadConnectors();
  if (agent && !connectors.some((c) => c.agent === agent)) {
    throw new SetupError(`no connector named ${agent}; there are ${connectors.map((c) => c.agent).join(", ")}`);
  }
  const vars = { profile_rules: profileRules(a.network === "va" ? "va_protected" : "standard"), curation_rules: curationRules(a.curation) };
  const defaultDir = path.resolve(path.join(ctx.dataDir, "memory"));
  const memoryDir = path.resolve(bundleDir) === defaultDir && !getEnv("MEMORY_DIR", ctx.env) ? undefined : path.resolve(bundleDir);
  const plan = [];
  for (const c of connectors) {
    const selected = agent ? c.agent === agent : Boolean(c.always || (c.optional && a.claude_code === true));
    for (const t of c.mcp || []) {
      plan.push({
        kind: "entry", connector: c.agent, id: t.id, ide: t.ide, label: t.label, key: t.key, file: conn.expand(t.file, ctx),
        skip: selected ? null : "not selected", wanted: { ...conn.serverEntry(ctx, { actor: c.actor, memoryDir }), ...(t.entry || {}) },
      });
    }
    for (const f of c.files || []) {
      if (!whenHolds(f.when, a)) continue;
      const template = fs.readFileSync(path.join(c.dir, f.template), "utf8").replace(/\r\n/g, "\n");
      plan.push({
        kind: f.kind, connector: c.agent, id: f.id, ide: c.label, label: f.id, file: conn.expand(f.file, ctx),
        skip: selected ? null : "not selected", body: render(template, vars),
      });
    }
  }
  return plan;
}

function inspect(item) {
  if (item.skip) return { state: "not_selected" };
  if (!item.file) return { state: "not_applicable", reason: "not inside a git repository" };
  if (item.kind === "entry") {
    const r = conn.inspectEntry(item.file, item.key, item.wanted);
    return { state: r.state, reason: r.reason || r.error || null, problems: r.problems };
  }
  return item.kind === "section" ? conn.sectionState(item.file, item.body) : conn.ownedState(item.file, item.body);
}

function run(item, ctx, dryRun) {
  if (item.skip) return { id: item.id, action: "skipped", reason: item.skip };
  if (!item.file) return { id: item.id, action: "skipped", reason: "not inside a git repository" };
  const r = item.kind === "entry" ? conn.mergeEntry(item.file, item.key, item.wanted, ctx, { dryRun })
    : item.kind === "section" ? conn.applySection(item.file, item.body, ctx, { dryRun })
      : conn.applyOwned(item.file, item.body, ctx, { dryRun });
  return { id: item.id, connector: item.connector, ...r };
}

// --- status ---------------------------------------------------------------------------

function status(ctx, { agent = null } = {}) {
  const server = conn.resolveServer(ctx);
  const node = conn.resolveNode(ctx);
  const bundle = bundleFor(ctx);
  const setup = bundle.conflict ? { exists: false, answers: null, raw: {} } : readSetup(bundle.dir);
  let resolved = null;
  let problem = null;
  try { resolved = resolveAnswers({}, setup.answers); } catch (e) { problem = e.message; }
  // Before setup there are no answers; the recommended VA ones show what is missing.
  const shown = resolved ? resolved.answers : resolveAnswers({ network: "va" }, null).answers;
  const items = bundle.conflict ? [] : buildPlan(ctx, shown, bundle.dir, { agent }).map((item) => ({ item, state: inspect(item) }));
  const registrations = items.filter((x) => x.item.kind === "entry").map(({ item, state }) => ({
    id: item.id, agent: item.connector, ide: item.ide, label: item.label, file: item.file, state: state.state,
    problems: state.problems || (state.reason ? [state.reason] : []),
  }));
  const sections = items.filter((x) => x.item.kind !== "entry").map(({ item, state }) => ({
    id: item.id, agent: item.connector, kind: item.kind, file: item.file, state: state.state, version: state.version || null, reason: state.reason || null,
  }));
  const bad = new Set(["missing", "outdated", "damaged", "unreadable"]);
  return {
    setup_version: SETUP_VERSION,
    ide_asking: ideAsking(ctx.env),
    install: { server: server.path, kind: server.kind, node: node.command, server_exists: fs.existsSync(server.path) },
    context: { home: ctx.home, repo: ctx.repo, cwd: ctx.cwd },
    configured: Boolean(setup.answers),
    bundle: bundle.conflict
      ? { conflict: true, bundles: bundle.bundles }
      : { dir: bundle.dir, exists: fs.existsSync(bundle.dir), has_config: setup.exists, answers: setup.answers, profile: setup.exists ? configs.effective(setup.raw).profile : null },
    conflict: bundle.conflict ? { message: "Two memory bundles were found. Setup will not merge or delete either; say which one to keep (keep_bundle in the answers).", bundles: bundle.bundles } : null,
    registrations, sections,
    needs_repair: [...registrations, ...sections].filter((x) => bad.has(x.state)).map((x) => ({ id: x.id, file: x.file, state: x.state })),
    problem,
  };
}

// --- apply ----------------------------------------------------------------------------

function backupToml(file, ctx) {
  const stamp = ctx.now().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  let target = `${file}.vesra-backup-${stamp}`;
  for (let n = 2; fs.existsSync(target); n++) target = `${file}.vesra-backup-${stamp}-${n}`;
  fs.copyFileSync(file, target);
  return target;
}

/** Settings that differ between two vesra.toml objects, as {key, old, new}; settings only, never content. */
function settingChanges(before, after) {
  const flat = (o, prefix = "", out = {}) => {
    for (const [k, v] of Object.entries(o || {})) {
      if (v && typeof v === "object" && !Array.isArray(v)) flat(v, `${prefix}${k}.`, out);
      else out[`${prefix}${k}`] = v;
    }
    return out;
  };
  const a = flat(before);
  const b = flat(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((key) => ({ key, old: a[key] === undefined ? null : a[key], new: b[key] === undefined ? null : b[key] }));
}

function apply(provided, ctx, { dryRun = false, agent = null } = {}) {
  const first = bundleFor(ctx);
  let existingDir = first.dir;
  if (first.conflict) {
    const keep = provided && provided.keep_bundle && first.bundles.find((b) => realOr(b.dir) === realOr(provided.keep_bundle));
    if (!keep) throw new SetupError("Two memory bundles were found, so nothing was changed. Setup never merges or deletes one on its own. Choose one by adding keep_bundle (its folder) to the answers.", { bundles: first.bundles });
    existingDir = keep.dir;
  }
  const setup = readSetup(existingDir);
  const r = resolveAnswers(provided, setup.answers);
  const a = r.answers;

  // Lowering the profile is what the typed confirmation exists for. Setup is the
  // command line, so it can be asked for, but never by accident.
  const wasVa = setup.exists && configs.effective(setup.raw).profile === "va_protected";
  if (wasVa && a.network === "other" && (provided || {}).confirm !== "change profile to standard") {
    throw new SetupError("This bundle is in the VA protected profile. To change it to the standard profile, add \"confirm\": \"change profile to standard\" to the answers.");
  }
  const bundleDir = a.bundle === "custom" ? path.resolve(a.bundle_path) : existingDir;
  if (first.bundles.length && realOr(first.bundles[0].dir) !== realOr(bundleDir) && !first.conflict) {
    throw new SetupError(`A bundle already exists at ${first.bundles[0].dir}. Setup never creates a second one; keep it, or move it yourself first.`, { bundles: first.bundles });
  }

  // Entries from before the rename move to the new name first, so the plan below
  // finds them where it expects them instead of adding a second server beside.
  const repaired = require("./repair").repairAll(ctx, { dryRun });
  const results = [];
  const now = readSetup(bundleDir);
  const nextRaw = tomlFor(now.raw, a);
  if (now.exists && JSON.stringify(now.raw) === JSON.stringify(nextRaw)) results.push({ id: "vesra.toml", file: now.file, action: "unchanged" });
  else if (dryRun) results.push({ id: "vesra.toml", file: now.file, action: now.exists ? "updated" : "created", dry_run: true });
  else {
    fs.mkdirSync(bundleDir, { recursive: true });
    const kept = now.exists ? backupToml(now.file, ctx) : null;
    fs.writeFileSync(now.file, configs.stringifyToml(nextRaw));
    results.push({ id: "vesra.toml", file: now.file, action: now.exists ? "updated" : "created", ...(kept ? { backup: kept, note: "comments in vesra.toml are not kept when it is rewritten; the backup has them" } : {}) });
  }

  for (const item of buildPlan(ctx, a, bundleDir, { agent })) results.push(run(item, ctx, dryRun));

  if (!dryRun) {
    const audit = require("./audit");
    const changes = settingChanges(now.raw, nextRaw);
    const force = wasVa || nextRaw.profile === "va_protected";
    for (const c of changes) audit.recordAt(bundleDir, { action: "config_change", agent: getEnv("ACTOR") || "cli", detail: c }, { force });
    const touched = results.filter((x) => ["created", "added", "updated"].includes(x.action)).map((x) => x.id);
    if (touched.length) audit.recordAt(bundleDir, { action: "setup", agent: getEnv("ACTOR") || "cli", detail: { changed: touched } }, { force });
  }
  const pick = (set) => results.filter((x) => set.includes(x.action));
  return {
    ok: !results.some((x) => x.action === "refused") && repaired.ok,
    dry_run: dryRun,
    profile: a.network === "va" ? "va_protected" : "standard",
    bundle: bundleDir,
    answers: a,
    defaulted: r.defaulted,
    adjusted: r.adjusted,
    ignored_keys: r.unknown,
    changed: pick(["created", "added", "updated"]),
    renamed: repaired.changed,
    unchanged: pick(["unchanged"]),
    skipped: pick(["skipped"]),
    refused: [...pick(["refused"]), ...repaired.refused],
    next: "Run vesra doctor to check the bundle, the MCP connection in each IDE, and a test remember and recall. Restart the IDE so it loads the new server.",
  };
}

/** Re-applies the saved answers: puts back what went missing or moved, and nothing else. */
function repair(ctx, options = {}) {
  const bundle = bundleFor(ctx);
  if (bundle.conflict) throw new SetupError("Two memory bundles were found; repair does not choose between them.", { bundles: bundle.bundles });
  if (!readSetup(bundle.dir).answers) throw new SetupError("There is no saved setup to repair. Run vesra setup apply first.");
  return apply({}, ctx, options);
}

module.exports = { QUESTIONS, SETUP_VERSION, SetupError, questions, status, apply, repair, readSetup, bundleFor, discoverBundles, ideAsking, buildPlan, resolveAnswers };
