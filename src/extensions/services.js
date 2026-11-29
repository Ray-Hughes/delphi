/**
 * The host's side of every ctx call, and the one place permissions are enforced.
 *
 * `call(record, method, args)` is what both a built-in's ctx and a child
 * process's RPC end up in. Each method names the permission it needs; a call
 * without it throws a PermissionError and does nothing. Services that depend on
 * another extension (memory, worktrees, agent, github) also refuse when that
 * built-in is switched off, so a disabled Memory is unreachable from an
 * extension as well as from MCP and the CLI.
 *
 * What does the work is injected: `backend.callTool(name, args)` runs a Delphi
 * MCP tool (tasks, memory and worktrees reuse the server's own rules and audit
 * trail instead of a second implementation). ctx.github is github-client.js and
 * ctx.agent's `run` is agent-runtime.js, both built here on first use;
 * `backend.github`, `backend.agent` (the session verbs) and
 * `backend.agentFallback` replace or extend them, which is how the tests and
 * the app plug in. A service with nothing to run on answers NOT_CONFIGURED and
 * says how to fix it.
 */

const fs = require("fs");
const path = require("path");
const { PermissionError } = require("./permissions");
const { ExtensionError } = require("./errors");
const { GitHubClient, normalizeHost, DEFAULT_HOST } = require("./github-client");
const { AgentRuntime } = require("./agent-runtime");
const checkout = require("./checkout");
const state = require("./state");

const MAX_BODY = 10 * 1024 * 1024;
const DOWNLOAD_DEFAULT = 100 * 1024 * 1024;
const DOWNLOAD_CAP = 512 * 1024 * 1024;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

class Services {
  /**
   * @param {object} host  Provides dirs, isEnabled(id), settingsOf(id), githubHost(), mode(),
   *   auditEnabled(), emit(event, payload), and the backend and fetch it was given.
   */
  constructor(host) {
    this.host = host;
    this._github = null;
    this._agent = null;
  }

  /** The GitHub client: a provider the host was given, or the real one reading its hosts from settings. */
  github() {
    const given = this.host.backend && this.host.backend.github;
    if (given) return given;
    if (!this._github) {
      this._github = new GitHubClient({
        env: this.host.env,
        fetchImpl: this.host.fetchImpl,
        config: () => {
          let host = DEFAULT_HOST;
          try { host = normalizeHost(this.host.githubHost()); } catch { /* a bad setting falls back to github.com */ }
          return { host, hosts: this.host.githubHosts() };
        },
      });
    }
    return this._github;
  }

  agentRuntime() {
    const given = this.host.backend && this.host.backend.agentRuntime;
    if (given) return given;
    if (!this._agent) {
      this._agent = new AgentRuntime({
        env: this.host.env,
        settings: () => this.host.settingsOf("agent"),
        fallback: this.host.backend && this.host.backend.agentFallback,
      });
    }
    return this._agent;
  }

  /** Writes one audit line for a call an extension made (when the audit extension is on, which VA mode forces). */
  auditFor(record, defaults = {}) {
    return (entry) => {
      if (!this.host.auditEnabled()) return false;
      return state.appendAudit(this.host.dirs, { actor: `extension:${record.id}`, extension: record.id, ...defaults, ...entry });
    };
  }

  /** The host a GitHub call goes to, which the extension must hold net: permission for. */
  githubTarget(record, requested) {
    const host = this.github().hostFor ? this.github().hostFor(requested) : normalizeHost(requested || this.host.githubHost());
    const name = host.replace(/:\d+$/, "");
    if (!this.allowedHosts(record).has(name)) throw new PermissionError(record.id, `net:${name === DEFAULT_HOST ? "github" : name}`, `reach ${name} (declare and be granted net:github)`);
    return host;
  }

  need(record, permission, what) {
    if (!record.allowed(permission)) throw new PermissionError(record.id, permission, what);
  }

  requireBuiltin(id, what) {
    if (!this.host.isEnabled(id)) {
      throw new ExtensionError(`${what} needs the ${id} extension, which is switched off. Turn it on with: delphi ext enable ${id}`, "DEPENDENCY_DISABLED");
    }
  }

  tool(name, args) {
    const backend = this.host.backend;
    if (!backend || !backend.callTool) throw new ExtensionError("Delphi's task store is not reachable from here.", "NOT_CONFIGURED");
    return backend.callTool(name, args || {});
  }

  storageDir(id) {
    const dir = path.join(this.host.dirs.storageRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  readStore(id) {
    try { return JSON.parse(fs.readFileSync(path.join(this.storageDir(id), "store.json"), "utf8")); } catch { return {}; }
  }

  writeStore(id, data) {
    const file = path.join(this.storageDir(id), "store.json");
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }

  checkoutWhere(record) {
    const dir = this.storageDir(record.id);
    return { dir: path.join(dir, "worktrees"), registry: path.join(dir, "checkouts.json"), env: this.host.env, resolveRepo: (name) => this.projectFolderFor(name) };
  }

  /** The folder of a Delphi project whose origin remote is owner/name, so an extension can name a repo without knowing paths. */
  async projectFolderFor(name) {
    let projects;
    try { projects = await this.tool("list_project_repos", {}); } catch { return null; }
    const list = Array.isArray(projects) ? projects : (projects && projects.projects) || [];
    const wanted = name.toLowerCase();
    const folders = list.flatMap((p) => (p && Array.isArray(p.repos) ? p.repos : []).filter((r) => r && r.exists).map((r) => r.path));
    for (const folder of new Set(folders)) {
      const url = await new Promise((resolve) => require("child_process").execFile("git", ["remote", "get-url", "origin"], { cwd: folder, windowsHide: true, timeout: 10000 }, (e, out) => resolve(e ? "" : String(out).trim())));
      if (url.replace(/\.git$/i, "").toLowerCase().endsWith(`/${wanted}`) || url.replace(/\.git$/i, "").toLowerCase().endsWith(`:${wanted}`)) return folder;
    }
    return null;
  }

  /** Throwaway checkouts leave a line in the audit log when it is on: what was made or removed, never file contents. */
  async checkoutAudited(record, action, run) {
    const write = this.auditFor(record, { action });
    try {
      const out = await run();
      write({ ok: true, path: out && out.path, sha: out && out.sha, pr: out && out.pr });
      return out;
    } catch (error) {
      write({ ok: false, code: error && error.code });
      throw error;
    }
  }

  githubAudit(record) {
    const write = this.auditFor(record);
    return (entry) => write({ action: entry.graphql ? "github.graphql" : "github.request", ...entry });
  }

  /** The hosts an extension may reach: its granted net: permissions, with net:github resolved. */
  allowedHosts(record) {
    const hosts = new Set();
    for (const p of record.granted()) {
      if (!p.startsWith("net:")) continue;
      const name = p.slice(4);
      if (name === "github") {
        for (const entry of this.host.githubHosts()) {
          const gh = entry.replace(/:\d+$/, "");
          hosts.add(gh);
          if (gh === DEFAULT_HOST) hosts.add("api.github.com");
        }
      } else hosts.add(name);
    }
    return hosts;
  }

  async fetch(record, { url, init = {} }) {
    const impl = this.host.fetchImpl || globalThis.fetch;
    const allowed = this.allowedHosts(record);
    let target = String(url);
    let method = String(init.method || "GET").toUpperCase();
    let body = init.body;
    for (let hop = 0; hop <= 5; hop++) {
      let u;
      try { u = new URL(target); } catch { throw new ExtensionError(`Not a URL: ${target}`, "BAD_REQUEST"); }
      const hostname = u.hostname.toLowerCase();
      if (!allowed.has(hostname)) {
        throw new PermissionError(record.id, `net:${hostname}`, `reach ${hostname} (declare and be granted net:${hostname})`);
      }
      if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(hostname))) {
        throw new ExtensionError(`Only https is allowed (${u.protocol}//${hostname}).`, "BAD_REQUEST");
      }
      const response = await impl(u.href, { method, headers: init.headers, body, redirect: "manual", signal: init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined });
      // Redirects are followed here, hop by hop, so a redirect cannot carry a request to a host the extension was not granted.
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
        target = new URL(response.headers.get("location"), u).href;
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) { method = "GET"; body = undefined; }
        continue;
      }
      const text = await response.text();
      if (text.length > MAX_BODY) throw new ExtensionError("The response is larger than 10 MB.", "TOO_LARGE");
      const headers = {};
      response.headers.forEach((value, key) => { headers[key] = value; });
      return { status: response.status, ok: response.ok, headers, body: text, url: u.href };
    }
    throw new ExtensionError("Too many redirects.", "BAD_REQUEST");
  }

  /**
   * Streams a file into the extension's storage (downloads/<name>), under the same
   * host allowlist, https rule and redirect handling as fetch. The bytes never sit
   * in memory, so the 10 MB fetch limit does not apply; a cap does, and so does the
   * optional sha256, checked before the file is moved into place. Audited without
   * the query string.
   */
  async download(record, { url, sha256, maxBytes, name, timeoutMs } = {}) {
    const impl = this.host.fetchImpl || globalThis.fetch;
    const allowed = this.allowedHosts(record);
    const limit = Math.min(Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DOWNLOAD_DEFAULT, DOWNLOAD_CAP);
    if (sha256 != null && !/^[a-f0-9]{64}$/i.test(String(sha256))) throw new ExtensionError("sha256 must be 64 hex characters.", "BAD_REQUEST");
    let first;
    try { first = new URL(String(url)); } catch { throw new ExtensionError(`Not a URL: ${url}`, "BAD_REQUEST"); }
    const label = String(name || decodeURIComponent(path.posix.basename(first.pathname)) || "download");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(label)) throw new ExtensionError("The file name may use letters, digits, dot, dash and underscore only.", "BAD_REQUEST");
    const write = this.auditFor(record, { action: "network.download" });
    const dir = path.join(this.storageDir(record.id), "downloads");
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, label);
    const part = `${dest}.${process.pid}.part`;
    const audit = { host: first.hostname.toLowerCase(), path: first.pathname, file: label };
    let out = null;
    try {
      let target = first.href;
      let response;
      for (let hop = 0; ; hop++) {
        if (hop > 5) throw new ExtensionError("Too many redirects.", "BAD_REQUEST");
        const u = new URL(target);
        const hostname = u.hostname.toLowerCase();
        if (!allowed.has(hostname)) throw new PermissionError(record.id, `net:${hostname}`, `reach ${hostname} (declare and be granted net:${hostname})`);
        if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(hostname))) throw new ExtensionError(`Only https is allowed (${u.protocol}//${hostname}).`, "BAD_REQUEST");
        response = await impl(u.href, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs || 10 * 60 * 1000) });
        if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { target = new URL(response.headers.get("location"), u).href; continue; }
        break;
      }
      if (!response.ok) throw new ExtensionError(`${new URL(target).hostname} answered ${response.status}.`, "DOWNLOAD_FAILED");
      const declared = Number(response.headers.get("content-length"));
      if (declared > limit) throw new ExtensionError(`The file is ${declared} bytes, over the limit of ${limit}.`, "TOO_LARGE");
      const hash = require("crypto").createHash("sha256");
      let bytes = 0;
      out = fs.openSync(part, "w");
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > limit) throw new ExtensionError(`The download passed the limit of ${limit} bytes and was stopped.`, "TOO_LARGE");
        hash.update(chunk);
        fs.writeSync(out, chunk);
      }
      fs.closeSync(out); out = null;
      const actual = hash.digest("hex");
      if (sha256 && actual !== String(sha256).toLowerCase()) throw new ExtensionError(`The download does not match its checksum, so it was discarded.\n  expected ${String(sha256).toLowerCase()}\n  got      ${actual}`, "CHECKSUM_MISMATCH");
      fs.renameSync(part, dest);
      write({ ok: true, ...audit, bytes, sha256: actual, verified: Boolean(sha256) });
      return { path: dest, bytes, sha256: actual };
    } catch (error) {
      if (out !== null) { try { fs.closeSync(out); } catch { /* already closed */ } }
      try { fs.rmSync(part, { force: true }); } catch { /* a leftover .part is overwritten next time */ }
      write({ ok: false, ...audit, code: error && error.code });
      throw error;
    }
  }

  /** Runs one ctx call. Throws on a missing permission or a disabled dependency. */
  async call(record, method, args = {}) {
    switch (method) {
      case "storage.get": return this.readStore(record.id)[args.key] ?? null;
      case "storage.keys": return Object.keys(this.readStore(record.id));
      case "storage.set": {
        const data = this.readStore(record.id);
        data[String(args.key)] = args.value === undefined ? null : args.value;
        this.writeStore(record.id, data);
        return true;
      }
      case "storage.delete": {
        const data = this.readStore(record.id);
        const had = Object.hasOwn(data, args.key);
        delete data[args.key];
        this.writeStore(record.id, data);
        return had;
      }

      case "projects.list": this.need(record, "projects:read", "see your projects"); this.requireBuiltin("tasks", "ctx.projects"); return this.tool("list_projects", {});
      case "projects.repos": this.need(record, "projects:read", "see the folders attached to your projects"); this.requireBuiltin("tasks", "ctx.projects"); return this.tool("list_project_repos", args && args.project != null ? { project: args.project } : {});

      case "tasks.list": this.need(record, "tasks:read", "read tasks"); return this.tool("list_tasks", args);
      case "tasks.get": this.need(record, "tasks:read", "read tasks"); return this.tool("get_task", args);
      case "tasks.create": this.need(record, "tasks:write", "create tasks"); return this.tool("add_task", args);
      case "tasks.update": this.need(record, "tasks:write", "change tasks"); return this.tool("update_task", args);

      case "memory.remember": this.need(record, "memory:write", "save to memory"); this.requireBuiltin("memory", "ctx.memory"); return this.tool("memory_remember", args);
      case "memory.recall": this.need(record, "memory:read", "search memory"); this.requireBuiltin("memory", "ctx.memory"); return this.tool("memory_recall", args);

      // Footprints: record writes, the rest read. Forgetting one is not offered: deleting is a person's decision.
      case "memory.footprints.record": case "memory.footprints.list": case "memory.footprints.verify": case "memory.footprints.walk": {
        const verb = method.split(".")[2];
        this.need(record, verb === "record" || verb === "walk" ? "memory:write" : "memory:read", `${verb} a memory footprint`);
        this.requireBuiltin("memory", "ctx.memory");
        const write = this.auditFor(record, { action: `memory.footprint.${verb}` });
        try {
          const out = await this.tool(`footprint_${verb}`, args);
          write({ ok: true, id: args.id || (out && out.id) || null, title: verb === "record" ? String(args.title || "").slice(0, 120) : undefined, steps: Array.isArray(args.steps) ? args.steps.length : undefined, outcome: args.outcome });
          return out;
        } catch (error) {
          write({ ok: false, code: error && error.code, id: args.id || null });
          throw error;
        }
      }

      case "worktrees.list":
        this.need(record, "fs:workspace", "list worktrees"); this.requireBuiltin("worktrees", "ctx.worktrees");
        return args.checkouts ? checkout.listCheckouts(this.checkoutWhere(record).registry) : this.tool("workbench_list", args);
      // With a task_id this is a Workbench; with a repo and a pr or ref it is a throwaway detached checkout.
      case "worktrees.create":
        this.need(record, "fs:workspace", "create a worktree"); this.requireBuiltin("worktrees", "ctx.worktrees");
        if (args.task_id == null && args.taskId != null) args = { ...args, task_id: args.taskId };
        return args.task_id != null ? this.tool("workbench_start", args) : this.checkoutAudited(record, "worktrees.checkout", () => checkout.createCheckout(args, this.checkoutWhere(record)));
      // Finish, never discard: it refuses anything unsaved or unpushed, so an extension cannot throw work away.
      case "worktrees.remove":
        this.need(record, "fs:workspace", "remove a worktree"); this.requireBuiltin("worktrees", "ctx.worktrees");
        return args.task_id != null ? this.tool("workbench_finish", args) : this.checkoutAudited(record, "worktrees.release", () => checkout.releaseCheckout(args, this.checkoutWhere(record)));

      case "agent.run": {
        this.need(record, "agent:session", "run an agent");
        this.requireBuiltin("agent", "ctx.agent");
        return this.agentRuntime().run(args, { audit: this.auditFor(record, { action: "agent.run" }) });
      }
      case "agent.cancel":
        this.need(record, "agent:session", "stop an agent run"); this.requireBuiltin("agent", "ctx.agent");
        return { cancelled: this.agentRuntime().cancel(args.runId) };
      case "agent.status":
        this.need(record, "agent:session", "see which agent is available"); this.requireBuiltin("agent", "ctx.agent");
        return this.agentRuntime().detect();
      case "agent.startSession":
      case "agent.resumeSession":
      case "agent.stopSession": {
        this.need(record, "agent:session", "use an agent session");
        this.requireBuiltin("agent", "ctx.agent");
        const provider = this.host.backend && this.host.backend.agent;
        const verb = method.split(".")[1];
        if (!provider || typeof provider[verb] !== "function") {
          throw new ExtensionError("Long-lived agent sessions are not available yet. Use ctx.agent.run for one turn with structured output.", "NOT_CONFIGURED");
        }
        return provider[verb](args, { extension: record.id });
      }

      case "github.config":
        this.need(record, "github:read", "read the GitHub configuration");
        this.requireBuiltin("github", "ctx.github");
        return this.github().status();
      case "github.test": {
        this.need(record, "github:read", "test the GitHub connection");
        this.requireBuiltin("github", "ctx.github");
        return this.github().test({ host: this.githubTarget(record, args.host) }, { audit: this.githubAudit(record) });
      }
      case "github.request": {
        const route = String(args.route || "");
        const verb = (args.route ? route.split(/\s+/)[0] || "GET" : String(args.method || "GET")).toUpperCase();
        this.need(record, verb === "GET" || verb === "HEAD" ? "github:read" : "github:review", `call GitHub (${args.route || `${verb} ${args.path || ""}`})`);
        this.requireBuiltin("github", "ctx.github");
        return this.github().request({ ...args, host: this.githubTarget(record, args.host) }, { audit: this.githubAudit(record) });
      }
      case "github.graphql": {
        // A document that mentions a mutation anywhere is treated as one: failing closed costs a permission, failing open posts as the person.
        const writes = /\bmutation\b/i.test(String(args.query || "").replace(/#[^\n]*/g, ""));
        this.need(record, writes ? "github:review" : "github:read", writes ? "run a GitHub mutation" : "query GitHub");
        this.requireBuiltin("github", "ctx.github");
        return this.github().graphql({ ...args, host: this.githubTarget(record, args.host) }, { audit: this.githubAudit(record) });
      }
      case "github.paginate":
        this.need(record, "github:read", "read from GitHub");
        this.requireBuiltin("github", "ctx.github");
        return this.github().paginate({ ...args, host: this.githubTarget(record, args.host) }, { audit: this.githubAudit(record) });
      case "github.pr.get": case "github.pr.files": case "github.pr.diff": case "github.pr.commits":
      case "github.pr.comments": case "github.pr.reviews": case "github.pr.checks": case "github.pr.list":
        this.need(record, "github:read", "read a pull request");
        this.requireBuiltin("github", "ctx.github");
        return this.github().pr(method.slice("github.pr.".length), { ...args, host: this.githubTarget(record, args.host) }, { audit: this.githubAudit(record) });

      case "ui.notify":
        this.host.emit("notify", { extension: record.id, message: String(args.message || ""), level: args.level || "info" });
        return true;
      case "ui.openDialog": {
        const ui = this.host.backend && this.host.backend.ui;
        if (!ui || typeof ui.openDialog !== "function") throw new ExtensionError("There is no window to show a dialog in.", "NOT_AVAILABLE");
        return ui.openDialog({ ...args, extension: record.id });
      }

      case "commands.execute": return this.host.runCommand(args.id, args.args);

      case "audit.write": {
        const written = this.host.auditEnabled()
          ? require("./state").appendAudit(this.host.dirs, { actor: `extension:${record.id}`, extension: record.id, action: String(args.action || "event"), detail: args.detail ?? null })
          : false;
        return { written };
      }

      case "network.fetch": return this.fetch(record, args);
      case "network.download": return this.download(record, args);

      default:
        throw new ExtensionError(`Unknown ctx call ${method}.`, "UNKNOWN_METHOD");
    }
  }
}

module.exports = { Services, ExtensionError };
