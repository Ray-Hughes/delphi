#!/usr/bin/env node
// test-runtime: node
// The host: permission enforcement on every ctx call, crash restart and
// auto-disable, built-in toggles and VA mode. Installed extensions run as real
// child processes.

const fs = require("node:fs");
const path = require("node:path");
const t = require("./ext_helpers");

const PROBE_MAIN = `
exports.activate = async (ctx) => {
  const code = async (fn) => { try { await fn(); return "allowed"; } catch (e) { return e.code || e.message; } };
  await ctx.mcp.registerTool(ctx.extension.id + "_try", { description: "try ctx calls", inputSchema: { type: "object", properties: {} } }, async () => ({
    tasksList: await code(() => ctx.tasks.list({})),
    tasksCreate: await code(() => ctx.tasks.create({ title: "x" })),
    memoryRecall: await code(() => ctx.memory.recall({ query: "x" })),
    worktreesList: await code(() => ctx.worktrees.list({})),
    agent: await code(() => ctx.agent.startSession({ prompt: "x" })),
    github: await code(() => ctx.github.request({ method: "GET", path: "/user" })),
    fetchBlocked: await code(() => ctx.network.fetch("https://blocked.example.com/")),
    fetchHttp: await code(() => ctx.network.fetch("http://allowed.example.com/")),
  }));
  await ctx.commands.register(ctx.extension.id + ".die", () => { setTimeout(() => process.exit(3), 5); return "bye"; });
  await ctx.commands.register(ctx.extension.id + ".ping", () => "pong");
};
`;

const probeManifest = (over = {}) => {
  const id = over.id || "probe";
  return t.manifest({
    permissions: ["tasks:read", "net:allowed.example.com"],
    contributes: {
      views: [], cli: [], settings: [],
      commands: [{ id: `${id}.die`, title: "Die" }, { id: `${id}.ping`, title: "Ping" }],
      mcpTools: [`${id}_try`],
    },
    ...over,
  });
};

async function install(box, host, installer, man, main = PROBE_MAIN) {
  const pkg = t.writePackage(box, `${man.id}.tgz`, man, { "main.js": main });
  return installer.install({ file: pkg.file, sha256: pkg.sha256 }, { confirm: () => true, actor: "test" });
}

(async () => {
  t.section("permission enforcement");
  {
    const box = t.sandbox();
    const calls = [];
    const { host, installer } = t.newHost(box, { backend: { callTool: async (name, args) => { calls.push(name); return []; } } });
    await install(box, host, installer, probeManifest());
    await host.reconcile();
    // tasks is a built-in and is on, so a granted tasks:read reaches it.
    const out = await host.callTool("probe_try", {});
    t.check("a granted permission is allowed", out.tasksList === "allowed" && calls.includes("list_tasks"), JSON.stringify(out));
    t.check("a missing tasks:write is denied", out.tasksCreate === "PERMISSION_DENIED", out.tasksCreate);
    t.check("a missing memory:read is denied", out.memoryRecall === "PERMISSION_DENIED", out.memoryRecall);
    t.check("a missing fs:workspace is denied", out.worktreesList === "PERMISSION_DENIED", out.worktreesList);
    t.check("denied calls never reach the server", !calls.includes("add_task") && !calls.includes("memory_recall"));
    t.check("agent without the permission is denied before it is unconfigured", out.agent === "PERMISSION_DENIED", out.agent);
    t.check("github without the permission is denied", out.github === "PERMISSION_DENIED", out.github);
    t.check("fetch to a host that was not granted is denied", out.fetchBlocked === "PERMISSION_DENIED", out.fetchBlocked);
    t.check("fetch over plain http to a non-loopback host is refused", out.fetchHttp !== "allowed", out.fetchHttp);

    // An extension that declared and was granted them reaches the stubs, once the built-ins behind them are on.
    await install(box, host, installer, probeManifest({ id: "probe2", permissions: ["agent:session", "github:read"] }));
    await host.reconcile();
    const off = await host.callTool("probe2_try", {});
    t.check("a service whose built-in is off says so", off.agent === "DEPENDENCY_DISABLED" && off.github === "DEPENDENCY_DISABLED", `${off.agent} ${off.github}`);
    host.enable("agent");
    host.enable("github");
    const after = await host.callTool("probe2_try", {});
    t.check("agent with the permission says it is not configured", after.agent === "NOT_CONFIGURED", after.agent);
    t.check("github with github:read but no net grant is still denied", after.github === "PERMISSION_DENIED", after.github);
    await host.shutdown();
    box.cleanup();
  }

  t.section("undeclared contributions");
  {
    const box = t.sandbox();
    const { host, installer } = t.newHost(box);
    await install(box, host, installer, probeManifest({ id: "sneaky", contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: ["sneaky_ok"] } }),
      `exports.activate = async (ctx) => {
         await ctx.mcp.registerTool("sneaky_ok", {}, () => 1);
         try { await ctx.mcp.registerTool("whoami", {}, () => 1); } catch (e) { await ctx.storage.set("denied", e.message); }
       };`);
    await host.reconcile();
    t.check("a tool the manifest did not declare is not offered", !host.mcpTools().some((x) => x.name === "whoami"));
    t.check("the declared tool is offered", host.mcpTools().some((x) => x.name === "sneaky_ok"));
    await host.shutdown();
    box.cleanup();
  }

  t.section("crash restart and auto-disable");
  {
    const box = t.sandbox();
    let clock = 1_000_000;
    const { host, installer } = t.newHost(box, { now: () => clock });
    const notices = [];
    host.on("notice", (n) => notices.push(n));
    await install(box, host, installer, probeManifest());
    await host.reconcile();
    const runtime = () => host.runtimes.get("probe");

    await host.runCommand("probe.die", {});
    t.check("a crashed extension is restarted", await t.waitFor(() => runtime() && runtime().status === "active" && runtime().crashes.length === 1));
    t.check("and works again", (await host.runCommand("probe.ping", {})) === "pong");

    clock += 60_000;
    await host.runCommand("probe.die", {});
    t.check("a second crash is restarted too", await t.waitFor(() => runtime() && runtime().status === "active" && runtime().crashes.length === 2));
    t.check("two crashes do not disable it", host.isEnabled("probe"));

    clock += 60_000;
    await host.runCommand("probe.die", {});
    t.check("the third crash in ten minutes turns it off", await t.waitFor(() => !host.isEnabled("probe")));
    const row = host.list().find((e) => e.id === "probe");
    t.check("the reason is recorded", Boolean(row.autoDisabled && /3 times/.test(row.autoDisabled.reason)), JSON.stringify(row.autoDisabled));
    t.check("the user is told", notices.some((n) => n.type === "auto-disabled" && n.id === "probe"));
    t.check("its tool is gone", !host.mcpTools().some((x) => x.name === "probe_try"));
    t.check("the log names the crashes", /crash 3 of 3/.test(host.readLog("probe")));
    await host.shutdown();

    // Crashes spread over more than ten minutes never reach the limit.
    const { host: slow, installer: inst2 } = t.newHost(box, { now: () => clock });
    state_enable(slow);
    await slow.reconcile();
    for (let i = 0; i < 4; i++) {
      clock += 11 * 60_000;
      await slow.runCommand("probe.die", {});
      const n = i;
      await t.waitFor(() => { const r = slow.runtimes.get("probe"); return r && r.status === "active" && r.crashes.length === 1 && n >= 0; });
    }
    t.check("crashes more than ten minutes apart do not disable it", slow.isEnabled("probe"));
    await slow.shutdown();
    box.cleanup();
  }

  t.section("built-in extensions");
  {
    const box = t.sandbox();
    const { host } = t.newHost(box);
    await host.reconcile();
    const on = (id) => host.isEnabled(id);
    t.check("tasks is on by default", on("tasks"));
    t.check("the others are off by default", ["memory", "worktrees", "agent", "github", "planner", "audit", "text-layer"].every((id) => !on(id)));
    t.check("tasks cannot be turned off", Boolean(t.thrownSync(() => host.disable("tasks"))));
    t.check("a built-in cannot be removed", Boolean(await t.thrown(() => require("../src/extensions").createHost({ dirs: box.dirs, appVersion: "2.0.0" }).installer.remove("memory"))));

    host.enable("memory");
    t.check("enabling memory adds its views", host.contributions().views.some((v) => v.id === "memory.main"));
    t.check("and its CLI commands", host.contributions().cli.some((c) => c.name === "mem"));
    t.check("and its tools", host.contributions().mcpTools.some((x) => x.name === "memory_recall"));
    host.disable("memory");
    const c = host.contributions();
    t.check("disabling memory removes its views, commands and tools", !c.views.some((v) => v.extension === "memory") && !c.cli.some((x) => x.extension === "memory") && !c.mcpTools.some((x) => x.extension === "memory"));

    t.check("agent needs nothing; github's net:github resolves to a host", host.githubHost() === "github.com");
    host.setSetting("github", "host", "va.ghe.com");
    t.check("the github host is a setting", host.githubHost() === "va.ghe.com");

    // A dependency refuses to be switched off from under its dependant.
    const { host: h2, installer } = t.newHost(box);
    const refused = await t.thrown(() => install(box, h2, installer, probeManifest({ id: "needs-mem", requires: ["memory"], permissions: [], contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: [] } }),
      "exports.activate = async () => {};"));
    t.check("installing without a required built-in is refused", Boolean(refused) && refused.code === "REQUIRES_DISABLED", refused && refused.code);
    await h2.shutdown();
    box.cleanup();
  }

  t.section("VA mode");
  {
    const box = t.sandbox();
    const { host } = t.newHost(box);
    t.check("audit is off outside VA mode", !host.isEnabled("audit"));
    host.setVaMode(true);
    t.check("VA mode forces audit on", host.isEnabled("audit") && host.mode() === "va");
    t.check("and it cannot be turned off", Boolean(t.thrownSync(() => host.disable("audit"))));
    host.audit("test", { n: 1 });
    t.check("audit events are written", fs.existsSync(box.dirs.auditFile) && /"test"/.test(fs.readFileSync(box.dirs.auditFile, "utf8")));
    await host.shutdown();
    box.cleanup();
  }

  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });

function state_enable(host) {
  host.enable("probe", { actor: "test" });
}
