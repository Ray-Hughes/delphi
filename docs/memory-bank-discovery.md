# Memory bank: Phase 0 discovery

Branch `memory-bank`. Scope: where memory is written today, what exists to migrate,
which SQLite library is in use, and whether sqlite-vec can be loaded. Written
against the build plan in `Delphi Memory Bank Build Plan.md`.

## Stack

- Electron 43 (Node 24, `node:sqlite`, SQLite 3.53 with FTS5). No npm runtime
  dependencies at all; `devDependencies` are electron and electron-builder only.
- Tests: `npm test` runs `tools/test_all.js`, which finds `tools/*_test.js`. Each
  is a script with a hand-rolled `check()`; the default runtime is Electron's
  binary with `ELECTRON_RUN_AS_NODE=1`.
- MCP: `agent/mcp_server.js`, hand-written JSON-RPC 2.0 over stdio, no SDK. It
  uses `node:sqlite` when the launching Node has it and otherwise shells out to
  the `sqlite3` binary. The `delphi` CLI (`bin/delphi`) drives that server.
- Shared-module rule (CLAUDE.md): a module both the app and the server need must
  load under a plain Node and be listed in `files` (electron-builder.config.js)
  and `OUTSIDE_TOO` (tools/after-pack.js).

## Where memory is written today

The tracker's only durable, human-curated memory is the `notes` table (kinds
`note`, `decision`, `gotcha`, `reference`, `contact`; optional `pinned`). It has
four writers:

| Writer | Where |
| --- | --- |
| The window, through `db.addNote` | `db.js` (~1639) |
| Agents, the `add_note` tool | `agent/mcp_server.js` (~1828) |
| Promoting a Sheet entry to a note | `sheet/store.js` (~479) |
| Copying a note to another project | `items/store.js` (~726) |

Everything else that looks like memory is either derived or is working state:

| Thing | Verdict |
| --- | --- |
| `entities`, `edges` (`oracle.sql`, built by `oracle.js`) | Derived from notes, tasks, projects and repos, dropped and rebuilt by the Oracle. Not a source of truth; not migrated. The new `memory_entities` and `memory_edges` are a separate, per-bundle graph |
| `embeddings` (`embeddings.js`, `oracle.sql`) | Derived. Ollama when running, otherwise a 384-dim lexical hash vector. Not migrated; re-embedded by Phase 2 |
| `agent/recall.js` | Read only: RRF over phrase, BM25, cosine and graph for the existing `search` / `oracle_ask` tools. Writes nothing. Phase 2 recall is a separate path (the plan's scoring formula) |
| `vault.js` | One-way markdown mirror of notes, pads and Sheets. Writes files, no memory of its own |
| `scratchpads` | Working documents whose checkboxes become tasks. Not facts; not migrated |
| `comments` (Sheets) | A task's discussion. The promoted entries and decisions are the "ledger". See open questions |
| `notes_fts`, `pads_fts` | Search indexes over the above |

## Records to migrate

Migrated: every row of `notes`. Mapping:

| notes | memory_items |
| --- | --- |
| `title` + blank line + `body` (title alone if body empty) | `content` |
| `kind = decision` | `type = decision` |
| any other kind | `type = fact` (the kind survives in provenance as `legacy:note:<kind>`) |
| `pinned` | `confidence` 0.9, else 0.7 |
| `project_id` | `project_id` as text |
| `created_at` (UTC `YYYY-MM-DD HH:MM:SS`) | `created_at` ISO 8601 |
| none | `agent = 'legacy'`, `status = 'active'`, `modality = 'text'`, `task_id` null, `verified_at` null |

Each imported item gets a provenance row (`source = legacy:note:<kind>`,
`source_ref = <notes.id>`), which is also what makes the import idempotent.

The developer database at `%APPDATA%\Delphi\delphi.db` was inspected read only:
it has 0 notes, 0 pads, 0 comments, 0 entities and 0 embeddings, so there is
nothing to migrate on this machine. The import is exercised against a fixture
built from `schema.sql` in `tools/memory_store_test.js`.

## SQLite and sqlite-vec

- Library: built-in `node:sqlite` (`DatabaseSync`). No better-sqlite3.
- sqlite-vec is **not feasible** to load today:
  - It is not installed, and adding it means a new npm dependency plus a native
    `vec0.dll` / `.dylib` per platform and architecture, which the plan's own
    "no new stack" and the repo's zero-runtime-dependency stance rule out for now.
  - `node:sqlite` only allows extensions if the database is opened with
    `allowExtension: true` and `enableLoadExtension(true)` is then called. By
    default it refuses ("extension loading was disabled at database creation").
    Loading would also need the DLL unpacked outside `app.asar`, and on the VA
    protected profile an unsigned native library is a policy question of its own.
  - The server's `sqlite3` binary route cannot be assumed to have it either.
- Decision: vectors are float32 BLOBs in a `memory_vectors` table behind a
  `VectorIndex` interface (`TableVectorIndex` in `memory/store.js`), scored by
  cosine in JS. The same method set can be implemented over sqlite-vec or LanceDB
  later without touching callers. A linear scan is fine at the plan's 10,000-item
  benchmark but should be measured in Phase 9.

## Collisions to avoid

The tracker's `delphi.db` already has `meta`, `entities`, `edges`, `embeddings`
and `audit`. The plan's `meta` and the bundle's own `delphi.db` would collide
with them if the memory tables lived in the tracker database. So the bank is its
own database in its own bundle folder (`<data dir>/memory/` by default, or
`DELPHI_MEMORY_DIR`), which is also what makes "copy the folder, move the
memories" true without carrying every task and note.
