#!/usr/bin/env node
// test-runtime: node
// `vesra setup` moves an existing `delphi` MCP entry to `vesra` in every editor
// config that can hold one (memory/repair.js), keeping a .bak, and doing nothing
// the second time.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const conn = require("../memory/connectors");
const repair = require("../memory/repair");
const setup = require("../memory/setup");

let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-repair-"));
let n = 0;
function sandbox() {
  const dir = path.join(root, `s${++n}`);
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const ctx = conn.resolveContext({
    home, appData: path.join(home, "AppData", "Roaming"), localAppData: path.join(home, "AppData", "Local"),
    cwd: repo, repo, dataDir: path.join(dir, "data"), env: { PATH: "" },
    nodePath: process.execPath, serverPath: path.join(__dirname, "..", "agent", "mcp_server.js"),
    probeEncryption: false, platform: "win32",
  });
  return { dir, home, repo, ctx };
}
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2)); };
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const OLD = { command: "node", args: ["C:\\old\\agent\\mcp_server.js"], env: { DELPHI_ACTOR: "copilot", KEEP: "1" } };
const MINE = { command: "keep" };

// One per config format, as each IDE writes it.
const formats = (s) => ({
  "VS Code user (servers)": { file: path.join(s.ctx.appData, "Code", "User", "mcp.json"), body: { servers: { mine: MINE, delphi: OLD } }, read: (d) => d.servers },
  "VS Code repo (servers)": { file: path.join(s.repo, ".vscode", "mcp.json"), body: { servers: { delphi: OLD } }, read: (d) => d.servers },
  "Visual Studio (servers)": { file: path.join(s.home, ".mcp.json"), body: { servers: { delphi: OLD, mine: MINE } }, read: (d) => d.servers },
  "Claude Code (mcpServers)": { file: path.join(s.home, ".claude.json"), body: { numStartups: 3, mcpServers: { delphi: OLD } }, read: (d) => d.mcpServers },
  "Claude Desktop (mcpServers)": { file: path.join(s.ctx.appData, "Claude", "claude_desktop_config.json"), body: { mcpServers: { delphi: OLD, mine: MINE } }, read: (d) => d.mcpServers },
  "Copilot CLI (mcpServers)": { file: path.join(s.home, ".copilot", "mcp-config.json"), body: { mcpServers: { delphi: { type: "local", command: "node", args: ["x"], tools: ["*"], env: { DELPHI_ACTOR: "copilot" } } } }, read: (d) => d.mcpServers },
});

console.log("each format");
{
  const s = sandbox();
  const all = formats(s);
  for (const f of Object.values(all)) write(f.file, f.body);
  const first = repair.repairAll(s.ctx);
  check("ok, and every file reported repaired", [first.ok, first.changed.filter((r) => r.entries).length], [true, Object.keys(all).length]);
  for (const [name, f] of Object.entries(all)) {
    const servers = f.read(json(f.file));
    check(`${name}: delphi is now vesra`, ["delphi" in servers, "vesra" in servers], [false, true]);
    check(`${name}: the person's own servers are kept`, Object.keys(f.read(f.body)).filter((k) => k !== "delphi").every((k) => k in servers), true);
    check(`${name}: the .bak is the file as it was`, JSON.stringify(json(f.file + ".bak")), JSON.stringify(f.body));
  }
  const vs = json(all["VS Code user (servers)"].file).servers;
  check("the user's extra env is kept and the DELPHI_ key is renamed", vs.vesra.env, { VESRA_ACTOR: "copilot", KEEP: "1" });
  check("a Copilot CLI entry keeps its own fields", json(all["Copilot CLI (mcpServers)"].file).mcpServers.vesra.type, "local");
  check("Claude Code's other settings are untouched", json(all["Claude Code (mcpServers)"].file).numStartups, 3);

  const before = Object.fromEntries(Object.entries(all).map(([k, f]) => [k, fs.readFileSync(f.file, "utf8")]));
  const second = repair.repairAll(s.ctx);
  check("idempotent: the second run changes nothing", [second.ok, second.changed.length], [true, 0]);
  check("and rewrites no file", Object.entries(all).every(([k, f]) => fs.readFileSync(f.file, "utf8") === before[k]), true);
  check("and makes no further backup", fs.readdirSync(path.dirname(all["VS Code user (servers)"].file)).filter((x) => x.includes(".bak")), ["mcp.json.bak"]);
}

console.log("Claude Code per-project entries");
{
  const s = sandbox();
  const file = path.join(s.home, ".claude.json");
  write(file, { projects: { "C:/a": { mcpServers: { delphi: OLD } }, "C:/b": { mcpServers: { other: MINE } } } });
  const r = repair.repairAll(s.ctx);
  const d = json(file);
  check("a project's delphi entry is renamed, the other project is untouched", [Object.keys(d.projects["C:/a"].mcpServers), Object.keys(d.projects["C:/b"].mcpServers), r.ok], [["vesra"], ["other"], true]);
}

console.log("safety");
{
  const s = sandbox();
  const file = path.join(s.home, ".mcp.json");
  write(file, { servers: { delphi: OLD, vesra: { command: "already" } } });
  repair.repairAll(s.ctx);
  check("an existing vesra entry is not overwritten, and the old one goes", json(file).servers, { vesra: { command: "already" } });

  const bad = sandbox();
  write(path.join(bad.home, ".mcp.json"), "{ not json");
  const r = repair.repairAll(bad.ctx);
  check("an unreadable file is refused and left exactly as it was", [r.ok, r.refused.length, fs.readFileSync(path.join(bad.home, ".mcp.json"), "utf8"), fs.existsSync(path.join(bad.home, ".mcp.json.bak"))], [false, 1, "{ not json", false]);

  const none = sandbox();
  const r2 = repair.repairAll(none.ctx);
  check("no config files: nothing happens and nothing is created", [r2.ok, r2.changed.length, fs.existsSync(path.join(none.home, ".mcp.json"))], [true, 0, false]);

  const dry = sandbox();
  write(path.join(dry.home, ".mcp.json"), { servers: { delphi: OLD } });
  const r3 = repair.repairAll(dry.ctx, { dryRun: true });
  check("dry run reports and writes nothing", [r3.changed.length, "delphi" in json(path.join(dry.home, ".mcp.json")).servers, fs.existsSync(path.join(dry.home, ".mcp.json.bak"))], [1, true, false]);

  const older = sandbox();
  const f = path.join(older.home, ".mcp.json");
  write(f + ".bak", "an earlier backup");
  write(f, { servers: { delphi: OLD } });
  repair.repairAll(older.ctx);
  check("an existing .bak is never overwritten", [fs.readFileSync(f + ".bak", "utf8"), fs.readdirSync(older.home).filter((x) => x.startsWith(".mcp.json.bak-")).length], ["an earlier backup", 1]);
}

console.log("vesra setup runs it");
{
  const s = sandbox();
  write(path.join(s.home, ".mcp.json"), { servers: { delphi: OLD, mine: MINE } });
  const r = setup.apply({ network: "va", curation: "curator_subagent", scope: "repo" }, s.ctx);
  const servers = json(path.join(s.home, ".mcp.json")).servers;
  check("setup leaves one server named vesra and no delphi", [Object.keys(servers).sort(), r.renamed.length > 0], [["mine", "vesra"], true]);
  check("setup writes the Copilot CLI config too", json(path.join(s.home, ".copilot", "mcp-config.json")).mcpServers.vesra.type, "local");
}

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
