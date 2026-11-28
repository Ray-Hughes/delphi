## Delphi memory

Delphi is the shared memory for engineering work on this machine. Copilot and other agents read what you write here, and you read what they wrote.

At the start of every task:

1. Call `memory_context` with the Delphi task id, if there is one. It returns the conventions, past decisions and known pitfalls for the work, with anything out of date flagged. With no task id, call `memory_recall` with the files or topic you are about to touch.
2. Treat a memory flagged stale as a lead to check, not a fact.

While you work and when you finish:

- Call `memory_remember` for each decision, convention or lesson the next session would want. One fact per memory, anchored to the file, commit or lockfile it is about.
- When a memory turns out wrong, call `memory_feedback` with `wrong`. If you know the right answer, call `memory_improve` with it and the reason.
- Never call `memory_forget` yourself. Deleting is for the person; ask them first.

{{curation_rules}}

{{profile_rules}}
