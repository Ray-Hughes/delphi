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

const fs = require("fs");
const path = require("path");
const { openMemoryStore, ulid } = require("./store");
const schema = require("./schema");
const configs = require("./config");
const { redact } = require("./redact");
const { chunk, embedderFor } = require("./text");
const { extractEntities, linkEntity } = require("./entities");
const { recall } = require("./recall");
const { createChecker } = require("./anchors");
const { makeLifecycle } = require("./lifecycle");
const { makeCuration, makeCache } = require("./curation");
const { buildContext } = require("./context");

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

/**
 * @param {string} dir the bundle folder
 * @param {object} [options]
 * @param {object} [options.embedder] overrides delphi.toml (a test, or a provider the caller owns)
 * @param {() => number} [options.now]
 * @param {string} [options.actor] who every write is recorded as; the MCP server passes DELPHI_ACTOR
 * @param {string} [options.root] what relative anchor paths are relative to
 * @param {{taskStatus?: Function, task?: Function, urlEtag?: Function}} [options.resolvers] lookups the bank cannot do itself
 * @param {() => string} [options.sessionId]
 */
function openMemoryBank(dir, options = {}) {
  const store = openMemoryStore(dir);
  const watch = configs.watchConfig(store.dir);
  const now = options.now || Date.now;
  const resolvers = options.resolvers || {};
  // Taken from the server, never from a call: an agent cannot write as someone else.
  const actor = () => options.actor || process.env.DELPHI_ACTOR || "agent";
  const checker = createChecker({ root: options.root || process.cwd(), resolvers, now });
  const life = makeLifecycle({ store, getConfig: () => watch.get(), checker, now, actor });
  const curation = makeCuration({ store, getConfig: () => watch.get(), now, actor });
  const cache = makeCache({ store, getConfig: () => watch.get(), now, sessionId: options.sessionId || (() => null) });
  // Whatever expired while no server was running goes now, not on someone's next read.
  cache.sweep();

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

  const edge = (src, dst, rel, at) =>
    store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, ?, ?)").run(src, dst, rel, at);

  // An anchor is fingerprinted now unless the caller supplied the value it saw.
  async function prepareAnchors(list, cfg) {
    const out = [];
    for (const a of list || []) {
      if (!a || typeof a !== "object") throw new Error("each anchor is {kind, target, fingerprint?}");
      if (!schema.ANCHOR_KINDS.includes(a.kind)) throw new Error(`anchor kind must be one of ${schema.ANCHOR_KINDS.join(", ")}`);
      if (typeof a.target !== "string" || !a.target) throw new Error("anchor target is required");
      if (a.kind === "url_etag" && cfg.profile === "va_protected") {
        const err = new MemoryRefusal({ rule: "url_anchor", message: "Refused: url_etag anchors need the network, which the VA protected profile disables. Anchor to a file, commit, lockfile or task instead." });
        throw err;
      }
      const target = a.kind === "file_hash" || a.kind === "lockfile" || a.kind === "git_commit" ? checker.portable(checker.locateInput(a.target)) : a.target;
      const fingerprint = a.fingerprint ? String(a.fingerprint) : await checker.fingerprint({ kind: a.kind, target });
      out.push({ kind: a.kind, target, fingerprint });
    }
    return out;
  }

  async function remember(args = {}) {
    refuseSettings(args);
    return rememberCore(args, {});
  }

  // internal: {dedupe: false, supersedes: item, reason, source, modality} for memory_improve.
  async function rememberCore(args, internal) {
    const cfg = watch.get();
    if (args.type !== undefined && !schema.TYPES.includes(args.type)) throw new Error(`type must be one of ${schema.TYPES.join(", ")}`);
    const type = args.type || "fact";

    let content = args.content;
    let modality = internal.modality || "text";
    let source = internal.source || "remember";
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
    const taskId = args.task_id === undefined || args.task_id === null ? null : String(args.task_id);
    let projectId = args.project_id === undefined || args.project_id === null ? null : String(args.project_id);
    // A task knows its project, so a memory written for a task is found by the project too.
    if (projectId === null && taskId !== null && resolvers.task) {
      const task = await resolvers.task(taskId);
      if (task && task.project_id !== null && task.project_id !== undefined) projectId = String(task.project_id);
    }
    const anchors = await prepareAnchors(args.anchors, cfg);
    const validUntil = args.ttl ? new Date(now() + Number(args.ttl) * 1000).toISOString() : null;
    const threshold = cfg.dedupe.threshold;
    const supersedes = internal.supersedes || null;

    return store.transaction(() => {
      if (embedder && vectors) trackModel(embedder);
      const results = [];
      const entities = [];
      let jobs = 0;
      let previous = null;
      pieces.forEach((piece, i) => {
        const vec = vectors ? vectors[i] : null;
        let existing = null;
        if (vec && !supersedes) {
          for (const hit of store.vectors.search(vec, 5, { model: embedder.name })) {
            if (hit.score <= threshold) break;
            const row = store.getItem(hit.itemId);
            if (row && row.status === "active" && (row.project_id ?? null) === projectId) { existing = row; break; }
          }
        }
        if (!existing && !supersedes) {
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
          type, modality, content: piece, project_id: projectId, task_id: taskId, agent: actor(),
          confidence: args.confidence, created_at: t, valid_until: validUntil, status: "active",
          sensitivity: args.sensitivity,
        });
        store.addProvenance(id, { source, source_ref: sourceRef || internal.sourceRef || null, captured_at: t });
        for (const anchor of anchors) store.addAnchor(id, anchor);
        if (vec) store.vectors.upsert(id, vec, embedder.name);
        if (projectId) edge(id, `project:${projectId}`, "in_project", t);
        if (taskId) edge(id, `task:${taskId}`, "about_task", t);
        if (previous) edge(previous, id, "next", t);
        for (const entity of extractEntities(piece)) {
          linkEntity(store, id, projectId, entity, t);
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
      if (supersedes) {
        // Old is marked, never edited: it keeps what it said and points to what replaced it.
        store.db.prepare("UPDATE memory_items SET status = 'superseded', superseded_by = ? WHERE id = ?").run(results[0].id, supersedes.id);
        edge(results[0].id, supersedes.id, "supersedes", t);
      }
      return {
        id: results[0].id,
        items: results,
        entities,
        redactions: verdict.redactions,
        embedded: !!vectors,
        curation_jobs_queued: jobs,
        anchors: anchors.length,
      };
    });
  }

  async function improve(args = {}) {
    refuseSettings(args);
    const cfg = watch.get();
    const old = store.getItem(String(args.item_id || ""));
    if (!old) throw new Error(`no memory with id ${args.item_id}`);
    if (old.status === "superseded") throw new Error(`memory ${old.id} was already replaced by ${old.superseded_by}; improve that one instead`);
    if (old.status === "deleted") throw new Error(`memory ${old.id} was deleted`);
    if (typeof args.new_content !== "string" || !args.new_content.trim()) throw new Error("new_content is required");
    if (typeof args.reason !== "string" || !args.reason.trim()) throw new Error("reason is required");
    if (args.new_content.trim() === old.content.trim()) throw new Error("new_content is the same as the memory; nothing to improve");

    const reason = redact(args.reason.trim().slice(0, 500), cfg);
    if (reason.blocked) throw new MemoryRefusal(reason.blocked);

    // The correction keeps the old memory's anchors, re-read now: they are the
    // things the new text is claiming to be true of. One that can no longer be
    // read is dropped, and said so.
    let anchors = args.anchors;
    const dropped = [];
    if (anchors === undefined) {
      anchors = [];
      for (const a of store.db.prepare("SELECT kind, target FROM memory_anchors WHERE item_id = ?").all(old.id)) {
        try { anchors.push({ kind: a.kind, target: a.target, fingerprint: await checker.fingerprint(a) }); }
        catch { dropped.push({ kind: a.kind, target: a.target }); }
      }
    }
    const out = await rememberCore(
      { content: args.new_content, type: args.type || old.type, project_id: old.project_id, task_id: old.task_id, anchors, ttl: args.ttl },
      { supersedes: old, source: "improve", sourceRef: `supersedes ${old.id}: ${reason.text}`, modality: old.modality }
    );
    return { id: out.id, items: out.items, superseded: old.id, reason: reason.text, dropped_anchors: dropped, entities: out.entities, redactions: out.redactions };
  }

  return {
    store,
    config: () => watch.get(),
    remember,
    improve,
    async recall(args = {}) {
      refuseSettings(args);
      const cfg = watch.get();
      return recall(store, cfg, currentEmbedder(cfg), args, now, life.assess);
    },
    verify: (args = {}) => { refuseSettings(args); return life.verify(args); },
    forget: (args = {}) => { refuseSettings(args); return life.forget(args); },
    feedback: (args = {}) => { refuseSettings(args); return life.feedback(args); },
    cachePut: (args = {}) => { refuseSettings(args); return cache.put(args); },
    cacheGet: (args = {}) => { refuseSettings(args); return cache.get(args); },
    cacheClear: (args = {}) => { refuseSettings(args); return cache.clear(args); },
    async context(args = {}) {
      refuseSettings(args);
      return buildContext(store, watch.get(), life.assess, now, args, resolvers);
    },
    curationNext: (args = {}) => { refuseSettings(args); return curation.next(args); },
    curationSubmit: (args = {}) => { refuseSettings(args); return curation.submit(args); },
    curationStatus: () => curation.status(),
    endSession: () => cache.endSession(),
  close: () => store.close(),
  };
}

module.exports = { openMemoryBank, MemoryRefusal, FORBIDDEN_ARGS };
