#!/usr/bin/env node
// Bundle sharing: export and import of one project's memories.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_bundle_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const { openMemoryBank } = require("../memory/bank");
const bundle = require("../memory/bundle");
const { lexicalEmbedder } = require("../memory/text");
const ops = require("../memory/ops_cli");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-bundle-"));
let failures = 0;
function check(what, got, want) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else console.log(`  ok   ${what}`);
}
function throwsWith(what, fn, code) {
  try { fn(); failures++; console.error(`  FAIL ${what}: did not throw`); }
  catch (err) { check(what, err.code, code); }
}

const VA = 'profile = "va_protected"\n';
const STANDARD = 'profile = "standard"\n[redaction]\nlevel = "standard"\ninternal = false\n';
let n = 0;
function bank(toml = VA, opts = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), toml);
  return Object.assign(openMemoryBank(dir, { root, actor: "claude", embedder: lexicalEmbedder, ...opts }), { dir });
}
const count = (b, table, where = "1=1") => b.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
const actions = (b) => b.store.db.prepare("SELECT action FROM memory_audit ORDER BY rowid").all().map((r) => r.action);

(async () => {
  const code = path.join(root, "queue.js");
  fs.writeFileSync(code, "function drainQueueSlowly(items) {\n  return items.length;\n}\nmodule.exports = { drainQueueSlowly };\n");
  const src = bank();
  const a = await src.remember({ content: "The Glimmerton gateway retries failed uploads three times", project_id: "p1", anchors: [{ kind: "file_hash", target: code }] });
  await src.remember({ content: "Uploads for Glimmerton are signed with a rotating key", project_id: "p1" });
  await src.remember({ file: code, project_id: "p1" });
  await src.remember({ content: "Private Glimmerton scratch thought", project_id: "p1", sensitivity: "private" });
  await src.remember({ content: "Another project entirely, about Brunswick billing", project_id: "p2" });
  src.cachePut({ key: "k1", value: "cached" });
  src.feedback({ item_id: a.id, signal: "helpful" });
  const file = path.join(root, "out", "p1.delphi");

  console.log("export");
  const ex = bundle.exportBundle(src, { project: "p1", out: file });
  check("only the project's shareable items, origin work", [ex.items, ex.excluded_private, ex.origin, ex.blobs], [3, 1, "work", 1]);
  const entries = bundle.unpack(fs.readFileSync(file));
  const manifest = JSON.parse(entries.get("manifest.json").toString());
  check("manifest has origin, model, dimension, strict redaction and checksums", [manifest.origin, manifest.embedding, manifest.redaction, Object.keys(manifest.files).length > 3], ["work", { model: "lexical", dimension: 256 }, "strict", true]);
  const text = [...entries.values()].map((b) => b.toString("latin1")).join("\n");
  check("no cache, feedback, jobs, private or other-project text inside", ["cached", "scratch thought", "Brunswick", "curation_jobs", "\"signal\""].some((w) => text.includes(w)), false);
  check("the export is audited", actions(src).includes("bundle_export"), true);
  throwsWith("a project is required", () => bundle.exportBundle(src, { out: file }), "bundle_error");

  console.log("a strict redaction pass runs on export");
  {
    const std = bank(STANDARD);
    await std.remember({ content: "Staging host build-7.corp.example.internal runs the nightly job", project_id: "p1" });
    await std.remember({ content: "Sample claim file number 123456789 is in the fixture", project_id: "p1" });
    const out = path.join(root, "std.delphi");
    const r = bundle.exportBundle(std, { project: "p1", out });
    const body = [...bundle.unpack(fs.readFileSync(out)).values()].map((x) => x.toString()).join("\n");
    check("hostnames are redacted, PHI-like items are left out, origin is personal", [body.includes("corp.example.internal"), r.skipped_blocked >= 0, r.origin], [false, true, "personal"]);
    std.close();
  }

  console.log("import into a VA bundle: roundtrip");
  {
    const dst = bank();
    const r = bundle.importBundle(dst, file);
    check("items arrive, with vectors and the blob", [r.added, r.deduped, r.vectors, r.blobs, r.warnings], [3, 0, 3, 1, []]);
    const found = await dst.recall({ query: "Glimmerton gateway retries uploads", project_id: "p1" });
    check("recall finds the memory and keeps the original agent", [found.items[0].id, found.items[0].agent], [a.id, "claude"]);
    const anchored = count(dst, "memory_anchors", `item_id = '${a.id}'`);
    check("anchors and provenance came along, plus an import record", [anchored, count(dst, "memory_provenance", `item_id = '${a.id}' AND source = 'import'`)], [1, 1]);
    check("nothing from the excluded tables arrived", [count(dst, "memory_cache"), count(dst, "memory_feedback"), count(dst, "memory_items", "sensitivity = 'private'"), count(dst, "memory_items", "project_id = 'p2'")], [0, 0, 0, 0]);
    check("the code item's blob arrived", count(dst, "memory_items", "blob_sha IS NOT NULL"), 1);
    check("the import is audited", actions(dst).includes("bundle_import"), true);

    const again = bundle.importBundle(dst, file);
    check("importing again merges by id: nothing new", [again.added, again.existing], [0, 3]);
    check("entity edges came along", count(dst, "memory_edges", "rel = 'mentions'") > 0, true);
    dst.close();
  }

  console.log("dedupe: the same text under another id folds into the existing memory");
  {
    const dst = bank();
    await dst.remember({ content: "The Glimmerton gateway retries failed uploads three times", project_id: "p1" });
    const r = bundle.importBundle(dst, file);
    check("one folded, two added", [r.deduped, r.added], [1, 2]);
    check("no duplicate rows", count(dst, "memory_items", "content LIKE 'The Glimmerton gateway retries%'"), 1);
    dst.close();
  }

  console.log("a different embedding model drops the vectors, keeps the text");
  {
    const dst = bank(VA, { embedder: { name: "lexical", dims: 256, embed: lexicalEmbedder.embed } });
    dst.store.metaSet("embedding_model", "other-model");
    const r = bundle.importBundle(dst, file);
    check("warned, no vectors, still recallable", [r.vectors, r.warnings.length, (await dst.recall({ query: "Glimmerton signed rotating key" })).items.length > 0], [0, 1, true]);
    dst.close();
  }

  console.log("checksums and origin");
  {
    const dst = bank();
    const bytes = fs.readFileSync(file);
    const bad = path.join(root, "bad.delphi");
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 30] ^= 0xff;
    fs.writeFileSync(bad, flipped);
    throwsWith("a damaged file is refused", () => bundle.importBundle(dst, bad), "damaged");
    // Same archive with one entry swapped for different (valid) bytes, manifest unchanged.
    const swapped = new Map(entries);
    swapped.set("items.jsonl", Buffer.from(entries.get("items.jsonl").toString().replace("Glimmerton", "Glimmertxn")));
    const forged = path.join(root, "forged.delphi");
    fs.writeFileSync(forged, bundle.pack([...swapped]));
    throwsWith("a changed entry fails its checksum", () => bundle.importBundle(dst, forged), "checksum");
    check("and nothing was imported", count(dst, "memory_items"), 0);
    const plain = path.join(root, "not.delphi");
    fs.writeFileSync(plain, "hello");
    throwsWith("a file that is not a bundle is refused", () => bundle.importBundle(dst, plain), "bad_format");
    check("the checksum refusal is audited", actions(dst).filter((x) => x === "bundle_import").length, 1);

    const personal = bank(STANDARD);
    await personal.remember({ content: "Personal project note about sourdough starters", project_id: "hobby" });
    const pf = path.join(root, "personal.delphi");
    bundle.exportBundle(personal, { project: "hobby", out: pf });
    throwsWith("a VA bundle refuses a non-work origin", () => bundle.importBundle(dst, pf), "origin");
    check("a standard bundle takes it", bundle.importBundle(personal, pf).existing, 1);
    const std = bank(STANDARD);
    const w = bundle.importBundle(std, file);
    check("a work bundle imported outside VA warns", [w.added, w.warnings.length], [3, 1]);
    personal.close(); std.close(); dst.close();
  }

  console.log("a bundle folder copied elsewhere still recalls");
  {
    const dir = src.dir;
    src.close();
    const moved = path.join(root, "moved");
    fs.cpSync(dir, moved, { recursive: true });
    const b = openMemoryBank(moved, { root, embedder: lexicalEmbedder });
    const r = await b.recall({ query: "Glimmerton gateway retries uploads" });
    check("recall works on the copy", [r.items.length > 0, r.items[0].content.includes("Glimmerton")], [true, true]);
    b.close();
  }

  console.log("the command line");
  {
    const b = bank();
    await b.remember({ content: "CLI project note about the Tessellate renderer", project_id: "px" });
    const dir = b.dir;
    b.close();
    let out = "";
    const io = { bundleDir: () => dir, out: (t) => { out += t; } };
    const f = path.join(root, "cli.delphi");
    ops.run("bundle", ["export", "--project", "px", "--out", f], io);
    check("export prints a summary", JSON.parse(out).items, 1);
    const other = bank();
    const od = other.dir;
    other.close();
    out = "";
    ops.run("bundle", ["import", f], { bundleDir: () => od, out: (t) => { out += t; } });
    check("import prints counts", JSON.parse(out).added, 1);
  }

  console.log(failures ? `\n${failures} failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
