#!/usr/bin/env node
// Project activation latency at scale. Not named *_test.js, so npm test does not run it.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_footprints_bench.js [--n 10000] [--runs 30] [--budget 300]
//
// Fills a throwaway bundle with N memories in one project (plus others), a
// tracker with tasks, notes and locks, and footprints with file anchors, then
// times project_activate. Exits 1 when the p95 is over the budget in ms.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { openMemoryBank } = require("../memory/bank");
const { makeTrackerView } = require("../memory/tracker_view");
const { lexicalEmbedder } = require("../memory/text");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const N = arg("n", 10000);
const RUNS = arg("runs", 30);
const BUDGET = arg("budget", 300);

let seed = 777;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const syl = ["ka", "lo", "mi", "ra", "te", "su", "vo", "ne", "bi", "da", "fu", "gi"];
const word = () => syl[Math.floor(rnd() * 12)] + syl[Math.floor(rnd() * 12)] + syl[Math.floor(rnd() * 12)];
const sentence = () => Array.from({ length: 14 }, word).join(" ");
const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-actbench-"));
  fs.writeFileSync(path.join(dir, "delphi.toml"), 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n[curation]\nqueue_entity_extraction = false\n');
  const files = [];
  for (let i = 0; i < 8; i++) {
    const f = path.join(dir, `f${i}.js`);
    fs.writeFileSync(f, `// file ${i}\n`);
    files.push(f);
  }

  const tdb = new DatabaseSync(":memory:");
  tdb.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  const sql = (q, p = []) => {
    const named = {};
    p.forEach((v, i) => { named[`p${i + 1}`] = v; });
    const st = tdb.prepare(q);
    return /^\s*(select|with)/i.test(q) ? st.all(named) : (st.run(named), []);
  };
  sql("INSERT INTO projects (id, key, name, summary) VALUES (1, 'bench', 'Bench Project', 'Seeded for activation timing')");
  for (let i = 0; i < 40; i++) {
    sql("INSERT INTO tasks (project_id, title, status, priority) VALUES (1, :p1, :p2, :p3)", [`Task ${i} ${word()}`, ["todo", "doing", "blocked", "done"][i % 4], ["low", "med", "high"][i % 3]]);
  }
  for (let i = 0; i < 30; i++) {
    sql("INSERT INTO notes (project_id, title, body, kind) VALUES (1, :p1, :p2, :p3)", [`Note ${i}`, sentence(), i % 2 ? "gotcha" : "decision"]);
  }
  sql("INSERT INTO locks (project_id, key, holder, expires_at) VALUES (1, 'deploy', 'bench', datetime('now', '+1 hour'))");

  const bank = openMemoryBank(dir, {
    root: dir, actor: "bench", embedder: lexicalEmbedder,
    resolvers: { tracker: makeTrackerView(sql), task: (id) => sql("SELECT id, project_id FROM tasks WHERE id = :p1", [id])[0] || null },
  });
  const t0 = Date.now();
  const texts = Array.from({ length: N }, sentence);
  const vectors = await lexicalEmbedder.embed(texts);
  bank.store.transaction(() => {
    bank.store.metaSet("embedding_model", "lexical");
    bank.store.metaSet("embedding_dims", 256);
    for (let i = 0; i < N; i++) {
      const id = bank.store.insertItem({ type: ["fact", "decision", "convention", "code_note"][i % 4], content: texts[i], project_id: i % 5 === 0 ? "2" : "1", agent: "bench", confidence: 0.5 + rnd() * 0.5 });
      bank.store.vectors.upsert(id, vectors[i], "lexical");
    }
  });
  for (let i = 0; i < 12; i++) {
    await bank.footprintRecord({
      title: `Route ${i} ${word()}`, goal: sentence(), project_id: "1", task_id: String((i % 40) + 1),
      steps: files.slice(0, 4).map((f) => ({ kind: "read_file", target: f, note: word() })).concat([{ kind: "run_command", target: "npm test" }]),
    });
  }
  console.log(`built ${N} memories, 12 footprints, 40 tasks in ${Date.now() - t0} ms`);

  await bank.activate({ name: "bench" });
  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const t = process.hrtime.bigint();
    await bank.activate(i % 2 ? { name: "bench" } : { task_id: String((i % 40) + 1) });
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  const out = await bank.activate({ name: "bench" });
  const p50 = pct(times, 0.5);
  const p95 = pct(times, 0.95);
  console.log(`project_activate  p50 ${p50.toFixed(1)} ms  p95 ${p95.toFixed(1)} ms  max ${Math.max(...times).toFixed(1)} ms  (budget ${BUDGET} ms)`);
  console.log(`brief ${out.tokens}/${out.budget_tokens} tokens${out.truncated ? ", trimmed" : ""}`);
  bank.close();
  tdb.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (p95 > BUDGET) { console.error("over budget"); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
