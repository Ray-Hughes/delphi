#!/usr/bin/env node
// Self-improvement: strict curation schemas and what a valid answer does,
// feedback-driven ranking, consolidation (no model), and bounded weight tuning.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_selfimprove_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const { openMemoryBank } = require("../memory/bank");
const { SCHEMAS } = require("../memory/jobs");
const { JOB_KINDS } = require("../memory/schema");
const { parseToml } = require("../memory/config");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-si-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
function throwsWith(what, fn, pattern) {
  try { fn(); failures++; console.error(`  FAIL ${what}: did not throw`); }
  catch (err) { check(what, pattern.test(err.message), true); if (!pattern.test(err.message)) console.error(`       message: ${err.message}`); }
}

const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n';
const DAY = 86400000;
let n = 0;
function bank(clock) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), STANDARD);
  return Object.assign(openMemoryBank(dir, { root, ...(clock ? { now: clock } : {}) }), { dir });
}
const active = (b) => b.store.db.prepare("SELECT * FROM memory_items WHERE status = 'active'").all();
const jobStatus = (b, id) => b.store.db.prepare("SELECT status FROM curation_jobs WHERE id = ?").get(id).status;
const words = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" "));

(async () => {
  console.log("every kind has a strict schema");
  for (const kind of JOB_KINDS) {
    const s = SCHEMAS[kind];
    check(`${kind}: required keys and no extras`, !!s && s.additionalProperties === false && s.required.length > 0, true);
  }

  console.log("a bad result is rejected, clearly, and the job stays claimed");
  {
    const b = bank();
    await b.remember({ content: "The payments service owns the ledger tables." });
    const job = b.curationNext({ kinds: ["extract_entities"] }).job;
    throwsWith("an empty entity name", () => b.curationSubmit({ job_id: job.id, result: { entities: [{ name: "", kind: "service" }] } }), /result\.entities\[0\]\.name must not be empty/);
    throwsWith("an unknown key", () => b.curationSubmit({ job_id: job.id, result: { entities: [], mood: 1 } }), /result\.mood is not allowed/);
    throwsWith("a missing key", () => b.curationSubmit({ job_id: job.id, result: {} }), /result\.entities is required/);
    check("the job is still claimed, so the agent can retry", jobStatus(b, job.id), "claimed");
    const ok = b.curationSubmit({ job_id: job.id, result: { entities: [{ name: "payments", kind: "service" }, { name: "ledger", kind: "table" }], relations: [{ src: "payments", dst: "ledger", rel: "owns" }] } });
    check("a good answer writes entities and an edge", [ok.applied, b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_edges WHERE rel = 'owns'").get().n], [2, 1]);
    b.close();
  }

  console.log("consolidation folds duplicates and loses no active fact");
  {
    const b = bank();
    const base = await b.remember({ content: "Deploys run on Tuesday morning after the standup meeting" });
    await b.remember({ content: "deploys run on tuesday morning, after the standup meeting!" });
    await b.remember({ content: "Deploys run on Tuesday morning after the standup meeting and are announced in the team chat" });
    await b.remember({ content: "Deploys never run on Tuesday morning after the standup meeting" });
    await b.remember({ content: "The cache layer uses a sixty second default expiry" });
    const before = active(b);
    const r = await b.consolidate({});
    const after = active(b);
    check("fewer active memories", after.length < before.length, true);
    check("every earlier fact is still said by an active memory", before.every((x) => after.some((y) => [...words(x.content)].every((w) => words(y.content).has(w)))), true);
    check("the contradicting one is not folded, it becomes a merge job", [after.some((y) => /never run/.test(y.content)), r.merge_jobs], [true, 1]);
    check("a folded memory points at its keeper", b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE status = 'superseded' AND superseded_by IS NOT NULL").get().n, before.length - after.length);
    check("the keeper took the provenance", b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_provenance WHERE item_id = ?").get(base.id).n >= 1, true);
    check("running again changes nothing and queues nothing", (await b.consolidate({})).merged.length + (await b.consolidate({})).merge_jobs, 0);
    b.close();
  }

  console.log("a merge job folds what the agent says, and refuses ids it never offered");
  {
    const b = bank();
    const a = await b.remember({ content: "Port 8080 is used by the api service gateway" });
    const c = await b.remember({ content: "Port 9090 is used by the api service gateway" });
    const r = await b.consolidate({});
    check("similar but not provably same: a job, not a fold", [r.merged.length, r.merge_jobs], [0, 1]);
    const job = b.curationNext({ kinds: ["merge_duplicates"] }).job;
    check("the job lists both memories", job.input.item_ids.sort(), [a.id, c.id].sort());
    throwsWith("an id outside the job", () => b.curationSubmit({ job_id: job.id, result: { keep: a.id, duplicates: ["nonexistent"] } }), /not one of the memories in this job/);
    throwsWith("keep listed as a duplicate", () => b.curationSubmit({ job_id: job.id, result: { keep: a.id, duplicates: [a.id] } }), /cannot also be listed/);
    throwsWith("an empty duplicates list", () => b.curationSubmit({ job_id: job.id, result: { keep: a.id, duplicates: [] } }), /at least 1 item/);
    const done = b.curationSubmit({ job_id: job.id, result: { keep: a.id, duplicates: [c.id], content: "Port 8080 is used by the api service gateway; 9090 is its metrics port" } });
    const statuses = b.store.db.prepare("SELECT status FROM memory_items WHERE id IN (?, ?)").all(a.id, c.id).map((x) => x.status);
    check("both originals are superseded by one merged memory", [statuses, done.item_ids.length, active(b).length], [["superseded", "superseded"], 1, 1]);
    b.close();
  }

  console.log("summaries supersede an episode chain");
  {
    const b = bank();
    const eps = [];
    for (let i = 0; i < 5; i++) eps.push((await b.remember({ type: "episode", task_id: "T9", content: `Step ${i} of the migration touched table number${i} and logged result${i}` })).id);
    const r = await b.consolidate({});
    check("a summarize_session job is queued", r.summary_jobs, 1);
    const job = b.curationNext({ kinds: ["summarize_session"] }).job;
    check("with the episodes' text", job.input.items.length, 5);
    throwsWith("a one-word summary", () => b.curationSubmit({ job_id: job.id, result: { summary: "done" } }), /result\.summary/);
    const done = b.curationSubmit({ job_id: job.id, result: { summary: "The migration moved five tables in order and every step logged a result.", title: "Migration T9" } });
    const left = active(b);
    check("one active summary replaces the episodes", [left.length, left[0].type, done.superseded.length], [1, "summary", 5]);
    check("recall never returns the superseded episodes", (await b.recall({ query: "table number2 result2", mode: "keyword" })).items.every((i) => !eps.includes(i.id)), true);
    b.close();
  }

  console.log("wrong feedback demotes");
  {
    const b = bank();
    const x = await b.remember({ content: "The retry budget is three attempts for uploads" });
    const y = await b.remember({ content: "The retry budget is three attempts for downloads" });
    const rank = async () => (await b.recall({ query: "retry budget attempts", mode: "keyword" })).items;
    b.feedback({ item_id: x.id, signal: "wrong" });
    const items = await rank();
    check("the wrong one ranks below the equal one", items.map((i) => i.id), [y.id, x.id]);
    check("through the feedback term", items[1].scores.feedback < items[0].scores.feedback, true);
    b.feedback({ item_id: y.id, signal: "helpful" });
    const loved = await rank();
    check("helpful lifts the other above neutral", loved.find((i) => i.id === y.id).scores.feedback > 0.5, true);
    b.close();
  }

  console.log("unused memories decay, used ones do not, and only once a day");
  {
    let t = Date.parse("2026-01-01T00:00:00Z");
    const b = bank(() => t);
    const idle = await b.remember({ content: "Nobody has ever looked at this idle note about printers" });
    const used = await b.remember({ content: "Everybody keeps using this note about the build cache" });
    b.feedback({ item_id: used.id, signal: "used" });
    t += 40 * DAY;
    await b.consolidate({});
    const conf = (id) => b.store.getItem(id).confidence;
    check("the idle one lost confidence, the used one did not", [conf(idle.id) < 0.7, conf(used.id)], [true, 0.7]);
    const once = conf(idle.id);
    t += 1000;
    await b.consolidate({});
    check("a second run the same day does not decay again", conf(idle.id), once);
    t += 2 * DAY;
    await b.consolidate({});
    check("the floor holds however often it runs", conf(idle.id) >= 0.4, true);
    b.close();
  }

  console.log("co-used memories get a stronger edge");
  {
    const b = bank();
    const a = await b.remember({ content: "Rotate the signing key every ninety days" });
    const c = await b.remember({ content: "The key rotation job runs from the ops runbook" });
    b.feedback({ item_id: a.id, signal: "used" });
    b.feedback({ item_id: c.id, signal: "helpful" });
    await b.consolidate({});
    await b.consolidate({});
    const e = b.store.db.prepare("SELECT weight FROM memory_edges WHERE rel = 'co_used'").all();
    check("one edge, weight above the base, the same after a rerun", [e.length, e[0].weight > 1 && e[0].weight < 1.5], [1, true]);
    check("recall pulls the partner in beside a hit", (await b.recall({ query: "signing key", mode: "hybrid" })).items.map((i) => i.id).includes(c.id), true);
    b.close();
  }

  console.log("the staleness sweep queues what it cannot settle, and verify_stale applies");
  {
    const b = bank();
    const file = path.join(root, "limits.txt");
    fs.writeFileSync(file, "max upload 10 MB");
    const r = await b.remember({ content: "The upload limit is ten megabytes", anchors: [{ kind: "file_hash", target: file }] });
    fs.writeFileSync(file, "max upload 25 MB");
    const swept = await b.consolidate({});
    check("the changed file is found and a verify_stale job is queued", [swept.stale, swept.verify_jobs], [1, 1]);
    check("not queued twice", (await b.consolidate({})).verify_jobs, 0);
    const job = b.curationNext({ kinds: ["verify_stale"] }).job;
    throwsWith("a verdict outside the enum", () => b.curationSubmit({ job_id: job.id, result: { verdict: "maybe" } }), /result\.verdict must be one of/);
    throwsWith("a correction with still_true", () => b.curationSubmit({ job_id: job.id, result: { verdict: "still_true", corrected_content: "x" } }), /only goes with verdict outdated/);
    const done = b.curationSubmit({ job_id: job.id, result: { verdict: "outdated", corrected_content: "The upload limit is twenty five megabytes" } });
    const fresh = await b.recall({ query: "upload limit", mode: "keyword" });
    check("the correction replaces it and is current", [fresh.items.map((i) => i.id), b.store.getItem(r.id).superseded_by], [done.item_ids, done.item_ids[0]]);
    b.close();
  }

  console.log("verify_stale still_true re-baselines the anchors");
  {
    const b = bank();
    const file = path.join(root, "port.txt");
    fs.writeFileSync(file, "port 80");
    const r = await b.remember({ content: "The web tier listens on the standard port", anchors: [{ kind: "file_hash", target: file }] });
    fs.writeFileSync(file, "port 80 # comment added");
    await b.consolidate({});
    const job = b.curationNext({ kinds: ["verify_stale"] }).job;
    b.curationSubmit({ job_id: job.id, result: { verdict: "still_true" } });
    check("fresh again without include_stale", (await b.recall({ query: "web tier port", mode: "keyword" })).items.map((i) => i.id), [r.id]);
    b.close();
  }

  console.log("a consolidate job appears at session start and is honest");
  {
    const b = bank();
    await b.remember({ content: "First fact about the scheduler" });
    await b.remember({ content: "Second fact about the exporter" });
    const ctx = await b.context({ task_id: "T1", project_id: "none" });
    check("memory_context reports the pending job", ctx.pending_curation_jobs >= 1, true);
    const job = b.curationNext({ kinds: ["consolidate"] }).job;
    throwsWith("claiming done before running it is refused", () => b.curationSubmit({ job_id: job.id, result: { ran: true } }), /run memory_consolidate/);
    await b.consolidate({});
    check("after running it, done is accepted", b.curationSubmit({ job_id: job.id, result: { ran: true } }).ok, true);
    check("and it is not queued again within the interval", [(await b.context({ task_id: "T1" })), b.store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE kind = 'consolidate' AND status = 'pending'").get().n][1], 0);
    b.close();
  }

  console.log("forget removes jobs that carry the memory's text");
  {
    const b = bank();
    const a = await b.remember({ content: "Port 8080 is used by the api service gateway" });
    await b.remember({ content: "Port 9090 is used by the api service gateway" });
    await b.consolidate({});
    check("a merge job exists", b.store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE kind = 'merge_duplicates'").get().n, 1);
    await b.forget({ item_id: a.id });
    check("forgetting one of the pair removes the job and its text", b.store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE input LIKE '%8080%'").get().n, 0);
    b.close();
  }

  console.log("weight tuning is bounded and reversible");
  {
    let t = Date.parse("2024-01-01T00:00:00Z");
    const b = bank(() => t);
    const subjects = ["scheduler", "exporter", "gateway", "indexer", "mailer", "billing", "auth", "search", "uploads", "reports", "metrics", "audit", "queue", "sync", "cron"];
    const stale = [];
    for (let i = 0; i < 6; i++) stale.push((await b.remember({ confidence: 0.3, content: `Old claim ${i} about the ${subjects[i]} subsystem behaviour` })).id);
    t += 400 * DAY;
    const good = [];
    for (let i = 0; i < 12; i++) good.push((await b.remember({ confidence: 0.9, content: `Recent note ${i} on the ${subjects[(i + 6) % 15]} component settings` })).id);
    for (const id of good) b.feedback({ item_id: id, signal: "used" });
    for (const id of stale) b.feedback({ item_id: id, signal: "wrong" });
    const tomlPath = path.join(b.dir, "delphi.toml");
    const tomlBefore = fs.readFileSync(tomlPath);
    const tuningPath = path.join(b.dir, "tuning.json");
    const dry = await b.consolidate({ dry_run: true });
    check("a dry run reports a proposal and writes nothing", [dry.tune.tuned, !!dry.tune.weights, fs.existsSync(tuningPath)], [false, true, false]);
    const r = await b.consolidate({});
    const tuning = JSON.parse(fs.readFileSync(tuningPath, "utf8"));
    const w = tuning.weights;
    const sum = Object.values(w).reduce((a, x) => a + x, 0);
    check("weights written to tuning.json, previous kept", [r.tune.tuned, Math.abs(sum - 1) < 1e-6, tuning.weights_previous.recency], [true, true, 0.1]);
    check("recency and confidence moved up by at most one step", [w.recency > 0.1 && w.recency <= 0.15001, w.confidence > 0.1 && w.confidence <= 0.15001], [true, true]);
    check("and stay inside 0.5x to 2x of the defaults", [w.recency <= 0.2, w.confidence <= 0.2, w.semantic >= 0.275, w.keyword >= 0.075], [true, true, true, true]);
    check("the running bank uses them", b.config().weights.recency, w.recency);
    check("delphi.toml is byte-identical after a tune", fs.readFileSync(tomlPath).equals(tomlBefore), true);
    const back = await b.consolidate({ revert_tune: true });
    const restored = JSON.parse(fs.readFileSync(tuningPath, "utf8"));
    check("revert restores the previous weights", [back.tune.reverted, restored.weights.recency, "weights_previous" in restored, b.config().weights.recency], [true, 0.1, false, 0.1]);
    check("delphi.toml is byte-identical after a revert", fs.readFileSync(tomlPath).equals(tomlBefore), true);
    check("reverting twice is a clear no-op", (await b.consolidate({ revert_tune: true })).tune.reverted, false);
    b.close();
  }

  console.log("the MCP surface cannot change settings through consolidate");
  {
    const b = bank();
    let err = null;
    try { await b.consolidate({ profile: "standard" }); } catch (e) { err = e; }
    check("profile is refused", !!err, true);
    b.close();
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
