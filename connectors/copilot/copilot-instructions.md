## Delphi memory

Delphi is the shared memory for engineering work on this machine. Other agents read what you write here, and you read what they wrote. Use the Delphi MCP tools; do not keep your own notes files for it.

At the start of every task:

1. Call `project_activate` first, with the project name or the Delphi task id. One call returns open tasks, recent decisions and gotchas, relevant memories (stale ones flagged), footprints already verified, locks and a suggested next step. Do not read code to get context before it.
2. For more on a topic, call `memory_context` with the Delphi task id, or `memory_recall` with the files or topic you are about to touch.
3. Treat a memory flagged stale as a lead to check, not a fact.

While you work and when you finish:

- A footprint is a route you took before. If the brief shows one for your task, call `footprint_verify` before reusing it: walk it only when it is safe, re-walk with checks when the ground moved, and make a new trek when it says so. Then call `footprint_walk` with the outcome.
- After finishing multi-step work, call `footprint_record` with the title, goal and ordered steps so the next session can follow the same path.
- Call `memory_remember` for each decision, convention or lesson the next session would want. One fact per memory. Anchor it to the file, commit or lockfile it is about, so it goes stale by itself when that changes.
- When a memory turns out wrong, call `memory_feedback` with `wrong`. If you know the right answer, call `memory_improve` with it and the reason.
- Never call `memory_forget` yourself. Deleting is for the person; ask them first.

{{curation_rules}}

{{profile_rules}}
