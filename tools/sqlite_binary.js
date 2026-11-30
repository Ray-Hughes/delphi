// The sqlite3 command, for the tests that exercise the MCP server's binary route
// or read a database independently of the code under test.
//
// Found where agent/mcp_server.js looks for it, and proved by running it, as
// test_all.js proves python3. With none, a test skips its binary route and says
// so. Except on CI: the workflow installs sqlite3, so a missing one there is a
// broken runner, and skipping would turn a gap in coverage into a green tick.

const { env: getEnv } = require("../env");
const { spawnSync } = require("child_process");
const path = require("path");

let cached;

/** The path of a working sqlite3, or null. */
function sqliteBinary() {
  if (cached !== undefined) return cached;
  const candidates = [
    getEnv("SQLITE"),
    ...(process.platform === "win32"
      ? [path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links", "sqlite3.exe"),
         "C:\\ProgramData\\chocolatey\\bin\\sqlite3.exe", "sqlite3.exe"]
      : ["/usr/bin/sqlite3", "/opt/homebrew/bin/sqlite3", "/usr/local/bin/sqlite3", "sqlite3"]),
  ].filter(Boolean);
  cached = null;
  for (const candidate of candidates) {
    const r = spawnSync(candidate, ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (r.status === 0 && /^3\./.test(String(r.stdout).trim())) { cached = candidate; break; }
  }
  return cached;
}

/**
 * Whether a binary-route section should run. Prints why when it should not, and
 * throws on CI, where sqlite3 is installed on purpose.
 */
function binaryRoute(what = "sqlite3 binary route") {
  if (sqliteBinary()) return true;
  if (process.env.CI) throw new Error(`no working sqlite3 on this CI runner, so the ${what} cannot run; install it in the workflow`);
  console.log(`\nSKIP ${what}: no working sqlite3 found (install one or set VESRA_SQLITE)`);
  return false;
}

module.exports = { sqliteBinary, binaryRoute };
