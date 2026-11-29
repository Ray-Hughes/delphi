// The memory bank: remember and recall over a bundle (memory/store.js).
//
// This is the API surface the MCP tools and the CLI will sit on, so it takes no
// profile and no redaction setting: both come from vesra.toml (memory/config.js)
// and can only be changed by memory/admin.js. A call that tries to pass one is
// refused rather than ignored.
//
// Nothing here calls out. Embeddings come from an embedder named in vesra.toml or
// handed to openMemoryBank; with neither, remember stores text and FTS and recall
// is keyword search, and that is a complete, supported mode, not a degraded one.

const { env: getEnv } = require("../env");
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
const { makeJobs } = require("./jobs");
const { makeConsolidator } = require("./consolidate");
const { extractFile } = require("./extract");
const { buildContext } = require("./context");
const { makeAudit } = require("./audit");
const { makeFootprints } = require("./footprints");
const { buildActivation } = require("./activate");

const FORBIDDEN_ARGS = ["profile", "redaction", "redaction_level", "config", "network"];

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
 * @param {object} [options.embedder] overrides vesra.toml (a test, or a provider the caller owns)
 * @param {() => number} [options.now]
 * @param {string} [options.actor] who every write is recorded as; the MCP server passes VESRA_ACTOR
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
  const actor = () => options.actor || getEnv("ACTOR") || "agent";
  const checker = createChecker({ root: options.root || process.cwd(), resolvers, now });
  const life = makeLifecycle({ store, getConfig: () => watch.get(), checker, now, actor });
  const jobs = makeJobs({ store, now, actor, life });
  const curation = makeCuration({ store, getConfig: () => watch.get(), now, actor, jobs });
  const cache = makeCache({ store, getConfig: () => watch.get(), now, sessionId: options.sessionId || (() => null) });
  const audit = makeAudit({ store, getConfig: () => watch.get(), now, actor, ide: () => options.ide || getEnv("IDE") || null });
  const projectOf = (id) => (store.getItem(id) || {}).project_id ?? null;
  // A blocked write is logged by rule only; the refused text is never kept.
  const logRefusal = (error, via) => {
    if (error && error.code === "refused") audit.append({ action: "blocked_write", detail: { rule: error.rule, via } });
  };
  // Whatever expired while no server was running goes now, not on someone's next read.
  cache.sweep();

  // Footprints share the anchor checker, so a file five routes and ten memories
  // depend on is read once.
  const footprints = makeFootprints({
    store, getConfig: () => watch.get(), checker, now, actor, audit,
    prepareAnchors: (list, cfg) => prepareAnchors(list, cfg),
    refuse: (verdict) => new MemoryRefusal(verdict), resolvers,
  });
  const guarded = (via, fn) => async (args = {}) => {
    refuseSettings(args);
    try { return await fn(args); } catch (error) { logRefusal(error, via); throw error; }
  };

  const consolidator = makeConsolidator({
    store, getConfig: () => watch.get(), life, jobs, now, footprints,
    currentEmbedder: (cfg) => currentEmbedder(cfg),
    trackModel: (e) => trackModel(e),
  });

  // At session start an agent is told consolidation is due by a job it can see in
  // memory_context; nothing runs on its own and no model is needed to do it.
  function queueConsolidateIfDue(cfg) {
    if (cfg.curation.consolidation !== "session_start") return;
    const last = Date.parse(store.metaGet("consolidate_last_run") || "") || 0;
    if (now() - last < cfg.consolidate.interval_hours * 3600000) return;
    const active = store.db.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE status = 'active'").get().n;
    if (active < 2) return;
    if (store.db.prepare("SELECT 1 FROM curation_jobs WHERE kind = 'consolidate' AND status IN ('pending','claimed') LIMIT 1").get()) return;
    jobs.queue("consolidate", { note: "Run memory_consolidate (vesra mem consolidate), then submit {\"ran\": true}." });
  }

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
    let out;
    try { out = await rememberCore(args, {}); }
    catch (error) { logRefusal(error, "remember"); throw error; }
    for (const it of out.items) audit.append({ action: "remember", item_id: it.id, project_id: projectOf(it.id), detail: it.deduped ? { deduped: true } : null });
    return out;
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
    // What a file gave us: its text, the original to keep as a blob, and any job an agent must finish.
    let file = null;
    if (content === undefined && args.file) {
      const abs = path.resolve(args.file);
      const rel = checker.portable(abs);
      file = extractFile(abs, { label: path.isAbsolute(rel) ? path.basename(abs) : rel });
      file.label = path.isAbsolute(rel) ? path.basename(abs) : rel;
      content = file.text;
      modality = file.modality;
      source = "file";
      sourceRef = abs;
      if (file.anchor && !(args.anchors || []).length) args = { ...args, anchors: [{ kind: "file_hash", target: abs }] };
    }
    if (typeof content !== "string" || !content.trim()) throw new Error("content (or a file) is required");

    // The text is checked before the blob is written, so a refused file leaves nothing in blobs/.
    const verdict = redact(content, cfg);
    if (verdict.blocked) throw new MemoryRefusal(verdict.blocked);
    const pieces = chunk(verdict.text);
    const blobSha = file && file.bytes ? store.putBlob(file.bytes) : null;
    try {
      return await rememberPieces(args, internal, { cfg, pieces, verdict, modality, source, sourceRef, file, blobSha });
    } finally {
      // Whatever did not end up pointed at by an item (a failed write, a deduped repeat) goes.
      if (blobSha) store.pruneBlob(blobSha);
    }
  }

  async function rememberPieces(args, internal, { cfg, pieces, verdict, modality, source, sourceRef, file, blobSha }) {
    const type = args.type || "fact";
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
      let queued = 0;
      let queuedFileJob = false;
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
        // The same image again is the same memory, even after its description replaced the placeholder.
        if (!existing && !supersedes && blobSha && file && file.job) {
          existing = store.db.prepare("SELECT * FROM memory_items WHERE status = 'active' AND project_id IS ? AND blob_sha = ? LIMIT 1").get(projectId, blobSha) || null;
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
          type, modality, content: piece, blob_sha: blobSha, project_id: projectId, task_id: taskId, agent: actor(),
          confidence: args.confidence, created_at: t, valid_until: validUntil, status: "active",
          sensitivity: args.sensitivity,
        });
        store.addProvenance(id, { source, source_ref: sourceRef || internal.sourceRef || null, captured_at: t });
        for (const anchor of anchors) store.addAnchor(id, anchor);
        if (vec) store.vectors.upsert(id, vec, embedder.name);
        if (projectId) edge(id, `project:${projectId}`, "in_project", t);
        if (taskId) edge(id, `task:${taskId}`, "about_task", t);
        if (previous) edge(previous, id, "next", t);
        const found = extractEntities(piece);
        if (file && file.label) {
          found.push({ kind: "file", name: file.label });
          for (const s of file.symbols || []) if (piece.includes(s.name)) found.push({ kind: "symbol", name: `${s.name} (${file.label})` });
        }
        for (const entity of found) {
          linkEntity(store, id, projectId, entity, t);
          if (!entities.some((e) => e.kind === entity.kind && e.name === entity.name)) entities.push(entity);
        }
        const placeholder = !!(file && file.job);
        if (cfg.curation.queue_entity_extraction && !placeholder) {
          jobs.queue("extract_entities", { item_id: id, content: piece });
          queued++;
        }
        if (placeholder && !queuedFileJob) {
          queuedFileJob = true;
          jobs.queue(file.job.kind, { ...file.job.input, item_id: id, blob_sha: blobSha });
          queued++;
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
        curation_jobs_queued: queued,
        anchors: anchors.length,
      };
    });
  }

  async function improve(args = {}) {
    let out;
    try { out = await improveCore(args); }
    catch (error) { logRefusal(error, "improve"); throw error; }
    audit.append({ action: "improve", item_id: out.id, project_id: projectOf(out.id), detail: { supersedes: out.superseded } });
    return out;
  }

  async function improveCore(args = {}) {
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
      const out = await recall(store, cfg, currentEmbedder(cfg), args, now, life.assess);
      if (cfg.audit.recall) audit.append({ action: "recall", project_id: args.project_id ?? null, detail: { mode: out.mode_used, results: (out.results || out.items || []).length } });
      return out;
    },
    verify: (args = {}) => { refuseSettings(args); return life.verify(args); },
    forget: (args = {}) => {
      refuseSettings(args);
      // Project ids are read first, because the items are gone afterwards.
      const projects = new Map(life.select(args).map((id) => [id, projectOf(id)]));
      const out = life.forget(args);
      for (const id of out.ids) audit.append({ action: "forget", item_id: id, project_id: projects.get(id) ?? null, detail: { hard: out.hard } });
      return out;
    },
    feedback: (args = {}) => { refuseSettings(args); return life.feedback(args); },
    cachePut: (args = {}) => { refuseSettings(args); return cache.put(args); },
    cacheGet: (args = {}) => { refuseSettings(args); return cache.get(args); },
    cacheClear: (args = {}) => { refuseSettings(args); return cache.clear(args); },
    async context(args = {}) {
      refuseSettings(args);
      queueConsolidateIfDue(watch.get());
      const out = await buildContext(store, watch.get(), life.assess, now, args, resolvers);
      if (watch.get().audit.recall) audit.append({ action: "context", project_id: args.project_id ?? null, detail: null });
      return out;
    },
    curationNext: (args = {}) => {
      refuseSettings(args);
      const out = curation.next(args);
      if (out.job) audit.append({ action: "curation_claim", detail: { job_id: out.job.id, kind: out.job.kind } });
      return out;
    },
    curationSubmit: (args = {}) => {
      refuseSettings(args);
      const job = store.db.prepare("SELECT id, kind FROM curation_jobs WHERE id = ?").get(String(args.job_id || ""));
      try {
        const out = curation.submit(args);
        audit.append({ action: "curation_submit", detail: { job_id: job.id, kind: job.kind, result: "pass" } });
        return out;
      } catch (error) {
        if (job) audit.append({ action: "curation_submit", detail: { job_id: job.id, kind: job.kind, result: "fail", code: error.code || "error", ...(error.rule ? { rule: error.rule } : {}) } });
        throw error;
      }
    },
    curationStatus: () => curation.status(),
    footprintRecord: guarded("footprint_record", (args) => footprints.record(args)),
    footprintList: (args = {}) => { refuseSettings(args); return footprints.list(args); },
    footprintVerify: guarded("footprint_verify", (args) => {
      if (!args.id) throw new Error("id is required");
      return footprints.verify(args.id);
    }),
    footprintWalk: guarded("footprint_walk", (args) => {
      if (!args.id) throw new Error("id is required");
      return footprints.walk(args.id, args);
    }),
    footprintForget: (args = {}) => { refuseSettings(args); return footprints.forget(args.id, args); },
    footprints,
    async activate(args = {}) {
      refuseSettings(args);
      const out = await buildActivation({ store, cfg: watch.get(), assess: life.assess, footprints, tracker: resolvers.tracker || null, now, args, resolvers });
      if (watch.get().audit.recall) audit.append({ action: "activate", project_id: out.project_id, detail: { tokens: out.tokens } });
      return out;
    },
    consolidate: async (args = {}) => {
      refuseSettings(args);
      const out = await consolidator.consolidate({ dry_run: args.dry_run, revert_tune: args.revert_tune, force: args.force });
      if (!args.dry_run) {
        audit.append({ action: "consolidate", detail: { merged: (out.merged || []).length, decayed: out.decayed || 0, tuned: !!(out.tune && (out.tune.tuned || out.tune.reverted)) } });
        audit.rollup();
      }
      return out;
    },
    audit,
    endSession: () => cache.endSession(),
  close: () => store.close(),
  };
}

module.exports = { openMemoryBank, MemoryRefusal, FORBIDDEN_ARGS };
