#!/usr/bin/env node
// Memory console: the guards the Memory page relies on. The renderer can only
// reach these methods, so approval, typed phrases and pin-aware decay have to
// hold here.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_console_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { openMemoryBank } = require("../memory/bank");
const { createConsole, ERASE_PHRASE } = require("../memory/console");
const { DB_FILE } = require("../memory/store");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-console-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
async function rejects(what, fn, pattern) {
  try { await fn(); failures++; console.error(`  FAIL ${what}: did not reject`); }
  catch (err) { check(what, pattern.test(err.message), true); }
}

(async () => {
  const dir = path.join(root, "memory");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n');
  const seed = openMemoryBank(dir, { actor: "agent:1", root });
  const a = await seed.remember({ type: "fact", content: "Terminal sessions are limited to eight per window." });
  const b = await seed.remember({ type: "fact", content: "Exports write CSV with a comma separator." });
  seed.close();

  const c = createConsole({ dataDir: root, root });
  try {
    console.log("forget needs the person's approval");
    await rejects("refused without approval", async () => c.forget({ ids: [a.id] }), /approval/);
    check("still there", (await c.detail(a.id)).item.id, a.id);
    await c.forget({ ids: [a.id], approved_by_user: true });
    await rejects("gone after approval", async () => c.detail(a.id), /no memory/);

    console.log("typed phrases");
    await rejects("profile needs its phrase", async () => c.setProfile({ profile: "va_protected", confirmation: "yes" }), /change profile to va_protected/);
    await rejects("redaction needs its phrase", async () => c.setRedaction({ level: "strict", confirmation: "" }), /change redaction to strict/);
    await c.setRedaction({ level: "strict", confirmation: "change redaction to strict" });
    check("redaction applied", (await c.overview()).redaction, "strict");
    await rejects("erase needs its phrase", async () => c.erase({ confirmation: "erase" }), /confirmation/);
    check("erase phrase is fixed", ERASE_PHRASE, "erase all memory");

    console.log("pins");
    await c.edit({ item_id: b.id, pinned: true });
    check("pinned", (await c.list({ pinned: true })).rows.map((i) => i.id), [b.id]);
    await c.edit({ item_id: b.id, pinned: false });
    check("unpinned", (await c.list({ pinned: true })).rows.length, 0);

    console.log("jobs");
    const db = new DatabaseSync(path.join(dir, DB_FILE));
    db.prepare("INSERT INTO curation_jobs (id, kind, input, output_schema, created_at) VALUES ('J1','verify_stale','{}','{}',?)").run(new Date().toISOString());
    db.close();
    c.fail({ job_id: "J1" });
    check("failed", (await c.jobs({ status: "failed" })).rows.map((j) => j.id), ["J1"]);
    c.retry({ job_id: "J1" });
    check("pending again", (await c.jobs({ status: "pending" })).rows.some((j) => j.id === "J1"), true);
    await rejects("a pending job cannot be retried", async () => c.retry({ job_id: "J1" }), /only a failed or claimed/);

    console.log("footprints");
    check("feature check is a boolean", c.footprintsAvailable(), true);
    const seed2 = openMemoryBank(dir, { actor: "agent:1", root });
    const rec = await seed2.footprintRecord({ title: "Ship a release", steps: [{ kind: "run_command", target: "npm test" }, { kind: "decision", note: "tag it" }], outcome: "success" });
    seed2.close();
    const fl = await c.footprints.list({});
    check("listed with steps", [fl.length, fl[0].steps.length, fl[0].worn_score >= 0 && fl[0].worn_score <= 1], [1, 2, true]);
    check("verify answers safe", typeof (await c.footprints.verify(rec.id)).safe, "boolean");
    await c.footprints.walk(rec.id, { outcome: "partial", notes: "second time" });
    check("walk counted", (await c.footprints.get(rec.id)).walks.length >= 2, true);
    await rejects("bad outcome refused", async () => c.footprints.walk(rec.id, { outcome: "great" }), /outcome/);
    await c.footprints.forget(rec.id);
    check("forgotten", (await c.footprints.list({})).length, 0);
  } finally {
    c.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log("\nall ok");
})().catch((e) => { console.error(e); process.exit(1); });
