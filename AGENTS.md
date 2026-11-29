# Working with agents

Vesra is a small MCP server over a SQLite file. Any agent that speaks MCP can read
and write it, so two agents working on the same codebase share one memory instead of
each keeping its own. Neither agent talks to the other. They both talk to this.

For how to work on vesra itself, see `CLAUDE.md`.

## Tools

`tools/list` offers 67 tools with every built-in extension on, as `vesra doctor` reports.
A built-in that is switched off (see Extensions below) takes its tools out of the list, and
a tool an installed extension adds is appended to it. Older names such as `lock_acquire`,
`oracle_entities`, `sheet_promote` and `workbench_status` still answer a call but are no
longer listed: use `lock`, `sheet_update` with `promote`, and `workbench_list` for the
first, third and fourth.

| Tool | What it does |
| --- | --- |
| `list_projects` | Every project with open task counts. Call first to find a `project_id` |
| `list_project_repos` | The folders attached to each project (repos, workspace folders, legacy path), primary first, `exists: false` for one that is gone. Optional `project` (id or key) |
| `add_project` | Create a project when work fits none of the existing ones |
| `list_tasks` | Tasks, optionally filtered by project or status. A `project_id` that does not exist is refused, not answered with an empty list |
| `add_task` | Create a task |
| `update_task` | Change status, priority or detail. Moving it to another project only for a task you filed in the last day; see Moving work between projects |
| `add_note` | Store a decision, gotcha or reference against a project |
| `list_scratchpads` | The working documents in a project. Call before writing one |
| `read_scratchpad` | One pad in full: what the last session was in the middle of |
| `write_scratchpad` | Write the working document. Checkbox lines in it become tasks |
| `append_scratchpad` | Add to the end of a pad without reading it first |
| `patch_scratchpad` | Replace one section, found by its heading |
| `list_agents` | The other agents on this machine that work can be handed to |
| `handoff_send` | Hand a piece of work to another agent. You are woken with the reply |
| `handoff_status` | What has been handed to and from you, and the replies |
| `run_status` | One job: its state, who asked and approved it, its Workbench, tokens, and the reply |
| `run_list` | Jobs, newest first, by project, state, or only yours (`mine`). No tool approves one |
| `lock` | Take a lease on a file, a branch, a migration, so two agents do not collide. `action` is `take` (the default), `release` or `status` |
| `timer_set` | Ask to be given a turn later, instead of waiting in a loop |
| `whoami` | Which database you are on, who your writes are attributed to, and whether an app is dispatching |
| `search` | Tasks and notes by words, best first, one line each |
| `get_note` | Notes in full by id, after `search`, `oracle_ask` or `oracle_context` |
| `oracle_context` | Everything connected to a ticket, service, repo, file or concept |
| `oracle_ask` | Meaning and connections together. The main way to ask what we know |
| `recent_activity` | What changed lately and which agent changed it |
| `flag_item` | Say an item may be in the wrong project, where it belongs and why. Changes nothing |
| `propose_move` | Propose one to three moves, copies or associations for an item. Never applies them |
| `list_flags` | Flags on possibly misfiled items, each with its proposal in a line |
| `get_task` | One task in full: detail, subtasks, discussion, every status it has been through |
| `add_comment` | Leave your reasoning on a task, for whoever picks it up next |
| `queue_status` | What is waiting for an agent and what other agents are holding |
| `queue_next` | Claim the next piece of work and get everything needed to do it |
| `queue_complete` | Finish a claimed task with a summary |
| `queue_release` | Give a claimed task back, with a reason |
| `queue_extend` | Push your lease out because you are still working |
| `sheet_read` | A task's Sheet: the tail, the ledger, or all of it. Pass the cursor back to poll |
| `sheet_get` | One entry by its id, with its task id |
| `sheet_append` | Write on a task's Sheet: `say` a finding, `note` something done, record a `run` |
| `sheet_update` | Finish a run entry with its result, or edit an entry, or put it in the ledger (`promote`) |
| `sheet_file` | Turn an entry into a project note, so other tasks find it too |
| `sheet_ask` | Ask a question with two to four answers, when someone has to choose |
| `sheet_decide` | Answer one. The decision goes into the ledger by itself |
| `sheet_resolve` | Find a task from an id, legacy id or ref, and the folder its commands run in |
| `workbench_start` | Give a task its own folder and branch, and get the path to work in |
| `workbench_finish` | Put a Workbench away once its work is committed and pushed |
| `workbench_list` | The live Workbenches, with their status in words |
| `memory_remember` | Store a durable fact, decision or convention (text, optional anchors to a file, commit, lockfile, task status). Secrets are redacted; protected data is refused |
| `memory_recall` | Find memories by `keyword`, `vector`, `graph` or `hybrid`; the answer says the mode actually used. Stale ones only with `include_stale` |
| `memory_improve` | Replace a memory with a corrected one. The old one is superseded and never acted on |
| `memory_forget` | Delete a memory or a filtered set for good. Needs `approved_by_user: true`, so ask the person first |
| `memory_verify` | Re-check a memory or a project's: fresh, stale or updated (a renamed file git can follow is repointed) |
| `memory_feedback` | Say whether a recalled memory was helpful, used, wrong or outdated |
| `memory_context` | A ranked brief for a task: verified memories, stale ones flagged, and pending curation jobs |
| `cache_put` / `cache_get` / `cache_clear` | Short-lived scratch values for this session. Not memory, never searched |
| `curation_next` / `curation_submit` / `curation_status` | Claim a queued job, submit its strict-schema result, see the counts. Kinds: `extract_entities`, `summarize_session`, `merge_duplicates`, `verify_stale`, `consolidate`, `describe_image`, `transcribe_audio`, `extract_pdf_text`. A result that does not fit is rejected with the field at fault and the job stays yours to retry |
| `memory_consolidate` | Housekeeping with no model: fold duplicates, decay the unused, re-check every anchor, queue jobs, tune ranking weights from feedback (bounded; `revert_tune` undoes it). `memory_context` queues a `consolidate` job when it is due. Also sweeps footprint wear |
| `project_activate` | Call first on any task. One compact brief for a project, name or task id: open tasks (doing and blocked first), decisions and gotchas, memories (stale flagged), footprints already verified, curation jobs, locks and workbenches, and a suggested next step. Text within a token budget; `detail: "full"` for JSON. Shell: `vesra activate <project>` |
| `footprint_record` | Record a route through finished multi-step work: title, goal, ordered steps (`read_file`, `edit_file`, `run_command`, `query`, `decision`, `tool_call`), anchors fingerprinted now, outcome |
| `footprint_list` | Footprints for a project or status (`new`, `worn`, `faded`, `overgrown`) with `worn_score` |
| `footprint_verify` | Check a footprint is still safe: `{safe, reasons, drifted_anchors, suggestion}` where suggestion is `walk`, `re-walk with checks` or `new trek`. Verify before reusing one |
| `footprint_walk` | Record that you walked it, with `outcome` (`success`, `partial`, `failed`) and notes; `rebaseline: true` accepts the changed anchors |
| `footprint_forget` | Delete a footprint for good. Needs `approved_by_user: true`, so ask the person first |

The memory tools have the same arguments from the shell: `vesra mem <verb>`
(`remember`, `recall`, `improve`, `forget`, `verify`, `feedback`, `context`,
`cache-put`, `cache-get`, `cache-clear`, `curation-next`, `curation-submit`,
`curation-status`, `consolidate`), with JSON out. Writes are attributed to `VESRA_ACTOR`. The
network profile and the redaction level change with `vesra mem profile` and
`vesra mem redaction` only, never through a tool. `vesra audit` and
`vesra bundle` are CLI only (no MCP tools), and tuned ranking weights live in the
bundle's `tuning.json`, never in `vesra.toml`. See `docs/memory-bank.md`.

### Setting the memory bank up

`vesra setup questions --json` lists the questions (the VA network one first) with
options and a recommended answer each. Put the answers in a JSON file keyed by
`key` and run `vesra setup apply answers.json` (`--agent claude` for only Claude
Code, `--dry-run` to preview). `vesra setup status --json` shows what exists and
what needs repair. Vesra writes `vesra.toml` in the bundle, registers its server
in VS Code (user level, plus `.vscode/mcp.json` in a repo) and in Visual Studio
(`~/.mcp.json`) every time, and adds a marked, versioned section to
`.github/copilot-instructions.md` (and a Vesra Curator agent when that is chosen).
It only adds or updates its own `vesra` entry and marked sections, backs up a file
before changing it, and is safe to re-run. `vesra doctor` checks each IDE's
registration separately, runs a test remember and recall, and repairs; add `--check`
to only report.

There is no tool to discard a Workbench, on purpose. See Safety.

### Extensions

Vesra's features are extensions. Eight ship inside the app (`tasks`, `memory`,
`worktrees`, `agent`, `github`, `planner`, `audit`, `text-layer`), and more can be
installed from a library or a local `.tgz`. Only `tasks` is core and cannot be turned
off; on a new install the rest start off. Turning one off removes its tools from
`tools/list` and a call to one is refused with how to turn it on
(`vesra ext enable <id>`). `vesra ext list|search|install|enable|disable|update|rollback|remove|library`
manages them, and an installed extension's tools are added to the list and run in its
own process. The manifest, the `ctx` API, permissions and the installer are in
`docs/extensions.md`.

### Footprints

A footprint is a recorded route through finished work, with anchors that go stale as the
code moves. Call `footprint_verify` before following one, `footprint_walk` after, and
`footprint_record` when you finish a multi-step job worth repeating. Shell:
`vesra mem footprint record|list|verify|walk|forget`. The Memory page of the app has a
Footprints tab. See `docs/memory-bank.md`.

### Memory is brief unless you ask

`search`, `oracle_ask` and `oracle_context` answer compactly by default: an id, a
title and a line each, inside a token budget (`budget`, 1500 by default), so consulting
memory costs a fraction of what reading it in full does. `get_task` gives the Sheet as
text rather than every entry as JSON. Read what you need with `get_note` or
`get_task`, or pass `detail: "full"` for whole bodies, which is what these tools
returned before.

Every write is attributed. Set `VESRA_ACTOR` in the server's environment to name the
agent, and its changes appear in the History tab labelled with that name. Give each
agent a different one. That is the only thing making History useful when more than one
is working.

## Which database it writes to

The database is in the per-user data directory
(`~/Library/Application Support/Vesra` on macOS, `%APPDATA%\Vesra` on Windows,
`$XDG_CONFIG_HOME/Vesra` otherwise), for the installed app and for a checkout alike.
`agent/locate.js` decides it, and the app, this server and the `vesra` command all
use it, so they cannot disagree. A checkout's own `vesra.db` is never opened; if one
exists the server says so once on stderr, which your client keeps in its MCP log.

Set `VESRA_DB` to a file or `VESRA_DATA_DIR` to a folder to use somewhere else.
Call the `whoami` tool to see which database a session is on (path and id), who its
writes are attributed to, and whether a Vesra app is running to dispatch handoffs.
`vesra doctor` prints the same and checks the Claude Code, Codex and Copilot configs.

A server the app launches is also given `VESRA_DB_ID`, and refuses to start if the
file it opens is a different database, so an agent Vesra starts cannot write to the
wrong one.

## Renamed from Delphi

Vesra was called Delphi before 2.0. The MCP server is now named `vesra`, so its tools
appear as `mcp__vesra__*`; an editor entry still named `delphi` keeps working until you
run `vesra setup`, which renames it in VS Code, Visual Studio, Claude Code, Claude
Desktop and the Copilot CLI (`~/.copilot/mcp-config.json`), keeping a `.bak` of each
file. The app does the same once on its first 2.0 launch. `VESRA_*` variables are read
first and `DELPHI_*` after them, with a one-time deprecation note on stderr; the
`delphi` command forwards to `vesra`. The old names stop working in 2.2. The data
folder is copied (never moved) from `Delphi` to `Vesra` on first launch, and the old
folder gets a `MIGRATED_TO_VESRA` marker so it is not copied twice;
`VESRA_HOME` overrides the folder, and `vesra doctor` reports which one is in use.
In the renderer and in extension pages the bridge is `window.vesra` (`window.delphi`
is the same object), and an extension's manifest is `vesra-extension.json` (the old
`delphi-extension.json` is still read). All of the old names are removed in 2.2.
`docs/migration.md` is the guide for people.

## Connecting

**Claude Code** writes to `~/.claude.json`:

```bash
claude mcp add vesra --scope user -e VESRA_ACTOR=claude -- \
  /absolute/path/to/node /absolute/path/to/vesra/agent/mcp_server.js
```

Confirm with `claude mcp list`. Restart afterwards, because servers load at startup.

Use an absolute path to `node`. A version manager shim such as asdf's needs the
manager itself on `PATH`, and an MCP client does not launch with your shell's `PATH`.

**GitHub Copilot** agent mode reads `.vscode/mcp.json` in the workspace:

```json
{
  "servers": {
    "vesra": {
      "command": "node",
      "args": ["/Users/YOU/va/vesra/agent/mcp_server.js"],
      "env": { "VESRA_ACTOR": "copilot" }
    }
  }
}
```

## The prompt

Paste this into `CLAUDE.md`, `.github/copilot-instructions.md`, or whatever your agent
reads as standing instructions. It is written to be pasted as is.

---

**Tracker**

You have a project tracker available through the vesra MCP tools. Use it without
being asked. Keeping it current is part of the work, not an extra step that waits for
an instruction.

At the start of a session, call `project_activate` with the project's name or a task id.
It returns the open tasks, the decisions and gotchas, the memories worth knowing and the
footprints already checked, in one brief. If the work belongs to no project you know,
call `list_projects`, then `list_tasks` for whichever fits, so you know what is already
open and do not raise something that is already tracked.

Before searching a repository for background, call `oracle_context` with the thing you
are about to investigate: a ticket, a service, a file, a concept. It returns the notes
and tasks that mention it, the projects it spans, and the things it appears alongside.
That last part is the reason to prefer it over plain search: it surfaces connections
nobody wrote down, such as a database concern reaching a version ticket through the
build pipeline.

Use `search` when you want text matching rather than connections, and `oracle_entities`
when you need the exact name to ask about.

During the work:

- When you find work that will not be finished in this session, call `add_task`. Put
  enough in `detail` that someone picking it up cold knows why it matters and how they
  would verify it is done.
- When you finish something that was tracked, call `update_task` with status `done`.
  When you are waiting on another person or team, set `blocked` and say in the detail
  what is being waited for.
- When work does not belong to any existing project, call `add_project` rather than
  filing it under General, so its tasks and notes have a home.
- When you learn something a future session would otherwise rediscover, call `add_note`.
  This is the important one and the one most easily skipped. Good candidates: a decision
  and the reasoning behind it, a trap that cost time, why an obvious approach was
  rejected, an exact value that is hard to find again. Use `kind` of `decision`,
  `gotcha` or `reference` as appropriate.
- Keep your working document in a scratchpad, through `write_scratchpad`, and write the
  plan in it as checkbox lines. They become real tasks, so a plan in a pad is a plan on
  the board. Do not also call `add_task` for work that is already in the pad: that files
  it twice.
- While working a task, write what you find on its Sheet with `sheet_append`. Promote
  (`promote: true`) anything that changes what the next agent should do: a finding, a
  dead end, a decision. If it would matter on a different task too, `sheet_file` it as
  well, so it becomes a project note search and the graph can find.

Do not ask permission before recording any of this. Record it, then mention in one line
what you recorded.

What not to store: secrets, tokens, anything that belongs in a password manager, and
restatements of what the code already says plainly.

---

## Scratchpads, and the board read out of them

A scratchpad is the working document for a piece of work: the plan, what was
tried, what it did, what is still open. Every agent already keeps one. Until
these existed it kept it somewhere Vesra could not see, which meant it died
with the session.

`write_scratchpad` puts it in the tracker instead, and `list_scratchpads` is how
you find the one that is already there rather than starting a second one beside
it. `append_scratchpad` and `patch_scratchpad` are the safe writes when another
agent may be working the same pad: neither can overwrite what the other added.

The part worth understanding is that the board is a projection of the pads. A
checkbox line is a task:

```
- [ ] wire the codex adapter @ray !high
- [x] a finished one
  - [ ] an indented line is a subtask of the one above
```

`@name` sets the assignee, `!high` the priority, indentation the parent. Ticking
a line closes its task; closing the task rewrites the line. So the plan and the
board cannot drift, and nobody has to file anything twice.

Vesra marks each line it has filed with an `<!--d:123-->` comment. It is
invisible when the markdown renders and it is how a line and its task stay the
same thing across a rewording. Edit around them. If you drop them, lines are
matched back to their tasks by exact text, which recovers most of it but not a
line you reworded in the same pass.

Two rules exist so this cannot lose work. A line that disappears from a pad does
not delete its task; it stays on the board, and the pad shows what it dropped.
And an unticked box does not drag a task out of `doing` or `blocked`: the pad
owns done or not done, the board owns the rest.

A pad can be turned off as a source with `derives_tasks: false`, for a sketch
full of options nobody has agreed to yet.

Notes are still notes. A pad is where you are thinking; a note is what you
concluded, and `add_note` still owns those.

### The scratchpad switch

Settings has a switch called **Agent scratchpad**. Off by default. Turned on,
every agent connected to this database is told to keep its plans and working
documents here rather than in temporary files, and given a default project to
put them in.

The point is that the default is otherwise a temp directory, which is emptied
between sessions and invisible to every other agent sharing this tracker. You
ask for a draft, you get one, and the next session has no idea it existed.

A setting only changes behaviour if it reaches the model, and no agent reads
`settings.json`. An MCP server has three ways into a model's context, and the
switch writes to all of them:

| Channel | When it is read | Weight |
| --- | --- | --- |
| `initialize` → `instructions` | Once, on connect | Varies by client; some ignore it |
| `tools/list` → tool descriptions | Whenever the model considers a tool | Where the behaviour comes from |
| `tools/call` → result | While the agent is already working | Last chance to correct course |

The middle one does the work. A directive sitting in `write_scratchpad`'s own description
is read at the moment the model is deciding where to put something.

Turning it on or off reaches agents that are already connected, within a few
seconds and with nothing to restart: the server declares `tools.listChanged` and
pushes `notifications/tools/list_changed` when the setting changes, so the client
re-reads the descriptions. Wording lives in `agent/directives.js`.

It deliberately does not cover files that have to be files to work: scripts an
agent executes, generated documents, anything a command needs a path for.

## Sheets

A task's discussion is its Sheet: a list of entries, each a kind. `say` is a remark
or finding, `note` a short marker of something done (a file edited, a deploy made),
`run` a shell command with its result, `ask` a question with two to four answers, and
`decide` the answer. Comments and Sheet entries are the same thing; `add_comment`
writes a `say`.

The **ledger** is the part of a Sheet the next agent reads first: every entry that was
promoted, plus every decision and the question it answers. `get_task` and `queue_next`
return the ledger plus the last 20 entries, as entries in `comments` and as text in
`sheet`, with `comments_total` saying how many there are in all. Call `sheet_read` with
`mode: "full"` when you need the rest. Its `after_id` and `since` cursor are how you
poll for new entries; dedupe by id, because `since` is inclusive.

Promote sparingly and on purpose. A ledger that holds everything is a ledger nobody
reads, and the reason it exists is so an agent arriving cold gets the three things
that matter rather than two hundred lines. `sheet_file` is for what outlives the
task: it makes a project note of the entry and promotes it as well.

A `run` entry you record yourself is a record, not an execution: Vesra does not run
it. Commands a person runs from a Sheet, or through `vesra run`, are checked by the
guard first and their output is kept in a log.

## Workbenches

A Workbench is a task's own folder and branch, beside the repository in
`<repo>.workbenches/`, so two tasks never share one checkout. `workbench_start` makes
one, or returns the one the task already has, and gives you its path: run your
commands there. Read the `warnings` it returns; they say when the remote could not be
reached and the local copy was used.

Finishing is usually a person's job, after review. `workbench_finish` refuses rather
than lose anything: while something is unsaved or unpushed, while a rebase is part
way through, or while the folder holds files git does not keep. Do not work around a
refusal; say what it said in the Sheet. `ignored_ok` is a person saying those files
can go, and only a person says it, so ask in the Sheet with `sheet_ask`.

When you set a task with a live Workbench to `done` through `update_task` or
`queue_complete`, the result carries a `workbench` notice. It means what it says: a
person will Finish it, so do not remove the folder or the branch yourself.

## Working alongside other agents

Vesra can run Claude Code, Codex and Copilot as tabs in the same project, and
they all speak to this same server. Three tools exist because of that.

`handoff_send` gives a piece of work to another agent: "have Codex review this
branch". It returns immediately with an id. Vesra runs the request in that
agent's own session, keeps the reply, and gives you a fresh turn with the answer
when it lands. So hand it over and finish your turn. Do not poll, do not sleep,
do not wait in a loop: your turn ending is the normal and expected thing, and you
will be woken.

`timer_set` is the same idea for anything else that finishes on its own clock: a
build, a deploy, a long test run. Start it, set a timer, end your turn. It only
works from inside a Vesra tab, because there has to be a session to wake.

`lock_acquire` is a lease on something two of you could collide over: a file, a
branch, a migration, the dev server. It expires, because an agent that takes one
and dies must not hold it forever, and you extend it by asking again. Check the
answer before you carry on: `held: false` means somebody else has it and says
who and until when.

Vesra stops running handoffs by itself after twelve finish in one project in an
hour. Two agents that each wake the other are a loop that spends money at machine
speed with nobody watching, and the limit is the thing that notices.

## Second opinions

`second_opinion` asks another agent, Copilot by default, and waits for the answer.
It is not a job: there is no approval, no app needs to be running, and the answer
comes back in the same call, usually within a minute. That is what it is for: the
question you are blocked on right now.

```
second_opinion(request, files?, cwd?, task_id?, project?, timeout_seconds?)
```

Copilot runs read only. Its command line may carry only a short list of flags, and a
Copilot command line in Settings that passes anything else is refused rather than
trimmed. The tools it can see are an allowlist (view and glob, not grep, and
Vesra's read tools), its built-in and your own MCP servers are switched off, and
write, shell and web fetches are denied by name, because Copilot's saved approvals
apply in this mode too. It is the same binary check jobs use: Copilot as an
installer put it, or a command a person trusted in Settings. It does get Vesra's
own tools, from a server named `vesra_readonly` and started with
`VESRA_READ_ONLY=1`, that offers only the tools that read, carries no directives,
and writes under its own name in History (`copilot:second-opinion`). So it can read
the same notes and pads you can, and cannot file work, change a pad, hand off a job
or ask for a second opinion of its own.

It reads only inside the project's folders (its path, repositories and workspaces)
and the task's Workbench. It runs in `cwd`, or the task's Workbench, or the
project's folder; with no project or task given it uses the session's project, then
the project whose folder holds `cwd`. Relative paths in `files` are taken from
that folder, followed through links, and refused when they land outside those
folders. A cwd or file in a key folder or named like a key file is refused
(`.ssh`, `.aws`, `.gnupg`, `.config/gh`, `.netrc`, `.env*`, `*.pem`, `*.key`,
`id_*`, Keychains, `~/.copilot`, `~/.claude`, Vesra's data folder and its
database), and so are the filesystem root, a home folder and anything above one.
Inside a folder it was let into, Copilot is told to deny reading `.env*`,
`.netrc`, `*.pem`, `*.key` and `id_*`. Write a diff to a file inside the
project and pass the path, because the request is a prompt and Copilot reads
nothing from stdin. A `task_id` and a `project` that disagree are refused.

One runs at a time per session, and a limited number start in an hour across every
agent on the database (Settings, `secondOpinionHourlyLimit`, default 12, 0 turns it
off). The timeout is five minutes by default and ten at most. An answer longer than
about 64 KB is cut and says so. With `task_id` the answer is also kept on the task's
Sheet, so the next session has it, with anything shaped like a token or private key
replaced by `[redacted]` first and the entry saying how many were.

**Second opinion mode** (Settings, Second opinion) tells every connected agent when to
use it: on a diff before a commit or pull request, on a root cause, reached
independently, and on large unfamiliar code. Verify what it says before acting on
it, say what it found and which findings held up, skip trivial work, and never send
it secrets or personal data. The rule reaches an agent three ways, as the
scratchpad's does: the server's instructions, a note on `second_opinion`,
`queue_complete`, `add_comment`, `sheet_append` and `list_projects`, and a reminder
on a tool result. The reminder comes on `list_projects` and on the first result an
hour, which is how a session that was already running when the mode was turned on
hears about it.

Only Copilot can be the second opinion for now. Each CLI says "read only" in its own
flags, and a second one should arrive with its own.

## Taking work from the queue

Tasks placed in the queue are work someone has decided is ready for an agent. Nobody
will hand them to you: you take them.

**At the start of a session, and again after finishing anything, call `queue_next`.**
If it returns a task, work it. If it returns nothing, the queue is empty and you should
say so and stop, rather than inventing work to look busy.

A claim is a lease, not an assignment. It lasts thirty minutes, and when it lapses the
task returns to the pool for someone else. That is deliberate: an agent that dies
holding a task should not take it with it.

There is one pool, shared by every project. `queue_next(project: "key")` narrows it to
one project's share of that pool, which is what you want whenever you can only work on
one of them, most often because you are running in that project's checkout. Left out,
you get whatever is at the top, whichever project it belongs to. A queued task with no
project is only ever offered to an unnarrowed call.

```
queue_next()                      claim the next one, and get its brief
queue_next(project: "key")        the same, but only from that project
add_comment(task_id, body)        what you found, tried, decided
queue_extend(task_id, minutes)    still working, give me longer
queue_complete(task_id, summary)  finished, with what happened
queue_release(task_id, reason)    could not finish, and why
```

Four rules that make this work when more than one agent is doing it:

**Read before starting.** The claim returns the task's Sheet (the ledger plus the last
20 entries, in `comments` and as text in `sheet`, with `comments_total`) and its
history. Someone may have already tried this and left you the reason it failed.

**Write before finishing.** `queue_complete` takes a summary, and that summary is what
the next person reads. Write it for them, not for a changelog. "Fixed" tells them
nothing; "the provider ignores the idempotency key on refunds, so this needs the same
change in the refund path" saves them the afternoon you just spent. It is promoted into
the task's ledger automatically, and so is a `queue_release` reason, because both are
what the next agent most needs.

**Release honestly.** If you are stuck, `queue_release` with the specific reason. A task
released without one gets picked up and abandoned again by the next agent, and then the
one after that.

**Renew before you lapse, not after.** If a task is going to take longer than the lease,
call `queue_extend` while you still hold it. Once the lease has expired the task is back
in the pool and may already be someone else's, so extending is refused at that point
rather than quietly taking it back from them. A lapse is visible rather than a task that
mysteriously reset itself: the queue view reports the sweep, and the task's own timeline
records which agent lost the claim.

Do not claim more than one task at a time. Finish or release before taking another.

`agent/queue_runner.js` works the queue unattended, one agent run per task. With
`--workbenches` it gives each task its own Workbench and runs the agent there, leaving
the Workbench for a person to review and finish. That is what makes `--concurrency`
above 1 safe in one repository. It is off by default in this release.

## Moving work between projects

An item filed in the wrong project is fixed by a person, with one exception. You may
move a task you filed yourself in the last 24 hours, with `update_task` and a new
`project_id`: that is correcting your own misfiling, and its subtasks move with it.
Any other move is refused with the sentence that says so. For those, `flag_item`
with a note saying where it belongs and why, or `propose_move` with the exact
operations. Both are records for a person to approve in the app; nothing an agent
calls applies one, and there is no tool that approves a flag. Approving or
rejecting one happens only in the Vesra window: `vesra flags approve` and `reject`
refuse, whatever VESRA_ACTOR or VESRA_AUTHOR_TYPE say. `list_flags` shows
what is already flagged, so check it before flagging the same thing twice.

## Delegation

An agent cannot drive another agent through this. There is no message passing here.
What there is, is shared state: one agent writes a task, another sees it and picks it
up, and both leave a trail in `recent_activity`. That covers most of what people mean
by delegation and needs no coordination protocol.

If you want a genuine handoff, create a task, set its detail to what needs doing and
how it will be checked, and let the other agent poll `list_tasks`.

## Safety

`agent/guard.py` is a PreToolUse hook that denies destructive commands. It keeps
working when permission prompts are turned off, which is the case it exists for.
Install it by pointing a `PreToolUse` hook at it in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write|Edit|NotebookEdit",
        "hooks": [{ "type": "command", "command": "python3 /Users/YOU/va/vesra/agent/guard.py" }]
      }
    ]
  }
}
```

It denies rather than prompts, and has no override flag on purpose. If something
genuinely needs doing that it blocks, run it yourself in a terminal. Run
`python3 agent/guard_test.py` to see exactly what it stops and what it lets past.

It is a Claude Code hook, so it only sees what Claude Code runs. Copilot and Codex do
not consult it.

**Agents cannot Discard a Workbench.** Throwing an attempt away is a person's call.
There is no MCP tool for it. `vesra discard` needs a person at a terminal typing the
task's number, and refuses outright in a session that says it is an agent's. The guard
blocks `vesra discard` however it is reached, and blocks setting `VESRA_CLIENT`,
which is how an agent would pretend to be the `vesra` command to reach the tools only
the command line is given. None of these alone is a boundary, and nothing depends on
them being one: Discard keeps a copy of everything in the folder for 30 days before it
removes anything. They exist so that an agent which gets that far is told plainly that
it is not its decision. If you think something should be discarded, say so and why in
the task's Sheet.
