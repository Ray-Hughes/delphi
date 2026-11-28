#!/usr/bin/env node
// Multimodal memory: PDF text, code symbols, media jobs, blob dedupe and cleanup.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/memory_multimodal_test.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { openMemoryBank } = require("../memory/bank");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "delphi-mm-"));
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
function bank(toml = STANDARD) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "delphi.toml"), toml);
  return Object.assign(openMemoryBank(dir, { root }), { dir });
}
const blobFiles = (b) => {
  const out = [];
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(e.name); };
  walk(path.join(b.dir, "blobs"));
  return out;
};

function makePdf(lines) {
  const stream = zlib.deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td ${lines.map((l) => `(${l}) Tj 0 -14 Td`).join(" ")} ET`));
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
    Buffer.from(`4 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`), stream, Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"),
  ]);
}

(async () => {
  console.log("pdf");
  {
    const b = bank();
    const pdf = path.join(root, "runbook.pdf");
    fs.writeFileSync(pdf, makePdf(["Runbook for the worker pool.", "Always drain the queue before restarting workers.", "Never restart during a deploy window."]));
    const r = await b.remember({ file: pdf });
    const got = await b.recall({ query: "queue before workers restart", mode: "keyword" });
    check("findable by a plain-language query", got.items.map((i) => i.id).includes(r.id), true);
    check("the text was extracted", /drain the queue/.test(got.items[0].content), true);
    check("recall gives the blob path", fs.existsSync(got.items[0].blob_path), true);
    check("no job needed for a text PDF", r.curation_jobs_queued <= 1 && (await b.curationStatus()).by_kind.extract_pdf_text === undefined, true);

    const bad = path.join(root, "scan.pdf");
    fs.writeFileSync(bad, Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"));
    await b.remember({ file: bad });
    check("an unreadable PDF becomes an extract_pdf_text job", (await b.curationStatus()).by_kind.extract_pdf_text.pending, 1);
    const job = b.curationNext({ kinds: ["extract_pdf_text"] }).job;
    await rejects("a short answer is rejected", Promise.resolve().then(() => b.curationSubmit({ job_id: job.id, result: { text: "x" } })), /result\.text/);
    const done = b.curationSubmit({ job_id: job.id, result: { text: "Scanned memo: rotate the logs every Friday." } });
    check("a good answer fills the item", done.applied, 1);
    check("and it is then findable", (await b.recall({ query: "rotate logs Friday", mode: "keyword" })).items.length, 1);
    b.close();
  }

  console.log("blobs");
  {
    const b = bank();
    const img = path.join(root, "diagram.png");
    fs.writeFileSync(img, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake image bytes")]));
    const a = await b.remember({ file: img, project_id: "p1" });
    check("an image queues a describe_image job", (await b.curationStatus()).by_kind.describe_image.pending, 1);
    const again = await b.remember({ file: img, project_id: "p1" });
    check("the same image in the same project is one item", again.items[0].deduped && again.id === a.id, true);
    check("and still one job", (await b.curationStatus()).by_kind.describe_image.pending, 1);
    const other = await b.remember({ file: img, project_id: "p2" });
    check("another project gets its own item", other.id !== a.id, true);
    check("both share a single blob", blobFiles(b).length, 1);

    const job = b.curationNext({ kinds: ["describe_image"] }).job;
    b.curationSubmit({ job_id: job.id, result: { description: "Architecture diagram of the ingest pipeline", text_in_image: "Kafka" } });
    check("the description is searchable", (await b.recall({ query: "ingest pipeline architecture", mode: "keyword", project_id: "p1" })).items.map((i) => i.id), [a.id]);

    await b.forget({ item_id: a.id });
    check("forgetting one of two keeps the shared blob", blobFiles(b).length, 1);
    await b.forget({ item_id: other.id });
    check("forgetting the last leaves no orphan blob", blobFiles(b), []);
    b.close();
  }

  console.log("audio");
  {
    const b = bank();
    const wav = path.join(root, "standup.wav");
    fs.writeFileSync(wav, Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(40, 1)]));
    await b.remember({ file: wav });
    const job = b.curationNext({ kinds: ["transcribe_audio"] }).job;
    check("a transcribe_audio job is queued", job.kind, "transcribe_audio");
    await rejects("unknown keys are refused", Promise.resolve().then(() => b.curationSubmit({ job_id: job.id, result: { transcript: "hello team", mood: "good" } })), /result\.mood is not allowed/);
    b.curationSubmit({ job_id: job.id, result: { transcript: "We agreed to ship the migration on Tuesday." } });
    check("the transcript is searchable", (await b.recall({ query: "ship migration Tuesday", mode: "keyword" })).items.length, 1);
    b.close();
  }

  console.log("protected content");
  {
    const b = bank('profile = "va_protected"\n');
    const file = path.join(root, "notes.txt");
    fs.writeFileSync(file, "Veteran SSN 123-45-6789 needs a callback.");
    await rejects("a file with PHI is refused", b.remember({ file }), /./);
    check("and nothing is stored", b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_items").get().n, 0);

    const pdf = path.join(root, "phi.pdf");
    fs.writeFileSync(pdf, makePdf(["Patient SSN 123-45-6789 was seen on Monday for review of the plan."]));
    await rejects("a PDF with PHI is refused", b.remember({ file: pdf }), /./);
    check("and its blob is not kept", blobFiles(b), []);

    const img = path.join(root, "x.png");
    fs.writeFileSync(img, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("pixels")]));
    await b.remember({ file: img });
    const job = b.curationNext({ kinds: ["describe_image"] }).job;
    let refused = null;
    try { b.curationSubmit({ job_id: job.id, result: { description: "A screenshot showing SSN 123-45-6789 for a veteran" } }); } catch (e) { refused = e; }
    check("a description with PHI is refused", refused && refused.code, "refused");
    check("and the item and blob are gone", [b.store.db.prepare("SELECT COUNT(*) AS n FROM memory_items").get().n, blobFiles(b)], [0, []]);
    b.close();
  }

  console.log("code");
  {
    const b = bank('profile = "va_protected"\n');
    const src = path.join(root, "pool.js");
    fs.writeFileSync(src, "// Worker pool management.\nclass WorkerPool {\n  drain() {}\n}\nfunction restartWorkers() {}\nmodule.exports = { WorkerPool, restartWorkers };\n");
    const r = await b.remember({ file: src });
    const got = await b.recall({ query: "restartWorkers", mode: "keyword" });
    check("symbols are found by name", got.items.map((i) => i.id).includes(r.id), true);
    check("with the file path", /pool\.js/.test(got.items[0].content), true);
    check("and an automatic file_hash anchor", r.anchors, 1);
    b.close();
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
