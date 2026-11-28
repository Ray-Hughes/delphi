// The curation queue and the scratch cache.
//
// Work that needs judgment (entities beyond the obvious, summaries, merges) is
// queued as a job with the exact JSON shape its answer must take. An agent claims
// one with curation_next and answers with curation_submit; Delphi checks the
// answer against the shape before it touches the bank. Delphi never calls a model.
//
// The cache is a scratch space for agents, not memory: values expire, are not
// searched, and still go through redaction, because "just a cache" is how a token
// ends up on disk.

const { redact } = require("./redact");
const { entityId } = require("./entities");
const { makeJobs } = require("./jobs");

const CLAIM_TIMEOUT_MS = 30 * 60 * 1000;

class SchemaError extends Error {
  constructor(message) { super(message); this.code = "invalid_result"; }
}

/**
 * A small JSON Schema subset: type, required, properties, items, enum, minLength,
 * maxLength, minItems, maxItems, minimum, maximum, additionalProperties: false.
 * Enough for the job shapes, and every message names the field at fault.
 */
function validate(schema, value, at = "result") {
  if (!schema || !schema.type) return;
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  const ok = schema.type === "integer" ? Number.isInteger(value) : kind === schema.type;
  if (!ok) throw new SchemaError(`${at} must be ${schema.type}, not ${kind}`);
  if (schema.enum && !schema.enum.includes(value)) throw new SchemaError(`${at} must be one of ${schema.enum.join(", ")}, not ${JSON.stringify(value)}`);
  if (schema.type === "string") {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) throw new SchemaError(`${at} must not be empty`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new SchemaError(`${at} is too long (${value.length} characters, at most ${schema.maxLength})`);
  }
  if ((schema.type === "number" || schema.type === "integer")) {
    if (schema.minimum !== undefined && value < schema.minimum) throw new SchemaError(`${at} must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new SchemaError(`${at} must be at most ${schema.maximum}`);
  }
  if (schema.type === "object") {
    for (const key of schema.required || []) if (!(key in value)) throw new SchemaError(`${at}.${key} is required`);
    const known = Object.keys(schema.properties || {});
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!known.includes(key)) throw new SchemaError(`${at}.${key} is not allowed (allowed: ${known.join(", ")})`);
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) if (key in value) validate(sub, value[key], `${at}.${key}`);
  }
  if (schema.type === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems) throw new SchemaError(`${at} needs at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new SchemaError(`${at} has ${value.length} items, at most ${schema.maxItems}`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, `${at}[${i}]`));
  }
}
function redactLeaves(value, cfg, blocked) {
  if (typeof value === "string") {
    const r = redact(value, cfg);
    if (r.blocked) { blocked.push(r.blocked); return ""; }
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => redactLeaves(v, cfg, blocked));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactLeaves(v, cfg, blocked)]));
  }
  return value;
}

function makeCuration({ store, getConfig, now = Date.now, actor, jobs }) {
  const iso = () => new Date(now()).toISOString();

  function next(args = {}) {
    const kinds = args.kinds === undefined ? null : [].concat(args.kinds).map(String);
    return store.transaction(() => {
      // A claim nobody finished goes back in the queue instead of stalling it.
      store.db.prepare("UPDATE curation_jobs SET status = 'pending', claimed_by = NULL, claimed_at = NULL WHERE status = 'claimed' AND claimed_at < ?")
        .run(new Date(now() - CLAIM_TIMEOUT_MS).toISOString());
      const where = kinds && kinds.length ? ` AND kind IN (${kinds.map(() => "?").join(",")})` : "";
      const job = store.db.prepare(`SELECT * FROM curation_jobs WHERE status = 'pending'${where} ORDER BY created_at, id LIMIT 1`).get(...(kinds || []));
      if (!job) return { job: null, pending: 0 };
      store.db.prepare("UPDATE curation_jobs SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ?").run(actor(), iso(), job.id);
      const pending = store.db.prepare("SELECT COUNT(*) AS n FROM curation_jobs WHERE status = 'pending'").get().n;
      return {
        job: { id: job.id, kind: job.kind, input: JSON.parse(job.input), output_schema: JSON.parse(job.output_schema), created_at: job.created_at },
        pending,
      };
    });
  }

  function submit(args = {}) {
    const job = store.db.prepare("SELECT * FROM curation_jobs WHERE id = ?").get(String(args.job_id || ""));
    if (!job) throw new Error(`no curation job ${args.job_id}`);
    if (job.status !== "claimed") throw new Error(`job ${job.id} is ${job.status}; only a claimed job takes a result (curation_next claims one)`);
    if (job.claimed_by !== actor()) throw new Error(`job ${job.id} is claimed by ${job.claimed_by}, not you`);
    let result = args.result;
    if (typeof result === "string") {
      try { result = JSON.parse(result); } catch { throw new Error("result must be JSON"); }
    }
    validate(JSON.parse(job.output_schema), result);
    const input = JSON.parse(job.input);
    // Fits the schema but not the bank (an id the job never offered): rejected, claim kept.
    jobs.check(job, input, result);

    const cfg = getConfig();
    const blocked = [];
    const clean = redactLeaves(result, cfg, blocked);
    if (blocked.length) {
      store.transaction(() => {
        store.db.prepare("UPDATE curation_jobs SET status = 'failed', done_at = ?, result = NULL WHERE id = ?").run(iso(), job.id);
        jobs.refused(job, input);
      });
      const err = new Error(blocked[0].message);
      err.code = "refused";
      err.rule = blocked[0].rule;
      throw err;
    }
    return store.transaction(() => {
      const effect = jobs.apply(job, input, clean);
      store.db.prepare("UPDATE curation_jobs SET status = 'done', done_at = ?, result = ? WHERE id = ?").run(iso(), JSON.stringify(clean), job.id);
      return { ok: true, job_id: job.id, kind: job.kind, ...effect };
    });
  }

  function status() {
    const out = { pending: 0, claimed: 0, done: 0, failed: 0, by_kind: {} };
    for (const r of store.db.prepare("SELECT kind, status, COUNT(*) AS n FROM curation_jobs GROUP BY kind, status").all()) {
      out[r.status] = (out[r.status] || 0) + r.n;
      (out.by_kind[r.kind] ||= { pending: 0, claimed: 0, done: 0, failed: 0 })[r.status] = r.n;
    }
    return out;
  }

  return { next, submit, status };
}

function makeCache({ store, getConfig, now = Date.now, sessionId }) {
  // The table's key is global, so a session's keys are prefixed to stay apart.
  const keyOf = (key, session) => (session ? `${session}\u001f${key}` : String(key));
  const sweep = () => store.db.prepare("DELETE FROM memory_cache WHERE expires_at IS NOT NULL AND expires_at < ?").run(new Date(now()).toISOString()).changes;

  function put(args = {}) {
    if (typeof args.key !== "string" || !args.key) throw new Error("key is required");
    if (args.value === undefined) throw new Error("value is required");
    sweep();
    const cfg = getConfig();
    const raw = typeof args.value === "string" ? args.value : JSON.stringify(args.value);
    const verdict = redact(raw, cfg);
    if (verdict.blocked) {
      const err = new Error(verdict.blocked.message);
      err.code = "refused";
      err.rule = verdict.blocked.rule;
      throw err;
    }
    const ttl = args.ttl === undefined ? cfg.cache.ttl_seconds : Number(args.ttl);
    if (!(ttl >= 0)) throw new Error("ttl must be a number of seconds");
    const session = args.session_id === undefined ? sessionId() : args.session_id;
    const expires = ttl > 0 ? new Date(now() + ttl * 1000).toISOString() : null;
    store.db.prepare(
      `INSERT INTO memory_cache (key, value, session_id, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, session_id = excluded.session_id, expires_at = excluded.expires_at`
    ).run(keyOf(args.key, session), verdict.text, session || null, expires);
    return { ok: true, key: args.key, expires_at: expires, redactions: verdict.redactions };
  }

  function get(args = {}) {
    if (typeof args.key !== "string" || !args.key) throw new Error("key is required");
    sweep();
    const session = args.session_id === undefined ? sessionId() : args.session_id;
    const row = store.db.prepare("SELECT value, expires_at FROM memory_cache WHERE key = ?").get(keyOf(args.key, session));
    return row ? { found: true, key: args.key, value: row.value, expires_at: row.expires_at } : { found: false, key: args.key, value: null };
  }

  function clear(args = {}) {
    let removed;
    if (args.key !== undefined) {
      const session = args.session_id === undefined ? sessionId() : args.session_id;
      removed = store.db.prepare("DELETE FROM memory_cache WHERE key = ?").run(keyOf(args.key, session)).changes;
    } else if (args.session_id !== undefined) {
      removed = store.db.prepare("DELETE FROM memory_cache WHERE session_id = ?").run(String(args.session_id)).changes;
    } else {
      removed = store.db.prepare("DELETE FROM memory_cache").run().changes;
    }
    return { ok: true, removed };
  }

  // The session is over: its scratch values go with it. A server with no session id has nothing of its own to clear.
  function endSession() {
    const session = sessionId();
    return session ? clear({ session_id: session }).removed : 0;
  }

  return { put, get, clear, sweep, endSession };
}

module.exports = { makeCuration, makeCache, validate, entityId };
