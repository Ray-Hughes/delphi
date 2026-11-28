// Entity extraction with no model: the things in a memory that have a shape.
//
// Tickets (PROJ-123), pull requests (#123), file paths, and code symbols written
// in backticks or as CamelCase / snake_case identifiers with a call or member
// access. It is deliberately modest; the richer pass (people, concepts, relations)
// is an extract_entities curation job the agent does later, queued by the bank.

const FILE_EXT = "js|jsx|ts|tsx|mjs|cjs|py|cs|java|go|rs|rb|php|c|h|cpp|hpp|sql|json|yml|yaml|toml|md|html|css|sh|ps1|xml|csproj|sln";

const RULES = [
  ["ticket", /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g, (m) => m[0]],
  ["pr", /(?:^|[\s(])#(\d{1,6})\b/g, (m) => `#${m[1]}`],
  ["file", new RegExp(`(?:^|[\\s("'\`])((?:[\\w.-]+[/\\\\])*[\\w.-]+\\.(?:${FILE_EXT}))(?=$|[\\s)"'\`,;:.])`, "gi"), (m) => m[1].replace(/\\/g, "/")],
  ["symbol", /`([A-Za-z_][\w.]*(?:\(\))?)`/g, (m) => m[1].replace(/\(\)$/, "")],
];

/** @returns {{kind: string, name: string}[]} unique, in order of first appearance */
function extractEntities(text) {
  const seen = new Set();
  const out = [];
  for (const [kind, re, pick] of RULES) {
    re.lastIndex = 0;
    for (const m of String(text).matchAll(re)) {
      const name = pick(m);
      const key = `${kind}\0${name.toLowerCase()}`;
      // A backticked file name is a file, not also a symbol.
      if (kind === "symbol" && seen.has(`file\0${name.toLowerCase()}`)) continue;
      if (!seen.has(key)) { seen.add(key); out.push({ kind, name }); }
    }
  }
  return out;
}

const entityId = (kind, name, projectId) =>
  "ent_" + require("crypto").createHash("sha1").update(`${kind}\0${name.toLowerCase()}\0${projectId ?? ""}`).digest("hex").slice(0, 16);

/** Records the entity (once) and a mentions edge from the item to it (once). */
function linkEntity(store, itemId, projectId, entity, createdAt) {
  const id = entityId(entity.kind, entity.name, projectId);
  store.db.prepare("INSERT OR IGNORE INTO memory_entities (id, name, kind, project_id) VALUES (?, ?, ?, ?)")
    .run(id, entity.name, entity.kind, projectId);
  const has = store.db.prepare("SELECT 1 FROM memory_edges WHERE src = ? AND dst = ? AND rel = 'mentions'").get(itemId, id);
  if (!has) store.db.prepare("INSERT INTO memory_edges (src, dst, rel, created_at) VALUES (?, ?, 'mentions', ?)").run(itemId, id, createdAt);
  return id;
}

module.exports = { extractEntities, entityId, linkEntity };
