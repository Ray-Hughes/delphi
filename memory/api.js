// The memory API as data: one table that the MCP server builds its tools from and
// the command line builds `delphi mem <verb>` from, so the two cannot drift. A
// test compares the server's tools/list against this table.
//
// No requires, so the command line can load it under any Node.
//
// Not here, on purpose: the network profile and the redaction level. They are
// changed by `delphi mem profile` and `delphi mem redaction` (memory/admin.js), and
// no tool takes them.

const str = (description) => ({ type: "string", description });
const num = (description) => ({ type: "number", description });
const bool = (description) => ({ type: "boolean", description });

const ANCHOR = {
  type: "object",
  required: ["kind", "target"],
  properties: {
    kind: { type: "string", enum: ["file_hash", "git_commit", "lockfile", "task_status", "url_etag"] },
    target: str("A file path, a repository path, a task id, or a URL, to match the kind."),
    fingerprint: str("What it was when you looked. Omit it and Delphi reads the current value."),
  },
};

const TYPES = ["fact", "decision", "convention", "code_note", "summary", "episode"];

const VERBS = [
  {
    verb: "remember", tool: "memory_remember", positional: ["content"],
    description:
      "Store a durable memory: a decision, a convention, a fact about the code. Redacted and checked before it is stored; veteran or personal data is refused. " +
      "Anchor it to a file, commit, lockfile or task and it is flagged stale when that changes. Returns the item id and the entities found.",
    properties: {
      content: str("The text to remember. Give this or file."),
      file: str("Path of a file to remember instead: text, code (symbols are indexed), PDF (text is extracted), image or audio (kept as a blob; an agent describes or transcribes it through curation jobs)."),
      type: { type: "string", enum: TYPES, description: "What kind of memory this is. Default fact." },
      project_id: str("The Delphi project it belongs to."),
      task_id: str("The Delphi task it is about. Its project is filled in when known."),
      anchors: { type: "array", items: ANCHOR, description: "What this memory is true of. Each is checked on recall." },
      ttl: num("Seconds until it is considered stale."),
    },
  },
  {
    verb: "recall", tool: "memory_recall", positional: ["query"],
    description:
      "Search memory. mode: keyword, vector, graph or hybrid (default hybrid when an embedding provider exists, else keyword). " +
      "The answer says which mode actually ran. Superseded and deleted memories never return; stale ones only with include_stale, flagged with the reason.",
    properties: {
      query: str("What to look for."),
      mode: { type: "string", enum: ["keyword", "vector", "graph", "hybrid"], description: "Search mode." },
      project_id: str("Only this project."),
      task_id: str("Only this task."),
      limit: num("Most results to return. Default 10, at most 100."),
      include_stale: bool("Also return stale memories, flagged. Default false."),
    },
    required: ["query"],
  },
  {
    verb: "improve", tool: "memory_improve", positional: ["item_id", "new_content"],
    description:
      "Correct a memory. Stores the new text as a new item and marks the old one superseded; the old one is never edited and never acted on again.",
    properties: {
      item_id: str("The memory being corrected."),
      new_content: str("What it should say."),
      reason: str("Why it was wrong or out of date."),
    },
    required: ["item_id", "new_content", "reason"],
  },
  {
    verb: "forget", tool: "memory_forget", positional: ["item_id"],
    description:
      "Remove memories for good: the item, its anchors, edges, vectors, search entry, provenance, feedback and any file it alone used. " +
      "Deleting is a person's decision: this needs approved_by_user: true, which you may only set after the person has said to forget it. Prefer memory_improve for a wrong memory.",
    properties: {
      item_id: str("One memory."),
      filter: {
        type: "object",
        description: "Or every memory matching all of: project_id, task_id, type, agent, status, before (a date).",
        properties: { project_id: str(""), task_id: str(""), type: str(""), agent: str(""), status: str(""), before: str("") },
      },
      hard: bool("Remove completely (default true). false only hides it."),
      approved_by_user: bool("Set true only after the person told you to delete this."),
    },
  },
  {
    verb: "verify", tool: "memory_verify", positional: ["item_id"],
    description:
      "Re-check a memory, or every active one in a project, against its anchors. Each comes back fresh, stale (with reasons) or updated (a renamed file found through git). The result is recorded.",
    properties: {
      item_id: str("One memory."),
      project_id: str("Or every memory in this project."),
    },
  },
  {
    verb: "feedback", tool: "memory_feedback", positional: ["item_id", "signal"],
    description: "Say how a recalled memory went: used, helpful, ignored or wrong. Recall ranks on it, and a memory in use does not decay.",
    properties: {
      item_id: str("The memory."),
      signal: { type: "string", enum: ["used", "ignored", "wrong", "helpful"], description: "How it went." },
    },
    required: ["item_id", "signal"],
  },
  {
    verb: "cache-put", tool: "cache_put", positional: ["key", "value"],
    description: "Keep a scratch value for a while (not a memory, not searched). Redacted like memory.",
    properties: {
      key: str("Name."), value: { description: "The value (text or JSON)." },
      ttl: num("Seconds to keep it. Default from delphi.toml; 0 keeps it until cleared."),
      session_id: str("Scope the key to a session. Defaults to yours."),
    },
    required: ["key", "value"],
  },
  {
    verb: "cache-get", tool: "cache_get", positional: ["key"],
    description: "Read a scratch value. found is false when it is missing or expired.",
    properties: { key: str("Name."), session_id: str("The session it was stored under. Defaults to yours.") },
    required: ["key"],
  },
  {
    verb: "cache-clear", tool: "cache_clear", positional: ["key"],
    description: "Remove one scratch value (key), a session's (session_id), or all of them.",
    properties: { key: str("One key."), session_id: str("A session's keys, or the scope of key.") },
  },
  {
    verb: "context", tool: "memory_context", positional: ["task_id"],
    description:
      "Call this first on any task. A short ranked brief of what is known: active memories for the task and its project, stale ones flagged to re-check, and how many curation jobs wait.",
    properties: {
      task_id: str("The Delphi task you are about to work on."),
      project_id: str("Override the task's project."),
      limit: num("Most memories to list. Default 12."),
    },
    required: ["task_id"],
  },
  {
    verb: "curation-next", tool: "curation_next", positional: [],
    description: "Claim the next queued curation job (entity extraction and similar). Returns the job with the JSON shape its answer must take, or job: null.",
    properties: { kinds: { type: "array", items: { type: "string" }, description: "Only these kinds of job." } },
  },
  {
    verb: "curation-submit", tool: "curation_submit", positional: ["job_id", "result"],
    description: "Answer a claimed curation job with JSON in the shape curation_next gave.",
    properties: { job_id: str("The job."), result: { type: "object", description: "The answer, matching output_schema." } },
    required: ["job_id", "result"],
  },
  {
    verb: "curation-status", tool: "curation_status", positional: [],
    description: "How many curation jobs are pending, claimed, done and failed.",
    properties: {},
  },
  {
    verb: "consolidate", tool: "memory_consolidate", positional: [],
    description:
      "Housekeeping, no model needed: fold duplicate memories, decay the unused, re-check every anchor, queue curation for what needs judgment, and tune ranking weights from feedback (bounded, kept in delphi.toml with the previous values). Safe to run any time.",
    properties: {
      dry_run: { type: "boolean", description: "Report what would change and change nothing." },
      revert_tune: { type: "boolean", description: "Restore the ranking weights from before the last tune." },
    },
  },
];

/** The MCP inputSchema for one verb. */
function inputSchema(entry) {
  return { type: "object", properties: entry.properties, ...(entry.required ? { required: entry.required } : {}) };
}

module.exports = { VERBS, inputSchema, TYPES };
