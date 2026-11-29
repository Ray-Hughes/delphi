/**
 * Builds the `ctx` an extension is handed: the only door into Delphi.
 *
 * The same factory serves both kinds of extension. A built-in runs in the main
 * process and its `call` goes straight to the host's services; an installable
 * one runs in a child process and its `call` is a JSON-RPC request to the host.
 * Either way the host checks the permission before doing anything, so there is
 * one set of rules and one place they are enforced (services.js). Nothing here
 * decides what an extension may do; this is only the shape of the API.
 *
 * Registrations (commands, CLI subcommands, MCP tools, views) keep their
 * handler on this side and tell the host the name and spec. The host invokes by
 * name. A registration the manifest did not declare is refused by the host.
 */

const API_VERSION = "0.1.0";

/**
 * @typedef {object} Ctx  See src/extensions/api.d.ts for the full contract.
 */

function buildCtx({ info, call, register, mode, settings: initialSettings = {} }) {
  const handlers = new Map();
  const watchers = new Set();
  let settings = { ...initialSettings };

  const group = (ns, names) => Object.fromEntries(names.map((name) => [name, (args) => call(`${ns}.${name}`, args)]));
  const registrar = (kind) => (id, spec, handler) => {
    if (typeof handler !== "function") return Promise.reject(new TypeError(`${kind} ${id}: a handler function is required`));
    handlers.set(`${kind}:${id}`, handler);
    return register(kind, id, spec || {});
  };
  const addView = registrar("view");
  const addCommand = registrar("command");
  const addCli = registrar("cli");
  const addTool = registrar("mcp");

  const ctx = {
    apiVersion: API_VERSION,
    extension: { ...info },
    storage: {
      dir: info.storageDir,
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value }),
      delete: (key) => call("storage.delete", { key }),
      keys: () => call("storage.keys", {}),
    },
    settings: {
      get: (key) => settings[key],
      all: () => ({ ...settings }),
      onChange: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    },
    tasks: group("tasks", ["list", "get", "create", "update"]),
    projects: group("projects", ["list", "repos"]),
    memory: { ...group("memory", ["remember", "recall"]), footprints: group("memory.footprints", ["record", "list", "verify", "walk"]) },
    worktrees: group("worktrees", ["list", "create", "remove"]),
    agent: group("agent", ["run", "cancel", "status", "startSession", "resumeSession", "stopSession"]),
    github: {
      ...group("github", ["request", "config", "test", "graphql", "paginate"]),
      pr: group("github.pr", ["get", "files", "diff", "commits", "comments", "reviews", "checks", "list"]),
    },
    ui: {
      // spec: { title? } , handler: (args) => result, called when the UI opens the view's backend
      registerView: (id, handler) => addView(id, {}, typeof handler === "function" ? handler : () => ({})),
      notify: (message, options) => call("ui.notify", { message, ...(options || {}) }),
      openDialog: (spec) => call("ui.openDialog", spec),
    },
    commands: {
      register: (id, handler) => addCommand(id, {}, handler),
      execute: (id, args) => call("commands.execute", { id, args }),
    },
    cli: { register: (name, handler) => addCli(name, {}, handler) },
    mcp: {
      registerTool: (name, spec, handler) => addTool(name, { description: spec && spec.description, inputSchema: spec && spec.inputSchema }, handler),
    },
    audit: { write: (action, detail) => call("audit.write", { action, detail }) },
    network: {
      mode,
      fetch: (url, init) => call("network.fetch", { url, init }),
      download: (url, options) => call("network.download", { url, ...(options || {}) }),
    },
  };

  return {
    ctx,
    /** Runs a registered handler by kind and id. */
    invoke(kind, id, args) {
      const handler = handlers.get(`${kind}:${id}`);
      if (!handler) throw new Error(`The extension registered no ${kind} called ${id}.`);
      return handler(args);
    },
    has: (kind, id) => handlers.has(`${kind}:${id}`),
    /** The host changed this extension's settings. */
    updateSettings(next) {
      const before = settings;
      settings = { ...next };
      for (const fn of watchers) {
        try { fn(settings, before); } catch { /* a watcher's bug is not the host's */ }
      }
    },
  };
}

module.exports = { API_VERSION, buildCtx };
