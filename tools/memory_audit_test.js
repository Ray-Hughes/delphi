#!/usr/bin/env node
// Audit log: the hash chain, tamper detection, what is and is not recorded, the
// export, and the retention roll-up.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_audit_test.js

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { openMemoryBank } = require("../memory/bank");
const admin = require("../memory/admin");
const ops = require("../memory/ops_cli");
const auditLib = require("../memory/audit");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-audit-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
function throws(what, fn, pattern) {
  try { fn(); failures++; console.error(`  FAIL ${what}: did not throw`); }
  catch (err) { check(what, pattern.test(err.message), true); }
}

const VA = 'profile = "va_protected"\n';
const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n';
const DAY = 86400000;
let n = 0;
function bank(toml = VA, opts = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "vesra.toml"), toml);
  return Object.assign(openMemoryBank(dir, { root, actor: "claude", ...opts }), { dir });
}
const rows = (b) => b.store.db.prepare("SELECT rowid AS rid, * FROM memory_audit ORDER BY rowid").all();
const actions = (b) => rows(b).map((r) => r.action);
const dropTriggers = (b) => { b.store.db.exec("DROP TRIGGER memory_audit_no_update"); b.store.db.exec("DROP TRIGGER memory_audit_no_delete"); };

async function filled(toml = VA, opts) {
  const b = bank(toml, opts);
  for (let i = 0; i < 5; i++) await b.remember({ content: `Zebracrossing note ${i}: the scheduler retries ${i} times`, project_id: "p1" });
  return b;
}

(async () => {
  console.log("events are recorded without content");
  {
    const b = bank(VA, { ide: "vscode" });
    const a = await b.remember({ content: "Zebracrossing: the exporter writes parquet files nightly", project_id: "p1" });
    await b.improve({ item_id: a.id, new_content: "Zebracrossing: the exporter writes csv files nightly", reason: "it changed" });
    let refusal = null;
    try { await b.remember({ content: "veteran SSN 123-45-6789", project_id: "p1" }); } catch (e) { refusal = e; }
    const c = await b.remember({ content: "Quokka scratch note for the forget case", project_id: "p2" });
    b.forget({ item_id: c.id });
    const job = b.curationNext({}).job;
    try { b.curationSubmit({ job_id: job.id, result: { nonsense: true } }); } catch {}
    b.curationSubmit({ job_id: job.id, result: job.kind === "extract_entities" ? { entities: [] } : {} });
    const all = rows(b);
    check("remember, improve, blocked write and forget appear", ["remember", "improve", "blocked_write", "forget"].every((x) => actions(b).includes(x)), true);
    check("curation claim and both submit outcomes appear", [actions(b).includes("curation_claim"), all.filter((r) => r.action === "curation_submit").map((r) => JSON.parse(r.detail).result)], [true, ["fail", "pass"]]);
    const remembered = all.find((r) => r.action === "remember");
    check("rows carry agent, ide, item id and project", [remembered.agent, remembered.ide, remembered.item_id, remembered.project_id], ["claude", "vscode", a.id, "p1"]);
    const blocked = all.find((r) => r.action === "blocked_write");
    check("a blocked write names the rule only", [JSON.parse(blocked.detail).rule, Object.keys(JSON.parse(blocked.detail)).sort()], [refusal.rule, ["rule", "via"]]);
    const forgot = all.find((r) => r.action === "forget");
    check("forget keeps its event, with the id and project", [forgot.item_id, forgot.project_id], [c.id, "p2"]);
    const dump = JSON.stringify(all);
    check("no memory text, reason or number is in the log", ["Zebracrossing", "parquet", "csv", "Quokka", "123-45", "it changed"].some((w) => dump.includes(w)), false);
    check("verify passes", b.audit.verify().ok, true);
    b.close();
  }

  console.log("va_protected always audits; standard only when asked");
  {
    const off = bank(STANDARD);
    await off.remember({ content: "Standard profile note one" });
    check("standard with no setting writes nothing", rows(off).length, 0);
    off.close();
    const on = bank(STANDARD + "[audit]\nenabled = true\n");
    await on.remember({ content: "Standard profile note two" });
    check("standard with audit.enabled writes", actions(on), ["remember"]);
    on.close();
    const va = bank(VA + "[audit]\nenabled = false\n");
    await va.remember({ content: "VA note, audit switched off in the file" });
    check("va_protected ignores audit.enabled = false", [actions(va), va.config().locked.includes("audit.enabled")], [["remember"], true]);
    va.close();
  }

  console.log("recall and context are logged only when asked");
  {
    const b = await filled();
    await b.recall({ query: "scheduler retries" });
    await b.context({ task_id: "t1" });
    check("off by default", actions(b).some((a) => a === "recall" || a === "context"), false);
    b.close();
    const t = await filled(VA + "[audit]\nrecall = true\n");
    await t.recall({ query: "scheduler retries" });
    await t.context({ task_id: "t1" });
    const r = rows(t).find((x) => x.action === "recall");
    check("on with audit.recall, and the query is not kept", [actions(t).includes("context"), !!r, JSON.stringify(rows(t)).includes("scheduler")], [true, true, false]);
    t.close();
  }

  console.log("the table refuses edits and deletes");
  {
    const b = await filled();
    const id = rows(b)[2].id;
    throws("UPDATE is blocked", () => b.store.db.prepare("UPDATE memory_audit SET agent = 'x' WHERE id = ?").run(id), /append-only/);
    throws("DELETE is blocked", () => b.store.db.prepare("DELETE FROM memory_audit WHERE id = ?").run(id), /append-only/);
    check("and the chain is intact", b.audit.verify().ok, true);
    b.close();
  }

  console.log("tampering breaks verify and names the row");
  {
    let b = await filled();
    let target = rows(b)[2];
    dropTriggers(b);
    b.store.db.prepare("UPDATE memory_audit SET agent = 'someone-else' WHERE id = ?").run(target.id);
    let v = b.audit.verify();
    check("an edited row is named", [v.ok, v.broken.id], [false, target.id]);
    b.close();

    b = await filled();
    target = rows(b)[2];
    dropTriggers(b);
    b.store.db.prepare("UPDATE memory_audit SET item_id = 'forged', row_hash = ? WHERE id = ?")
      .run(auditLib.hashRow(target.prev_hash, { ...target, item_id: "forged" }), target.id);
    v = b.audit.verify();
    check("an edit with its hash recomputed breaks the next row's link", [v.ok, v.broken.id], [false, rows(b)[3].id]);
    b.close();

    b = await filled();
    let all = rows(b);
    dropTriggers(b);
    b.store.db.prepare("DELETE FROM memory_audit WHERE id = ?").run(all[2].id);
    v = b.audit.verify();
    check("a deleted middle row is named by the row after it", [v.ok, v.broken.id], [false, all[3].id]);
    b.close();

    b = await filled();
    all = rows(b);
    dropTriggers(b);
    b.store.db.prepare("DELETE FROM memory_audit WHERE id = ?").run(all[0].id);
    v = b.audit.verify();
    check("a deleted first row is caught", [v.ok, v.broken.id], [false, all[1].id]);
    b.close();

    b = await filled();
    all = rows(b);
    dropTriggers(b);
    b.store.db.prepare("DELETE FROM memory_audit WHERE id = ?").run(all[all.length - 1].id);
    v = b.audit.verify();
    check("a deleted last row is caught", [v.ok, v.broken.id], [false, all[all.length - 2].id]);
    b.close();
  }

  console.log("export has no memory content and is itself recorded");
  {
    const b = await filled();
    const f = await b.recall({ query: "scheduler" });
    b.feedback({ item_id: f.items[0].id, signal: "helpful" });
    const jsonl = b.audit.exportRows({ format: "jsonl" });
    const csv = b.audit.exportRows({ format: "csv" });
    check("jsonl and csv carry no text", [jsonl.text, csv.text].some((t) => /Zebracrossing|scheduler/.test(t)), false);
    check("jsonl is one object per line, csv has a header", [jsonl.text.trim().split("\n").every((l) => JSON.parse(l).row_hash), csv.text.split("\n")[0]], [true, "id,at,agent,ide,action,item_id,project_id,detail,prev_hash,row_hash"]);
    check("each export appears afterwards", actions(b).filter((a) => a === "audit_export").length, 2);
    const ranged = b.audit.show({ action: "remember", project: "p1", agent: "claude" });
    check("show filters by action, project and agent", [ranged.length, b.audit.show({ agent: "nobody" }).length, b.audit.show({ from: "2999-01-01" }).length], [5, 0, 0]);
    throws("an unknown format is refused", () => b.audit.exportRows({ format: "xml" }), /jsonl or csv/);
    b.close();
  }

  console.log("the command line verifies, shows and exports");
  {
    const b = await filled();
    const dir = b.dir;
    b.close();
    const run = (command, argv) => { let out = ""; const code = ops.run(command, argv, { bundleDir: () => dir, out: (t) => { out += t; } }); return { code, out }; };
    check("verify exits 0", run("audit", ["verify"]).code, 0);
    check("show lists rows", JSON.parse(run("audit", ["show", "--action", "remember"]).out).length, 5);
    const outFile = path.join(root, "audit.csv");
    run("audit", ["export", "--format", "csv", "--out", outFile]);
    check("export writes a file", fs.readFileSync(outFile, "utf8").split("\n")[0].startsWith("id,at"), true);
    const reopen = openMemoryBank(dir, { root });
    dropTriggers(reopen);
    reopen.store.db.prepare("UPDATE memory_audit SET action = 'forget' WHERE rowid = 2").run();
    reopen.close();
    const bad = run("audit", ["verify"]);
    check("verify exits 1 and names the row", [bad.code, JSON.parse(bad.out).first_broken_row.length > 10], [1, true]);
    process.env.VESRA_AUTHOR_TYPE = "agent";
    throws("an agent's session is refused", () => run("audit", ["verify"]), /agent's session/);
    delete process.env.VESRA_AUTHOR_TYPE;
  }

  console.log("retention rolls old rows into one signed summary and the chain still verifies");
  {
    let t = Date.parse("2024-01-01T00:00:00Z");
    const b = bank(VA, { now: () => t });
    for (let i = 0; i < 4; i++) await b.remember({ content: `Early note ${i} about the gateway` });
    const early = rows(b).map((r) => r.row_hash);
    t += 400 * DAY;
    for (let i = 0; i < 3; i++) await b.remember({ content: `Late note ${i} about the mailer` });
    const out = b.audit.rollup();
    const after = rows(b);
    check("the rows past 365 days are replaced by one roll-up", [out.rolled, after.length, after[0].action], [4, 4, "rollup"]);
    const d = JSON.parse(after[0].detail);
    check("the roll-up counts what it replaced and hashes it", [d.count, d.summary_hash.length, d.last_hash], [4, 64, early[3]]);
    check("the chain still verifies", b.audit.verify().ok, true);
    await b.remember({ content: "A note after the roll-up about the indexer" });
    check("new rows link on and verify", b.audit.verify().ok, true);
    throws("the triggers are back on afterwards", () => b.store.db.prepare("DELETE FROM memory_audit").run(), /append-only/);
    check("a second roll-up with nothing old does nothing", b.audit.rollup().rolled, 0);
    t += 400 * DAY;
    check("later, the roll-up folds into the next one and keeps its count", [b.audit.rollup().rolled, JSON.parse(rows(b)[0].detail).count, b.audit.verify().ok], [8, 8, true]);
    const std = bank(STANDARD + "[audit]\nenabled = true\n", { now: () => t });
    check("standard keeps 90 days, VA 365", [auditLib.retentionDays(std.config()), auditLib.retentionDays(b.config())], [90, 365]);
    std.close();
    b.close();
  }

  console.log("setting changes are logged with the old and new value");
  {
    const b = bank(VA);
    const dir = b.dir;
    b.close();
    admin.setProfile(dir, "standard", { confirmation: "change profile to standard" });
    const after = openMemoryBank(dir, { root });
    const ev = rows(after).find((r) => r.action === "config_change");
    check("lowering the VA profile is logged even though audit is optional afterwards", [JSON.parse(ev.detail), after.audit.enabled()], [{ key: "profile", old: "va_protected", new: "standard" }, false]);
    after.close();
  }

  console.log(failures ? `\n${failures} failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
