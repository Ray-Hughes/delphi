#!/usr/bin/env node
// `vesra setup` and the memory half of `vesra doctor`. Everything runs against
// temp folders with an explicit home, so the person's own editor config is never read or written.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_setup_test.js

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vesra-setup-")));
// The doctor starts the registered server, which reads these from the environment.
process.env.VESRA_DB = path.join(root, "vesra-test.db");
process.env.VESRA_DATA_DIR = path.join(root, "data");
delete process.env.VESRA_MEMORY_DIR;

const conn = require("../memory/connectors");
const setup = require("../memory/setup");
const { runSetup } = require("../memory/setup_cli");
const doctor = require("../memory/doctor");

let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}

let n = 0;
function sandbox(options = {}) {
  const dir = path.join(root, `s${++n}`);
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  if (options.repo !== false) execFileSync("git", ["init", "-q"], { cwd: repo });
  const ctx = conn.resolveContext({
    home, appData: path.join(home, "AppData", "Roaming"), localAppData: path.join(home, "AppData", "Local"),
    cwd: repo, repo: options.repo === false ? null : repo, dataDir: path.join(dir, "data"), env: { PATH: "" },
    nodePath: process.execPath, serverPath: options.serverPath || path.join(__dirname, "..", "agent", "mcp_server.js"),
    probeEncryption: false, platform: "win32",
  });
  return { dir, home, repo, ctx };
}
const read = (f) => fs.readFileSync(f, "utf8");
const json = (f) => JSON.parse(read(f));
const files = (s) => ({
  vscode: path.join(s.ctx.appData, "Code", "User", "mcp.json"),
  vsrepo: path.join(s.repo, ".vscode", "mcp.json"),
  vs: path.join(s.home, ".mcp.json"),
  instr: path.join(s.repo, ".github", "copilot-instructions.md"),
  curator: path.join(s.repo, ".github", "agents", "vesra-curator.agent.md"),
  curatorUser: path.join(s.ctx.appData, "Code", "User", "prompts", "vesra-curator.agent.md"),
  claudeJson: path.join(s.home, ".claude.json"),
  claudeMd: path.join(s.home, ".claude", "CLAUDE.md"),
});
const backups = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.includes(".vesra-backup-")) : []);
const VA = { network: "va", curation: "curator_subagent", scope: "repo" };

(async () => {
  console.log("questions");
  const q = setup.questions(sandbox().ctx);
  check("the VA network question comes first", [q.first, q.questions[0].key], ["network", "network"]);
  check("nine questions with recommended answers", [q.questions.length, q.questions.every((x) => x.recommended !== undefined && x.options.length >= 2)], [9, true]);
  check("VA recommendations are keyword and strict", [q.questions.find((x) => x.key === "search").recommended, q.questions.find((x) => x.key === "redaction").recommended], ["keyword", "strict"]);
  let printed = "";
  check("the CLI prints questions as JSON", [runSetup(["questions", "--json"], { ctx: sandbox().ctx, out: (t) => { printed += t; } }), JSON.parse(printed).first], [0, "network"]);

  console.log("apply");
  let s = sandbox();
  let f = files(s);
  check("status before setup is not configured", setup.status(s.ctx).configured, false);
  let r = setup.apply(VA, s.ctx);
  check("apply succeeds", r.ok, true);
  check("vesra.toml is written in the bundle with the VA profile", [fs.existsSync(path.join(r.bundle, "vesra.toml")), read(path.join(r.bundle, "vesra.toml")).includes('profile = "va_protected"')], [true, true]);
  check("VS Code user, VS Code repo and Visual Studio are all registered", [f.vscode, f.vsrepo, f.vs].map((p) => Boolean(json(p).servers.vesra)), [true, true, true]);
  const entry = json(f.vs).servers.vesra;
  check("the entry launches node plus the server with VESRA_ACTOR", [entry.command, entry.args, getEnv("ACTOR", entry.env)], [process.execPath, [s.ctx.serverPath], "copilot"]);
  check("instructions have the VA rules and no leftover placeholders", [/never store veteran data/.test(read(f.instr)), /\{\{/.test(read(f.instr))], [true, false]);
  check("the curator agent is written for the curator choice, limited to Vesra tools", [fs.existsSync(f.curator), /vesra\/curation_next/.test(read(f.curator)), /\bedit\b|execute/.test(read(f.curator).split("---")[1].split("tools:")[1])], [true, true, false]);
  check("nothing for Claude by default", [fs.existsSync(f.claudeJson), fs.existsSync(f.claudeMd)], [false, false]);
  check("status shows configured with nothing to repair", [setup.status(s.ctx).configured, setup.status(s.ctx).needs_repair], [true, []]);

  console.log("idempotent");
  const before = [f.vscode, f.vsrepo, f.vs, f.instr, f.curator, path.join(r.bundle, "vesra.toml")].map(read);
  r = setup.apply({}, s.ctx);
  check("a second apply changes nothing", [r.changed.length, r.refused.length], [0, 0]);
  check("and the files are byte for byte the same", [f.vscode, f.vsrepo, f.vs, f.instr, f.curator, path.join(r.bundle, "vesra.toml")].map(read), before);
  check("no backups for an unchanged run", backups(path.dirname(f.vs)).length, 0);

  console.log("merge and marked sections");
  s = sandbox();
  f = files(s);
  fs.mkdirSync(path.dirname(f.vscode), { recursive: true });
  fs.writeFileSync(f.vscode, JSON.stringify({ servers: { other: { command: "x" } }, inputs: [1] }));
  fs.mkdirSync(path.dirname(f.instr), { recursive: true });
  const mine = "# My rules\n\nBe kind.\n";
  fs.writeFileSync(f.instr, mine);
  setup.apply(VA, s.ctx);
  const merged = json(f.vscode);
  check("other servers and keys are kept", [merged.servers.other, merged.inputs, Boolean(merged.servers.vesra)], [{ command: "x" }, [1], true]);
  check("the original was backed up first", backups(path.dirname(f.vscode)).map((b) => json(path.join(path.dirname(f.vscode), b)).servers.vesra), [undefined]);
  check("text outside the markers is untouched", read(f.instr).startsWith(mine), true);
  fs.writeFileSync(f.instr, read(f.instr).replace(/begin v2/, "begin v0").replace("memory_context", "memory_old") + "\nTail line\n");
  check("an outdated section is detected", setup.status(s.ctx).needs_repair.map((x) => x.id), ["copilot-instructions"]);
  setup.repair(s.ctx);
  check("repair rewrites only the section", [read(f.instr).startsWith(mine), read(f.instr).includes("Tail line"), /memory_old/.test(read(f.instr)), /begin v2/.test(read(f.instr))], [true, true, false, true]);

  console.log("repair");
  const moved = json(f.vs);
  moved.servers.vesra.args = [path.join(s.dir, "gone", "mcp_server.js")];
  moved.servers.mine = { command: "keep" };
  fs.writeFileSync(f.vs, JSON.stringify(moved));
  check("a moved server is outdated", setup.status(s.ctx).registrations.find((x) => x.id === "visual-studio").state, "outdated");
  setup.repair(s.ctx);
  check("repair points it back and keeps the person's server", [json(f.vs).servers.vesra.args, json(f.vs).servers.mine], [[s.ctx.serverPath], { command: "keep" }]);
  fs.rmSync(f.vsrepo);
  check("a missing registration is reported and restored", [setup.status(s.ctx).needs_repair.map((x) => x.id), (setup.repair(s.ctx), fs.existsSync(f.vsrepo))], [["vscode-repo"], true]);

  console.log("refusals");
  s = sandbox();
  f = files(s);
  fs.mkdirSync(path.dirname(f.vs), { recursive: true });
  fs.writeFileSync(f.vs, "{ not json");
  r = setup.apply(VA, s.ctx);
  check("invalid JSON is refused and left alone", [r.ok, read(f.vs)], [false, "{ not json"]);
  s = sandbox();
  f = files(s);
  fs.mkdirSync(path.dirname(f.curator), { recursive: true });
  fs.writeFileSync(f.curator, "my own agent\n");
  r = setup.apply(VA, s.ctx);
  check("a curator file Vesra did not write is not replaced", [r.refused.length, read(f.curator)], [1, "my own agent\n"]);
  s = sandbox();
  check("the first question is required", (() => { try { setup.apply({}, s.ctx); } catch (e) { return /first question/.test(e.message); } })(), true);
  setup.apply({ network: "va" }, s.ctx);
  check("lowering the VA profile needs the typed confirmation", (() => { try { setup.apply({ network: "other" }, s.ctx); } catch (e) { return /confirm/.test(e.message); } })(), true);
  r = setup.apply({ network: "other", confirm: "change profile to standard" }, s.ctx);
  check("with it, the standard profile is set", [r.profile, read(path.join(r.bundle, "vesra.toml")).includes('profile = "standard"')], ["standard", true]);
  s = sandbox();
  r = setup.apply({ network: "va", search: "local_model", redaction: "standard", curation: "local_model" }, s.ctx);
  check("VA-impossible answers are adjusted and reported", [r.answers.search, r.answers.redaction, r.answers.curation, r.adjusted.length >= 3], ["keyword", "strict", "curator_subagent", true]);
  s = sandbox();
  setup.apply(VA, s.ctx);
  const other = path.join(s.dir, "other-bundle");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "vesra.toml"), 'profile = "standard"\n');
  const crowded = { ...s.ctx, env: { ...s.ctx.env, VESRA_MEMORY_DIR: other } };
  const tomlBefore = read(path.join(s.dir, "data", "memory", "vesra.toml"));
  check("two bundles: status reports it, apply stops and changes nothing", [Boolean(setup.status(crowded).conflict), (() => { try { setup.apply({}, crowded); } catch (e) { return /Two memory bundles/.test(e.message); } })(), read(path.join(s.dir, "data", "memory", "vesra.toml")) === tomlBefore], [true, true, true]);

  console.log("claude and install location");
  s = sandbox();
  f = files(s);
  fs.mkdirSync(path.dirname(f.claudeJson), { recursive: true });
  fs.writeFileSync(f.claudeJson, JSON.stringify({ projects: { a: 1 }, mcpServers: { x: { command: "y" } } }));
  r = setup.apply({ network: "va" }, s.ctx, { agent: "claude" });
  check("--agent claude writes only Claude's files", [Boolean(json(f.claudeJson).mcpServers.vesra), json(f.claudeJson).projects, json(f.claudeJson).mcpServers.x, json(f.claudeJson).mcpServers.vesra.env.VESRA_ACTOR, fs.existsSync(f.vs), fs.existsSync(f.instr)], [true, { a: 1 }, { command: "y" }, "claude", false, false]);
  check("Claude gets a marked CLAUDE.md section", /vesra:memory-bank:begin v2/.test(read(f.claudeMd)), true);
  s = sandbox({ repo: false });
  r = setup.apply(VA, s.ctx);
  check("outside a repo only the user-level files are written", [fs.existsSync(files(s).vs), fs.existsSync(files(s).vscode), r.skipped.some((x) => x.id === "vscode-repo")], [true, true, true]);
  s = sandbox();
  const installed = path.join(s.ctx.localAppData, "Programs", "Vesra", "resources", "agent", "mcp_server.js");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.writeFileSync(installed, "");
  const noOverride = conn.resolveContext({ home: s.home, localAppData: s.ctx.localAppData, appData: s.ctx.appData, cwd: s.repo, repo: s.repo, dataDir: s.ctx.dataDir, env: {}, platform: "win32", probeEncryption: false });
  check("the installed server wins over the checkout", [conn.resolveServer(noOverride).path, conn.resolveServer(noOverride).kind], [installed, "installed"]);

  console.log("doctor");
  s = sandbox();
  s.ctx.dataDir = getEnv("DATA_DIR");
  let d = await doctor.check(s.ctx);
  check("not configured is a notice, not a problem", [d.configured, d.problems.length, d.notices.length], [false, 0, 1]);
  setup.apply(VA, s.ctx);
  f = files(s);
  fs.rmSync(f.vs);
  d = await doctor.check(s.ctx);
  check("doctor repairs a missing Visual Studio registration", [d.repaired.some((x) => x.file === f.vs), fs.existsSync(f.vs)], [true, true]);
  check("VS Code, Visual Studio and the Copilot CLI are reported separately and connect", d.registrations.map((x) => [x.id, x.connected]), [["vscode-user", true], ["vscode-repo", true], ["visual-studio", true], ["copilot-cli", true]]);
  check("remember and recall worked, in keyword mode", [d.test.ok, d.test.mode_used, d.search.keyword_only], [true, "keyword", true]);
  check("no problems and encryption reported", [d.problems, d.encryption.status], [[], "unknown"]);
  const broken = json(f.vscode);
  broken.servers.vesra.args = [path.join(s.dir, "nope.js")];
  fs.writeFileSync(f.vscode, JSON.stringify(broken));
  d = await doctor.check(s.ctx, { repair: false });
  check("check-only reports the broken registration and does not fix it", [d.problems.length > 0, json(f.vscode).servers.vesra.args[0]], [true, broken.servers.vesra.args[0]]);

  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
})();
