#!/usr/bin/env node
// test-runtime: node
// The MCP server's tool list follows the extension state: a built-in that is
// off takes its tools away, and an installed extension's tools are merged in
// while it is on. Runs the real agent/mcp_server.js.

const { env: getEnv } = require("../env");
const fs = require("node:fs");
const path = require("node:path");
const t = require("./ext_helpers");
const { openServer } = require("../sheet/client");
const state = require("../src/extensions/state");

const MEMORY = ["memory_remember", "memory_recall", "memory_verify"];
const WORKTREES = ["workbench_list", "workbench_start", "workbench_finish"];
const QUEUE = ["queue_next", "queue_status"];
const AGENT = ["handoff_send", "second_opinion", "list_agents"];
const AUDIT = ["recent_activity"];
const CORE = ["whoami", "list_tasks", "add_task", "get_task", "update_task", "list_projects"];

const MAIN = `exports.activate = async (ctx) => { await ctx.mcp.registerTool("lib_ver", { description: "version", inputSchema: { type: "object", properties: {} } }, async () => ({ version: ctx.extension.version })); };`;

function open(box) {
  const server = openServer({
    command: process.execPath,
    clientName: "ext-test",
    timeoutMs: 20000,
    env: {
      VESRA_DATA_DIR: getEnv("DATA_DIR", box.env), VESRA_DB: path.join(getEnv("DATA_DIR", box.env), "vesra.db"),
      VESRA_EXTENSIONS_DIR: getEnv("EXTENSIONS_DIR", box.env), VESRA_EXT_DEFAULTS: "", VESRA_VA_MODE: "",
    },
  });
  return server;
}

const names = async (server) => (await server.request("tools/list", {})).tools.map((x) => x.name);
const hasAll = (list, wanted) => wanted.every((n) => list.includes(n));
const hasNone = (list, unwanted) => unwanted.every((n) => !list.includes(n));

(async () => {
  t.section("defaults: only tasks is on");
  {
    const box = t.sandbox();
    const server = open(box);
    await server.start();
    const list = await names(server);
    t.check("the core tools are listed", hasAll(list, CORE));
    t.check("memory, worktrees, planner, agent and audit tools are not", hasNone(list, [...MEMORY, ...WORKTREES, ...QUEUE, ...AGENT, ...AUDIT]));
    const error = await t.thrown(() => server.call("memory_recall", { query: "x" }));
    t.check("calling a tool of a disabled built-in says how to turn it on", Boolean(error) && /memory extension, which is off/.test(error.message) && /vesra ext enable memory/.test(error.message), error && error.message);
    server.close();
    box.cleanup();
  }

  t.section("toggling a built-in changes the list");
  {
    const box = t.sandbox();
    const server = open(box);
    await server.start();
    t.check("memory off at first", hasNone(await names(server), MEMORY));

    const { host } = t.newHost(box);
    host.enable("memory");
    t.check("turning memory on adds its tools to the running server", hasAll(await names(server), MEMORY));
    t.check("and leaves the others off", hasNone(await names(server), WORKTREES));
    host.enable("worktrees");
    host.enable("planner");
    host.enable("agent");
    const all = await names(server);
    t.check("each built-in brings its own tools", hasAll(all, [...WORKTREES, ...QUEUE, ...AGENT]));
    host.disable("memory");
    const after = await names(server);
    t.check("turning memory off takes its tools away again, and only its tools", hasNone(after, MEMORY) && hasAll(after, [...WORKTREES, ...QUEUE, ...AGENT, ...CORE]));
    host.setVaMode(true);
    t.check("VA mode puts the audit tool on", hasAll(await names(server), AUDIT));
    server.close();
    await host.shutdown();
    box.cleanup();
  }

  t.section("installed extensions are merged in");
  {
    const box = t.sandbox();
    const { host, installer } = t.newHost(box);
    const man = t.manifest({ id: "lib", name: "Lib", contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: [{ name: "lib_ver", description: "version", inputSchema: { type: "object", properties: {} } }] } });
    const pkg = t.writePackage(box, "lib.tgz", man, { "main.js": MAIN });
    await installer.install({ file: pkg.file, sha256: pkg.sha256 }, { confirm: () => true });
    const server = open(box);
    await server.start();
    t.check("an enabled extension's tool is listed", (await names(server)).includes("lib_ver"));
    t.check("and callable", (await server.call("lib_ver", {})).version === "1.0.0");
    host.disable("lib");
    t.check("disabling it removes the tool", !(await names(server)).includes("lib_ver"));
    const error = await t.thrown(() => server.call("lib_ver", {}));
    t.check("and calling it fails", Boolean(error));
    server.close();
    await host.shutdown();
    box.cleanup();
  }

  t.section("upgrading keeps what was on");
  {
    const box = t.sandbox();
    const db = path.join(box.root, "vesra.db");
    fs.writeFileSync(db, "");
    state.seed(box.dirs, { dbPath: db });
    const seeded = state.load(box.dirs);
    t.check("an existing database seeds memory, worktrees, agent, planner and audit on", seeded.seeded === "upgrade" && ["memory", "worktrees", "agent", "planner", "audit"].every((id) => seeded.extensions[id] && seeded.extensions[id].enabled === true));
    const fresh = t.sandbox();
    state.seed(fresh.dirs, { dbPath: path.join(fresh.root, "none.db") });
    t.check("a new install seeds nothing on", state.load(fresh.dirs).seeded === "fresh" && Object.keys(state.load(fresh.dirs).extensions).length === 0);
    box.cleanup();
    fresh.cleanup();
  }

  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });
