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

function makeJobs({ store, now = Date.now, actor }) {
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

  const KINDS = {
    extract_entities: { apply: (job, input, result) => applyEntities(input, result) },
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

  return { queue, check, apply, refused, kinds, schemaOf, JobError };
}

module.exports = { makeJobs, SCHEMAS, MEDIA_KINDS, JobError };
