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
 * trail instead of a second implementation), and `backend.agent` and
 * `backend.github` are providers the real Copilot SDK and Octokit will plug
 * into. Until one is set, those two answer "not configured".
 */

const fs = require("fs");
const path = require("path");
const { PermissionError } = require("./permissions");

class ExtensionError extends Error {
  constructor(message, code) { super(message); this.name = "ExtensionError"; this.code = code; }
}

const MAX_BODY = 10 * 1024 * 1024;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

class Services {
  /**
   * @param {object} host  Provides dirs, isEnabled(id), settingsOf(id), githubHost(), mode(),
   *   auditEnabled(), emit(event, payload), and the backend and fetch it was given.
   */
  constructor(host) {
    this.host = host;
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

  /** The hosts an extension may reach: its granted net: permissions, with net:github resolved. */
  allowedHosts(record) {
    const hosts = new Set();
    for (const p of record.granted()) {
      if (!p.startsWith("net:")) continue;
      const name = p.slice(4);
      if (name === "github") {
        const gh = String(this.host.githubHost()).toLowerCase();
        hosts.add(gh);
        hosts.add(gh === "github.com" ? "api.github.com" : gh);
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

      case "tasks.list": this.need(record, "tasks:read", "read tasks"); return this.tool("list_tasks", args);
      case "tasks.get": this.need(record, "tasks:read", "read tasks"); return this.tool("get_task", args);
      case "tasks.create": this.need(record, "tasks:write", "create tasks"); return this.tool("add_task", args);
      case "tasks.update": this.need(record, "tasks:write", "change tasks"); return this.tool("update_task", args);

      case "memory.remember": this.need(record, "memory:write", "save to memory"); this.requireBuiltin("memory", "ctx.memory"); return this.tool("memory_remember", args);
      case "memory.recall": this.need(record, "memory:read", "search memory"); this.requireBuiltin("memory", "ctx.memory"); return this.tool("memory_recall", args);

      case "worktrees.list": this.need(record, "fs:workspace", "list worktrees"); this.requireBuiltin("worktrees", "ctx.worktrees"); return this.tool("workbench_list", args);
      case "worktrees.create": this.need(record, "fs:workspace", "create a worktree"); this.requireBuiltin("worktrees", "ctx.worktrees"); return this.tool("workbench_start", args);
      // Finish, never discard: it refuses anything unsaved or unpushed, so an extension cannot throw work away.
      case "worktrees.remove": this.need(record, "fs:workspace", "remove a worktree"); this.requireBuiltin("worktrees", "ctx.worktrees"); return this.tool("workbench_finish", args);

      case "agent.startSession":
      case "agent.resumeSession":
      case "agent.stopSession": {
        this.need(record, "agent:session", "use an agent session");
        this.requireBuiltin("agent", "ctx.agent");
        const provider = this.host.backend && this.host.backend.agent;
        const verb = method.split(".")[1];
        if (!provider || typeof provider[verb] !== "function") {
          throw new ExtensionError("The agent connection is not configured: no Copilot session provider is installed in this build of Delphi yet.", "NOT_CONFIGURED");
        }
        return provider[verb](args, { extension: record.id });
      }

      case "github.config":
        this.need(record, "github:read", "read the GitHub configuration");
        this.requireBuiltin("github", "ctx.github");
        return { host: this.host.githubHost(), configured: Boolean(this.host.backend && this.host.backend.github) };
      case "github.request": {
        const route = String(args.route || "");
        const verb = (route.split(/\s+/)[0] || "GET").toUpperCase();
        this.need(record, verb === "GET" || verb === "HEAD" ? "github:read" : "github:review", `call GitHub (${route})`);
        this.requireBuiltin("github", "ctx.github");
        const provider = this.host.backend && this.host.backend.github;
        if (!provider || typeof provider.request !== "function") {
          throw new ExtensionError(`The GitHub connection is not configured: no authenticated client for ${this.host.githubHost()} is set up in this build of Delphi yet.`, "NOT_CONFIGURED");
        }
        return provider.request(route, args.params || {}, { host: this.host.githubHost(), extension: record.id });
      }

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

      default:
        throw new ExtensionError(`Unknown ctx call ${method}.`, "UNKNOWN_METHOD");
    }
  }
}

module.exports = { Services, ExtensionError };
