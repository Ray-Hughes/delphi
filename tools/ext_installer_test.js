#!/usr/bin/env node
// test-runtime: node
// The installer and library: checksum, compatibility, confirmation, update and
// rollback, uninstall, VA mode. The registry is served from a local http server.

const { env: getEnv } = require("../env");
const fs = require("node:fs");
const path = require("node:path");
const t = require("./ext_helpers");
const library = require("../src/extensions/library");

const MAIN = `exports.activate = async (ctx) => { await ctx.mcp.registerTool("lib_ver", {}, async () => ctx.extension.version); await ctx.storage.set("seen", 1); };`;
const man = (version, over = {}) => t.manifest({
  id: "lib", name: "Lib", version, permissions: ["tasks:read"],
  contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: ["lib_ver"] },
  ...over,
});

(async () => {
  const v1 = t.pack(man("1.0.0"), { "main.js": MAIN });
  const v11 = t.pack(man("1.1.0"), { "main.js": MAIN });
  const v12 = t.pack(man("1.2.0", { permissions: ["tasks:read", "tasks:write"] }), { "main.js": MAIN });
  const broken = t.pack(man("1.3.0"), { "main.js": "throw new Error('does not start');" });
  const future = t.pack(man("2.0.0", { vesra: ">=9.0.0" }), { "main.js": MAIN });
  const needy = t.pack(t.manifest({ id: "needy", name: "Needy", requires: ["nothing-like-this"], contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: [] } }), { "main.js": MAIN });

  const entry = (releases, over = {}) => ({
    id: "lib", name: "Lib", description: "A library extension", author: "tests", vaApproved: false, releases, ...over,
  });
  const rel = (pkg, over = {}) => ({ asset: "lib.tgz", sha256: pkg.sha256, ...over });
  const state = { registry: null };
  const routes = new Proxy({}, { get: (_o, key) => (key === "/registry.json" ? JSON.stringify(state.registry) : assets[key]) });
  const assets = {
    "/v1.tgz": v1.tgz, "/v11.tgz": v11.tgz, "/v12.tgz": v12.tgz, "/broken.tgz": broken.tgz, "/future.tgz": future.tgz, "/needy.tgz": needy.tgz,
  };
  const web = await t.serve(routes);
  const url = (n) => `${web.base}/${n}`;

  const box = t.sandbox();
  box.env.VESRA_LIBRARY_URL = url("registry.json");
  const { host, installer } = t.newHost(box);
  host.setVaMode(true); // audits every install step from the start
  const yes = () => true;
  const installed = () => fs.existsSync(path.join(box.dirs.extensionsDir, "lib"));

  t.section("checksum and confirmation");
  state.registry = { extensions: [entry({ "1.0.0": { asset: "v1.tgz", sha256: "0".repeat(64) } })] };
  let err = await t.thrown(() => installer.install({ id: "lib" }, { confirm: yes }));
  t.check("a checksum mismatch stops the install", Boolean(err) && err.code === "CHECKSUM_MISMATCH", err && err.code);
  t.check("and nothing is left on disk or in the state", !installed() && !host.state().extensions.lib && !fs.existsSync(path.join(box.dirs.extensionsDir, ".staging")) || fs.readdirSync(path.join(box.dirs.extensionsDir, ".staging")).length === 0);

  state.registry = { extensions: [entry({ "1.0.0": { asset: "v1.tgz", sha256: v1.sha256 } })] };
  let shown = null;
  err = await t.thrown(() => installer.install({ id: "lib" }, { confirm: (s) => { shown = s; return false; } }));
  t.check("declining the permissions installs nothing", Boolean(err) && err.code === "NOT_CONFIRMED" && !installed());
  t.check("the confirmation lists the permissions and the verified checksum", shown && shown.permissions.some((p) => p.permission === "tasks:read") && shown.checksumVerified === true && shown.sha256 === v1.sha256);
  err = await t.thrown(() => installer.install({ id: "lib" }, {}));
  t.check("no confirmation callback means no install", Boolean(err) && !installed());

  const result = await installer.install({ id: "lib" }, { confirm: yes });
  t.check("a confirmed install lands in extensions/<id>/<version>", result.version === "1.0.0" && fs.existsSync(path.join(box.dirs.extensionsDir, "lib", "1.0.0", "vesra-extension.json")));
  t.check("it is switched on and active", host.isEnabled("lib"));
  await host.reconcile();
  t.check("and its tool answers", (await host.callTool("lib_ver", {})) === "1.0.0");

  t.section("compatibility and requirements");
  state.registry = { extensions: [entry({ "1.0.0": { asset: "v1.tgz", sha256: v1.sha256 }, "2.0.0": { asset: "future.tgz", sha256: future.sha256, vesra: ">=9.0.0" } }, { latest: "2.0.0" })] };
  err = await t.thrown(() => installer.prepare({ id: "lib" }));
  t.check("a release for a newer Vesra is refused and names a version that works", Boolean(err) && err.code === "INCOMPATIBLE" && /1\.0\.0/.test(err.message), err && err.message);
  const local = t.writePackage(box, "future.tgz", man("2.0.0", { vesra: ">=9.0.0" }), { "main.js": MAIN });
  err = await t.thrown(() => installer.prepare({ file: local.file, sha256: local.sha256 }));
  t.check("a local package's own vesra range is checked too", Boolean(err) && err.code === "INCOMPATIBLE");
  const needyFile = t.writePackage(box, "needy.tgz", t.manifest({ id: "needy", name: "Needy", requires: ["nothing-like-this"], contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: [] } }), { "main.js": MAIN });
  err = await t.thrown(() => installer.prepare({ file: needyFile.file }));
  t.check("a requirement that does not exist is refused", Boolean(err) && err.code === "MISSING_REQUIRES");
  const notAPackage = path.join(box.root, "bad.tgz");
  fs.writeFileSync(notAPackage, "garbage");
  err = await t.thrown(() => installer.prepare({ file: notAPackage }));
  t.check("a file that is not a package is refused", Boolean(err) && err.code === "BAD_PACKAGE");
  const clash = t.writePackage(box, "clash.tgz", man("1.0.0", { id: "memory", name: "Memory", contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: [] } }), { "main.js": MAIN });
  err = await t.thrown(() => installer.prepare({ file: clash.file }));
  t.check("a package cannot replace a built-in", Boolean(err) && err.code === "NAME_TAKEN");

  t.section("update and rollback");
  state.registry = { extensions: [entry({ "1.0.0": rel(v1, { asset: "v1.tgz" }), "1.1.0": rel(v11, { asset: "v11.tgz" }) }, { latest: "1.1.0" })] };
  let up = await installer.update("lib", { confirm: () => { throw new Error("no new permissions, so no question"); } });
  t.check("an update with the same permissions installs without asking", up.version === "1.1.0" && up.previousVersion === "1.0.0");
  t.check("the old version stays beside the new one", fs.existsSync(path.join(box.dirs.extensionsDir, "lib", "1.0.0")) && fs.existsSync(path.join(box.dirs.extensionsDir, "lib", "1.1.0")));
  await host.reconcile();
  t.check("the new version is the one running", (await host.callTool("lib_ver", {})) === "1.1.0");
  up = await installer.update("lib", {});
  t.check("updating again says it is up to date", up.upToDate === true);

  installer.rollback("lib");
  await host.reconcile();
  t.check("rollback puts the previous version back", host.state().extensions.lib.version === "1.0.0" && (await host.callTool("lib_ver", {})) === "1.0.0");

  state.registry = { extensions: [entry({ "1.0.0": rel(v1, { asset: "v1.tgz" }), "1.2.0": rel(v12, { asset: "v12.tgz" }) }, { latest: "1.2.0" })] };
  err = await t.thrown(() => installer.update("lib", { confirm: () => false }));
  t.check("an update that asks for a new permission needs confirmation", Boolean(err) && err.code === "NOT_CONFIRMED" && host.state().extensions.lib.version === "1.0.0");
  up = await installer.update("lib", { confirm: (s) => s.newPermissions.some((p) => p.permission === "tasks:write") });
  t.check("and installs once it is given", up.version === "1.2.0");

  state.registry = { extensions: [entry({ "1.2.0": rel(v12, { asset: "v12.tgz" }), "1.3.0": rel(broken, { asset: "broken.tgz" }) }, { latest: "1.3.0" })] };
  err = await t.thrown(() => installer.update("lib", { confirm: yes, verify: async (id) => { await host.reconcile(); if (host.list().find((e) => e.id === id).status !== "active") throw new Error("did not start"); } }));
  t.check("an update that fails to start is rolled back", Boolean(err) && err.code === "ROLLED_BACK" && host.state().extensions.lib.version === "1.2.0", err && err.message);

  t.section("uninstall");
  await host.shutdown();
  const dataDir = path.join(box.dirs.storageRoot, "lib");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "keep.txt"), "mine");
  installer.remove("lib", { keepData: true });
  t.check("remove deletes the code and the registration", !installed() && !host.state().extensions.lib);
  t.check("keep-data leaves the extension's data", fs.existsSync(path.join(dataDir, "keep.txt")));
  await installer.install({ id: "lib" }, { confirm: yes }).catch(() => {});
  const f = t.writePackage(box, "again.tgz", man("1.0.0"), { "main.js": MAIN });
  await installer.install({ file: f.file, sha256: f.sha256 }, { confirm: yes });
  installer.remove("lib", { keepData: false });
  t.check("without keep-data the data goes too", !fs.existsSync(dataDir));
  err = await t.thrown(() => installer.remove("memory"));
  t.check("a built-in cannot be uninstalled", Boolean(err) && err.code === "BUILTIN");

  t.section("VA mode");
  const registry = library.validateRegistry({ extensions: [entry({ "1.0.0": rel(v1) }), entry({ "1.0.0": rel(v1) }, { id: "approved", vaApproved: true })] });
  t.check("the default library shows only approved entries in VA mode", library.visible(registry, { va: true, customRegistry: false }).map((e) => e.id).join() === "approved");
  t.check("a custom registry is shown whole", library.visible(registry, { va: true, customRegistry: true }).length === 2);
  t.check("outside VA mode everything is shown", library.visible(registry, { va: false }).length === 2);
  const actions = fs.readFileSync(box.dirs.auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const names = new Set(actions.map((a) => a.action));
  t.check("install, update, grant, rollback and uninstall were audited", ["install", "update", "grant", "rollback", "uninstall"].every((a) => names.has(a)), [...names].join());

  t.section("registry");
  state.registry = { extensions: [{ id: "BAD" }] };
  err = await t.thrown(() => installer.browse());
  t.check("a malformed registry is refused with its problems", Boolean(err) && err.code === "BAD_REGISTRY");

  await web.close();
  await host.shutdown();
  box.cleanup();
  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });
