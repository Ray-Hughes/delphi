// Feedback signals as one number, shared by recall and the context brief.
//
// helpful and used count for an item, ignored counts a little against it and
// wrong counts heavily: one wrong outweighs a used, so a memory an agent said was
// false drops below an equal one nobody has judged. The result is smoothed toward
// 0.5 so a single signal cannot pin an item to either end.

const POSITIVE = { helpful: 2, used: 1 };
const NEGATIVE = { ignored: 0.5, wrong: 3 };

function loadFeedback(store, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400);
    const rows = store.db.prepare(`SELECT item_id, signal, COUNT(*) AS n FROM memory_feedback WHERE item_id IN (${batch.map(() => "?").join(",")}) GROUP BY item_id, signal`).all(...batch);
    for (const r of rows) {
      const f = out.get(r.item_id) || { pos: 0, neg: 0 };
      f.pos += (POSITIVE[r.signal] || 0) * r.n;
      f.neg += (NEGATIVE[r.signal] || 0) * r.n;
      out.set(r.item_id, f);
    }
  }
  return out;
}

const feedbackScore = (fb) => (fb ? (fb.pos + 1) / (fb.pos + fb.neg + 2) : 0.5);

module.exports = { loadFeedback, feedbackScore, POSITIVE, NEGATIVE };
