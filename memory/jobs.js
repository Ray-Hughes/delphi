// The curation job kinds: what each one asks for, the exact shape its answer must
// take, and what Delphi does with a valid answer.
//
// Every kind has a strict schema (unknown keys are refused, so a loose answer is
// rejected with the name of the field, not stored). An answer is checked twice:
// against the schema, then by the kind's `check` against what the bank holds now
// (an id the job never offered is an error). Neither touches the bank; only a
// clean answer reaches `apply`. A rejected answer leaves the job claimed, so the
// agent can fix it and submit again.

const { ulid } = require("./store");
const { chunk } = require("./text");
const { extractEntities, linkEntity } = require("./entities");

const MAX_NAME = 200;
const REL = /^[a-z][a-z_]{0,29}$/;

class JobError extends Error {
  constructor(message) { super(message); this.name = "JobError"; this.code = "invalid_result"; }
}

const text = (extra = {}) => ({ type: "string", minLength: 1, maxLength: 20000, ...extra });
const short = (extra = {}) => ({ type: "string", minLength: 1, maxLength: MAX_NAME, ...extra });

const SCHEMAS = {
  extract_entities: {
    type: "object", required: ["entities"], additionalProperties: false,
    properties: {
      entities: { type: "array", maxItems: 100, items: { type: "object", required: ["name", "kind"], additionalProperties: false, properties: { name: short(), kind: short({ maxLength: 40 }) } } },
      relations: { type: "array", maxItems: 200, items: { type: "object", required: ["src", "dst", "rel"], additionalProperties: false, properties: { src: short(), dst: short(), rel: short({ maxLength: 30 }) } } },
    },
  },
  summarize_session: {
    type: "object", required: ["summary"], additionalProperties: false,
    properties: { summary: text({ minLength: 10 }), title: short({ maxLength: 120 }) },
  },
  merge_duplicates: {
    type: "object", required: ["keep", "duplicates"], additionalProperties: false,
    properties: {
      keep: short({ description: "Id of the memory that stays." }),
      duplicates: { type: "array", minItems: 1, maxItems: 50, items: short() },
      content: text({ description: "Optional merged wording; creates one new memory replacing all of them." }),
    },
  },
  verify_stale: {
    type: "object", required: ["verdict"], additionalProperties: false,
    properties: {
      verdict: { type: "string", enum: ["still_true", "outdated", "unsure"] },
      corrected_content: text(),
      note: text({ maxLength: 500 }),
    },
  },
  consolidate: {
    type: "object", required: ["ran"], additionalProperties: false,
    properties: { ran: { type: "boolean" } },
  },
  describe_image: {
    type: "object", required: ["description"], additionalProperties: false,
    properties: { description: text({ minLength: 3 }), text_in_image: text({ description: "Any text visible in the image (OCR)." }) },
  },
  transcribe_audio: {
    type: "object", required: ["transcript"], additionalProperties: false,
    properties: { transcript: text(), language: short({ maxLength: 20 }) },
  },
  extract_pdf_text: {
    type: "object", required: ["text"], additionalProperties: false,
    properties: { text: text({ minLength: 10, maxLength: 200000 }) },
  },
};

const MEDIA_KINDS = ["describe_image", "transcribe_audio", "extract_pdf_text"];

function makeJobs({ store, now = Date.now, actor, life, hooks = {} }) {
  const iso = () => new Date(now()).toISOString();

  function queue(kind, input) {
    if (!SCHEMAS[kind]) throw new Error(`no curation job kind ${kind}`);
    const id = ulid();
    store.db.prepare("INSERT INTO curation_jobs (id, kind, input, output_schema, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(id, kind, JSON.stringify(input), JSON.stringify(SCHEMAS[kind]), iso());
    return id;
  }

  // --- applying -------------------------------------------------------------------------

  function applyEntities(input, result) {
    const item = store.getItem(input.item_id);
    if (!item) return { applied: 0, note: "the memory was forgotten; nothing to attach" };
    let applied = 0;
    const names = new Map();
    for (const e of result.entities || []) {
      const name = String(e.name).trim().slice(0, MAX_NAME);
      const kind = String(e.kind).trim().slice(0, 40).toLowerCase();
      if (!name || !kind) continue;
      names.set(name.toLowerCase(), linkEntity(store, item.id, item.project_id, { kind, name }, iso()));
      applied++;
    }
    for (const r of result.relations || []) {
      const src = names.get(String(r.src).toLowerCase());
      const dst = names.get(String(r.dst).toLowerCase());
      if (!src || !dst || !REL.test(String(r.rel))) continue;
      store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, ?, ?)").run(src, dst, String(r.rel), iso());
    }
    return { applied };
  }

  /** Puts the agent's text into the placeholder item, spilling long text into more items on the same blob. */
  function fillMedia(input, body) {
    const item = store.getItem(input.item_id);
    if (!item) return { applied: 0, note: "the memory was forgotten; nothing to fill" };
    const pieces = chunk(body);
    const t = iso();
    store.db.prepare("UPDATE memory_items SET content = ?, verified_at = ? WHERE id = ?").run(pieces[0], t, item.id);
    // The vector was made from the placeholder; it would describe the wrong text.
    store.vectors.remove(item.id);
    const ids = [item.id];
    let previous = item.id;
    for (const piece of pieces.slice(1)) {
      const id = store.insertItem({
        type: item.type, modality: item.modality, content: piece, blob_sha: item.blob_sha, project_id: item.project_id,
        task_id: item.task_id, agent: actor(), confidence: item.confidence, created_at: t, status: "active",
      });
      store.addProvenance(id, { source: "curation", source_ref: `continues ${item.id}`, captured_at: t });
      store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, 'next', ?)").run(previous, id, t);
      previous = id;
      ids.push(id);
    }
    ids.forEach((id, i) => {
      for (const entity of extractEntities(pieces[i])) linkEntity(store, id, item.project_id, entity, t);
    });
    store.addProvenance(item.id, { source: "curation", source_ref: `${input.kind || "media"} by ${actor()}`, captured_at: t });
    return { applied: ids.length, item_ids: ids };
  }

  const label = (input, item) => `"${input.file_name}" (sha ${String(item && item.blob_sha || "").slice(0, 8)})`;

  const edge = (src, dst, rel, t) => store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, ?, ?)").run(src, dst, rel, t);
  const live = (id) => { const r = store.getItem(id); return r && (r.status === "active" || r.status === "stale") ? r : null; };

  /** A new memory (or a chain, for long text) that replaces `olds`; they are marked, never edited. */
  function replace(olds, body, { type, t, note }) {
    const first = olds[0];
    const pieces = chunk(body);
    const ids = [];
    let previous = null;
    for (const piece of pieces) {
      const id = store.insertItem({
        type: type || first.type, modality: "text", content: piece, project_id: first.project_id, task_id: first.task_id,
        agent: actor(), confidence: Math.max(...olds.map((o) => o.confidence ?? 0.7)), created_at: t, verified_at: t, status: "active",
      });
      store.addProvenance(id, { source: "curation", source_ref: note, captured_at: t });
      if (first.project_id) edge(id, `project:${first.project_id}`, "in_project", t);
      if (first.task_id) edge(id, `task:${first.task_id}`, "about_task", t);
      if (previous) edge(previous, id, "next", t);
      for (const entity of extractEntities(piece)) linkEntity(store, id, first.project_id, entity, t);
      ids.push(id);
      previous = id;
    }
    // The newest wording keeps the anchors, so the claim stays watched.
    for (const o of olds) {
      for (const a of store.db.prepare("SELECT kind, target, fingerprint FROM memory_anchors WHERE item_id = ?").all(o.id)) {
        const dup = store.db.prepare("SELECT 1 FROM memory_anchors WHERE item_id = ? AND kind = ? AND target IS ?").get(ids[0], a.kind, a.target);
        if (!dup) store.addAnchor(ids[0], a);
      }
      store.db.prepare("UPDATE memory_items SET status = 'superseded', superseded_by = ? WHERE id = ?").run(ids[0], o.id);
      edge(ids[0], o.id, "supersedes", t);
      store.db.prepare("DELETE FROM curation_jobs WHERE status IN ('pending','claimed') AND json_extract(input, '$.item_id') = ?").run(o.id);
    }
    return ids;
  }

  /** Folds `dup` into `keep`: everything that said it, or judged it, now says it for the keeper. */
  function foldInto(keep, dup, t) {
    store.db.prepare("INSERT INTO memory_provenance (item_id, source, source_ref, captured_at) SELECT ?, source, source_ref, captured_at FROM memory_provenance WHERE item_id = ?").run(keep.id, dup.id);
    store.db.prepare("INSERT INTO memory_feedback (item_id, agent, signal, at) SELECT ?, agent, signal, at FROM memory_feedback WHERE item_id = ?").run(keep.id, dup.id);
    for (const a of store.db.prepare("SELECT kind, target, fingerprint FROM memory_anchors WHERE item_id = ?").all(dup.id)) {
      if (!store.db.prepare("SELECT 1 FROM memory_anchors WHERE item_id = ? AND kind = ? AND target IS ?").get(keep.id, a.kind, a.target)) store.addAnchor(keep.id, a);
    }
    for (const e of store.db.prepare("SELECT dst FROM memory_edges WHERE src = ? AND rel = 'mentions'").all(dup.id)) {
      if (!store.db.prepare("SELECT 1 FROM memory_edges WHERE src = ? AND dst = ? AND rel = 'mentions'").get(keep.id, e.dst)) edge(keep.id, e.dst, "mentions", t);
    }
    const confidence = Math.max(keep.confidence ?? 0.7, dup.confidence ?? 0.7);
    const verified = [keep.verified_at, dup.verified_at].filter(Boolean).sort().pop() || null;
    store.db.prepare("UPDATE memory_items SET confidence = ?, verified_at = ? WHERE id = ?").run(confidence, verified, keep.id);
    store.db.prepare("UPDATE memory_items SET status = 'superseded', superseded_by = ? WHERE id = ?").run(keep.id, dup.id);
    edge(keep.id, dup.id, "supersedes", t);
    store.db.prepare("DELETE FROM curation_jobs WHERE status IN ('pending','claimed') AND json_extract(input, '$.item_id') = ?").run(dup.id);
    return { ...keep, confidence, verified_at: verified };
  }

  const inputIds = (input) => (Array.isArray(input.item_ids) ? input.item_ids.map(String) : []);

  const KINDS = {
    extract_entities: { apply: (job, input, result) => applyEntities(input, result) },
    summarize_session: {
      check(job, input, result) {
        const ids = inputIds(input).filter(live);
        if (!ids.length) throw new JobError("none of the memories in this job are active any more; there is nothing to summarize");
      },
      apply(job, input, result) {
        const olds = inputIds(input).map(live).filter(Boolean).filter((r) => r.status === "active" || r.status === "stale");
        const t = iso();
        const body = result.title ? `${result.title}\n${result.summary}` : result.summary;
        const ids = replace(olds, body, { type: "summary", t, note: `summary of ${olds.length} episodes by ${actor()}` });
        return { applied: olds.length, item_ids: ids, superseded: olds.map((o) => o.id) };
      },
    },
    merge_duplicates: {
      check(job, input, result) {
        const offered = inputIds(input);
        if (!offered.includes(result.keep)) throw new JobError(`result.keep ${result.keep} is not one of the memories in this job (${offered.join(", ")})`);
        for (const d of result.duplicates) {
          if (!offered.includes(d)) throw new JobError(`result.duplicates has ${d}, which is not one of the memories in this job (${offered.join(", ")})`);
          if (d === result.keep) throw new JobError("result.keep cannot also be listed in result.duplicates");
        }
        if (!live(result.keep)) throw new JobError(`result.keep ${result.keep} is no longer active`);
      },
      apply(job, input, result) {
        const t = iso();
        let keep = live(result.keep);
        const folded = [];
        for (const d of [...new Set(result.duplicates)]) {
          const dup = live(d);
          if (!dup) continue;
          keep = foldInto(keep, dup, t);
          folded.push(d);
        }
        if (result.content && result.content.trim() !== keep.content.trim()) {
          const ids = replace([store.getItem(keep.id)], result.content, { t, note: `merged by ${actor()}` });
          return { applied: folded.length, folded, item_ids: ids };
        }
        return { applied: folded.length, folded, item_ids: [keep.id] };
      },
    },
    verify_stale: {
      check(job, input, result) {
        if (!live(input.item_id)) throw new JobError("the memory is not active any more; there is nothing to verify");
        if (result.verdict === "outdated" && result.corrected_content && result.corrected_content.trim() === String(input.content).trim()) {
          throw new JobError("result.corrected_content is the same as the memory; use verdict still_true instead");
        }
        if (result.verdict !== "outdated" && result.corrected_content) throw new JobError("result.corrected_content only goes with verdict outdated");
      },
      apply(job, input, result) {
        const item = live(input.item_id);
        const t = iso();
        if (result.verdict === "still_true") {
          const skipped = life.refreshAnchors(item.id);
          store.db.prepare("UPDATE memory_items SET status = 'active', verified_at = ?, valid_until = NULL WHERE id = ?").run(t, item.id);
          return { applied: 1, verdict: "still_true", anchors_needing_lookup: skipped };
        }
        if (result.verdict === "outdated") {
          if (!result.corrected_content) {
            store.db.prepare("UPDATE memory_items SET status = 'stale' WHERE id = ?").run(item.id);
            return { applied: 1, verdict: "outdated", note: "marked stale; no corrected wording was given" };
          }
          const ids = replace([item], result.corrected_content, { t, note: `correction by ${actor()}` });
          // The correction is the claim as of now, so its anchors are re-read, not inherited stale.
          life.refreshAnchors(ids[0]);
          return { applied: 1, verdict: "outdated", item_ids: ids };
        }
        return { applied: 0, verdict: "unsure" };
      },
    },
    consolidate: {
      check(job) {
        const last = store.metaGet("consolidate_last_run");
        if (!last || last < job.created_at) throw new JobError("run memory_consolidate (delphi mem consolidate) first, then submit {\"ran\": true}");
      },
      apply: () => ({ applied: 1 }),
    },
    describe_image: {
      apply(job, input, result) {
        const item = store.getItem(input.item_id);
        const extra = result.text_in_image ? `\nText in the image: ${result.text_in_image}` : "";
        return fillMedia({ ...input, kind: job.kind }, `Image ${label(input, item)}: ${result.description}${extra}`);
      },
    },
    transcribe_audio: {
      apply(job, input, result) {
        const item = store.getItem(input.item_id);
        return fillMedia({ ...input, kind: job.kind }, `Audio ${label(input, item)}${result.language ? ` (${result.language})` : ""}, transcript:\n${result.transcript}`);
      },
    },
    extract_pdf_text: {
      apply(job, input, result) {
        const item = store.getItem(input.item_id);
        return fillMedia({ ...input, kind: job.kind }, `PDF ${label(input, item)}:\n${result.text}`);
      },
    },
  };

  const kinds = () => Object.keys(KINDS);
  const schemaOf = (kind) => SCHEMAS[kind];

  /** Throws JobError when a well-formed answer still does not fit the bank. */
  function check(job, input, result) {
    const k = KINDS[job.kind];
    if (!k) throw new JobError(`this bank has no handler for ${job.kind} jobs`);
    if (k.check) k.check(job, input, result);
  }

  function apply(job, input, result) {
    return KINDS[job.kind].apply(job, input, result);
  }

  /** A refused answer for a media job means the text is protected: nothing of the file stays. */
  function refused(job, input) {
    if (MEDIA_KINDS.includes(job.kind) && input.item_id) {
      store.db.prepare("DELETE FROM curation_jobs WHERE id != ? AND json_extract(input, '$.item_id') = ?").run(job.id, input.item_id);
      return store.deleteItem(input.item_id);
    }
    return null;
  }

  return { queue, check, apply, refused, kinds, schemaOf, foldInto, JobError };
}

module.exports = { makeJobs, SCHEMAS, MEDIA_KINDS, JobError };
