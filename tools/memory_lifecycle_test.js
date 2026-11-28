#!/usr/bin/env node
// Memory lifecycle: anchors and staleness, improve, forget leaving nothing behind,
// feedback, cache, curation and the context brief.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_lifecycle_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { openMemoryBank } = require("../memory/bank");
const { redact } = require("../memory/redact");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-life-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
async function rejects(what, promise, pattern) {
  try { await promise; failures++; console.error(`  FAIL ${what}: did not reject`); }
  catch (err) { check(what, pattern.test(err.message), true); }
}

const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n';
let n = 0;
function bank(options) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), STANDARD);
  return Object.assign(openMemoryBank(dir, { root, ...options }), { dir });
}
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const ids = (r) => r.items.map((i) => i.id);

(async () => {
  console.log("redaction: version strings are not IPs");
  check("v1.2.3.4 survives", redact("upgrade to v1.2.3.4 now", { profile: "standard", redaction: { level: "standard", internal: true } }).text.includes("v1.2.3.4"), true);
  check("a real IP is redacted", redact("host 10.1.2.3 is down", { profile: "standard", redaction: { level: "standard", internal: true } }).text.includes("10.1.2.3"), false);

  console.log("anchors and staleness");
  {
    const b = bank();
    const f = path.join(root, "cfg.txt");
    fs.writeFileSync(f, "port=1");
    const r = await b.remember({ content: "The service port lives in cfg.txt", task_id: 3, project_id: 1, anchors: [{ kind: "file_hash", target: f }] });
    check("fresh while the file is unchanged", ids(await b.recall({ query: "service port", mode: "keyword" })), [r.id]);
    fs.writeFileSync(f, "port=2");
    const hidden = await b.recall({ query: "service port", mode: "keyword" });
    check("a changed file hides the item", hidden.items.length, 0);
    const shown = await b.recall({ query: "service port", mode: "keyword", include_stale: true });
    check("include_stale returns it flagged with a reason", [ids(shown), /changed|hash/i.test(shown.items[0].staleness_reason || "")], [[r.id], true]);
    const v = await b.verify({ item_id: r.id });
    check("verify reports stale", v.stale, 1);
    check("brief lists it as stale", (await b.context({ task_id: 3 })).stale.map((i) => i.id), [r.id]);
    await rejects("url_etag is refused under the VA profile", (async () => {
      const dir = path.join(root, "va"); fs.mkdirSync(dir);
      const va = openMemoryBank(dir, { root });
      await va.remember({ content: "x", anchors: [{ kind: "url_etag", target: "https://example.com/a" }] });
    })(), /url|profile|refus/i);
  }
  {
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const b = bank({ now: () => clock });
    const old = await b.remember({ content: "Expiring fact about the nightly build", ttl: 3600 });
    clock += 7200 * 1000;
    check("valid_until passed hides it", ids(await b.recall({ query: "nightly build", mode: "keyword" })), []);
    check("and include_stale shows it", ids(await b.recall({ query: "nightly build", mode: "keyword", include_stale: true })), [old.id]);
  }

  console.log("rename found via git");
  {
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    git(repo, "init", "-q");
    fs.writeFileSync(path.join(repo, "a.txt"), "hello rename content\n");
    git(repo, "add", "."); git(repo, "commit", "-qm", "one");
    const b = bank({ root: repo });
    const r = await b.remember({ content: "Greeting text is kept in a.txt", anchors: [{ kind: "file_hash", target: "a.txt" }] });
    git(repo, "mv", "a.txt", "b.txt"); git(repo, "commit", "-qm", "rename");
    const v = await b.verify({ item_id: r.id });
    check("verify auto-updates an unambiguous rename", [v.updated, v.stale], [1, 0]);
    const row = b.store.db.prepare("SELECT target FROM memory_anchors WHERE item_id=?").get(r.id);
    check("anchor repointed", path.basename(row.target), "b.txt");
  }

  console.log("improve");
  {
    const b = bank();
    const a = await b.remember({ content: "Deploys run on Tuesdays" });
    const imp = await b.improve({ item_id: a.id, new_content: "Deploys run on Thursdays", reason: "schedule changed" });
    check("the old item is superseded by the new", b.store.db.prepare("SELECT status, superseded_by FROM memory_items WHERE id=?").get(a.id), { status: "superseded", superseded_by: imp.id });
    const got = await b.recall({ query: "deploys run", mode: "keyword", include_stale: true });
    check("only the new item is returned", ids(got), [imp.id]);
    await rejects("improving a superseded item errors", b.improve({ item_id: a.id, new_content: "again", reason: "r" }), /replaced/i);
  }

  console.log("forget leaves nothing behind");
  {
    const b = bank();
    const f = path.join(root, "forget.txt");
    fs.writeFileSync(f, "x");
    const token = "zebracorn" + "quartz";
    const r = await b.remember({ content: `The ${token} rule applies to PROJ-77`, anchors: [{ kind: "file_hash", target: f }], project_id: 5 });
    await b.feedback({ item_id: r.id, signal: "helpful" });
    const keep = await b.remember({ content: "Unrelated survivor memory about caching" });
    const out = await b.forget({ item_id: r.id });
    check("forget reports one removed", out.removed, 1);
    const db = b.store.db;
    let leftovers = [];
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
      for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) {
        const text = JSON.stringify(row, (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
        if (text.includes(r.id) || text.includes(token)) leftovers.push(name);
      }
    }
    check("no table, shadow tables included, mentions it", leftovers, []);
    check("the other memory survives", ids(await b.recall({ query: "caching", mode: "keyword" })), [keep.id]);
    b.close();
    const raw = fs.readdirSync(b.dir).filter((x) => /\.db(-wal)?$/.test(x)).map((x) => fs.readFileSync(path.join(b.dir, x)).toString("latin1")).join("");
    check("the database files hold no copy of the text", raw.includes(token), false);
  }

  console.log("feedback, cache, curation, context");
  {
    const b = bank({ sessionId: () => "s1" });
    const a = await b.remember({ content: "Context brief item about the billing job", task_id: 9, project_id: 2 });
    await b.feedback({ item_id: a.id, signal: "wrong" });
    check("feedback is stored", b.store.db.prepare("SELECT COUNT(*) AS c FROM memory_feedback WHERE item_id=?").get(a.id).c, 1);
    await b.cachePut({ key: "k", value: "v with sk-" + "a".repeat(30) });
    const got = await b.cacheGet({ key: "k" });
    check("cache round trips, redacted", [got.found, /aaaa/.test(JSON.stringify(got))], [true, false]);
    await b.cacheClear({});
    check("cache clear", (await b.cacheGet({ key: "k" })).found, false);

    const next = await b.curationNext({});
    check("a curation job is handed out", !!next.job, true);
    await rejects("a bad result fails the schema", (async () => b.curationSubmit({ job_id: next.job.id, result: { entities: "nope" } }))(), /./);
    const st = await b.curationStatus({});
    check("status reports counts", typeof st, "object");
    const ctx = await b.context({ task_id: 9 });
    check("context carries the item and the pending count", [ctx.items.length, typeof ctx.pending_curation_jobs], [1, "number"]);
  }

  console.log("cache lifetime");
  {
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const b = bank({ now: () => clock, sessionId: () => "sess-a" });
    await b.cachePut({ key: "short", value: "1", ttl: 10 });
    await b.cachePut({ key: "long", value: "2", ttl: 1000 });
    clock += 11000;
    check("a value past its ttl is gone", (await b.cacheGet({ key: "short" })).found, false);
    check("one inside its ttl stays", (await b.cacheGet({ key: "long" })).found, true);
    await b.cachePut({ key: "again", value: "3", ttl: 5 });
    clock += 6000;
    await b.cachePut({ key: "trigger", value: "4" });
    check("a put sweeps what expired", b.store.db.prepare("SELECT COUNT(*) AS c FROM memory_cache WHERE key LIKE '%again'").get().c, 0);
    clock += 4000 * 1000;
    b.close();
    const reopened = Object.assign(openMemoryBank(b.dir, { root, now: () => clock, sessionId: () => "sess-a" }), { dir: b.dir });
    check("opening the bank sweeps what expired while it was closed", reopened.store.db.prepare("SELECT COUNT(*) AS c FROM memory_cache").get().c, 0);
    await reopened.cachePut({ key: "mine", value: "x", ttl: 0 });
    reopened.store.db.prepare("INSERT INTO memory_cache (key, value, session_id, expires_at) VALUES ('other', 'y', 'sess-b', NULL)").run();
    check("ending the session clears its values only", [reopened.endSession(), reopened.store.db.prepare("SELECT session_id FROM memory_cache").all().map((r) => r.session_id)], [1, ["sess-b"]]);
  }

  console.log("anchors survive a move");
  {
    const repo = path.join(root, "proj");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    git(repo, "init", "-q");
    fs.writeFileSync(path.join(repo, "src", "a.txt"), "alpha");
    const b = bank({ root: repo });
    const r = await b.remember({ content: "Alpha lives in the src folder of the project", anchors: [{ kind: "file_hash", target: "src/a.txt" }, { kind: "file_hash", target: path.join(root, "cfg.txt") }] });
    const targets = b.store.db.prepare("SELECT target FROM memory_anchors WHERE item_id = ? ORDER BY target").all(r.id).map((x) => x.target);
    check("inside the project it is stored relative, outside it stays absolute", [targets[0] === path.join(root, "cfg.txt") ? targets[1] : targets[0], targets.filter((t) => path.isAbsolute(t)).length], ["src/a.txt", 1]);
    b.close();
    const moved = path.join(root, "proj-moved");
    fs.renameSync(repo, moved);
    const again = Object.assign(openMemoryBank(b.dir, { root: moved }), { dir: b.dir });
    check("after the project moves the relative anchor still checks fresh", (await again.verify({ item_id: r.id })).items[0].reasons.filter((x) => /src/.test(x)), []);
  }

  console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
