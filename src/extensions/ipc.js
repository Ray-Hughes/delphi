/**
 * The extension system's IPC surface, for the app's main process.
 *
 * main.js passes its own `handle` (the one that wraps results as { ok, data })
 * and `send`, so this file stays free of Electron and can be tested with fakes.
 * Channel names are the contract the Extensions screen is built against; they
 * are listed in docs/extensions.md and mirrored by window.delphi.extensions in
 * preload.js.
 */
const state = require("./state");
const { createHost } = require("./index");

/**
 * Why a just-updated extension is not running, or null when it is fine.
 *
 * `status` in host.list() is one of active, enabled, disabled, blocked,
 * incompatible, invalid, restarting or failed; there is no "error". An update is
 * judged by the ones that mean it was meant to run and is not. "disabled" is not
 * among them, since a person may have had the extension off before updating, but
 * `autoDisabled` is: the host switched it off after crashes.
 */
const NOT_RUNNING = new Set(["failed", "restarting", "invalid", "incompatible", "blocked"]);
function failureOf(entry) {
  if (!entry) return null;
  if (entry.autoDisabled) return String(entry.autoDisabled);
  if (NOT_RUNNING.has(entry.status)) return entry.reason || entry.status;
  return null;
}

/**
 * Builds the app's host and registers every channel. Returns { host, installer,
 * shutdown }. `callTool` reaches the MCP server's tools (tasks, memory, worktrees
 * for ctx); it is only called when an extension asks for one.
 */
function register({ handle, send, env = process.env, dbPath, dirs, callTool, backend = {}, fetchImpl, appVersion } = {}) {
  const resolved = dirs || state.resolveDirs({ env });
  state.seed(resolved, { dbPath });
  const { host, installer } = createHost({
    dirs: resolved, env, fetchImpl, appVersion,
    backend: { ...backend, callTool: callTool || (async () => { throw new Error("The Delphi server is not available."); }) },
    isCoreTool: () => false,
  });

  // Anything that changes what is on is announced, so the screen refetches.
  const changed = (detail = {}) => send("ext-event", { type: "changed", ...detail });
  host.on("changed", changed);
  host.on("notice", (notice) => send("ext-event", { type: "notice", ...notice }));

  // A write by the CLI or the MCP server shows up as a changed state file.
  let last = null;
  const poll = setInterval(() => {
    try {
      const text = require("node:fs").readFileSync(resolved.stateFile, "utf8");
      if (last !== null && text !== last) host.reconcile().then(() => changed({ external: true }), () => {});
      last = text;
    } catch { /* no state yet */ }
  }, 2000);
  poll.unref();

  const done = async (fn) => { const r = await fn(); await host.reconcile(); changed(); return r; };

  handle("ext:list", () => host.list());
  handle("ext:contributions", () => host.contributions());
  handle("ext:toggle", ({ id, enabled, enableRequires, cascade } = {}) => done(() => {
    if (enabled) host.enable(id, { enableRequires: Boolean(enableRequires), actor: "ui" });
    else host.disable(id, { cascade: Boolean(cascade), actor: "ui" });
    return host.list().find((e) => e.id === id);
  }));
  handle("ext:grant", ({ id, permissions } = {}) => done(() => host.grant(id, permissions, { actor: "ui" })));
  handle("ext:library", ({ search } = {}) => installer.browse({ search }));
  // Install is two calls so the permission list is shown before anything is placed.
  handle("ext:plan", async (source) => installer.summary(await installer.prepare(source)));
  handle("ext:install", ({ token, confirmed, enableRequires } = {}) =>
    done(() => installer.commit(token, { confirmed: confirmed === true, enableRequires: Boolean(enableRequires), actor: "ui" })));
  handle("ext:cancel", ({ token } = {}) => { installer.discard(token); return true; });
  handle("ext:update", ({ id, confirmed } = {}) => done(() => installer.update(id, {
    confirm: async () => confirmed === true, actor: "ui",
    verify: async (target) => {
      await host.reconcile();
      const why = failureOf(host.list().find((x) => x.id === target));
      if (why) throw new Error(why);
    },
  })));
  handle("ext:rollback", ({ id } = {}) => done(() => installer.rollback(id, { actor: "ui" })));
  handle("ext:remove", ({ id, keepData, cascade } = {}) => done(() => installer.remove(id, { keepData: Boolean(keepData), cascade: Boolean(cascade), actor: "ui" })));
  handle("ext:setLibrary", ({ url } = {}) => { host.setLibraryUrl(url || null); return host.libraryUrl(); });
  handle("ext:settings:get", ({ id } = {}) => host.settingsOf(id));
  handle("ext:settings:set", ({ id, key, value } = {}) => { host.setSetting(id, key, value); changed({ id }); return host.settingsOf(id); });
  handle("ext:command", ({ id, args } = {}) => host.runCommand(id, args));
  handle("ext:view", ({ id, args } = {}) => host.runView(id, args));
  handle("ext:logs", ({ id } = {}) => host.readLog(id));
  handle("ext:vaMode", ({ value } = {}) => { if (typeof value === "boolean") host.setVaMode(value, { actor: "ui" }); return host.vaMode(); });

  // Settings, Integrations. These are the person's own checks, so they are not held to an extension's permissions.
  handle("ext:github:status", () => host.services.github().status());
  handle("ext:github:test", ({ host: target } = {}) => host.services.github().test({ host: target }, {
    audit: (entry) => host.audit(entry.graphql ? "github.graphql" : "github.request", { ...entry, actor: "ui" }),
  }));
  handle("ext:agent:status", () => host.services.agentRuntime().detect());

  host.reconcile().catch(() => {});
  return { host, installer, shutdown: () => { clearInterval(poll); return host.shutdown(); } };
}

module.exports = { register, failureOf };
