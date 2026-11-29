#!/usr/bin/env node
// test-runtime: node
// bin/delphi is the old command name, kept until 2.2. It must run bin/vesra with
// the same arguments, give back its exit code, and say nothing extra unless a
// person is at a terminal.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

let failures = 0;
function check(what, ok, detail) {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `: ${detail}` : ""}`);
}

const bin = (name) => path.join(__dirname, "..", "bin", name);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-shim-"));
const env = { ...process.env, VESRA_HOME: home, VESRA_DATA_DIR: path.join(home, "data"), VESRA_DB: path.join(home, "data", "vesra.db"), NODE_NO_WARNINGS: "1" };
const run = (name, args) => {
  const r = spawnSync(process.execPath, [bin(name), ...args], { encoding: "utf8", env, timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

const via = run("delphi", ["--help"]);
const direct = run("vesra", ["--help"]);
check("it forwards to vesra: same output for --help", via.out === direct.out && via.out.length > 0, via.err);
check("and exits 0 like it", via.code === 0 && direct.code === 0);

const badVia = run("delphi", ["no-such-command"]);
const badDirect = run("vesra", ["no-such-command"]);
check("a failing command gives back the same nonzero exit code", badVia.code !== 0 && badVia.code === badDirect.code, `${badVia.code} vs ${badDirect.code}`);
check("and the same error text", badVia.err === badDirect.err, badVia.err);

check("when stdout is not a terminal it prints no rename note", !/now vesra/.test(via.err) && !/now vesra/.test(badVia.err), via.err);

const src = fs.readFileSync(bin("delphi"), "utf8");
check("the note is for a terminal only, and says the alias goes away in 2.2", /isTTY/.test(src) && /goes away in 2\.2/.test(src));
check("it is executable in git on unix", (() => {
  const r = spawnSync("git", ["ls-files", "-s", "bin/delphi"], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  return !r.stdout || /^100755/.test(r.stdout);
})());

fs.rmSync(home, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
