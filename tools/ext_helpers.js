// Shared by the extension tests: throwaway data dirs, hand-built packages and a
// tiny check runner in the style of the other tools/*_test.js files.

const { env: getEnv } = require("../env");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const tar = require("../src/extensions/tar");
const state = require("../src/extensions/state");
const { createHost } = require("../src/extensions");

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ""}`); }
}
function section(title) { console.log(`\n${title}`); }
function finish() {
  console.log(failures ? `\n${failures} failed` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

/** Runs fn and returns the error it threw, or null. */
async function thrown(fn) {
  try { await fn(); return null; } catch (error) { return error; }
}

function thrownSync(fn) {
  try { fn(); return null; } catch (error) { return error; }
}

function sandbox(prefix = "vesra-ext-test-") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const env = { ...process.env, VESRA_DATA_DIR: path.join(root, "data"), VESRA_EXTENSIONS_DIR: path.join(root, "extensions") };
  delete env.VESRA_EXT_DEFAULTS;
  delete env.VESRA_VA_MODE;
  delete env.VESRA_LIBRARY_URL;
  fs.mkdirSync(getEnv("DATA_DIR", env), { recursive: true });
  const dirs = state.resolveDirs({ env });
  return { root, env, dirs, cleanup: () => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* a child still holds it on Windows; the OS clears temp */ } } };
}

function newHost(box, options = {}) {
  return createHost({ dirs: box.dirs, env: box.env, appVersion: "2.0.0", restartDelayMs: 10, ...options });
}

function manifest(over = {}) {
  return {
    id: "probe", name: "Probe", version: "1.0.0", description: "Test extension", author: "tests",
    vesra: ">=2.0.0", main: "main.js", requires: [], permissions: [],
    contributes: { views: [], commands: [], cli: [], mcpTools: [], settings: [] },
    ...over,
  };
}

/** A .tgz of { "path": "content" } files; the manifest is added unless given. */
function pack(man, files = {}) {
  const all = { "vesra-extension.json": JSON.stringify(man), ...files };
  const tgz = tar.writeTgz(Object.entries(all).map(([p, data]) => ({ path: `package/${p}`, data: Buffer.from(data) })));
  return { tgz, sha256: crypto.createHash("sha256").update(tgz).digest("hex") };
}

function writePackage(box, name, man, files) {
  const built = pack(man, files);
  const file = path.join(box.root, name);
  fs.writeFileSync(file, built.tgz);
  return { file, ...built };
}

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}

function serve(routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = routes[req.url.split("?")[0]];
      if (body === undefined) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(body);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }));
  });
}

module.exports = { check, section, finish, thrown, thrownSync, sandbox, newHost, manifest, pack, writePackage, waitFor, serve };
