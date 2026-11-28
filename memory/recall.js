// Recall: keyword, vector, graph and hybrid, scored with one formula.
//
//   score = w.semantic * semantic + w.keyword * keyword + w.recency * recency
//         + w.confidence * confidence + w.feedback * feedback
//
// Each term is 0 to 1 and the weights come from delphi.toml (default .55 / .15 /
// .10 / .10 / .10). An item with no usable vector has its semantic weight moved
// onto keyword, so a bank with no embedder ranks by keyword, recency, confidence
// and feedback, and an item embedded later is not unfairly ahead of one that is not.
//
// The mode is a request. The response says which ran (mode_used) and why it
// differed, so an agent is never told "vector" about a keyword result.
//
// Superseded and deleted items never come back. A stale item (marked stale, or
// past its valid_until) only comes back with include_stale, and is flagged.
// Staleness comes from the lifecycle's assess(): anchors, valid_until and decay.

const MODES = ["keyword", "vector", "graph", "hybrid"];
const MAX_LIMIT = 100;
const POOL = 200;
const DAY_MS = 86400000;

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const round = (x) => Math.round(x * 10000) / 10000;

function ftsQuery(query) {
  const tokens = String(query).match(/[\p{L}\p{N}_]+/gu) || [];
  return [...new Set(tokens)].map((t) => `"${t}"`).join(" OR ");
}

/** bm25 per item, scaled so the best hit is 1. */
function keywordScores(store, query) {
  const match = ftsQuery(query);
  const out = new Map();
  if (!match) return out;
  const rows = store.db.prepare(
    "SELECT item_id, bm25(memory_fts) AS rank FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT ?"
  ).all(match, POOL);
  const best = rows.reduce((m, r) => Math.max(m, -r.rank), 0);
  for (const r of rows) out.set(r.item_id, best > 0 ? clamp01(-r.rank / best) : 1);
  return out;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function loadItems(store, ids) {
  const out = [];
  const list = [...ids];
  for (let i = 0; i < list.length; i += 400) {
    const batch = list.slice(i, i + 400);
    out.push(...store.db.prepare(`SELECT * FROM memory_items WHERE id IN (${batch.map(() => "?").join(",")})`).all(...batch));
  }
  return out;
}

function mentionedBy(store, entityIds) {
  const ids = new Set();
  const list = [...entityIds];
  for (let i = 0; i < list.length; i += 400) {
    const batch = list.slice(i, i + 400);
    for (const r of store.db.prepare(`SELECT src FROM memory_edges WHERE rel = 'mentions' AND dst IN (${batch.map(() => "?").join(",")})`).all(...batch)) ids.add(r.src);
  }
  return ids;
}

function entitiesOf(store, itemIds) {
  const ids = new Set();
  const list = [...itemIds];
  for (let i = 0; i < list.length; i += 400) {
    const batch = list.slice(i, i + 400);
    for (const r of store.db.prepare(`SELECT dst FROM memory_edges WHERE rel = 'mentions' AND src IN (${batch.map(() => "?").join(",")})`).all(...batch)) ids.add(r.dst);
  }
  return ids;
}

/** Entities the query names outright: "PROJ-123", "src/db.js", "`openStore`". */
function seedEntities(store, query) {
  const words = String(query).split(/\s+/).map((w) => w.replace(/^[`"'(]+|[`"'),.;:?!]+$/g, "").toLowerCase()).filter(Boolean);
  const names = [...new Set([...words, String(query).trim().toLowerCase()])];
  const ids = new Set();
  for (let i = 0; i < names.length; i += 400) {
    const batch = names.slice(i, i + 400);
    for (const r of store.db.prepare(`SELECT id FROM memory_entities WHERE lower(name) IN (${batch.map(() => "?").join(",")})`).all(...batch)) ids.add(r.id);
  }
  return ids;
}

async function recall(store, cfg, embedder, args, now = Date.now, assess = null) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) throw new Error("query is required");
  const requested = args.mode || (embedder ? "hybrid" : "keyword");
  if (!MODES.includes(requested)) throw new Error(`mode must be one of ${MODES.join(", ")}`);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(args.limit) || 10));
  const includeStale = args.include_stale === true;
  const projectId = args.project_id === undefined || args.project_id === null ? null : String(args.project_id);
  const taskId = args.task_id === undefined || args.task_id === null ? null : String(args.task_id);

  const keyword = keywordScores(store, query);

  // A query vector only counts when there are comparable vectors to compare it to.
  let queryVector = null;
  let vectorNote = null;
  if ((requested === "vector" || requested === "hybrid")) {
    if (!embedder) vectorNote = "no embedding provider is configured";
    else if (!store.vectors.count()) vectorNote = "no vectors are stored yet";
    else {
      try { queryVector = await embedder.embed([query]).then((v) => v[0]); }
      catch { vectorNote = "the embedding provider did not answer"; }
    }
  }
  const semantic = queryVector
    ? new Map(store.vectors.search(queryVector, POOL, { model: embedder.name }).map((h) => [h.itemId, h.score]))
    : new Map();

  let modeUsed = requested;
  let fallback = null;
  let seeds = new Set();
  if (requested === "graph") {
    seeds = seedEntities(store, query);
    if (!seeds.size) { modeUsed = "keyword"; fallback = "no entity named in the query is in the graph"; }
  }
  if (requested === "vector" && !queryVector) { modeUsed = "keyword"; fallback = vectorNote; }

  const candidates = new Set();
  if (modeUsed === "keyword") for (const id of keyword.keys()) candidates.add(id);
  if (modeUsed === "vector") for (const id of semantic.keys()) candidates.add(id);
  if (modeUsed === "graph") for (const id of mentionedBy(store, seeds)) candidates.add(id);
  if (modeUsed === "hybrid") {
    for (const id of keyword.keys()) candidates.add(id);
    for (const id of semantic.keys()) candidates.add(id);
    // One hop: other memories that mention an entity the best hits mention, or
    // that the query names.
    const top = [...candidates].sort((a, b) => (semantic.get(b) ?? 0) + (keyword.get(b) ?? 0) - (semantic.get(a) ?? 0) - (keyword.get(a) ?? 0)).slice(0, 10);
    const hop = new Set([...entitiesOf(store, top), ...seedEntities(store, query)]);
    for (const id of mentionedBy(store, hop)) candidates.add(id);
  }

  const items = loadItems(store, candidates);
  const feedback = new Map();
  for (let i = 0; i < items.length; i += 400) {
    const batch = items.slice(i, i + 400).map((r) => r.id);
    for (const r of store.db.prepare(`SELECT item_id, signal, COUNT(*) AS n FROM memory_feedback WHERE item_id IN (${batch.map(() => "?").join(",")}) GROUP BY item_id, signal`).all(...batch)) {
      const f = feedback.get(r.item_id) || { pos: 0, neg: 0 };
      if (r.signal === "used" || r.signal === "helpful") f.pos += r.n; else f.neg += r.n;
      feedback.set(r.item_id, f);
    }
  }

  const w = cfg.weights;
  const halfLifeMs = cfg.recall.half_life_days * DAY_MS;
  const nowMs = now();
  const results = [];
  const eligible = items.filter((item) =>
    item.status !== "superseded" && item.status !== "deleted" &&
    (projectId === null || item.project_id === projectId) &&
    (taskId === null || item.task_id === taskId));
  // Checked against anchors, expiry and decay as of now, not as of the last verify.
  const verdicts = assess ? await assess(eligible) : new Map();
  for (const item of eligible) {
    const verdict = verdicts.get(item.id);
    const stale = verdict ? verdict.stale : item.status === "stale" ? "marked stale" : null;
    if (stale && !includeStale) continue;

    let sem = null;
    if (queryVector) {
      const v = store.vectors.get(item.id);
      if (v && !v.dirty && v.dims === queryVector.length) sem = clamp01(cosine(v.vector, queryVector));
    }
    const kw = keyword.get(item.id) ?? 0;
    const touched = Math.max(Date.parse(item.created_at) || 0, Date.parse(item.verified_at) || 0);
    const recency = halfLifeMs > 0 ? Math.pow(0.5, Math.max(0, nowMs - touched) / halfLifeMs) : 0;
    const conf = clamp01(verdict ? verdict.confidence : item.confidence ?? 0.7);
    const fb = feedback.get(item.id);
    const fbScore = fb ? (fb.pos + 1) / (fb.pos + fb.neg + 2) : 0.5;

    const wSem = sem === null ? 0 : w.semantic;
    const wKw = w.keyword + (sem === null ? w.semantic : 0);
    const score = wSem * (sem ?? 0) + wKw * kw + w.recency * recency + w.confidence * conf + w.feedback * fbScore;
    results.push({
      id: item.id, type: item.type, modality: item.modality, content: item.content,
      score: round(score),
      status: stale ? "stale" : "active",
      staleness_reason: stale,
      project_id: item.project_id, task_id: item.task_id, agent: item.agent,
      confidence: item.confidence, created_at: item.created_at, verified_at: item.verified_at, valid_until: item.valid_until,
      blob_sha: item.blob_sha,
      blob_path: item.blob_sha && store.hasBlob(item.blob_sha) ? store.blobPath(item.blob_sha) : null,
      scores: { semantic: sem === null ? null : round(sem), keyword: round(kw), recency: round(recency), confidence: round(conf), feedback: round(fbScore) },
    });
  }
  results.sort((a, b) => b.score - a.score || (b.created_at > a.created_at ? 1 : -1));

  return {
    query,
    mode_requested: requested,
    mode_used: modeUsed,
    vector_used: !!queryVector && modeUsed !== "keyword" && modeUsed !== "graph",
    fallback_reason: fallback || (requested === "hybrid" && !queryVector ? `${vectorNote}; ranked by keyword and graph only` : null),
    include_stale: includeStale,
    count: Math.min(results.length, limit),
    items: results.slice(0, limit),
  };
}

module.exports = { recall, MODES };
