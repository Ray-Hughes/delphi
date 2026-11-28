#!/usr/bin/env node
// Remember and recall, text only: redaction and refusal, the profile lock, dedupe,
// chunking, entities, and the four recall modes with their scoring and fallbacks.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_bank_test.js
//
// No model and no network: vectors come from the built-in offline lexical
// embedder, and "no embedder" is the default being proved. The fake secrets are
// assembled from parts so this file does not trip a secret scanner.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { openMemoryBank, MemoryRefusal } = require("../memory/bank");
const config = require("../memory/config");
const admin = require("../memory/admin");
const { chunk, lexicalEmbedder } = require("../memory/text");
const { extractEntities } = require("../memory/entities");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-bank-"));
let failures = 0;
let checks = 0;
function check(what, got, want) {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
async function rejects(what, promise, pattern) {
  checks++;
  try { await promise; failures++; console.error(`  FAIL ${what}: did not reject`); return null; }
  catch (err) {
    if (pattern.test(err.message)) { console.log(`  ok   ${what}`); return err; }
    failures++; console.error(`  FAIL ${what}: rejected with ${err.message}`); return err;
  }
}

let n = 0;
const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n';
function bank(toml, options) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  if (toml !== null) fs.writeFileSync(path.join(dir, "delphi.toml"), toml);
  return Object.assign(openMemoryBank(dir, { now: () => Date.parse("2026-06-01T00:00:00Z"), ...options }), { dir });
}
const count = (b, t) => b.store.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
const NOW = Date.parse("2026-06-01T00:00:00Z");

(async () => {
  console.log("config");
  {
    const raw = config.parseToml('# c\nprofile = "standard"\n[weights]\nsemantic = 0.5 # trailing\n[a.b]\nlist = ["x", "y#z"]\nflag = true\n');
    check("toml reader", raw, { profile: "standard", weights: { semantic: 0.5 }, a: { b: { list: ["x", "y#z"], flag: true } } });
    check("toml round trip", config.parseToml(config.stringifyToml(raw)), raw);
    check("a bad line is an error naming the line", (() => { try { config.parseToml("ok = 1\nnonsense"); } catch (e) { return e.message; } })(), 'delphi.toml line 2: cannot read "nonsense"');
    const noFile = config.effective({});
    check("default is the VA protected profile, strict, no network", [noFile.profile, noFile.redaction, noFile.network, noFile.embedding.provider], ["va_protected", { level: "strict", internal: true }, false, "none"]);
    const lowered = config.effective({ redaction: { level: "standard", internal: false }, embedding: { provider: "ollama" } });
    check("VA profile overrides a lowered file", [lowered.redaction, lowered.embedding.provider, lowered.locked], [{ level: "strict", internal: true }, "none", ["redaction.level", "redaction.internal", "embedding.provider", "audit.enabled"]]);
    check("standard profile keeps its settings", config.effective({ profile: "standard", redaction: { level: "standard" } }).redaction.level, "standard");
  }

  console.log("profile and redaction level are not reachable through the API");
  {
    const b = bank(null);
    await rejects("remember refuses a profile argument", b.remember({ content: "x", profile: "standard" }), /cannot be set through the memory API/);
    await rejects("remember refuses a redaction argument", b.remember({ content: "x", redaction: "standard" }), /cannot be set through the memory API/);
    await rejects("recall refuses one too", b.recall({ query: "x", profile: "standard" }), /cannot be set through the memory API/);
    check("the bank object has no way to change settings", Object.keys(b).filter((k) => /profile|redact|admin|set/i.test(k)), []);
    check("nothing in the API modules requires admin", ["bank", "store", "recall", "redact", "text", "entities", "config"].filter((m) => /require\(["']\.\/admin["']\)/.test(fs.readFileSync(path.join(__dirname, "..", "memory", `${m}.js`), "utf8"))), []);
    check("changing profile needs the typed phrase", (() => { try { admin.setProfile(b.dir, "standard", { confirmation: "yes" }); } catch (e) { return /type the confirmation exactly/.test(e.message); } })(), true);
    check("redaction cannot be lowered under the VA profile", (() => { try { admin.setRedactionLevel(b.dir, "standard", { confirmation: admin.phrase("redaction", "standard") }); } catch (e) { return /locks redaction/.test(e.message); } })(), true);
    admin.setProfile(b.dir, "standard", { confirmation: admin.phrase("profile", "standard") });
    check("the CLI route changes the profile, and a running bank follows the file", b.config().profile, "standard");
    admin.setRedactionLevel(b.dir, "standard", { confirmation: admin.phrase("redaction", "standard") });
    check("and then may lower redaction", b.config().redaction.level, "standard");
    b.close();
  }

  console.log("secrets are stored redacted");
  {
    const b = bank(STANDARD);
    const awsKey = "AKIA" + "IOSFODNN7EXAMPLE";
    const ghToken = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
    const conn = "postgres://admin:" + "hunter2hunter2" + "@db.example.com:5432/app";
    const r = await b.remember({ content: `Deploy uses api_key = ${awsKey} and ${ghToken}. DB is ${conn}. Server=x;Password=${"s3cretPass"};`, type: "convention" });
    const row = b.store.getItem(r.id);
    check("no secret text in the stored item", [awsKey, ghToken, "hunter2hunter2", "s3cretPass"].some((s) => row.content.includes(s)), false);
    check("placeholders say what was removed", /\[REDACTED:/.test(row.content), true);
    check("the setting name survives", /api_key = \[REDACTED:/.test(row.content), true);
    check("nor in the FTS index", b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_fts WHERE content LIKE ?").get("%IOSFODNN7%").n, 0);
    check("the response lists rules, not text", r.redactions.map((x) => x.rule).sort(), ["aws_access_key", "connection_string", "connection_string", "github_token"].sort());
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc123\n-----END RSA PRIVATE KEY-----";
    const k = await b.remember({ content: `key:\n${pem}\nend` });
    check("private key block removed", b.store.getItem(k.id).content.includes("MIIabc123"), false);
    const keep = await b.remember({ content: "Internal box at 10.1.2.3 and https://build.corp/jobs stay when internal = false" });
    check("internal details kept when the standard profile says so", /10\.1\.2\.3/.test(b.store.getItem(keep.id).content), true);
    b.close();
  }

  console.log("VA protected profile: internal details redacted, personal data refused");
  {
    const b = bank('profile = "va_protected"\n');
    const r = await b.remember({ content: "Staging at 10.20.30.40, host app01.region.va.gov, see https://jenkins/job/1 and https://example.com/docs" });
    const text = b.store.getItem(r.id).content;
    check("ip, host and internal url redacted", [/10\.20\.30\.40/.test(text), /app01\.region/.test(text), /jenkins/.test(text)], [false, false, false]);
    check("a public url survives", text.includes("https://example.com/docs"), true);

    const cases = {
      ssn: "Note about 123-45-6789 for testing",
      claim_number: "claim number 123456789 is stuck",
      icn: "ICN 1012345678V123456 mismatch",
      edipi: "EDIPI: 1234567890 lookup",
      dob: "DOB: 04/12/1961 shows wrong",
      veteran_name: "The claim for Veteran John Smith failed to load",
    };
    for (const [rule, content] of Object.entries(cases)) {
      const before = count(b, "memory_items");
      const err = await rejects(`${rule} is refused`, b.remember({ content }), /Refused: this looks like veteran or personal data/);
      check(`${rule}: typed refusal with the rule, no content echoed, nothing stored`,
        [err instanceof MemoryRefusal, err.code, err.rule, /123|John|1961|1012345678/.test(err.message), count(b, "memory_items")], [true, "refused", rule, false, before]);
    }
    check("a refusal tells the agent what to do", /rephrase/i.test((await rejects("again", b.remember({ content: cases.ssn }), /Refused/)).message), true);
    const ok = await b.remember({ content: "Claims service retries three times on 503" });
    check("engineering text about claims is fine", ok.items.length, 1);
    b.close();

    const strict = bank('profile = "standard"\n[redaction]\nlevel = "strict"\n');
    const s = await strict.remember({ content: "Test SSN 123-45-6789 in fixture" });
    check("strict outside the VA profile redacts personal data instead of refusing", strict.store.getItem(s.id).content, "Test SSN [REDACTED:ssn] in fixture");
    strict.close();
    const lax = bank(STANDARD);
    const l = await lax.remember({ content: "Test SSN 123-45-6789 in fixture" });
    check("standard level leaves it alone", lax.store.getItem(l.id).content.includes("123-45-6789"), true);
    lax.close();
  }

  console.log("no network, no model by default");
  {
    const calls = [];
    const evil = { name: "ollama", dims: 3, embed: async (t) => { calls.push(t); return t.map(() => new Float32Array([1, 0, 0])); } };
    const va = bank('profile = "va_protected"\n', { embedder: evil });
    const r = await va.remember({ content: "A fact about retries" });
    check("a networked embedder is not used in the VA profile", [calls.length, r.embedded], [0, false]);
    va.close();
    const plain = bank(STANDARD);
    check("default embedder is none", (await plain.remember({ content: "A fact about retries" })).embedded, false);
    plain.close();
  }

  console.log("dedupe, chunking, entities, curation queue");
  {
    const lex = bank(STANDARD + '[embedding]\nprovider = "lexical"\n');
    const a = await lex.remember({ content: "We always run npm test before pushing to the main branch", project_id: 1, agent: "claude" });
    const later = Date.parse("2026-06-02T00:00:00Z");
    const b2 = openMemoryBank(lex.dir, { now: () => later });
    const dup = await b2.remember({ content: "We always run npm test before pushing to the main branch!", project_id: 1, agent: "copilot" });
    check("a near duplicate folds into the existing item", [dup.id, dup.items[0].deduped, count(b2, "memory_items")], [a.id, true, 1]);
    const row = b2.store.getItem(a.id);
    check("verified_at and confidence updated", [row.verified_at, row.confidence], ["2026-06-02T00:00:00.000Z", 0.75]);
    check("the new source is logged", count(b2, "memory_provenance"), 2);
    const other = await b2.remember({ content: "We always run npm test before pushing to the main branch", project_id: 2 });
    check("same words in another project are not a duplicate", [other.items[0].deduped, count(b2, "memory_items")], [false, 2]);
    b2.close(); lex.close();

    const keywordOnly = bank(STANDARD);
    await keywordOnly.remember({ content: "Exact same words" });
    check("without vectors an exact repeat still dedupes", (await keywordOnly.remember({ content: "Exact same words" })).items[0].deduped, true);

    const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ` + "word ".repeat(60)).join("\n\n");
    const pieces = chunk(long);
    check("long text splits under the limit, in order", [pieces.length > 1, pieces.every((p) => p.length <= 1200), pieces[0].startsWith("Paragraph 0")], [true, true, true]);
    const l = await keywordOnly.remember({ content: long });
    check("chunks become linked items", [l.items.length, count(keywordOnly, "memory_edges") >= l.items.length - 1,
      keywordOnly.store.db.prepare("SELECT COUNT(*) AS n FROM memory_edges WHERE rel = 'next'").get().n], [pieces.length, true, pieces.length - 1]);

    check("entities", extractEntities("See PROJ-12 and #345 in `src/db.js`, call `openStore()` or edit memory\\store.js"), [
      { kind: "ticket", name: "PROJ-12" }, { kind: "pr", name: "#345" }, { kind: "file", name: "src/db.js" },
      { kind: "file", name: "memory/store.js" }, { kind: "symbol", name: "openStore" }]);
    const e = await keywordOnly.remember({ content: "PROJ-77 broke `src/db.js` again" });
    check("entities are stored and linked", [e.entities.map((x) => x.name), count(keywordOnly, "memory_entities") >= 2], [["PROJ-77", "src/db.js"], true]);
    const job = keywordOnly.store.db.prepare("SELECT kind, status, input, output_schema FROM curation_jobs WHERE input LIKE ?").get(`%${e.id}%`);
    check("an extract_entities job is queued with a schema", [job.kind, job.status, JSON.parse(job.input).item_id, JSON.parse(job.output_schema).required], ["extract_entities", "pending", e.id, ["entities"]]);
    keywordOnly.close();
  }

  console.log("recall: keyword, fallback and the scoring formula");
  {
    const b = bank(STANDARD);
    const only = await b.remember({ content: "Retries use exponential backoff", agent: "claude" });
    const res = await b.recall({ query: "backoff retries" });
    check("keyword recall with no embedder", [res.mode_requested, res.mode_used, res.vector_used, res.items.map((i) => i.id)], ["keyword", "keyword", false, [only.id]]);
    // semantic weight moved onto keyword: (0.55 + 0.15) * 1 + 0.10 * 1 + 0.10 * 0.7 + 0.10 * 0.5
    check("score is the formula with the semantic weight on keyword", [res.items[0].score, res.items[0].scores], [0.92, { semantic: null, keyword: 1, recency: 1, confidence: 0.7, feedback: 0.5 }]);
    for (const mode of ["vector", "hybrid", "graph"]) {
      const r = await b.recall({ query: "backoff", mode });
      check(`${mode} with nothing to run it on does not error and says what ran`, [r.mode_requested, r.mode_used === "keyword" || r.mode_used === "hybrid", typeof r.fallback_reason, r.items.length], [mode, true, "string", 1]);
    }
    check("vector request reports keyword as the mode used", (await b.recall({ query: "backoff", mode: "vector" })).mode_used, "keyword");
    check("a query with no word characters is empty, not an error", (await b.recall({ query: "???" })).items, []);

    b.store.addFeedback(only.id, { agent: "x", signal: "helpful" });
    b.store.addFeedback(only.id, { agent: "x", signal: "used" });
    // helpful counts 2 and used 1: (3 + 1) / (3 + 2)
    check("feedback moves the score", (await b.recall({ query: "backoff" })).items[0].scores.feedback, 0.8);

    const old = await b.remember({ content: "Old backoff advice", ttl: 60 });
    const expired = openMemoryBank(b.dir, { now: () => NOW + 3600 * 1000 });
    check("expired items are hidden by default", (await expired.recall({ query: "backoff" })).items.map((i) => i.id).includes(old.id), false);
    const withStale = (await expired.recall({ query: "backoff", include_stale: true })).items.find((i) => i.id === old.id);
    check("and returned flagged with include_stale", [withStale.status, withStale.staleness_reason], ["stale", "valid_until has passed"]);
    expired.close();

    const marked = await b.remember({ content: "Backoff note marked stale" });
    b.store.db.prepare("UPDATE memory_items SET status = 'stale' WHERE id = ?").run(marked.id);
    const sup = await b.remember({ content: "Backoff superseded note" });
    const del = await b.remember({ content: "Backoff deleted note" });
    b.store.db.prepare("UPDATE memory_items SET status = 'superseded', superseded_by = ? WHERE id = ?").run(only.id, sup.id);
    b.store.db.prepare("UPDATE memory_items SET status = 'deleted' WHERE id = ?").run(del.id);
    const all = (await b.recall({ query: "backoff", include_stale: true, limit: 50 })).items.map((i) => i.id);
    check("superseded and deleted never return, even with include_stale", [all.includes(sup.id), all.includes(del.id), all.includes(marked.id)], [false, false, true]);
    check("stale marked items need include_stale", (await b.recall({ query: "backoff" })).items.map((i) => i.id).includes(marked.id), false);

    await b.remember({ content: "Backoff in project nine", project_id: 9 });
    check("project filter", (await b.recall({ query: "backoff", project_id: 9 })).items.map((i) => i.project_id), ["9"]);
    b.close();
  }

  console.log("recall: vector, graph and hybrid");
  {
    const b = bank(STANDARD + '[embedding]\nprovider = "lexical"\n');
    const a = await b.remember({ content: "Kafka consumer lag alert fires on PROJ-42 deploys", project_id: 1 });
    const c = await b.remember({ content: "Rollback runbook for PROJ-42 lives in the wiki", project_id: 1 });
    const d = await b.remember({ content: "Unrelated note about fonts and Segoe UI", project_id: 1 });
    const legacy = b.store.insertItem({ type: "fact", content: "Kafka lag legacy note without a vector", agent: "legacy" });

    const v = await b.recall({ query: "kafka consumer lag", mode: "vector" });
    check("vector mode runs and is reported", [v.mode_used, v.vector_used, v.items[0].id, v.items[0].scores.semantic > 0.5], ["vector", true, a.id, true]);
    check("embedding model is tracked", b.store.metaGet("embedding_model"), "lexical");

    const kw = await b.recall({ query: "kafka consumer lag", mode: "keyword" });
    check("keyword mode does not use vectors", [kw.vector_used, kw.items.every((i) => i.scores.semantic === null)], [false, true]);

    const hy = await b.recall({ query: "kafka consumer lag", mode: "hybrid" });
    const mixed = hy.items.find((i) => i.id === legacy);
    check("an item with no vector has its semantic weight moved to keyword", [mixed.scores.semantic, mixed.score >= 0.7 * mixed.scores.keyword], [null, true]);
    const hybridIds = hy.items.map((i) => i.id);
    check("hybrid adds one graph hop: a memory sharing PROJ-42 with a hit", [hybridIds.includes(c.id), kw.items.map((i) => i.id).includes(c.id)], [true, false]);
    check("hybrid reports what ran", [hy.mode_used, hy.vector_used, hy.fallback_reason], ["hybrid", true, null]);

    const g = await b.recall({ query: "what do we know about proj-42", mode: "graph" });
    check("graph mode returns what mentions the seed entity", [g.mode_used, g.items.map((i) => i.id).sort()], ["graph", [a.id, c.id].sort()]);
    const none = await b.recall({ query: "nothing named here", mode: "graph" });
    check("graph with no seed falls back to keyword and says so", [none.mode_used, typeof none.fallback_reason], ["keyword", "string"]);

    b.close();
    const down = bank(STANDARD + '[embedding]\nprovider = "lexical"\n', { embedder: { name: "lexical", dims: 4, embed: async () => { throw new Error("model stopped"); } } });
    const r = await down.remember({ content: "Stored while the model is down" });
    check("remember with a failing embedder stores text and FTS", [r.embedded, count(down, "memory_items"), count(down, "memory_vectors")], [false, 1, 0]);
    const q = await down.recall({ query: "stored model down", mode: "hybrid" });
    check("recall drops to keyword without errors and says so", [q.items.length, q.vector_used, /embedding|vectors/.test(q.fallback_reason)], [1, false, true]);
    down.close();

    const m1 = { name: "m1", dims: 2, embed: async (t) => t.map(() => new Float32Array([1, 0])) };
    const m2 = { name: "m2", dims: 2, embed: async (t) => t.map(() => new Float32Array([0, 1])) };
    const first = bank(STANDARD, { embedder: m1 });
    await first.remember({ content: "first memory" });
    first.close();
    const second = openMemoryBank(first.dir, { embedder: m2 });
    await second.remember({ content: "second memory" });
    check("a model change marks the old vectors dirty and recall skips them", [
      second.store.db.prepare("SELECT COUNT(*) AS n FROM memory_vectors WHERE dirty = 1").get().n,
      (await second.recall({ query: "memory", mode: "vector" })).items.map((i) => i.content)], [1, ["second memory"]]);
    second.close();
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
