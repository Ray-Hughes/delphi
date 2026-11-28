# Memory bank

A local, shared memory for AI agents. Claude, Copilot in VS Code and Copilot in
Visual Studio read and write the same bundle through the Delphi MCP server. Nothing
leaves the machine: there are no network calls, and no model is needed.

## Install without admin

Install Delphi per user (it goes to `%LOCALAPPDATA%\Programs\Delphi`). Nothing in the
memory bank needs elevation. Setup writes only to your user profile and the bundle
folder. The memory tools need Node's built in `node:sqlite`, which the packaged app
and the checkout both provide.

## Set up

### Copilot in VS Code and Visual Studio

Tell the agent: **find Delphi and set it up**. It runs the three commands below.

```
delphi setup questions --json     # the question list, VA network question first
delphi setup apply answers.json   # writes everything, safe to repeat
delphi doctor                     # checks and repairs
```

Setup writes `delphi.toml` in the bundle, registers the `delphi` MCP server in the VS
Code user `mcp.json`, in `.vscode/mcp.json` when you are in a repo, and in
`%USERPROFILE%\.mcp.json` for Visual Studio. Existing JSON is merged (only the `delphi`
entry changes), the original is backed up first, and comments in the file are dropped
on rewrite, which the backup note and doctor output say. A marked, versioned section
is added to `.github/copilot-instructions.md`, and a Delphi Curator agent file when you
choose the curator subagent. Text outside the markers is never edited.

### Claude

`delphi setup apply answers.json --agent claude` adds the MCP entry to `~/.claude.json`
and a marked section to `~/.claude/CLAUDE.md`.

Doctor checks the bundle, each registration separately (starting the registered server
and calling it), the search and curation modes, a test remember and recall, and
encryption status (best effort, no admin).

## Profiles

- `standard`: redacts secrets, hostnames and IPs by level; audit optional.
- `va_protected` (default for the VA network answer): blocks SSNs, claim and file
  numbers, ICNs, EDIPIs and dates of birth with a refusal that names the rule and never
  echoes content. Redacts internal hosts and URLs. Audit is always on. `url_etag`
  anchors are refused. Keyword search only unless you opt in to an embedding provider.

The profile and redaction level change only with `delphi mem profile` and
`delphi mem redaction`. No MCP tool can change them.

## Curation modes

`curator_subagent` (an agent processes `curation_next` / `curation_submit` jobs),
`inline` (the working agent does them), or `none`. Every job kind
(`extract_entities`, `summarize_session`, `merge_duplicates`, `verify_stale`,
`consolidate`, plus describe and transcribe for media) has a strict output schema, and
a bad result is rejected with a clear error. `delphi mem consolidate` does housekeeping
with no model. There is no scheduler: it runs when `memory_context` reports a due job or
when you run the command.

## CLI reference

All output is JSON.

| Command | Purpose |
| --- | --- |
| `delphi mem remember\|recall\|improve\|forget\|verify\|feedback\|context` | The core tools, same arguments as MCP |
| `delphi mem cache-put\|cache-get\|cache-clear` | Session cache with TTL |
| `delphi mem curation-next\|curation-submit\|curation-status` | Curation queue |
| `delphi mem consolidate` | Merge duplicates, decay the unused, re-check anchors, tune weights |
| `delphi mem footprint record\|list\|verify\|walk\|forget` | Footprints (see below); `record` takes `--step kind:target` repeatedly; `forget` needs `--yes` |
| `delphi activate <project>` | The fast project brief, printed as text (`--detail full` for JSON, `--budget <tokens>`) |
| `delphi mem profile`, `delphi mem redaction` | Change profile or level (CLI only) |
| `delphi setup status\|questions\|apply` | Configure |
| `delphi doctor` | Check and repair |
| `delphi audit verify\|show\|export\|rollup` | Audit log |
| `delphi bundle export\|import` | Sharing |

## Footprints and activation

A footprint is a path taken before: a title, goal, ordered steps and anchors (file
hashes, the git commit, a lockfile, a task status) fingerprinted when it was recorded.
Paths wear. `worn_score` runs 0 to 1 and combines walk count and success rate, recency
decay (half-life 60 days, set `[footprints] half_life_days` in `delphi.toml`) and anchor
drift (each changed anchor costs 40 percent). Status is `new`, `worn`, `faded` or
`overgrown`. `footprint_verify` re-checks the anchors and answers `walk`,
`re-walk with checks` or `new trek`. `footprint_walk` records an outcome and only
re-baselines the fingerprints when told to. `memory_consolidate` sweeps wear; it never
deletes. Text is redacted like memories, and the VA profile refuses protected data.
Record, walk and forget write audit rows (ids and counts, never text).

`project_activate` (or `delphi activate <project>`) is the first call on any task. It
reads the tracker and the bank once and returns a brief inside a token budget
(default 900). Run `node tools/memory_footprints_bench.js` to time it on 10k memories.

`memory_forget` over MCP needs `approved_by_user: true`, and so does `footprint_forget`.

Ranking weights tuned from feedback are written to `tuning.json` in the bundle (the
previous weights are kept; `revert_tune` restores them). `delphi.toml` is never
rewritten by the server.

## Sharing bundles

`delphi bundle export --project <id> --out file.delphi` writes a single file (a small
self-written archive using `node:zlib`) with a manifest of SHA-256 checksums, embedding
model and dimension, and `origin`. Cache, feedback, pending jobs and private items are
excluded, and strict redaction is re-run. `delphi bundle import file.delphi` verifies
checksums, merges by id with dedupe, refuses non-VA origin under the VA profile, and
warns when importing work origin elsewhere.

## Audit

The `memory_audit` table is a hash chain (each row hashes its fields plus the previous
hash). Triggers block UPDATE and DELETE except during the sanctioned retention roll-up
(365 days VA, 90 days standard), which leaves a summary row so the chain still
verifies. It records actions, agent, IDE, item and project ids, and never content.
`delphi audit verify` names the first broken row. Recall and context logging is off by
default (`[audit] recall = true`). Export is `delphi audit export --format jsonl|csv
--from --to`. The roll-up summary is a SHA-256, not a keyed signature.

## Limits

- Vectors are table backed (sqlite-vec cannot be loaded here); the default embedder is
  a lexical built in, no embedding provider is on by default.
- Only exact git renames are auto repointed; `url_etag` has no resolver.
- The PDF extractor handles text based PDFs only (no scans, encryption, CMaps or object
  streams); failures become curation jobs. Image embeddings are an unimplemented hook.
- Benchmark (`node tools/memory_bench.js`, 10,000 items): keyword p50 4 ms, p95 6 ms;
  hybrid p50 78 ms, p95 102 ms. Target is under 200 ms.

## The Memory page

When the bank exists, the Memory item in the sidebar opens a console over it
(`memory-ui.js` in the window, `memory/console.js` behind IPC). Tabs: Overview
(counts, profile, policy, health), Items (search, filters, detail drawer with
anchors, provenance, feedback, edges and version history; verify, improve, pin,
confidence and expiry edits, bulk actions), Graph, Processes (curation queue,
consolidation, cache, staleness sweep, tuning revert), Audit (chain verify,
export, no content), Footprints (each path with its wear and status; Is it safe?,
Record a walk and Forget) and Super-admin.

The window acts as the actor `window`. Forgetting needs `approved_by_user`
from a confirm dialog, and profile and redaction changes pass the exact phrases
`memory/admin.js` requires; the renderer cannot supply a bank, a path or skip
either. Pins are kept in the `pinned` meta key and exempt an item from decay.
