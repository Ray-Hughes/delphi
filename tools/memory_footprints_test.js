#!/usr/bin/env node
// Footprints and project activation: the wear math, anchor drift, verify's
// suggestions, walking, forgetting, redaction, the audit rows, MCP and CLI
// agreeing, and the activation brief's contents and size.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_footprints_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { openMemoryBank } = require("../memory/bank");
const { wear } = require("../memory/footprints");
const { makeTrackerView } = require("../memory/tracker_view");
const configs = require("../memory/config");
const api = require("../memory/api");
const memCli = require("../memory/cli");
const { openServer } = require("../sheet/client");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-foot-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
const near = (what, got, want, eps = 0.001) => check(what, Math.abs(got - want) <= eps, true);
async function rejects(what, fn, pattern) {
  try { await fn(); failures++; console.error(`  FAIL ${what}: did not throw`); }
  catch (err) { check(what, pattern.test(err.message), true); }
}

const DAY = 86400000;
const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n[audit]\nenabled = true\n[curation]\nqueue_entity_extraction = false\n';
const VA = 'profile = "va_protected"\n';
let clock = Date.parse("2026-03-01T12:00:00Z");
let n = 0;
function bank(toml = STANDARD, opts = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), toml);
  return Object.assign(openMemoryBank(dir, { root, actor: "claude", now: () => clock, ...opts }), { dir });
}
const proj = path.join(root, "proj");
fs.mkdirSync(proj, { recursive: true });
const put = (name, text) => { fs.writeFileSync(path.join(root, name), text); };
put("a.js", "one\n");
put("b.js", "two\n");
put("lock.json", "{}\n");

const STEPS = [
  { kind: "read_file", target: "a.js", note: "find the entry point", expected: "exports run()" },
  { kind: "edit_file", target: "b.js", note: "add the flag" },
  { kind: "run_command", target: "npm test -- a", expected: "all pass" },
];
const cfgOf = (toml) => configs.effective(configs.parseToml(toml));

(async () => {
  console.log("wear math");
  {
    const cfg = cfgOf(STANDARD);
    const t0 = Date.parse("2026-01-01T00:00:00Z");
    const at = (days) => t0 + days * DAY;
    const base = (o) => ({ walk_count: 1, success_count: 1, partial_count: 0, failed_count: 0, created_at: new Date(t0).toISOString(), last_walked_at: new Date(t0).toISOString(), ...o });
    const fresh = wear(base({}), cfg, at(0));
    check("a new success is half worn and new", [fresh.score, fresh.status], [0.5, "new"]);
    near("one half-life later it is a quarter", wear(base({}), cfg, at(60)).score, 0.25);
    check("and by then it has faded", wear(base({}), cfg, at(60)).status, "faded");
    const three = base({ walk_count: 3, success_count: 3 });
    check("three clean walks are well worn", [wear(three, cfg, at(0)).score, wear(three, cfg, at(0)).status], [0.875, "worn"]);
    near("decay follows the half-life", wear(three, cfg, at(120)).score, 0.875 / 4);
    check("a long idle path is overgrown", wear(three, cfg, at(300)).status, "overgrown");
    near("each changed anchor costs 40 percent", wear(three, cfg, at(0), 2).score, 0.875 * 0.36);
    check("any drift caps a path at faded", wear(three, cfg, at(0), 1).status, "faded");
    check("more failures than successes is overgrown however fresh", wear(base({ walk_count: 3, success_count: 1, failed_count: 2 }), cfg, at(0)).status, "overgrown");
    near("a partial walk counts half", wear(base({ walk_count: 2, success_count: 1, partial_count: 1 }), cfg, at(0)).score, 0.75 * 0.75);
    const slow = cfgOf(`${STANDARD}[footprints]\nhalf_life_days = 600\n`);
    near("the half-life comes from delphi.toml", wear(three, slow, at(60)).score, 0.875 * Math.pow(0.5, 0.1));
    check("default half-life is 60 days", cfg.footprints.half_life_days, 60);
  }

  console.log("record, list and get");
  const b = bank();
  const rec = await b.footprintRecord({ title: "Add a CLI flag", goal: "ship a flag", project_id: "7", task_id: "21", steps: STEPS });
  check("record returns the footprint", [rec.title, rec.project_id, rec.task_id, rec.steps.length, rec.status, rec.worn_score, rec.walk_count], ["Add a CLI flag", "7", "21", 3, "new", 0.5, 1]);
  check("steps keep order, kind and expected outcome", rec.steps.map((s) => [s.seq, s.kind, s.expected]), [[1, "read_file", "exports run()"], [2, "edit_file", null], [3, "run_command", "all pass"]]);
  check("files in the steps are anchored at record time", rec.anchors.map((a) => [a.kind, a.target]).sort(), [["file_hash", "a.js"], ["file_hash", "b.js"]]);
  check("each anchor holds a fingerprint", rec.anchors.every((a) => /^[0-9a-f]{64}$/.test(a.fingerprint)), true);
  const listed = b.footprintList({ project_id: "7" });
  check("list has the contract's fields", Object.keys(listed[0]).filter((k) => ["id", "title", "project_id", "task_id", "steps", "anchors", "worn_score", "last_walked_at", "created_at", "status"].includes(k)).sort(),
    ["anchors", "created_at", "id", "last_walked_at", "project_id", "status", "steps", "task_id", "title", "worn_score"]);
  check("list filters by project and status", [b.footprintList({ project_id: "8" }).length, b.footprintList({ status: "worn" }).length, b.footprintList({ status: "new" }).length], [0, 0, 1]);
  const again = await b.footprintRecord({ title: "add a cli flag", project_id: "7", steps: STEPS.slice(0, 2), outcome: "success" });
  check("recording a known title walks it again", [again.id, again.replaced, again.walk_count, again.steps.length, b.footprintList().length], [rec.id, true, 2, 2, 1]);
  await rejects("a step needs a known kind", () => b.footprintRecord({ title: "x", steps: [{ kind: "dance" }] }), /kind must be one of/);
  await rejects("an outcome is one of three", () => b.footprintRecord({ title: "x", steps: STEPS, outcome: "great" }), /outcome must be one of/);
  await rejects("an explicit anchor must be readable", () => b.footprintRecord({ title: "y", steps: STEPS, anchors: [{ kind: "file_hash", target: "nope.js" }] }), /not a readable file/);

  console.log("verify: safe, drift and suggestions");
  {
    const bb = bank(STANDARD, { resolvers: { taskStatus: (id) => (id === "21" ? status : null) } });
    let status = "doing";
    const f = await bb.footprintRecord({
      title: "Release", project_id: "7", steps: STEPS, outcome: "success",
      anchors: [{ kind: "file_hash", target: "a.js" }, { kind: "lockfile", target: "lock.json" }, { kind: "task_status", target: "21" }],
    });
    await bb.footprintWalk({ id: f.id, outcome: "success" });
    let v = await bb.footprintVerify({ id: f.id });
    check("nothing moved: safe, walk it", [v.safe, v.reasons, v.drifted_anchors, v.suggestion], [true, [], [], "walk"]);
    put("a.js", "one, edited\n");
    v = await bb.footprintVerify({ id: f.id });
    check("an edited file is drift and unsafe", [v.safe, v.drifted_anchors.map((d) => [d.kind, d.target]), v.suggestion], [false, [["file_hash", "a.js"]], "re-walk with checks"]);
    check("the reason names the file", v.reasons.some((r) => /file changed: a\.js/.test(r)), true);
    check("list shows the drift without touching the disk", [bb.footprintList()[0].status, bb.footprintList()[0].drift.length], ["faded", 1]);
    status = "done";
    clock += 10000; // past the checker's five second memo of a task's status
    v = await bb.footprintVerify({ id: f.id });
    check("a task that moved is drift too", v.drifted_anchors.map((d) => d.kind).sort(), ["file_hash", "task_status"]);
    put("lock.json", '{"changed":true}\n');
    fs.rmSync(path.join(root, "a.js"));
    v = await bb.footprintVerify({ id: f.id });
    check("a vanished file means a new trek", [v.safe, v.suggestion], [false, "new trek"]);
    put("a.js", "one\n");
    status = "doing";
    clock += 10000;
    put("lock.json", "{}\n");
    v = await bb.footprintVerify({ id: f.id });
    check("when the ground is as it was, it is safe again", [v.safe, v.suggestion], [true, "walk"]);
    clock += 70 * DAY;
    v = await bb.footprintVerify({ id: f.id });
    check("an old path with no drift is unsafe because it faded", [v.safe, v.drifted_anchors.length, v.suggestion, /faded/.test(v.reasons[0])], [false, 0, "re-walk with checks", true]);
    clock += 400 * DAY;
    v = await bb.footprintVerify({ id: f.id });
    check("a path left to grow over needs a new trek", [v.status, v.suggestion], ["overgrown", "new trek"]);
    clock -= 470 * DAY;
    await rejects("verify names a footprint that exists", () => bb.footprintVerify({ id: "nope" }), /no footprint/);
    bb.close();
  }

  console.log("walk");
  {
    const bb = bank();
    const f = await bb.footprintRecord({ title: "Walkable", project_id: "7", steps: STEPS });
    clock += 5 * DAY;
    const w1 = await bb.footprintWalk({ id: f.id, outcome: "success", notes: "went fine" });
    check("a walk updates counts, time and wear", [w1.walk_count, w1.success_count, w1.last_walked_at, w1.worn_score > f.worn_score, w1.status], [2, 2, new Date(clock).toISOString(), true, "worn"]);
    const w2 = await bb.footprintWalk({ id: f.id, outcome: "failed", notes: "broke at step 2" });
    check("a failed walk counts as one", [w2.walk_count, w2.failed_count, w2.outcome], [3, 1, "failed"]);
    check("walk history is kept, newest first", bb.footprints.get(f.id).walks.map((x) => [x.outcome, x.notes]), [["failed", "broke at step 2"], ["success", "went fine"], ["success", null]]);
    put("b.js", "two, edited\n");
    let v = await bb.footprintVerify({ id: f.id });
    check("drift found", v.drifted_anchors.length, 1);
    await bb.footprintWalk({ id: f.id, outcome: "success" });
    v = await bb.footprintVerify({ id: f.id });
    check("walking without re-baseline leaves the drift in place", [v.safe, v.drifted_anchors.length], [false, 1]);
    await rejects("a failed walk cannot bless the changes", () => bb.footprintWalk({ id: f.id, outcome: "failed", rebaseline: true }), /cannot re-baseline/);
    const w3 = await bb.footprintWalk({ id: f.id, outcome: "success", rebaseline: true });
    check("re-baseline takes the anchors as they are now", [w3.rebaselined, w3.drift.length], [2, 0]);
    v = await bb.footprintVerify({ id: f.id });
    check("and then the path is safe", v.safe, true);
    check("the walk records that it re-baselined", bb.footprints.get(f.id).walks[0].rebaselined, true);
    put("b.js", "two\n");
    bb.close();
  }

  console.log("forget leaves nothing");
  {
    const bb = bank();
    const f = await bb.footprintRecord({ title: "Quietly secret route title", project_id: "7", steps: STEPS });
    await bb.footprintWalk({ id: f.id, outcome: "success" });
    check("forget needs the person's approval", (() => { try { bb.footprintForget({ id: f.id }); return "ran"; } catch (e) { return /approved_by_user/.test(e.message); } })(), true);
    const out = bb.footprintForget({ id: f.id, approved_by_user: true });
    check("it reports what went", [out.ok, out.removed], [true, { steps: 3, anchors: 2, walks: 2 }]);
    const left = ["memory_footprints", "memory_footprint_steps", "memory_footprint_anchors", "memory_footprint_walks"].map((t) => bb.store.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    check("no row remains in any footprint table", left, [0, 0, 0, 0]);
    check("list is empty", bb.footprintList(), []);
    bb.close();
    const raw = fs.readFileSync(path.join(bb.dir, "delphi.db"));
    check("the title is not left readable in the file", raw.includes("Quietly secret route title"), false);
  }

  console.log("redaction and audit rows");
  {
    const bb = bank(STANDARD);
    const f = await bb.footprintRecord({
      title: "Deploy with token", goal: "uses api_key = abcdef123456789", project_id: "9",
      steps: [{ kind: "run_command", target: "deploy --password=hunter2hunter2", note: "token: ghp_abcdefghijklmnopqrstuvwxyz0123456789" }],
    });
    const text = JSON.stringify(bb.footprints.get(f.id));
    check("secrets in any text field are redacted", [/abcdef123456789/.test(text), /hunter2/.test(text), /ghp_abc/.test(text), /REDACTED/.test(text)], [false, false, false, true]);
    await bb.footprintWalk({ id: f.id, outcome: "partial", notes: "see sk-abcdefghijklmnopqrstuvwx" });
    check("walk notes are redacted", /sk-abcdef/.test(JSON.stringify(bb.footprints.get(f.id).walks)), false);
    const va = bank(VA);
    await rejects("the VA profile refuses protected data in a footprint", () => va.footprintRecord({ title: "Check the file", steps: [{ kind: "decision", note: "veteran SSN 123-45-6789" }] }), /veteran or personal data/);
    check("and keeps nothing of it", [va.footprintList().length, va.store.db.prepare("SELECT COUNT(*) AS n FROM memory_footprint_steps").get().n], [0, 0]);
    check("the refusal is audited by rule only", va.audit.show({ action: "blocked_write" }).map((r) => Object.keys(r.detail).sort()), [["rule", "via"]]);
    bb.footprintForget({ id: f.id, approved_by_user: true });
    const rows = bb.audit.show({});
    check("record, walk and forget each write an audit row", rows.map((r) => r.action).filter((a) => a.startsWith("footprint_")).sort(), ["footprint_forget", "footprint_record", "footprint_walk"]);
    check("audit rows carry the footprint id and no text", [rows.filter((r) => r.action.startsWith("footprint_")).every((r) => r.item_id === f.id), /Deploy|hunter|token/.test(JSON.stringify(rows))], [true, false]);
    check("the audit chain still verifies", bb.audit.verify().ok, true);
    bb.close(); va.close();
  }

  console.log("consolidation sweeps footprints");
  {
    const bb = bank();
    await bb.footprintRecord({ title: "Sweepable", project_id: "7", steps: STEPS });
    put("a.js", "one, again edited\n");
    const dry = await bb.consolidate({ dry_run: true });
    check("a dry run reports drift and writes nothing", [dry.footprints.drifted, bb.store.db.prepare("SELECT drift_json FROM memory_footprints").get().drift_json], [1, null]);
    const wet = await bb.consolidate({});
    check("a real run records it", [wet.footprints.checked, wet.footprints.drifted, wet.footprints.faded], [1, 1, 1]);
    check("and the stored status follows", bb.store.db.prepare("SELECT status FROM memory_footprints").get().status, "faded");
    put("a.js", "one\n");
    bb.close();
  }

  console.log("an existing bundle gains the tables");
  {
    const dir = path.join(root, "old");
    fs.mkdirSync(dir);
    const first = bank(STANDARD);
    first.store.db.exec("DROP TABLE memory_footprint_walks; DROP TABLE memory_footprint_anchors; DROP TABLE memory_footprint_steps; DROP TABLE memory_footprints");
    first.store.metaSet("schema_version", "1");
    first.close();
    const reopened = openMemoryBank(first.dir, { root, actor: "claude", now: () => clock });
    check("reopening migrates and records the version", [reopened.store.metaGet("schema_version"), reopened.footprintList()], ["2", []]);
    reopened.close();
  }

  console.log("activation");
  {
    const tdb = new DatabaseSync(":memory:");
    tdb.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
    const sql = (q, p = []) => {
      const named = {};
      p.forEach((v, i) => { named[`p${i + 1}`] = v; });
      const st = tdb.prepare(q);
      return /^\s*(select|with)/i.test(q) ? st.all(named) : (st.run(named), []);
    };
    sql("INSERT INTO projects (id, key, name, summary) VALUES (1, 'alpha', 'Alpha Service', 'The alpha service')");
    sql("INSERT INTO projects (id, key, name) VALUES (2, 'beta', 'Beta')");
    const addTask = (title, status, priority, project = 1) => {
      sql("INSERT INTO tasks (project_id, title, status, priority) VALUES (:p1, :p2, :p3, :p4)", [project, title, status, priority]);
    };
    addTask("Fix the exporter retry", "doing", "high");
    addTask("Unblock the vendor API key", "blocked", "med");
    addTask("Write the docs", "todo", "low");
    addTask("Add a CLI flag for dry runs", "todo", "high");
    addTask("Finished thing", "done", "high");
    addTask("Beta only", "todo", "high", 2);
    sql("INSERT INTO notes (project_id, title, body, kind) VALUES (1, 'Use WAL', 'Always checkpoint before commit', 'gotcha')");
    sql("INSERT INTO notes (project_id, title, body, kind) VALUES (1, 'Chose sqlite', 'No server needed', 'decision')");
    sql("INSERT INTO notes (project_id, title, body, kind) VALUES (1, 'Reference', 'not shown', 'reference')");
    sql("INSERT INTO locks (project_id, key, holder, expires_at) VALUES (1, 'deploy', 'copilot', datetime('now', '+1 hour'))");
    sql("INSERT INTO locks (project_id, key, holder, expires_at) VALUES (1, 'old', 'copilot', datetime('now', '-1 hour'))");
    sql("INSERT INTO repos (id, project_id, name, path) VALUES (1, 1, 'alpha', '/tmp/alpha')");
    sql("INSERT INTO workbenches (task_id, repo_id, path, branch, base) VALUES (1, 1, '/tmp/wb', 'delphi/1-fix', 'main')");
    const tracker = makeTrackerView(sql);
    const ab = bank(STANDARD, { resolvers: { tracker, task: (id) => sql("SELECT id, project_id FROM tasks WHERE id = :p1", [id])[0] || null } });
    await ab.remember({ content: "Exporter retries use exponential backoff", type: "decision", project_id: "1" });
    await ab.remember({ content: "The scheduler is not thread safe", type: "convention", project_id: "1", anchors: [{ kind: "file_hash", target: "b.js" }] });
    await ab.remember({ content: "Beta secrets live elsewhere", project_id: "2" });
    await ab.footprintRecord({ title: "Fix exporter retry", goal: "retry exporter", project_id: "1", task_id: "1", steps: [STEPS[0], STEPS[2]] });
    await ab.footprintRecord({ title: "Cut a release", project_id: "1", steps: [{ kind: "run_command", target: "npm run release" }], anchors: [{ kind: "file_hash", target: "lock.json" }] });
    put("lock.json", '{"moved":true}\n');
    put("b.js", "two, but changed\n");

    const out = await ab.activate({ name: "alpha" });
    const brief = out.brief;
    if (process.env.SHOW_BRIEF) console.log(brief);
    check("resolves a project by key, id, name and task", [
      (await ab.activate({ name: "alpha" })).project_id, (await ab.activate({ project_id: "1" })).project_id,
      (await ab.activate({ name: "Alpha Service" })).project_id, (await ab.activate({ task_id: "1" })).project_id,
    ], ["1", "1", "1", "1"]);
    check("the brief names the project and its summary", /PROJECT alpha \(#1\).*The alpha service/.test(brief), true);
    check("open tasks list doing and blocked first, done never", [brief.indexOf("Fix the exporter") < brief.indexOf("Unblock the vendor"), brief.indexOf("Unblock the vendor") < brief.indexOf("Add a CLI flag"), /Finished thing|Beta only/.test(brief)], [true, true, false]);
    check("gotchas and decisions show, references do not", [/Use WAL/.test(brief), /Chose sqlite/.test(brief), /not shown/.test(brief)], [true, true, false]);
    check("memories show and another project's do not", [/exponential backoff/.test(brief), /Beta secrets/.test(brief)], [true, false]);
    check("a memory whose file changed is flagged stale", /STALE \(file changed: b\.js\)/.test(brief), true);
    check("footprints are verified: the moved lockfile means re-walk", /Cut a release.*RE-WALK WITH CHECKS \(file changed: lock\.json/.test(brief), true);
    check("a footprint on the task still holds and is safe", /Fix exporter retry.*SAFE, walk it/.test(brief), true);
    check("locks in play show, expired ones do not", [/lock deploy held by copilot/.test(brief), /lock old/.test(brief)], [true, false]);
    check("workbenches show", /workbench #1 task 1 on delphi\/1-fix/.test(brief), true);
    check("a suggested next step is given", /NEXT: Task #1.*walk footprint/s.test(brief), true);
    check("pending curation jobs are counted", /CURATION \d+ jobs? waiting/.test((await (async () => { ab.store.db.prepare("INSERT INTO curation_jobs (id, kind, input, output_schema, status, created_at) VALUES ('j1', 'consolidate', '{}', '{}', 'pending', 'x')").run(); return ab.activate({ name: "alpha" }); })()).brief), true);
    check("the default answer is text with a size, not the whole structure", [typeof out.brief, out.tokens <= out.budget_tokens, "tasks" in out, "memories" in out], ["string", true, false, false]);
    check("it is fast", out.ms < 300, true);

    const full = await ab.activate({ name: "alpha", detail: "full" });
    check("detail full adds the structure", [full.tasks.open.length, full.footprints.length, full.locks.length, full.workbenches.length, full.memories.length > 0, full.stale_memories.length, typeof full.next_step], [4, 2, 1, 1, true, 1, "string"]);
    check("full lists footprint verdicts", full.footprints.map((f) => [f.title, f.safe, f.suggestion]).sort(), [["Cut a release", false, "re-walk with checks"], ["Fix exporter retry", true, "walk"]]);

    const tiny = await ab.activate({ name: "alpha", budget: 200 });
    check("a tight budget is kept and says it trimmed", [tiny.tokens <= 200, tiny.truncated, /PROJECT alpha/.test(tiny.brief), /NEXT:/.test(tiny.brief)], [true, true, true, true]);
    for (let i = 0; i < 40; i++) addTask(`Extra task number ${i} with a fairly long descriptive title`, "todo", "med");
    const crowded = await ab.activate({ name: "alpha" });
    check("a crowded project still fits the default budget", [crowded.tokens <= 900], [true]);
    await rejects("an unknown project says so", () => ab.activate({ name: "zzz-none" }), /No project matches/);
    await rejects("a project must be named", () => ab.activate({}), /Name a project/);
    check("without a tracker the project id is taken as given", (await (async () => { const nb = bank(); try { return (await nb.activate({ project_id: "42" })).brief; } finally { nb.close(); } })()).startsWith("PROJECT 42 (#42)"), true);
    check("settings cannot be passed", await ab.activate({ name: "alpha", profile: "standard" }).then(() => "ran", (e) => /cannot be set/.test(e.message)), true);
    ab.close();
    tdb.close();
    put("lock.json", "{}\n");
    put("b.js", "two\n");
  }

  console.log("MCP and CLI agree");
  {
    const dir = path.join(root, "mcp");
    const bundle = path.join(dir, "bundle");
    fs.mkdirSync(bundle, { recursive: true });
    fs.writeFileSync(path.join(bundle, "delphi.toml"), STANDARD);
    const seedDb = new DatabaseSync(path.join(dir, "delphi-test.db"));
    seedDb.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
    seedDb.close();
    const client = openServer({
      actor: "claude", warn: () => {}, clientName: "footprints-test",
      env: { DELPHI_DB: path.join(dir, "delphi-test.db"), DELPHI_MEMORY_DIR: bundle, DELPHI_DATA_DIR: dir },
    });
    try {
      await client.start();
      const tools = (await client.request("tools/list", {})).tools.map((t) => t.name);
      const mine = ["footprint_record", "footprint_list", "footprint_verify", "footprint_walk", "footprint_forget", "project_activate"];
      check("every footprint verb and activation is a tool", mine.every((t) => tools.includes(t)), true);
      check("the CLI table and the tools agree", api.VERBS.map((v) => v.tool).filter((t) => !tools.includes(t)), []);
      let help = "";
      await memCli.run(["help", "--json"], { out: (t) => { help += t; } });
      check("delphi mem help lists them", mine.every((t) => JSON.parse(help).some((v) => v.tool === t)), true);

      const aAbs = path.join(root, "a.js");
      const proj1 = await client.call("add_project", { key: "gamma", name: "Gamma", summary: "Gamma project" });
      const projectId = String(proj1.id ?? (proj1.project && proj1.project.id));
      const task = await client.call("add_task", { title: "Wire the gamma exporter", project_id: Number(projectId), priority: "high" });
      const taskId = String(task.id ?? (task.task && task.task.id));

      const viaMcp = await client.call("footprint_record", { title: "Gamma route", project_id: projectId, task_id: taskId, steps: [{ kind: "read_file", target: aAbs }, { kind: "tool_call", target: "add_task" }], anchors: [{ kind: "file_hash", target: aAbs }] });
      let cliOut = "";
      const io = { connect: () => client, out: (t) => { cliOut += t; }, bundleDir: () => bundle };
      const noClose = { start: async () => {}, call: (t, a) => client.call(t, a), close: () => {} };
      io.connect = () => noClose;
      await memCli.run(["footprint", "list", "--project-id", projectId], io);
      const viaCli = JSON.parse(cliOut);
      check("a footprint recorded over MCP is listed by the CLI", [viaCli.length, viaCli[0].id, viaCli[0].title], [1, viaMcp.id, "Gamma route"]);
      const viaMcpList = await client.call("footprint_list", { project_id: projectId });
      check("MCP and CLI list the same", viaCli, viaMcpList);
      cliOut = "";
      await memCli.run(["footprint", "verify", viaMcp.id], io);
      check("verify over the CLI matches MCP", JSON.parse(cliOut), await client.call("footprint_verify", { id: viaMcp.id }));
      cliOut = "";
      await memCli.run(["footprint", "walk", viaMcp.id, "partial", "--notes", "half"], io);
      check("walk over the CLI updates the footprint", JSON.parse(cliOut).partial_count, 1);
      cliOut = "";
      await memCli.run(["footprint", "record", "CLI route", "--project-id", projectId, "--step", "run_command:npm test", "--step", `read_file:${aAbs}`], io);
      check("--step records steps from the shell", JSON.parse(cliOut).steps.map((s) => s.kind), ["run_command", "read_file"]);

      const act = await client.call("project_activate", { name: "gamma" });
      check("project_activate over MCP finds the project and the task", [/PROJECT gamma/.test(act.brief), /Wire the gamma exporter/.test(act.brief), /Gamma route/.test(act.brief)], [true, true, true]);
      cliOut = "";
      await memCli.run(["activate", "gamma"], { ...io, text: true });
      check("delphi activate prints the brief as text", [/^PROJECT gamma/.test(cliOut), cliOut.startsWith("{")], [true, false]);
      cliOut = "";
      await memCli.run(["activate", "gamma", "--detail", "full"], { ...io, text: true });
      check("--detail full prints JSON", JSON.parse(cliOut).detail, "full");

      let refused = null;
      try { await client.call("footprint_forget", { id: viaMcp.id }); } catch (e) { refused = e.message; }
      check("footprint_forget over MCP needs approved_by_user", /approved_by_user/.test(refused || ""), true);
      const gone = await client.call("footprint_forget", { id: viaMcp.id, approved_by_user: true });
      check("and works once approved", [gone.ok, (await client.call("footprint_list", { project_id: projectId })).length], [true, 1]);
      let cliForget = "";
      await memCli.run(["footprint", "forget", viaCli[0].id], { ...io, out: () => {} }).catch((e) => { cliForget = e.message; });
      check("CLI forget needs --yes", /--yes/.test(cliForget), true);
    } finally { client.close(); }
  }

  b.close();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log("\nall footprint checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
