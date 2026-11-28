// Ranking-weight tuning from the feedback log. No model, no learning library:
// it nudges two of the five recall weights by a small step in the direction the
// feedback points, and writes the result to delphi.toml.
//
// What it looks at: do memories agents marked used or helpful tend to be newer
// and more confident than the ones marked wrong or ignored? If so, recency and
// confidence deserve a little more weight, and if not, a little less.
//
// Bounded: each factor moves at most max_step per run and never leaves
// [0.5x, 2x] of its default; the weights are renormalized to sum to 1 by moving
// semantic and keyword. Reversible: the weights before a change are kept in
// [weights_previous], and revert restores them.

const fs = require("fs");
const { DEFAULTS, parseToml, stringifyToml } = require("./config");
const { POSITIVE, NEGATIVE } = require("./feedback");

const DAY_MS = 86400000;
const KEYS = ["semantic", "keyword", "recency", "confidence", "feedback"];
const round4 = (x) => Math.round(x * 10000) / 10000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function readRaw(file) {
  try { return parseToml(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

function writeRaw(file, raw) {
  fs.writeFileSync(file, stringifyToml(raw));
}

function samples(store, cfg, nowMs) {
  const half = cfg.recall.half_life_days * DAY_MS;
  const pos = [];
  const neg = [];
  const rows = store.db.prepare(
    `SELECT f.signal, i.created_at, i.verified_at, i.confidence FROM memory_feedback f
       JOIN memory_items i ON i.id = f.item_id ORDER BY f.at DESC LIMIT 5000`
  ).all();
  for (const r of rows) {
    const touched = Math.max(Date.parse(r.created_at) || 0, Date.parse(r.verified_at) || 0);
    const recency = half > 0 ? Math.pow(0.5, Math.max(0, nowMs - touched) / half) : 0;
    const s = { recency, confidence: r.confidence ?? 0.7 };
    if (POSITIVE[r.signal]) pos.push(s);
    else if (NEGATIVE[r.signal]) neg.push(s);
  }
  return { pos, neg };
}

function proposal(weights, pos, neg, tune) {
  const next = { ...weights };
  const moves = {};
  for (const key of ["recency", "confidence"]) {
    const gap = mean(pos.map((s) => s[key])) - mean(neg.map((s) => s[key]));
    if (Math.abs(gap) < 0.05) continue;
    const lo = DEFAULTS.weights[key] * 0.5;
    const hi = DEFAULTS.weights[key] * 2;
    const step = Math.sign(gap) * Math.min(tune.max_step, Math.abs(gap) * 0.1);
    next[key] = clamp(weights[key] + step, lo, hi);
    moves[key] = round4(next[key] - weights[key]);
  }
  // Semantic and keyword absorb the difference, keeping their default ratio.
  const rest = 1 - next.recency - next.confidence - next.feedback;
  const ratio = DEFAULTS.weights.semantic / (DEFAULTS.weights.semantic + DEFAULTS.weights.keyword);
  next.semantic = clamp(rest * ratio, DEFAULTS.weights.semantic * 0.5, DEFAULTS.weights.semantic * 2);
  next.keyword = clamp(rest - next.semantic, DEFAULTS.weights.keyword * 0.5, DEFAULTS.weights.keyword * 2);
  for (const k of KEYS) next[k] = round4(next[k]);
  next.semantic = round4(next.semantic + (1 - KEYS.reduce((a, k) => a + next[k], 0)));
  return { next, moves };
}

function tuneWeights({ store, cfg, file, now = Date.now, dryRun = false }) {
  const tune = cfg.tune;
  if (!tune.enabled) return { tuned: false, reason: "tune.enabled is false" };
  const { pos, neg } = samples(store, cfg, now());
  if (pos.length < tune.min_positive || neg.length < tune.min_negative) {
    return { tuned: false, reason: `needs at least ${tune.min_positive} positive and ${tune.min_negative} negative signals, has ${pos.length} and ${neg.length}` };
  }
  const { next, moves } = proposal(cfg.weights, pos, neg, tune);
  if (!Object.keys(moves).length || KEYS.every((k) => next[k] === cfg.weights[k])) return { tuned: false, reason: "the feedback does not point anywhere yet", samples: { positive: pos.length, negative: neg.length } };
  if (!dryRun) {
    const raw = readRaw(file);
    raw.weights_previous = { ...cfg.weights };
    raw.weights = next;
    raw.tune = { ...(raw.tune || {}), last_at: new Date(now()).toISOString(), positive: pos.length, negative: neg.length };
    writeRaw(file, raw);
  }
  return { tuned: !dryRun, weights: next, previous: { ...cfg.weights }, moves, samples: { positive: pos.length, negative: neg.length } };
}

function revertTune({ file, now = Date.now }) {
  const raw = readRaw(file);
  if (!raw.weights_previous) return { reverted: false, reason: "no previous weights are recorded" };
  const restored = raw.weights_previous;
  const replaced = raw.weights;
  raw.weights = restored;
  delete raw.weights_previous;
  raw.tune = { ...(raw.tune || {}), reverted_at: new Date(now()).toISOString() };
  writeRaw(file, raw);
  return { reverted: true, weights: restored, replaced };
}

module.exports = { tuneWeights, revertTune };
