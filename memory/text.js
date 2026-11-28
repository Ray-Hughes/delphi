// Splitting long text into memory-sized pieces, and the offline embedder.
//
// Chunks follow paragraph breaks, so a convention and its example stay together,
// and only a paragraph longer than the limit is cut, at a sentence end or a space.
// Short text is one chunk, which is almost every memory an agent writes.

const MAX_CHUNK = 1200;

function chunk(text, max = MAX_CHUNK) {
  const body = String(text).replace(/\r\n/g, "\n").trim();
  if (body.length <= max) return body ? [body] : [];
  const pieces = [];
  for (const para of body.split(/\n{2,}/)) {
    let rest = para.trim();
    while (rest.length > max) {
      let cut = Math.max(rest.lastIndexOf(". ", max), rest.lastIndexOf("\n", max));
      if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
      if (cut < max / 2) cut = max;
      pieces.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) pieces.push(rest);
  }
  const out = [];
  for (const piece of pieces) {
    const last = out.length - 1;
    if (last >= 0 && out[last].length + piece.length + 2 <= max) out[last] += `\n\n${piece}`;
    else out.push(piece);
  }
  return out;
}

// --- embedders --------------------------------------------------------------

/**
 * An embedder is { name, dims, embed(texts: string[]) -> Promise<Float32Array[]> }.
 * The default is none: no vectors, keyword search only, nothing loaded and nothing
 * sent anywhere. A provider is only ever used because delphi.toml names it or the
 * caller passes one in; this module makes no network call of its own.
 *
 * `lexical` is the one built-in. It is a hashed bag of words, so it matches
 * words and not meaning, but it needs no model and exercises the whole vector
 * path (dedupe, vector and hybrid recall) on a machine where no model may run.
 */
const LEXICAL_DIMS = 256;

function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}

function lexicalVector(text) {
  const v = new Float32Array(LEXICAL_DIMS);
  for (const token of String(text).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || []) {
    v[fnv1a(token) % LEXICAL_DIMS] += 1;
  }
  return v;
}

const lexicalEmbedder = {
  name: "lexical",
  dims: LEXICAL_DIMS,
  async embed(texts) { return texts.map(lexicalVector); },
};

/** The embedder delphi.toml names, or null for none. */
function embedderFor(cfg) {
  const provider = cfg.embedding.provider;
  if (provider === "lexical") return lexicalEmbedder;
  if (provider === "none") return null;
  throw new Error(`embedding provider "${provider}" is not built in; pass an embedder to openMemoryBank`);
}

module.exports = { chunk, MAX_CHUNK, lexicalEmbedder, lexicalVector, embedderFor };
