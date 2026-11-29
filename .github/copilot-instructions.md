# Copilot instructions

**Tracker**

You have a project tracker available through the `vesra` MCP tools. Use it
without being asked. Keeping it current is part of the work, not an extra step
that waits for an instruction.

At the start of a session, call `list_projects`, then `list_tasks` for whichever
project the work belongs to, so you know what is already open and do not raise
something that is already tracked.

Before searching a repository for background, call `search` first. A previous
session may have already worked the answer out, and reading a stored note is
faster and more reliable than re-deriving it.

During the work:

- When you find work that will not be finished in this session, call `add_task`.
  Put enough in `detail` that someone picking it up cold knows why it matters and
  how they would verify it is done.
- When you finish something that was tracked, call `update_task` with status
  `done`. When you are waiting on another person or team, set `blocked` and say
  in the detail what is being waited for.
- When you learn something a future session would otherwise rediscover, call
  `add_note`. This is the important one and the one most easily skipped. Good
  candidates: a decision and the reasoning behind it, a trap that cost time, why
  an obvious approach was rejected, an exact value that is hard to find again.
  Use `kind` of `decision`, `gotcha` or `reference` as appropriate.

Do not ask permission before recording any of this. Record it, then mention in
one line what you recorded.

What not to store: secrets, tokens, anything that belongs in a password manager,
and restatements of what the code already says plainly.

<!-- vesra:memory-bank:begin v2 -->
## Vesra memory

Vesra is the shared memory for engineering work on this machine. Other agents read what you write here, and you read what they wrote. Use the Vesra MCP tools; do not keep your own notes files for it.

At the start of every task:

1. Call `project_activate` first, with the project name or the Vesra task id. One call returns open tasks, recent decisions and gotchas, relevant memories (stale ones flagged), footprints already verified, locks and a suggested next step. Do not read code to get context before it.
2. For more on a topic, call `memory_context` with the Vesra task id, or `memory_recall` with the files or topic you are about to touch.
3. Treat a memory flagged stale as a lead to check, not a fact.

While you work and when you finish:

- A footprint is a route you took before. If the brief shows one for your task, call `footprint_verify` before reusing it: walk it only when it is safe, re-walk with checks when the ground moved, and make a new trek when it says so. Then call `footprint_walk` with the outcome.
- After finishing multi-step work, call `footprint_record` with the title, goal and ordered steps so the next session can follow the same path.
- Call `memory_remember` for each decision, convention or lesson the next session would want. One fact per memory. Anchor it to the file, commit or lockfile it is about, so it goes stale by itself when that changes.
- When a memory turns out wrong, call `memory_feedback` with `wrong`. If you know the right answer, call `memory_improve` with it and the reason.
- Never call `memory_forget` yourself. Deleting is for the person; ask them first.

Pending curation jobs: `memory_context` reports how many. In VS Code, hand them to the Vesra Curator agent. Where custom agents are unavailable (Visual Studio), drain them yourself with `curation_next`, then `curation_submit` with a result that matches the job's schema, between tasks.

Protected-data rules (VA profile): never store veteran data, claim data, credentials, or anything from a production system. Store only engineering knowledge, such as code conventions, design decisions and how-tos. If `memory_remember` is blocked, rephrase it without the sensitive detail; do not retry the same text.
<!-- vesra:memory-bank:end -->
