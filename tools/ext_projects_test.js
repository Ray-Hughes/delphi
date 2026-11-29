#!/usr/bin/env node
// ctx.projects and list_project_repos through the real agent/mcp_server.js on both
// SQLite routes (the three folder sources, dedupe, a missing folder, the
// permission), projectFolderFor on top of it, and ctx.network.download against a
// local mock server (hash, size limit, allowlist, audit).

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vesra-ext-projects-")));
process.env.VESRA_DATA_DIR = dir;
delete process.env.VESRA_DB_ID;
process.env.VESRA_DB = path.join(dir, "vesra.db");
for (const real of [path.join(os.homedir(), "va", "vesra", "vesra.db"),
                    path.join(os.homedir(), "Library", "Application Support", "Vesra", "vesra.db")]) {
  if (path.resolve(getEnv("DB")) === real) { console.error("refusing to run against a real database"); process.exit(1); }
}

const db = require("../db");
const { openServer } = require("../sheet/client");
const t = require("./ext_helpers");
const state = require("../src/extensions/state");

delete process.env.ELECTRON_RUN_AS_NODE;

const folder = (name) => { const p = path.join(dir, "folders", name); fs.mkdirSync(p, { recursive: true }); return p; };
const grants = (...list) => ({ id: "probe", allowed: (p) => list.includes(p), granted: () => list });
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

async function projectTests(name, routeEnv) {
  const tag = name.replace(/[^a-z]/g, "");
  t.section(`${name}: list_project_repos`);
  const primary = folder(`${tag}-primary`);
  const helper = folder(`${tag}-helper`);
  const extra = folder(`${tag}-extra`);
  const legacy = folder(`${tag}-legacy`);
  const missing = path.join(dir, "folders", `${tag}-gone`);
  const alpha = db.createProject({ key: `alpha-${tag}`, name: `Alpha ${tag}` });
  db.createRepo({ projectId: alpha.id, name: "main-app", path: primary, isPrimary: 1 });
  db.createRepo({ projectId: alpha.id, name: "helper-lib", path: helper });
  const wsHelper = db.createWorkspace({ name: "helper again", path: `${dir}/folders/${tag}-extra/../${tag}-helper` });
  const wsExtra = db.createWorkspace({ name: "extra", path: extra });
  const wsMissing = db.createWorkspace({ name: "gone", path: missing });
  for (const w of [wsHelper, wsExtra, wsMissing]) db.linkProjectWorkspace(alpha.id, w.id);
  db.handle().prepare("UPDATE projects SET path = ? WHERE id = ?").run(legacy, alpha.id);

  const beta = db.createProject({ key: `beta-${tag}`, name: `Beta ${tag}` });
  const wsFirst = db.createWorkspace({ name: "first", path: folder(`${tag}-first`) });
  const wsPrimary = db.createWorkspace({ name: "chosen", path: folder(`${tag}-chosen`) });
  db.linkProjectWorkspace(beta.id, wsFirst.id);
  db.linkProjectWorkspace(beta.id, wsPrimary.id, { primary: true });
  const old = db.createProject({ key: `old-${tag}`, name: `Old ${tag}` });
  db.handle().prepare("UPDATE projects SET path = ? WHERE id = ?").run(folder(`${tag}-oldpath`), old.id);
  const shelved = db.createProject({ key: `shelved-${tag}`, name: `Shelved ${tag}` });
  db.createRepo({ projectId: shelved.id, name: "x", path: folder(`${tag}-shelved`) });
  db.handle().prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(shelved.id);

  const server = openServer({ actor: `ext-test:${tag}`, env: { VESRA_AUTHOR_TYPE: "agent", VESRA_EXT_DEFAULTS: "", ...routeEnv }, clientName: "test", warn: () => {} });
  await server.start();
  try {
    const listed = (await server.request("tools/list", {})).tools.map((x) => x.name);
    t.check("the tool is offered", listed.includes("list_project_repos"));

    const all = await server.call("list_project_repos", {});
    t.check("archived projects are left out", !all.some((p) => p.key === `shelved-${tag}`));
    const a = all.find((p) => p.key === `alpha-${tag}`);
    const row = (p) => `${path.basename(p.path)}:${p.source}:${p.primary}:${p.exists}`;
    t.check("repos, workspaces and the legacy path are unioned, primary first, a missing folder kept",
      JSON.stringify(a.repos.map(row)) === JSON.stringify([
        `${tag}-primary:repo:true:true`, `${tag}-helper:repo:false:true`, `${tag}-extra:workspace:false:true`,
        `${tag}-gone:workspace:false:false`, `${tag}-legacy:project:false:true`,
      ]), JSON.stringify(a.repos.map(row)));
    t.check("a folder reached by two sources, spelled two ways, is listed once", a.repos.filter((r) => path.basename(r.path) === `${tag}-helper`).length === 1);
    t.check("names come from the row, or the folder", a.repos[0].name === "main-app" && a.repos[4].name === `${tag}-legacy`);
    t.check("paths are absolute and resolved", a.repos.every((r) => path.isAbsolute(r.path) && !r.path.includes("..")));
    const b = all.find((p) => p.key === `beta-${tag}`);
    t.check("a primary workspace folder comes first", b.repos.map((r) => path.basename(r.path)).join() === `${tag}-chosen,${tag}-first`, b.repos.map(row).join());
    const o = all.find((p) => p.key === `old-${tag}`);
    t.check("a project with only a legacy path still has it", o.repos.length === 1 && o.repos[0].source === "project");

    const byKey = await server.call("list_project_repos", { project: `alpha-${tag}` });
    const byId = await server.call("list_project_repos", { project: String(alpha.id) });
    t.check("one project by key or by id", byKey.length === 1 && byId.length === 1 && byKey[0].project_id === alpha.id && byId[0].key === `alpha-${tag}`);
    t.check("an unknown project is an error", Boolean(await t.thrown(() => server.call("list_project_repos", { project: "nope" }))));

    t.section(`${name}: ctx.projects and projectFolderFor`);
    const box = t.sandbox();
    const { host } = t.newHost(box);
    host.backend = { callTool: (n, args) => server.call(n, args) };
    const svc = host.services;
    const reader = grants("projects:read");
    const viaCtx = await svc.call(reader, "projects.repos", { project: `alpha-${tag}` });
    t.check("ctx.projects.repos answers with the same rows", viaCtx.length === 1 && viaCtx[0].repos.length === 5);
    t.check("ctx.projects.list lists the projects", (await svc.call(reader, "projects.list", {})).some((p) => p.key === `alpha-${tag}`));
    for (const method of ["projects.list", "projects.repos"]) {
      const err = await t.thrown(() => svc.call(grants("tasks:read"), method, {}));
      t.check(`${method} without projects:read is refused`, Boolean(err) && err.code === "PERMISSION_DENIED" && err.permission === "projects:read", err && err.code);
    }

    git(primary, "init", "-q");
    git(primary, "remote", "add", "origin", `https://github.com/acme/${tag}-service.git`);
    git(legacy, "init", "-q");
    git(legacy, "remote", "add", "origin", `git@github.com:acme/${tag}-legacy-thing.git`);
    t.check("owner/name resolves to a repo's folder", (await svc.projectFolderFor(`acme/${tag}-service`)) === path.resolve(primary));
    t.check("including one that is only the project's legacy path", (await svc.projectFolderFor(`acme/${tag}-legacy-thing`)) === path.resolve(legacy));
    t.check("an unknown repo is null", (await svc.projectFolderFor("acme/nothing-here")) === null);
    await host.shutdown();
    box.cleanup();
  } finally {
    server.close();
  }
}

async function downloadTests() {
  t.section("ctx.network.download");
  const small = crypto.randomBytes(300 * 1024);
  const big = crypto.randomBytes(3 * 1024 * 1024);
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const server = http.createServer((req, res) => {
    const p = req.url.split("?")[0];
    if (p === "/small.bin") { res.writeHead(200, { "content-length": small.length }); return res.end(small); }
    if (p === "/stream.bin") {
      res.writeHead(200); // no length: the limit has to be enforced on the stream
      let sent = 0;
      const push = () => { if (sent >= big.length || res.destroyed) return res.end(); res.write(big.subarray(sent, sent + 65536)); sent += 65536; setImmediate(push); };
      return push();
    }
    if (p === "/sized.bin") { res.writeHead(200, { "content-length": big.length }); return res.end(big); }
    if (p === "/hop") { res.writeHead(302, { location: "/small.bin" }); return res.end(); }
    if (p === "/away") { res.writeHead(302, { location: `http://localhost:${server.address().port}/small.bin` }); return res.end(); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const box = t.sandbox();
  const { host } = t.newHost(box);
  host.setVaMode(true);
  const svc = host.services;
  const net = grants("net:127.0.0.1");
  const downloaded = () => fs.readdirSync(path.join(box.dirs.storageRoot, "probe", "downloads")).sort();

  let got = await svc.call(net, "network.download", { url: `${base}/small.bin?token=secret`, sha256: sha(small) });
  t.check("a file is streamed to storage and verified", got.bytes === small.length && got.sha256 === sha(small) && fs.readFileSync(got.path).equals(small) && got.path.startsWith(path.join(box.dirs.storageRoot, "probe")), got.path);
  got = await svc.call(net, "network.download", { url: `${base}/hop`, name: "viahop.bin" });
  t.check("redirects are followed and no hash means it is only reported", got.sha256 === sha(small) && path.basename(got.path) === "viahop.bin");

  let err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/small.bin`, sha256: "0".repeat(64), name: "bad.bin" }));
  t.check("a hash mismatch throws and leaves no file", Boolean(err) && err.code === "CHECKSUM_MISMATCH" && !downloaded().some((n) => n.startsWith("bad.bin")), err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/stream.bin`, maxBytes: 1024 * 1024, name: "cut.bin" }));
  t.check("a stream that passes maxBytes is aborted and removed", Boolean(err) && err.code === "TOO_LARGE" && !downloaded().some((n) => n.startsWith("cut.bin")), err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/sized.bin`, maxBytes: 1024 * 1024, name: "sized.bin" }));
  t.check("a declared size over maxBytes is refused before any byte is kept", Boolean(err) && err.code === "TOO_LARGE" && !downloaded().some((n) => n.startsWith("sized.bin")), err && err.code);
  got = await svc.call(net, "network.download", { url: `${base}/stream.bin`, maxBytes: 1e12, name: "all.bin" });
  t.check("maxBytes is capped, and a large file under the cap arrives whole", got.bytes === big.length && got.sha256 === sha(big));

  err = await t.thrown(() => svc.call(grants(), "network.download", { url: `${base}/small.bin` }));
  t.check("a host that was not granted is refused", Boolean(err) && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/away` }));
  t.check("a redirect to a host that was not granted is refused", Boolean(err) && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: "http://example.com/x" }));
  t.check("plain http is refused off loopback", Boolean(err), err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/small.bin`, name: "../escape" }));
  t.check("a file name cannot leave the downloads folder", Boolean(err) && err.code === "BAD_REQUEST", err && err.code);
  err = await t.thrown(() => svc.call(net, "network.download", { url: `${base}/missing.bin` }));
  t.check("an error status is DOWNLOAD_FAILED", Boolean(err) && err.code === "DOWNLOAD_FAILED", err && err.code);
  t.check("no partial file is ever left behind", downloaded().every((n) => !n.endsWith(".part")), downloaded().join());

  const entries = state.readAudit(box.dirs, 100).filter((e) => e.action === "network.download");
  t.check("every attempt is audited, without the query string", entries.length >= 8 && !JSON.stringify(entries).includes("secret") && entries.some((e) => e.ok === true && e.verified === true) && entries.some((e) => e.code === "CHECKSUM_MISMATCH"), String(entries.length));
  await host.shutdown();
  box.cleanup();
  await new Promise((r) => server.close(r));
}

(async () => {
  await projectTests("node:sqlite", {});
  const hasBinary = (process.env.PATH || "").split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, process.platform === "win32" ? "sqlite3.exe" : "sqlite3")));
  if (hasBinary) await projectTests("sqlite3 binary", { VESRA_SQLITE_ROUTE: "binary" });
  else console.log("\nSKIP sqlite3 binary route: no sqlite3 on PATH");
  await downloadTests();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* the database file is still open on Windows */ }
  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });
