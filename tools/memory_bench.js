#!/usr/bin/env node
// Recall latency at scale. Not named *_test.js, so npm test does not run it.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_bench.js [--n 10000] [--runs 30] [--budget 200]
//
// Fills a throwaway bundle with N synthetic memories (with lexical vectors),
// then times keyword and hybrid recall. Exits 1 when the p95 of either is over
// the budget in milliseconds.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { openMemoryBank } = require("../memory/bank");
const { lexicalEmbedder } = require("../memory/text");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const N = arg("n", 10000);
const RUNS = arg("runs", 30);
const BUDGET = arg("budget", 200);

// A seeded generator, so a run is repeatable.
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const vocab = Array.from({ length: 3000 }, (_, i) => {
  const syl = ["ka", "lo", "mi", "ra", "te", "su", "vo", "ne", "bi", "da", "fu", "gi"];
  return syl[i % 12] + syl[Math.floor(i / 12) % 12] + syl[Math.floor(i / 144) % 12] + (i % 7 === 0 ? "x" : "");
});
// Zipf-ish: a few words everywhere, most rarely.
const word = () => vocab[Math.floor(Math.pow(rnd(), 2.2) * vocab.length)];
const sentence = () => Array.from({ length: 14 }, word).join(" ");

const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-bench-"));
  fs.writeFileSync(path.join(dir, "delphi.toml"), 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n[curation]\nqueue_entity_extraction = false\n');
  const bank = openMemoryBank(dir, { root: dir, actor: "bench", embedder: lexicalEmbedder });
  const t0 = Date.now();
  const texts = Array.from({ length: N }, sentence);
  const vectors = await lexicalEmbedder.embed(texts);
  bank.store.transaction(() => {
    bank.store.metaSet("embedding_model", "lexical");
    bank.store.metaSet("embedding_dims", 256);
    for (let i = 0; i < N; i++) {
      const id = bank.store.insertItem({ type: "fact", content: texts[i], project_id: `p${i % 10}`, agent: "bench", confidence: 0.5 + rnd() * 0.5 });
      bank.store.vectors.upsert(id, vectors[i], "lexical");
    }
  });
  console.log(`built ${N} memories in ${Date.now() - t0} ms`);

  const queries = Array.from({ length: RUNS }, () => `${word()} ${word()} ${word()}`);
  let over = false;
  for (const mode of ["keyword", "hybrid"]) {
    await bank.recall({ query: queries[0], mode });
    const times = [];
    for (const q of queries) {
      const t = process.hrtime.bigint();
      const r = await bank.recall({ query: q, mode });
      times.push(Number(process.hrtime.bigint() - t) / 1e6);
      if (r.mode_used !== mode) throw new Error(`asked for ${mode}, ran ${r.mode_used}`);
    }
    const p50 = pct(times, 0.5);
    const p95 = pct(times, 0.95);
    if (p95 > BUDGET) over = true;
    console.log(`${mode.padEnd(8)} p50 ${p50.toFixed(1)} ms   p95 ${p95.toFixed(1)} ms   max ${Math.max(...times).toFixed(1)} ms   (${RUNS} queries, budget ${BUDGET} ms)`);
  }
  bank.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(over ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
