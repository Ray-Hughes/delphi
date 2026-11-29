/**
 * The extension host: finds extensions, decides which are on, runs them.
 *
 * Built-ins (src/extensions/<id>/) run in this process. Installable ones
 * (<extensionsDir>/<id>/<version>/) each get their own Node child process, and
 * everything they ask of Vesra is a JSON-RPC message the host checks against
 * the permissions the user granted (services.js).
 *
 * The state is one file, extensions.json, shared by every Vesra process.
 * `reconcile()` is how a process catches up with it: it starts what should be
 * running and stops what should not. The MCP server calls it on each request,
 * the app on a timer, so a toggle made anywhere takes effect everywhere.
 *
 * A crash restarts only that extension. Three crashes inside ten minutes
 * disable it and raise a notice that names its log.
 */

const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const semver = require("./semver");
const { MANIFEST_FILE, manifestPath, validateManifest, toolNames, formatErrors } = require("./manifest");
const state = require("./state");
const permissions = require("./permissions");
const { Peer } = require("./rpc");
const { buildCtx } = require("./ctx");
const { Services } = require("./services");
const { ExtensionError } = require("./errors");
const { parseHosts } = require("./github-client");

const BUILTIN_DIR = __dirname;
const CHILD = path.join(__dirname, "child.js");
const LOG_CAP = 1024 * 1024;

function readManifest(dir, builtin) {
  let json;
  try { json = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8")); }
  catch (error) { return { ok: false, errors: [{ path: "", message: `${MANIFEST_FILE} could not be read: ${error.message}` }], manifest: null }; }
  return validateManifest(json, { builtin });
}

// Read rather than required: outside the archive there is no package.json beside
// the host, and a missing one means range checks are skipped, not a crash.
// The app passes app.getVersion() and the server finds the file in a checkout.
function appVersionOf() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")).version; } catch { return null; }
}

class ExtensionHost extends EventEmitter {
  /**
   * @param {object} options
   * @param {object} options.dirs           from state.resolveDirs()
   * @param {object} [options.backend]      { callTool(name, args), agent?, github?, ui? }
   * @param {string|null} [options.appVersion]  defaults to package.json's; null skips range checks
   * @param {(name: string) => boolean} [options.isCoreTool]  names an installable extension may not take
   */
  constructor({
    dirs, env = process.env, backend = {}, fetchImpl, appVersion, isCoreTool,
    now = Date.now, restartDelayMs = 250, crashLimit = 3, crashWindowMs = 10 * 60 * 1000,
    rpcTimeoutMs = 30000, activateTimeoutMs = 15000, builtinDir = BUILTIN_DIR,
  } = {}) {
    super();
    this.dirs = dirs || state.resolveDirs({ env });
    this.env = env;
    this.backend = backend;
    this.fetchImpl = fetchImpl;
    this.appVersion = appVersion === undefined ? appVersionOf() : appVersion;
    this.isCoreTool = isCoreTool || (() => false);
    this.now = now;
    this.restartDelayMs = restartDelayMs;
    this.crashLimit = crashLimit;
    this.crashWindowMs = crashWindowMs;
    this.rpcTimeoutMs = rpcTimeoutMs;
    this.activateTimeoutMs = activateTimeoutMs;
    this.builtinDir = builtinDir;
    this.services = new Services(this);
    this.runtimes = new Map();
    this._text = null;
    this._chain = Promise.resolve();
    this._stopped = false;
    this._builtins = null;
    this._snapshot = null;
    this.on("error", () => {});
  }

  // --- what exists and what is on -------------------------------------------

  builtins() {
    if (!this._builtins) {
      this._builtins = new Map();
      for (const name of fs.readdirSync(this.builtinDir).sort()) {
        const dir = path.join(this.builtinDir, name);
        if (!fs.existsSync(manifestPath(dir))) continue;
        const read = readManifest(dir, true);
        this._builtins.set(name, { id: name, kind: "builtin", dir, ...read });
      }
    }
    return this._builtins;
  }

  /** Re-reads the state file when it changed and recomputes everything derived from it. */
  sync() {
    let text = "";
    try { text = fs.readFileSync(this.dirs.stateFile, "utf8"); } catch { /* none yet */ }
    if (this._snapshot && text === this._text) return this._snapshot;
    this._text = text;
    const st = state.load(this.dirs);
    const records = new Map(this.builtins());
    for (const [id, entry] of Object.entries(st.extensions)) {
      if (records.has(id) || !entry || !entry.version) continue;
      const dir = path.join(this.dirs.extensionsDir, id, entry.version);
      const read = readManifest(dir, false);
      const problems = read.ok && read.manifest.id !== id ? [{ path: "id", message: `The folder is ${id} but the manifest says ${read.manifest.id}.` }] : read.errors;
      records.set(id, { id, kind: "installed", dir, ok: problems.length === 0 && read.ok, errors: problems, manifest: problems.length ? null : read.manifest });
    }
    const va = state.vaMode(this.dirs, st, this.env);
    const flag = (rec) => {
      if (rec.kind === "builtin") return rec.id === "audit" && va ? true : state.builtinEnabled(st, rec.id, this.env);
      return Boolean(st.extensions[rec.id] && st.extensions[rec.id].enabled);
    };
    const reasons = new Map();
    const effective = new Map();
    const resolve = (id, stack = []) => {
      if (effective.has(id)) return effective.get(id);
      const rec = records.get(id);
      let result = false;
      if (!rec) result = false;
      else if (!rec.ok) reasons.set(id, `invalid manifest: ${formatErrors(rec.errors)}`);
      else if (!flag(rec)) result = false;
      else if (this.appVersion && !semver.engineOk(this.appVersion, rec.manifest.vesra, rec.manifest.legacyEngine)) {
        reasons.set(id, `works with Vesra ${rec.manifest.vesra}, and this is Vesra ${this.appVersion}`);
      } else if (stack.includes(id)) reasons.set(id, "its requirements form a loop");
      else {
        const lacking = rec.manifest.requires.filter((r) => !resolve(r, [...stack, id]));
        if (lacking.length) reasons.set(id, `needs ${lacking.join(", ")} switched on`);
        else result = true;
      }
      effective.set(id, result);
      return result;
    };
    for (const id of records.keys()) resolve(id);
    this._snapshot = { st, records, va, flag, effective, reasons };
    return this._snapshot;
  }

  record(id) { return this.sync().records.get(id) || null; }
  isEnabled(id) { return this.sync().effective.get(id) === true; }
  enabledIds() { return new Set([...this.sync().effective].filter(([, on]) => on).map(([id]) => id)); }
  mode() { return this.sync().va ? "va" : "standard"; }
  vaMode() { return this.sync().va; }
  auditEnabled() { return this.isEnabled("audit"); }
  state() { return this.sync().st; }
  libraryUrl() { return state.libraryUrl(this.sync().st, this.env); }

  settingsOf(id) {
    const rec = this.record(id);
    const out = {};
    if (rec && rec.manifest) for (const s of rec.manifest.contributes.settings) if (s.default !== undefined) out[s.key] = s.default;
    return { ...out, ...((this.sync().st.settings || {})[id] || {}) };
  }

  githubHost() { return String(this.settingsOf("github").host || "github.com"); }

  /** Every GitHub host extensions may use: the default first, then the `hosts` setting. Bad entries are skipped. */
  githubHosts() {
    const out = [];
    for (const h of parseHosts(`${this.githubHost()} ${this.settingsOf("github").hosts || ""}`)) if (!out.includes(h)) out.push(h);
    return out.length ? out : ["github.com"];
  }

  /** A record's permission test. Built-ins hold what they declare; installed ones what was granted. */
  allowedFor(rec) {
    const declared = new Set(rec.manifest.permissions);
    const granted = rec.kind === "builtin" ? declared : new Set(((this.sync().st.extensions[rec.id] || {}).granted || []).filter((p) => declared.has(p)));
    return { granted: () => [...granted], allowed: (p) => granted.has(p) };
  }

  /** Writes an audit line (when the audit extension is on, which VA mode forces). */
  audit(action, detail = {}) {
    if (!this.auditEnabled()) return false;
    return state.appendAudit(this.dirs, { actor: detail.actor || "host", action, ...detail });
  }

  list() {
    const snap = this.sync();
    const out = [];
    for (const rec of snap.records.values()) {
      const entry = snap.st.extensions[rec.id] || {};
      const rt = this.runtimes.get(rec.id);
      const m = rec.manifest;
      const flag = rec.ok ? snap.flag(rec) : false;
      const effective = snap.effective.get(rec.id) === true;
      let status = !rec.ok ? "invalid" : rt ? rt.status : effective ? "enabled" : flag ? "blocked" : "disabled";
      if (!effective && flag && rec.ok) status = this.appVersion && !semver.engineOk(this.appVersion, m.vesra, m.legacyEngine) ? "incompatible" : "blocked";
      out.push({
        id: rec.id,
        name: m ? m.name : rec.id,
        version: m ? m.version : entry.version || null,
        description: m ? m.description : "",
        author: m ? m.author : "",
        repo: m ? m.repo || null : null,
        kind: rec.kind,
        core: state.CORE.has(rec.id),
        forcedOn: rec.id === "audit" && snap.va,
        enabled: flag,
        active: Boolean(rt && rt.status === "active"),
        status,
        reason: snap.reasons.get(rec.id) || (rt && rt.error) || null,
        requires: m ? m.requires : [],
        permissions: m ? m.permissions : [],
        granted: m ? this.allowedFor(rec).granted() : [],
        contributes: m ? m.contributes : null,
        settings: m ? m.contributes.settings.map((s) => ({ ...s, value: this.settingsOf(rec.id)[s.key] })) : [],
        previousVersion: entry.previousVersion || null,
        sha256: entry.sha256 || null,
        autoDisabled: entry.autoDisabled || null,
        source: entry.source || (rec.kind === "builtin" ? "builtin" : null),
      });
    }
    return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "builtin" ? -1 : 1));
  }

  /** What enabled extensions add, from their manifests: the UI's registry, the CLI's and the server's. */
  contributions() {
    const snap = this.sync();
    const out = { views: [], commands: [], cli: [], mcpTools: [], settings: [] };
    for (const rec of snap.records.values()) {
      if (!snap.effective.get(rec.id)) continue;
      const c = rec.manifest.contributes;
      for (const v of c.views) out.views.push({ ...v, extension: rec.id });
      for (const v of c.commands) out.commands.push({ ...v, extension: rec.id });
      for (const v of c.cli) out.cli.push({ ...v, extension: rec.id });
      for (const name of toolNames(rec.manifest)) out.mcpTools.push({ name, extension: rec.id });
      for (const v of c.settings) out.settings.push({ ...v, extension: rec.id, value: this.settingsOf(rec.id)[v.key] });
    }
    return out;
  }

  /** Built-in tool name to the built-in that owns it. Tools nobody owns are core. */
  toolOwners() {
    const owners = new Map();
    for (const rec of this.builtins().values()) if (rec.ok) for (const name of toolNames(rec.manifest)) owners.set(name, rec.id);
    return owners;
  }

  cliOwners() {
    const owners = new Map();
    for (const rec of this.builtins().values()) if (rec.ok) for (const c of rec.manifest.contributes.cli) owners.set(c.name, rec.id);
    return owners;
  }

  // --- changing state --------------------------------------------------------

  known(id) {
    const rec = this.record(id);
    if (!rec) throw new ExtensionError(`No extension called ${id}.`, "NOT_FOUND");
    return rec;
  }

  checkCompatible(rec) {
    if (!rec.ok) throw new ExtensionError(`${rec.id} has an invalid manifest:\n${formatErrors(rec.errors)}`, "INVALID");
    const m = rec.manifest;
    if (this.appVersion && !semver.engineOk(this.appVersion, m.vesra, m.legacyEngine)) {
      throw new ExtensionError(`${m.name} ${m.version} works with Vesra ${m.vesra}, and this is Vesra ${this.appVersion}. It was not turned on.`, "INCOMPATIBLE");
    }
  }

  /** Records permissions the user granted. Audited. */
  grant(id, perms, { actor = "user" } = {}) {
    const rec = this.known(id);
    const declared = new Set(rec.manifest.permissions);
    const bad = perms.filter((p) => !declared.has(p));
    if (bad.length) throw new ExtensionError(`${id} did not declare ${bad.join(", ")}.`, "NOT_DECLARED");
    state.mutate(this.dirs, (st) => {
      const entry = (st.extensions[id] = st.extensions[id] || {});
      entry.granted = [...new Set([...(entry.granted || []), ...perms])];
    });
    this.audit("grant", { extension: id, permissions: perms, actor });
    this._snapshot = null;
    this.emit("changed", { id, change: "grant" });
  }

  /**
   * Turns an extension on. Refuses outside its Vesra range, without the
   * permissions it declared, or with a requirement off, unless enableRequires
   * turns the requirements on too. State only: call reconcile() to activate.
   */
  enable(id, { enableRequires = false, actor = "user" } = {}) {
    const rec = this.known(id);
    this.checkCompatible(rec);
    const m = rec.manifest;
    if (rec.kind === "installed") {
      const lacking = permissions.missing(m.permissions, ((this.sync().st.extensions[id] || {}).granted) || []);
      if (lacking.length) throw new ExtensionError(`${m.name} needs permission for ${lacking.join(", ")} before it can be turned on.`, "NEEDS_PERMISSIONS");
    }
    const off = [];
    for (const r of m.requires) {
      const dep = this.record(r);
      if (!dep) throw new ExtensionError(`${m.name} requires ${r}, which is not installed.`, "MISSING_REQUIRES");
      if (!this.isEnabled(r)) off.push(r);
    }
    if (off.length && !enableRequires) {
      const error = new ExtensionError(`${m.name} requires ${off.join(", ")}, which ${off.length === 1 ? "is" : "are"} switched off. Turn ${off.length === 1 ? "it" : "them"} on first, or enable with requirements.`, "REQUIRES_DISABLED");
      error.missing = off;
      throw error;
    }
    for (const r of off) this.enable(r, { enableRequires: true, actor });
    state.mutate(this.dirs, (st) => {
      const entry = (st.extensions[id] = st.extensions[id] || {});
      entry.enabled = true;
      delete entry.autoDisabled;
    });
    this._snapshot = null;
    this.audit("enable", { extension: id, actor });
    this.emit("changed", { id, change: "enable" });
    return { id, enabled: true, alsoEnabled: off };
  }

  disable(id, { cascade = false, actor = "user", reason } = {}) {
    const rec = this.known(id);
    if (state.CORE.has(id)) throw new ExtensionError(`${rec.manifest ? rec.manifest.name : id} is core and cannot be turned off.`, "CORE");
    if (id === "audit" && this.vaMode()) throw new ExtensionError("The audit log is forced on in VA mode and cannot be turned off.", "FORCED");
    const dependents = [...this.sync().records.values()].filter((r) => r.ok && this.isEnabled(r.id) && r.manifest.requires.includes(id)).map((r) => r.id);
    if (dependents.length && !cascade) {
      const error = new ExtensionError(`${dependents.join(", ")} ${dependents.length === 1 ? "needs" : "need"} ${id}. Turn ${dependents.length === 1 ? "it" : "them"} off first, or disable with dependents.`, "HAS_DEPENDENTS");
      error.dependents = dependents;
      throw error;
    }
    for (const d of dependents) this.disable(d, { cascade: true, actor, reason });
    state.mutate(this.dirs, (st) => {
      const entry = (st.extensions[id] = st.extensions[id] || {});
      entry.enabled = false;
      if (reason) entry.autoDisabled = reason;
    });
    this._snapshot = null;
    this.audit("disable", { extension: id, actor, reason: reason && reason.reason });
    this.emit("changed", { id, change: "disable" });
    return { id, enabled: false, alsoDisabled: dependents };
  }

  setSetting(id, key, value) {
    const rec = this.known(id);
    const spec = rec.manifest && rec.manifest.contributes.settings.find((s) => s.key === key);
    if (!spec) throw new ExtensionError(`${id} has no setting ${key}.`, "NOT_DECLARED");
    if (typeof value !== spec.type) throw new ExtensionError(`${id}.${key} must be a ${spec.type}.`, "BAD_VALUE");
    state.mutate(this.dirs, (st) => {
      st.settings[id] = { ...(st.settings[id] || {}), [key]: value };
    });
    this._snapshot = null;
    const rt = this.runtimes.get(id);
    if (rt) this._pushSettings(rt);
    this.emit("changed", { id, change: "settings" });
  }

  setLibraryUrl(url) {
    state.mutate(this.dirs, (st) => { st.libraryUrl = url || null; });
    this._snapshot = null;
    this.emit("changed", { change: "library" });
  }

  /** Overrides the VA answer (true, false, or null to follow setup). Audited. */
  setVaMode(value, { actor = "user" } = {}) {
    state.mutate(this.dirs, (st) => { st.vaMode = value === null ? null : Boolean(value); });
    this._snapshot = null;
    this.audit("va-mode", { value, actor });
    this.emit("changed", { change: "va" });
  }

  // --- running ---------------------------------------------------------------

  _serial(fn) {
    const run = this._chain.then(fn, fn);
    this._chain = run.catch(() => {});
    return run;
  }

  /** Starts what should be running and stops what should not. Safe to call often. */
  reconcile() {
    return this._serial(async () => {
      if (this._stopped) return;
      const snap = this.sync();
      for (const [id, rt] of [...this.runtimes]) {
        const rec = snap.records.get(id);
        if (!rec || !snap.effective.get(id) || rec.manifest.version !== rt.version || rec.dir !== rt.dir) await this._deactivate(rt);
      }
      const order = [];
      const visit = (id) => {
        if (order.includes(id) || !snap.effective.get(id)) return;
        for (const r of snap.records.get(id).manifest.requires) visit(r);
        order.push(id);
      };
      for (const id of snap.records.keys()) visit(id);
      for (const id of order) {
        if (this.runtimes.has(id)) continue;
        await this._activate(snap.records.get(id));
      }
    });
  }

  async _activate(rec) {
    const rt = {
      id: rec.id, record: rec, kind: rec.kind, version: rec.manifest.version, dir: rec.dir,
      status: "starting", error: null, crashes: [], stopping: false,
      registered: { view: new Map(), command: new Map(), cli: new Map(), mcp: new Map() },
      child: null, peer: null, built: null, timer: null,
    };
    // Read at each call, so a revoked permission applies without a restart.
    rt.allowed = (p) => this.allowedFor(rec).allowed(p);
    rt.granted = () => this.allowedFor(rec).granted();
    this.runtimes.set(rec.id, rt);
    try {
      await this._start(rt);
    } catch (error) {
      rt.error = String((error && error.message) || error);
      this._log(rt, `activate failed: ${rt.error}\n`);
      if (rec.kind === "installed") this._crashed(rt, rt.error);
      else rt.status = "failed";
    }
  }

  _info(rt) {
    return {
      id: rt.id, version: rt.version, name: rt.record.manifest.name, dir: rt.dir, kind: rt.kind,
      storageDir: this.services.storageDir(rt.id),
    };
  }

  async _start(rt) {
    for (const map of Object.values(rt.registered)) map.clear();
    const info = this._info(rt);
    const mode = this.mode();
    const settings = this.settingsOf(rt.id);
    if (rt.kind === "builtin") {
      rt.built = buildCtx({
        info, mode, settings,
        call: (method, args) => this.services.call(rt, method, args),
        register: async (kind, id, spec) => this._register(rt, { kind, id, spec }),
      });
      const mod = require(path.join(rt.dir, rt.record.manifest.main));
      rt.module = mod;
      await mod.activate(rt.built.ctx);
      rt.status = "active";
      return;
    }
    this._rotateLog(rt);
    const env = { VESRA_EXTENSION_ID: rt.id, VESRA_VA_MODE: mode === "va" ? "1" : "0" };
    for (const key of ["PATH", "Path", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "TMPDIR", "ComSpec", "LANG"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(process.execPath, [CHILD], { stdio: ["pipe", "pipe", "pipe"], cwd: this.services.storageDir(rt.id), env, windowsHide: true });
    rt.child = child;
    child.stderr.on("data", (chunk) => this._log(rt, chunk));
    const peer = new Peer({
      input: child.stdout, output: child.stdin, timeoutMs: this.rpcTimeoutMs,
      handler: (method, params) => {
        if (method === "ctx") return this.services.call(rt, params.method, params.args);
        if (method === "register") return this._register(rt, params);
        throw new Error(`Unknown method ${method}`);
      },
    });
    rt.peer = peer;
    child.on("error", (error) => { if (rt.child === child && !rt.stopping) this._crashed(rt, `could not start: ${error.message}`); });
    child.on("exit", (code, signal) => {
      peer.close(new Error(`The extension process exited (${signal || code}).`));
      if (rt.child === child && !rt.stopping) this._crashed(rt, `exited (${signal || code})`);
    });
    try {
      await peer.request("activate", { info, mode, settings, main: rt.record.manifest.main }, { timeoutMs: this.activateTimeoutMs });
    } catch (error) {
      rt.stopping = true;
      try { child.kill(); } catch { /* already gone */ }
      rt.stopping = false;
      rt.child = null;
      throw error;
    }
    rt.status = "active";
    rt.error = null;
  }

  /** A contribution is only accepted if the manifest declared it. */
  _register(rt, { kind, id, spec }) {
    const m = rt.record.manifest;
    const declared = {
      view: m.contributes.views.map((v) => v.id),
      command: m.contributes.commands.map((v) => v.id),
      cli: m.contributes.cli.map((v) => v.name),
      mcp: toolNames(m),
    }[kind];
    if (!declared) throw new ExtensionError(`Unknown contribution kind ${kind}.`, "BAD_REQUEST");
    if (!declared.includes(id)) throw new ExtensionError(`${rt.id} registered ${kind} "${id}" but its manifest does not declare it under contributes.`, "NOT_DECLARED");
    if (kind === "mcp" && rt.kind === "installed" && this.isCoreTool(id)) throw new ExtensionError(`${id} is already a Vesra tool and cannot be replaced.`, "NAME_TAKEN");
    rt.registered[kind].set(id, spec || {});
    return true;
  }

  _log(rt, chunk) {
    try {
      const dir = this.services.storageDir(rt.id);
      fs.appendFileSync(path.join(dir, "extension.log"), typeof chunk === "string" ? chunk : Buffer.from(chunk));
    } catch { /* a full disk must not take the host down */ }
  }

  _rotateLog(rt) {
    try {
      const file = path.join(this.services.storageDir(rt.id), "extension.log");
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_CAP) fs.renameSync(file, `${file}.old`);
    } catch { /* best effort */ }
  }

  logPath(id) { return path.join(this.dirs.storageRoot, id, "extension.log"); }

  readLog(id, bytes = 8000) {
    try {
      const data = fs.readFileSync(this.logPath(id));
      return data.subarray(Math.max(0, data.length - bytes)).toString("utf8");
    } catch { return ""; }
  }

  _crashed(rt, why) {
    if (rt.stopping || this._stopped) return;
    const t = this.now();
    rt.crashes = rt.crashes.filter((c) => t - c < this.crashWindowMs);
    rt.crashes.push(t);
    rt.error = why;
    this._log(rt, `[host] crash ${rt.crashes.length} of ${this.crashLimit}: ${why}\n`);
    this._kill(rt);
    if (rt.crashes.length >= this.crashLimit) {
      rt.status = "failed";
      this.runtimes.delete(rt.id);
      const reason = { at: new Date(t).toISOString(), reason: `crashed ${rt.crashes.length} times in ${Math.round(this.crashWindowMs / 60000)} minutes (${why})`, log: this.logPath(rt.id) };
      try { this.disable(rt.id, { cascade: true, actor: "host", reason }); } catch { /* already off */ }
      this.emit("notice", { type: "auto-disabled", id: rt.id, name: rt.record.manifest.name, message: `${rt.record.manifest.name} was turned off: it ${reason.reason}.`, log: reason.log });
      this.reconcile().catch(() => {});
      return;
    }
    rt.status = "restarting";
    this.emit("crash", { id: rt.id, crashes: rt.crashes.length, why });
    rt.timer = setTimeout(() => {
      rt.timer = null;
      this._serial(async () => {
        if (this._stopped || this.runtimes.get(rt.id) !== rt) return;
        try { await this._start(rt); } catch (error) { this._crashed(rt, String((error && error.message) || error)); }
      });
    }, this.restartDelayMs * rt.crashes.length);
    if (rt.timer.unref) rt.timer.unref();
  }

  _kill(rt) {
    const child = rt.child;
    rt.child = null;
    if (child) { try { child.kill(); } catch { /* gone */ } }
    if (rt.peer) rt.peer.close(new Error("The extension was stopped."));
    rt.peer = null;
  }

  async _deactivate(rt) {
    rt.stopping = true;
    clearTimeout(rt.timer);
    try {
      if (rt.kind === "builtin") {
        if (rt.module && typeof rt.module.deactivate === "function") await rt.module.deactivate();
      } else if (rt.peer && !rt.peer.closed) {
        await rt.peer.request("deactivate", {}, { timeoutMs: 3000 });
      }
    } catch (error) { this._log(rt, `deactivate: ${error.message}\n`); }
    this._kill(rt);
    this.runtimes.delete(rt.id);
  }

  async shutdown() {
    this._stopped = true;
    await this._chain;
    for (const rt of [...this.runtimes.values()]) await this._deactivate(rt);
  }

  _pushSettings(rt) {
    const settings = this.settingsOf(rt.id);
    if (rt.kind === "builtin") { if (rt.built) rt.built.updateSettings(settings); }
    else if (rt.peer && !rt.peer.closed) rt.peer.notify("settings", { settings });
  }

  // --- calling into extensions -----------------------------------------------

  _find(kind, id) {
    for (const rt of this.runtimes.values()) if (rt.registered[kind].has(id)) return rt;
    return null;
  }

  async _invoke(rt, kind, id, args) {
    if (rt.status !== "active") throw new ExtensionError(`${rt.id} is ${rt.status === "restarting" ? "restarting after a crash" : "not running"}.`, "NOT_RUNNING");
    if (rt.kind === "builtin") return rt.built.invoke(kind, id, args);
    return rt.peer.request("invoke", { kind, id, args });
  }

  async runCommand(id, args) {
    const rt = this._find("command", id);
    if (!rt) throw new ExtensionError(`No enabled extension provides the command ${id}.`, "NOT_FOUND");
    return this._invoke(rt, "command", id, args);
  }

  async runView(id, args) {
    const rt = this._find("view", id);
    if (!rt) throw new ExtensionError(`No enabled extension provides the view ${id}.`, "NOT_FOUND");
    return this._invoke(rt, "view", id, args);
  }

  async runCli(name, args) {
    const rt = this._find("cli", name);
    if (!rt) throw new ExtensionError(`No enabled extension provides the command ${name}.`, "NOT_FOUND");
    return this._invoke(rt, "cli", name, args);
  }

  async callTool(name, args) {
    const rt = this._find("mcp", name);
    if (!rt) throw new ExtensionError(`No enabled extension provides the tool ${name}.`, "NOT_FOUND");
    return this._invoke(rt, "mcp", name, args || {});
  }

  /** MCP tools registered by running extensions, shaped for tools/list. */
  mcpTools() {
    const out = [];
    for (const rt of this.runtimes.values()) {
      if (rt.status !== "active") continue;
      const declared = new Map(rt.record.manifest.contributes.mcpTools.map((t) => [typeof t === "string" ? t : t.name, typeof t === "string" ? {} : t]));
      for (const [name, spec] of rt.registered.mcp) {
        const d = declared.get(name) || {};
        out.push({
          name, extension: rt.id,
          description: spec.description || d.description || `Provided by the ${rt.record.manifest.name} extension.`,
          inputSchema: spec.inputSchema || d.inputSchema || { type: "object", properties: {} },
        });
      }
    }
    return out;
  }

  /** The names registered by running extensions, for the CLI to dispatch. */
  cliNames() {
    const out = [];
    for (const rt of this.runtimes.values()) for (const name of rt.registered.cli.keys()) out.push(name);
    return out;
  }
}

module.exports = { ExtensionHost, ExtensionError, readManifest };
