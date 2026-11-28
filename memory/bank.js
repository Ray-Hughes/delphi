// The memory bank: remember and recall over a bundle (memory/store.js).
//
// This is the API surface the MCP tools and the CLI will sit on, so it takes no
// profile and no redaction setting: both come from delphi.toml (memory/config.js)
// and can only be changed by memory/admin.js. A call that tries to pass one is
// refused rather than ignored.
//
// Nothing here calls out. Embeddings come from an embedder named in delphi.toml or
// handed to openMemoryBank; with neither, remember stores text and FTS and recall
// is keyword search, and that is a complete, supported mode, not a degraded one.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { openMemoryStore, ulid } = require("./store");
const schema = require("./schema");
const configs = require("./config");
const { redact } = require("./redact");
const { chunk, embedderFor } = require("./text");
const { extractEntities } = require("./entities");
const { recall } = require("./recall");

const FORBIDDEN_ARGS = ["profile", "redaction", "redaction_level", "config", "network"];
const MAX_FILE_BYTES = 1024 * 1024;
const CODE_FILE = /\.(js|jsx|ts|tsx|mjs|cjs|py|cs|java|go|rs|rb|php|c|h|cpp|hpp|sql|sh|ps1)$/i;

const ENTITY_JOB_SCHEMA = JSON.stringify({
  type: "object",
  required: ["entities"],
  properties: {
    entities: { type: "array", items: { type: "object", required: ["name", "kind"], properties: { name: { type: "string" }, kind: { type: "string" } } } },
    relations: { type: "array", items: { type: "object", required: ["src", "dst", "rel"], properties: { src: { type: "string" }, dst: { type: "string" }, rel: { type: "string" } } } },
  },
});

class MemoryRefusal extends Error {
  constructor(verdict) {
    super(verdict.message);
    this.name = "MemoryRefusal";
    this.code = "refused";
    this.rule = verdict.rule;
  }
}

function refuseSettings(args) {
  for (const key of FORBIDDEN_ARGS) {
    if (key in args) throw new Error(`${key} cannot be set through the memory API; it is changed from the command line only`);
  }
}

const entityId = (kind, name, projectId) =>
  "ent_" + crypto.createHash("sha1").update(`${kind}\0${name.toLowerCase()}\0${projectId ?? ""}`).digest("hex").slice(0, 16);

/**
 * @param {string} dir the bundle folder
 * @param {{embedder?: object, now?: () => number}} [options] embedder overrides delphi.toml (a test, or a provider the caller owns)
 */
function openMemoryBank(dir, options = {}) {
  const store = openMemoryStore(dir);
  const watch = configs.watchConfig(store.dir);
  const now = options.now || Date.now;

  // The VA protected profile takes only embedders that cannot reach a network.
  function currentEmbedder(cfg) {
    if (options.embedder) {
      return cfg.profile === "va_protected" && !configs.OFFLINE_EMBEDDERS.includes(options.embedder.name) ? null : options.embedder;
    }
    return embedderFor(cfg);
  }

  // Vectors are only comparable within one model. A change marks everything
  // dirty so recall skips them until they are re-embedded, and keyword keeps working.
  function trackModel(embedder) {
    const had = store.metaGet("embedding_model");
    if (had !== embedder.name) {
      if (had) store.vectors.markAllDirty();
      store.metaSet("embedding_model", embedder.name);
      store.metaSet("embedding_dims", embedder.dims);
    }
  }

  function linkEntity(itemId, projectId, entity, createdAt) {
    const id = entityId(entity.kind, entity.name, projectId);
    store.db.prepare("INSERT OR IGNORE INTO memory_entities (id, name, kind, project_id) VALUES (?, ?, ?, ?)")
      .run(id, entity.name, entity.kind, projectId);
    store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, 'mentions', ?)").run(itemId, id, createdAt);
  }

  const edge = (src, dst, rel, at) =>
    store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, ?, ?)").run(src, dst, rel, at);

  async function remember(args = {}) {
    refuseSettings(args);
    const cfg = watch.get();
    if (args.type !== undefined && !schema.TYPES.includes(args.type)) throw new Error(`type must be one of ${schema.TYPES.join(", ")}`);
    const type = args.type || "fact";

    let content = args.content;
    let modality = "text";
    let source = args.source || "remember";
    let sourceRef = null;
    if (content === undefined && args.file) {
      const file = path.resolve(args.file);
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new Error("file must be a regular file under 1 MB");
      content = fs.readFileSync(file, "utf8");
      if (content.includes("\u0000")) throw new Error("only text files can be remembered until multimodal support lands");
      if (CODE_FILE.test(file)) modality = "code";
      source = "file";
      sourceRef = file;
    }
    if (typeof content !== "string" || !content.trim()) throw new Error("content (or a text file) is required");

    const verdict = redact(content, cfg);
    if (verdict.blocked) throw new MemoryRefusal(verdict.blocked);
    const pieces = chunk(verdict.text);

    const embedder = currentEmbedder(cfg);
    let vectors = null;
    if (embedder) {
      try { vectors = await embedder.embed(pieces); }
      catch { vectors = null; } // stored with text and FTS only; recall will say it ran on keywords
    }

    const t = new Date(now()).toISOString();
    const projectId = args.project_id === undefined || args.project_id === null ? null : String(args.project_id);
    const taskId = args.task_id === undefined || args.task_id === null ? null : String(args.task_id);
    const validUntil = args.ttl ? new Date(now() + Number(args.ttl) * 1000).toISOString() : null;
    const threshold = cfg.dedupe.threshold;

    return store.transaction(() => {
      if (embedder && vectors) trackModel(embedder);
      const results = [];
      const entities = [];
      let jobs = 0;
      let previous = null;
      pieces.forEach((piece, i) => {
        const vec = vectors ? vectors[i] : null;
        let existing = null;
        if (vec) {
          for (const hit of store.vectors.search(vec, 5, { model: embedder.name })) {
            if (hit.score <= threshold) break;
            const row = store.getItem(hit.itemId);
            if (row && row.status === "active" && (row.project_id ?? null) === projectId) { existing = row; break; }
          }
        }
        if (!existing) {
          existing = store.db.prepare("SELECT * FROM memory_items WHERE status = 'active' AND project_id IS ? AND content = ? LIMIT 1").get(projectId, piece) || null;
        }
        if (existing) {
          store.db.prepare("UPDATE memory_items SET verified_at = ?, confidence = ? WHERE id = ?")
            .run(t, Math.min(1, (existing.confidence ?? 0.7) + 0.05), existing.id);
          store.addProvenance(existing.id, { source, source_ref: sourceRef, captured_at: t });
          results.push({ id: existing.id, deduped: true });
          previous = existing.id;
          return;
        }
        const id = store.insertItem({
          type, modality, content: piece, project_id: projectId, task_id: taskId, agent: args.agent || "unknown",
          confidence: args.confidence, created_at: t, valid_until: validUntil, status: "active",
          sensitivity: args.sensitivity,
        });
        store.addProvenance(id, { source, source_ref: sourceRef, captured_at: t });
        for (const anchor of args.anchors || []) store.addAnchor(id, anchor);
        if (vec) store.vectors.upsert(id, vec, embedder.name);
        if (projectId) edge(id, `project:${projectId}`, "in_project", t);
        if (taskId) edge(id, `task:${taskId}`, "about_task", t);
        if (previous) edge(previous, id, "next", t);
        for (const entity of extractEntities(piece)) {
          linkEntity(id, projectId, entity, t);
          if (!entities.some((e) => e.kind === entity.kind && e.name === entity.name)) entities.push(entity);
        }
        if (cfg.curation.queue_entity_extraction) {
          store.db.prepare("INSERT INTO curation_jobs (id, kind, input, output_schema, status, created_at) VALUES (?, 'extract_entities', ?, ?, 'pending', ?)")
            .run(ulid(), JSON.stringify({ item_id: id, content: piece }), ENTITY_JOB_SCHEMA, t);
          jobs++;
        }
        results.push({ id, deduped: false });
        previous = id;
      });
      return {
        id: results[0].id,
        items: results,
        entities,
        redactions: verdict.redactions,
        embedded: !!vectors,
        curation_jobs_queued: jobs,
      };
    });
  }

  return {
    store,
    config: () => watch.get(),
    remember,
    async recall(args = {}) {
      refuseSettings(args);
      const cfg = watch.get();
      return recall(store, cfg, currentEmbedder(cfg), args, now);
    },
    close: () => store.close(),
  };
}

module.exports = { openMemoryBank, MemoryRefusal };
