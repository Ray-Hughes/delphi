// Sharing a project's memories: `vesra bundle export` and `vesra bundle import`.
//
// A .vesra file is a small archive of our own, because tar and zip would each
// need a dependency. Layout: the 13 bytes "VESRABUNDLE\x01", then entries, each
//   u16 name length | name (utf8) | u32 length | deflated bytes
// The first entry is manifest.json, which holds the SHA-256 and size of every
// other entry (as they are once inflated), the embedding model and dimension, and
// the origin. The rest: items.jsonl (an item with its anchors, provenance and
// vector), entities.jsonl, edges.jsonl and blobs/<sha256>.
//
// Left out on purpose: the cache, feedback, curation jobs (pending or not),
// private items, and anything that is not an active item of the project.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { redact } = require("./redact");

const MAGIC = Buffer.from("VESRABUNDLE\x01", "latin1");
const FORMAT = 1;
// Export always applies the strictest rules, whatever the exporting bundle uses.
const STRICT = { profile: "va_protected", redaction: { level: "strict", internal: true } };
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

class BundleError extends Error {
  constructor(message, code = "bundle_error") { super(message); this.name = "BundleError"; this.code = code; }
}

function pack(entries) {
  const parts = [MAGIC];
  for (const [name, bytes] of entries) {
    const n = Buffer.from(name, "utf8");
    const z = zlib.deflateSync(bytes);
    const head = Buffer.alloc(2);
    head.writeUInt16BE(n.length);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(z.length);
    parts.push(head, n, len, z);
  }
  return Buffer.concat(parts);
}

function unpack(buffer) {
  if (buffer.length < MAGIC.length || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) throw new BundleError("not a Vesra bundle file", "bad_format");
  const entries = new Map();
  let at = MAGIC.length;
  try {
    while (at < buffer.length) {
      const nameLen = buffer.readUInt16BE(at); at += 2;
      const name = buffer.toString("utf8", at, at + nameLen); at += nameLen;
      const len = buffer.readUInt32BE(at); at += 4;
      if (at + len > buffer.length) throw new Error("truncated");
      entries.set(name, zlib.inflateSync(buffer.subarray(at, at + len)));
      at += len;
    }
  } catch (error) {
    throw new BundleError(`the bundle file is damaged (${error.message})`, "damaged");
  }
  return entries;
}

const jsonl = (rows) => Buffer.from(rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
const readJsonl = (bytes) => bytes.toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

/**
 * @param {object} bank from openMemoryBank
 * @param {{project: string, out: string}} args
 */
function exportBundle(bank, { project, out } = {}) {
  if (project === undefined || project === null || project === "") throw new BundleError("--project <id> is required");
  if (!out) throw new BundleError("--out <file.vesra> is required");
  const { store } = bank;
  const cfg = bank.config();
  const files = new Map();
  const items = [];
  const skipped = { blocked: 0, private: 0 };
  const blobs = new Set();
  const itemIds = new Set();

  const rows = store.db.prepare("SELECT * FROM memory_items WHERE project_id = ? AND status = 'active' ORDER BY created_at, id").all(String(project));
  const model = store.metaGet("embedding_model");
  for (const row of rows) {
    if (row.sensitivity === "private") { skipped.private++; continue; }
    const verdict = redact(row.content, STRICT);
    if (verdict.blocked) { skipped.blocked++; continue; }
    const vec = store.vectors.get(row.id);
    items.push({
      id: row.id, type: row.type, modality: row.modality, content: verdict.text, blob_sha: row.blob_sha,
      project_id: row.project_id, task_id: row.task_id, agent: row.agent, confidence: row.confidence,
      created_at: row.created_at, verified_at: row.verified_at, valid_until: row.valid_until,
      anchors: store.db.prepare("SELECT kind, target, fingerprint FROM memory_anchors WHERE item_id = ?").all(row.id),
      provenance: store.db.prepare("SELECT source, source_ref, captured_at FROM memory_provenance WHERE item_id = ?").all(row.id),
      // Text that changed under redaction no longer matches the vector made from the original.
      vector: vec && !vec.dirty && verdict.text === row.content
        ? { model: vec.model, dims: vec.dims, b64: Buffer.from(Float32Array.from(vec.vector).buffer).toString("base64") }
        : null,
    });
    itemIds.add(row.id);
    if (row.blob_sha && store.hasBlob(row.blob_sha)) blobs.add(row.blob_sha);
  }

  const edges = [];
  const entityIds = new Set();
  for (const e of store.db.prepare("SELECT src, dst, rel, weight, created_at FROM memory_edges").all()) {
    if (!itemIds.has(e.src)) continue;
    const toEntity = e.dst.startsWith("ent_");
    if (!toEntity && !itemIds.has(e.dst) && !e.dst.startsWith("project:") && !e.dst.startsWith("task:")) continue;
    if (toEntity) entityIds.add(e.dst);
    edges.push(e);
  }
  // Entity names go through the same redaction as the text that named them.
  const entities = [];
  for (const id of entityIds) {
    const e = store.db.prepare("SELECT id, name, kind, project_id FROM memory_entities WHERE id = ?").get(id);
    if (!e) continue;
    const v = redact(e.name || "", STRICT);
    if (!v.blocked) entities.push({ ...e, name: v.text });
  }

  files.set("items.jsonl", jsonl(items));
  files.set("entities.jsonl", jsonl(entities));
  files.set("edges.jsonl", jsonl(edges));
  for (const b of blobs) files.set(`blobs/${b}`, store.readBlob(b));

  const origin = cfg.profile === "va_protected" ? "work" : "personal";
  const manifest = {
    format: FORMAT,
    kind: "vesra-memory-bundle",
    created_at: new Date().toISOString(),
    origin,
    profile: cfg.profile,
    project_id: String(project),
    redaction: "strict",
    embedding: { model: model || null, dimension: Number(store.metaGet("embedding_dims")) || null },
    counts: { items: items.length, entities: entities.length, edges: edges.length, blobs: blobs.size, skipped_blocked: skipped.blocked, excluded_private: skipped.private },
    files: Object.fromEntries([...files].map(([name, bytes]) => [name, { sha256: sha(bytes), size: bytes.length }])),
  };
  const target = path.resolve(out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, pack([["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))], ...files]));
  bank.audit.append({ action: "bundle_export", project_id: String(project), detail: { items: items.length, blobs: blobs.size, skipped_blocked: skipped.blocked, excluded_private: skipped.private, origin } });
  return { file: target, origin, ...manifest.counts };
}

/**
 * @param {object} bank from openMemoryBank
 * @param {string} file the .vesra file
 */
function importBundle(bank, file) {
  if (!file) throw new BundleError("a bundle file is required");
  const { store } = bank;
  const cfg = bank.config();
  const entries = unpack(fs.readFileSync(path.resolve(file)));
  const mf = entries.get("manifest.json");
  if (!mf) throw new BundleError("the bundle has no manifest", "damaged");
  let manifest;
  try { manifest = JSON.parse(mf.toString("utf8")); } catch { throw new BundleError("the bundle manifest is not readable", "damaged"); }
  if (!["vesra-memory-bundle", "delphi-memory-bundle"].includes(manifest.kind) || /* legacy: delphi, remove in 2.2 */ manifest.format !== FORMAT) throw new BundleError(`unsupported bundle format ${manifest.format}`, "bad_format");

  const refuse = (reason, code) => {
    bank.audit.append({ action: "bundle_import", project_id: manifest.project_id ?? null, detail: { result: "refused", reason: code, origin: manifest.origin || null } });
    throw new BundleError(reason, code);
  };
  for (const [name, meta] of Object.entries(manifest.files || {})) {
    const bytes = entries.get(name);
    if (!bytes || bytes.length !== meta.size || sha(bytes) !== meta.sha256) refuse(`checksum mismatch for ${name}; the bundle was changed or damaged and nothing was imported`, "checksum");
  }
  for (const name of entries.keys()) if (name !== "manifest.json" && !(manifest.files || {})[name]) refuse(`${name} is in the bundle but not in its manifest; nothing was imported`, "checksum");
  const va = cfg.profile === "va_protected";
  if (va && manifest.origin !== "work") refuse("This bundle did not come from a VA work bundle, and the VA protected profile takes only those. Nothing was imported.", "origin");

  const warnings = [];
  if (!va && manifest.origin === "work") warnings.push("This bundle came from a VA work bundle. Check that it is allowed on this machine before keeping it.");
  const had = store.metaGet("embedding_model");
  const bundleModel = manifest.embedding && manifest.embedding.model;
  const sameModel = !!bundleModel && (!had || had === bundleModel);
  if (bundleModel && !sameModel) warnings.push(`The bundle's vectors came from ${bundleModel}, not ${had}, so they were not imported; keyword recall covers them.`);

  const result = { added: 0, deduped: 0, existing: 0, skipped_blocked: 0, vectors: 0, blobs: 0, entities: 0, edges: 0 };
  const t = new Date().toISOString();
  store.transaction(() => {
    const taken = new Set();
    for (const it of readJsonl(entries.get("items.jsonl") || Buffer.alloc(0))) {
      if (store.getItem(it.id)) { result.existing++; continue; }
      const verdict = redact(it.content, cfg);
      if (verdict.blocked) { result.skipped_blocked++; continue; }
      const same = store.db.prepare("SELECT id FROM memory_items WHERE status = 'active' AND project_id IS ? AND content = ? LIMIT 1").get(it.project_id ?? null, verdict.text);
      if (same) {
        store.addProvenance(same.id, { source: "import", source_ref: manifest.project_id, captured_at: t });
        result.deduped++;
        continue;
      }
      let blob = null;
      if (it.blob_sha && entries.has(`blobs/${it.blob_sha}`)) { blob = store.putBlob(entries.get(`blobs/${it.blob_sha}`)); result.blobs++; }
      store.insertItem({ ...it, content: verdict.text, blob_sha: blob, status: "active", sensitivity: "normal" });
      for (const a of it.anchors || []) store.addAnchor(it.id, a);
      for (const p of it.provenance || []) store.addProvenance(it.id, p);
      store.addProvenance(it.id, { source: "import", source_ref: manifest.project_id, captured_at: t });
      if (it.vector && sameModel && verdict.text === it.content) {
        const raw = Buffer.from(it.vector.b64, "base64");
        store.vectors.upsert(it.id, new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), it.vector.model);
        if (!had) { store.metaSet("embedding_model", it.vector.model); store.metaSet("embedding_dims", it.vector.dims); }
        result.vectors++;
      }
      taken.add(it.id);
      result.added++;
    }
    for (const e of readJsonl(entries.get("entities.jsonl") || Buffer.alloc(0))) {
      store.db.prepare("INSERT OR IGNORE INTO memory_entities (id, name, kind, project_id) VALUES (?, ?, ?, ?)").run(e.id, e.name, e.kind, e.project_id);
      result.entities++;
    }
    for (const e of readJsonl(entries.get("edges.jsonl") || Buffer.alloc(0))) {
      if (!taken.has(e.src)) continue;
      if (store.db.prepare("SELECT 1 FROM memory_edges WHERE src = ? AND dst = ? AND rel = ?").get(e.src, e.dst, e.rel)) continue;
      const known = e.dst.startsWith("ent_") || e.dst.startsWith("project:") || e.dst.startsWith("task:") || taken.has(e.dst) || store.getItem(e.dst);
      if (!known) continue;
      store.db.prepare("INSERT INTO memory_edges (src, dst, rel, weight, created_at) VALUES (?, ?, ?, ?, ?)").run(e.src, e.dst, e.rel, e.weight ?? 1, e.created_at);
      result.edges++;
    }
  });
  bank.audit.append({ action: "bundle_import", project_id: manifest.project_id ?? null, detail: { result: "ok", origin: manifest.origin, added: result.added, deduped: result.deduped, skipped_blocked: result.skipped_blocked } });
  return { origin: manifest.origin, project_id: manifest.project_id, ...result, warnings };
}

module.exports = { exportBundle, importBundle, pack, unpack, BundleError, MAGIC };
