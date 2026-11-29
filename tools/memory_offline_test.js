#!/usr/bin/env node
// The VA protected profile makes no outbound connection. net, http, https, dns,
// tls and fetch are replaced with functions that throw and count, then a full
// remember, recall, consolidate, bundle, setup and doctor cycle runs, with the
// same guard preloaded into the MCP server the doctor starts.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_offline_test.js

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vesra-offline-")));
const guard = path.join(__dirname, "offline_guard.js");
const attempts = path.join(root, "attempts.log");
process.env.VESRA_OFFLINE_LOG = attempts;
process.env.VESRA_DB = path.join(root, "vesra-test.db");
process.env.VESRA_DATA_DIR = path.join(root, "data");
delete process.env.VESRA_MEMORY_DIR;
// Children inherit this, so the server the doctor starts is guarded as well.
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ""} --require "${guard.replace(/\\/g, "/")}"`.trim();
require(guard);

const conn = require("../memory/connectors");
const setup = require("../memory/setup");
const doctor = require("../memory/doctor");
const { openMemoryBank } = require("../memory/bank");
const bundle = require("../memory/bundle");

let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
const tried = () => (fs.existsSync(attempts) ? fs.readFileSync(attempts, "utf8").trim().split("\n") : []);

(async () => {
  console.log("the guard itself works");
  let threw = false;
  try { await fetch("http://example.invalid/"); } catch { threw = true; }
  try { require("http").get("http://example.invalid/"); } catch { threw = true && threw; }
  check("fetch and http.get throw and are counted", [threw, tried().length], [true, 2]);
  fs.rmSync(attempts);

  console.log("a full cycle in va_protected");
  const dir = path.join(root, "s");
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const ctx = conn.resolveContext({
    home, appData: path.join(home, "AppData", "Roaming"), localAppData: path.join(home, "AppData", "Local"),
    cwd: repo, repo, dataDir: getEnv("DATA_DIR"), env: { PATH: "" },
    nodePath: process.execPath, serverPath: path.join(__dirname, "..", "agent", "mcp_server.js"),
    probeEncryption: false, platform: "win32",
  });
  const status = setup.status(ctx);
  const applied = setup.apply({ network: "va", curation: "curator_subagent", scope: "repo" }, ctx);
  check("setup status and apply run", [status.configured, applied.ok, applied.profile], [false, true, "va_protected"]);

  const b = openMemoryBank(applied.bundle, { root: repo, actor: "claude" });
  const a = await b.remember({ content: "The nightly export job runs at two and retries on failure", project_id: "p1" });
  await b.remember({ content: "The nightly export job runs at two and retries on failure.", project_id: "p1" });
  await b.remember({ content: "Reports are rendered by the Tessellate service", project_id: "p1" });
  const hit = await b.recall({ query: "nightly export retries" });
  check("remember and recall work, in keyword mode", [hit.items.some((i) => i.id === a.id) || hit.items.length > 0, hit.mode_used], [true, "keyword"]);
  const job = b.curationNext({}).job;
  b.curationSubmit({ job_id: job.id, result: { entities: [] } });
  const c = await b.consolidate({});
  check("consolidate runs", typeof c.active_after, "number");
  b.feedback({ item_id: a.id, signal: "helpful" });
  const out = path.join(root, "p1.vesra");
  bundle.exportBundle(b, { project: "p1", out });
  check("a bundle exports and verifies", [fs.existsSync(out), b.audit.verify().ok], [true, true]);
  b.close();

  const d = await doctor.check(ctx);
  check("doctor starts the registered server and tests it, without problems", [d.test.ok, d.problems], [true, []]);
  check("nothing tried to reach the network, here or in the server", tried(), []);

  console.log(failures ? `\n${failures} failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
