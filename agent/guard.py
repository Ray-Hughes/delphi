#!/usr/bin/env python3
"""PreToolUse guard.

Claude Code runs this before every tool call. Exiting 2 denies the call and shows
the reason to the agent. It runs even under --dangerously-skip-permissions,
which is the whole point: that flag turns off the prompts, not the hooks, so this
is the only thing standing between a bypassed session and an irreversible
mistake.

Design notes:

- Deny narrowly and explain why. A guard that blocks ordinary work gets turned
  off, and a guard that is off protects nothing.
- Judge each command in a compound separately. Checking the whole string at once
  produced a false positive where a flag belonging to one command was read as
  belonging to another.
- Match on intent, not on a single spelling. Two spaces, or flags split apart, is
  the same command.
- Anything not recognised is allowed. This is a backstop against catastrophe,
  not a policy engine, and pretending otherwise invites false confidence.

Known limit, stated rather than hidden: this inspects the text of a command. It
stops accidents, not a determined agent. Writing this file through a shell
redirect is not caught, and cannot be without blocking ordinary file writes.
"""

import json
import os
import re
import sys

PROTECTED_ROOTS = [
    "/", "/*", "~", "~/", "$HOME", "${HOME}",
    "/Users", "/Users/*", "/System", "/Applications", "/Library",
    "/etc", "/var", "/usr", "/bin", "/opt",
]


def norm(command: str) -> str:
    """Collapse whitespace so spacing tricks do not slip past a pattern."""
    return re.sub(r"\s+", " ", command.strip())


def segments(command: str):
    """Split a compound command into the individual commands it runs.

    Without this, "pkill -9 -f thing && git push origin main" reads as a force
    push, because the string contains both "git push" and "-f" even though the
    flag belongs to pkill.
    """
    parts = re.split(r"(?:\|\||&&|;|\||\n)", command)
    return [p.strip() for p in parts if p.strip()]


def has_recursive_force(cmd: str) -> bool:
    """True for rm with both recursive and force, however the flags are written."""
    if not re.search(r"\brm\b", cmd):
        return False
    flags = "".join(re.findall(r"\s-([a-zA-Z]+)", cmd))
    return "r" in flags.lower() and "f" in flags.lower()


def rm_targets(cmd: str):
    """Arguments to rm that are not flags."""
    match = re.search(r"\brm\b(.*)", cmd)
    if not match:
        return []
    return [a for a in match.group(1).split() if not a.startswith("-")]


# Words that run the rest of the line as a command: wrappers, prefixes and
# shells. Stripped from the front, in every way they could apply, so that
# `env X=1 nohup time vesra discard` is judged as `vesra discard`. Each
# takes its own flags, and a few take one argument besides (timeout's
# duration, script's file), which may or may not be there.
WRAPPERS = [re.compile(p) for p in (
    r"[({]\s*",                                   # a subshell or a group
    r"!\s+",                                      # negation
    r"\w+=(?:'[^']*'|\"[^\"]*\"|\S*)\s+",          # an assignment
    r"(?:sudo|doas)(?:\s+-[a-zA-Z]+)*\s+",
    r"(?:sudo|doas)(?:\s+-[a-zA-Z]+(?:\s+[^-\s]\S*)?)*\s+",
    r"env(?:\s+(?:-u\s*\S+|-\S+|\w+=\S*))*\s+",
    r"command(?:\s+-[pvV]+)*\s+",
    r"builtin\s+",
    r"exec(?:\s+-[cl]+|\s+-a\s+\S+)*\s+",
    r"eval\s+",
    r"nohup\s+",
    r"time(?:\s+-p)?\s+",
    r"nice(?:\s+-n\s*-?\d+|\s+-\d+)?\s+",
    r"ionice(?:\s+-\S+(?:\s+\d+)?)*\s+",
    r"timeout(?:\s+-\S+)*\s+\S+\s+",
    r"stdbuf(?:\s+-\S+)*\s+",
    r"caffeinate(?:\s+-\S+)*\s+",
    r"unbuffer(?:\s+-\S+)*\s+",
    r"spawn(?:\s+-\S+)*\s+",                       # expect's spawn
    r"xargs(?:\s+-\S+)*\s+",
    r"xargs(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+",
    r"script(?:\s+-[a-zA-Z]+)*\s+",                 # Linux: script -qc "cmd" file
    r"script(?:\s+-[a-zA-Z]+)*\s+[^-\s]\S*\s+",      # macOS: script [-q] file cmd
    r"(?:\S*/)?(?:ba|z|da|k|c|tc|fi)?sh(?:\s+-[a-zA-Z]+)*\s+",
    r"su(?:\s+-\S*)*\s+",
    r"[\"']",                                     # the opening quote of sh -c '...'
)]

# The vesra command itself, however it is named: on PATH, by a path, through
# node or npx, or found at run time by which or command -v. Its old name, delphi,
# is the same command through a shim, so it is fenced the same way (legacy:
# delphi, remove in 2.2).
VESRA_HEAD = (
    r"(?:(?:node|npx|bun|deno\s+run)(?:\s+-\S+)*\s+)?"
    r"(?:\"?\$\((?:which|command\s+-v|type\s+-p|whence\s+-p)\s+(?:vesra|delphi)\)\"?"
    r"|`(?:which|command\s+-v|type\s+-p)\s+(?:vesra|delphi)`"
    r"|[\"']?(?:\S*/)?(?:vesra|delphi)(?:\.js)?[\"']?)"
)
VESRA = re.compile(VESRA_HEAD + r"\s+[\"']?discard\b")
# Approving or rejecting a proposal to move, copy or show work in another
# project. The same fence as discard, for the same reason: it is a person's
# decision, and an agent that reached it would be deciding about its own
# proposal. The store refuses an agent's decision too; this is the courtesy in
# front of it for a harness whose author type is not set.
#
# Any words may come between flags and the verb: the command line takes its
# options anywhere, so "vesra flags --all approve 1" approves, and a pattern
# that wanted approve straight after flags let exactly that through.
VESRA_FLAGS = re.compile(VESRA_HEAD + r"\s+[\"']?flags[\"']?(?:\s+\S+)*?\s+[\"']?(?:approve|reject)\b")


def runs_vesra(rest: str, verb, depth: int = 0) -> bool:
    """Whether this text, read as a command, is that vesra verb once wrappers go."""
    rest = rest.lstrip()
    if verb.match(rest):
        return True
    if depth >= 10:
        return False
    for wrapper in WRAPPERS:
        m = wrapper.match(rest)
        if m and m.end() and runs_vesra(rest[m.end():], verb, depth + 1):
            return True
    return False


def runs_discard(rest: str, depth: int = 0) -> bool:
    """Whether this text, read as a command, is vesra discard once wrappers go."""
    return runs_vesra(rest, VESRA, depth)


def unmask(cmd: str) -> str:
    """The command with the cheap disguises taken off.

    A backslash before a letter (\\vesra skips aliases and still runs it), an
    empty pair of quotes inside a word (ve""sra), and a variable assigned in
    the same command and then run ($D after D=vesra) all spell vesra to the
    shell, so they are spelled vesra here before anything is matched.
    """
    out = re.sub(r"\\(?=[A-Za-z])", "", cmd)
    out = re.sub(r"(?<=\w)(?:''|\"\")|(?:''|\"\")(?=\w)", "", out)
    for name, value in re.findall(r"(?:^|[\s;&|(])(\w+)=[\"']?(\S*(?:vesra|delphi)(?:\.js)?)[\"']?(?=[\s;&|)]|$)", out):
        out = re.sub(r"\$\{?" + re.escape(name) + r"\b\}?", value, out)
    return out


# vesra discard started from a program rather than a shell: an argument
# list with "vesra" and then "discard" in it (python's pty.spawn and
# subprocess, node's spawn), which no shell word order can see.
ARGV_DISCARD = re.compile(
    r"""["'](?:\S*/)?(?:vesra|delphi)["']\s*,\s*\[?\s*["']discard["']"""
)
ARGV_FLAGS = re.compile(
    r"""["'](?:\S*/)?(?:vesra|delphi)["']\s*,\s*\[?\s*["']flags["'](?:\s*,\s*["'][^"']*["'])*?\s*,\s*["'](?:approve|reject)["']"""
)


def in_command_position(cmd: str, verb, argv) -> bool:
    """Whether that vesra verb is run anywhere in this segment, in command position.

    Command position is the start, or just inside a $( ), a backquote, a ( or
    a <( ), or the quoted argument of an -c flag (sh -c, bash -lc, script -qc,
    su -c), which runs it. A quoted mention anywhere else (a commit message, a
    grep pattern, a Sheet entry) is not in command position and is allowed.
    """
    cmd = unmask(cmd)
    if argv.search(cmd):
        return True
    starts = [0]
    starts += [m.end() for m in re.finditer(r"\$\(|<\(|`|\(|\{\s", cmd)]
    starts += [m.end() for m in re.finditer(r"\s-[a-zA-Z]*c\s+[\"']", cmd)]
    return any(runs_vesra(cmd[i:], verb) for i in starts)


# A program that can write SQLite, run on Vesra's own database. An agent with
# a shell could otherwise rewrite the harness table (the command a job runs),
# approve its own jobs, or rewrite History.
#
# A tripwire against an agent doing it in passing, not a boundary: the
# database is a file the agent's user can write, and copying it, editing the
# copy and copying it back, or a script file that opens it, are out of scope.
# Only the real database is fenced (the per-user data folder, the folders
# VESRA_DB and VESRA_DATA_DIR name, and $VESRA_DB written as a variable),
# so a test's own vesra.db in a temp folder is not. Read only is allowed:
# sqlite3 with -readonly among its own options, or a file: URI with mode=ro.
def _data_paths():
    """Spellings of the real database's folder or file a command could use."""
    home = os.path.expanduser("~")
    # legacy: delphi, remove in 2.2 (the old folder and file names stay fenced)
    names = (("Vesra", "vesra.db"), ("Delphi", "delphi.db"))
    folders, files = [], []
    for folder_name, db_name in names:
        if sys.platform == "darwin":
            folder = os.path.join(home, "Library", "Application Support", folder_name)
        elif sys.platform.startswith("win"):
            folder = os.path.join(os.environ.get("APPDATA") or os.path.join(home, "AppData", "Roaming"), folder_name)
        else:
            folder = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config"), folder_name)
        folders.append(folder)
        files.append(os.path.join(folder, db_name))
    for prefix, db_name in (("VESRA", "vesra.db"), ("DELPHI", "delphi.db")):
        if os.environ.get(prefix + "_DATA_DIR"):
            folders.append(os.environ[prefix + "_DATA_DIR"])
            files.append(os.path.join(os.environ[prefix + "_DATA_DIR"], db_name))
        if os.environ.get(prefix + "_DB"):
            files.append(os.environ[prefix + "_DB"])
    out = set()
    for f in files:
        for p in (f, os.path.realpath(f)):
            out.add(p)
            if p.startswith(home + os.sep):
                rest = p[len(home):]
                out.update(("~" + rest, "$HOME" + rest, "${HOME}" + rest))
    pieces = []
    for p in sorted(out, key=len, reverse=True):
        # A space may be written escaped, and a quote may sit anywhere in it.
        pieces.append(r"\\? ".join(re.escape(part) for part in p.split(" ")))
    return pieces


DB_NAMED = r"(?:\$\{?(?:VESRA|DELPHI)_DB\b|" + "|".join(_data_paths()) + r")"
# sqlite3 with -readonly among its own options, before the file argument.
SQLITE_RO = r"""sqlite3[\"']?(?:\s+-(?!readonly\b)(?:cmd|separator|newline|nullvalue|init|vfs|lookaside|pagecache|heap|maxsize|mmap)\s+\S+|\s+-(?!readonly\b)[\w-]+)*\s+-readonly\b"""
DB_WRITER = re.compile(
    r"""[\"']?(?:\S*/)?(?:sqlite3(?!""" + SQLITE_RO[len("sqlite3"):] + r""")|sqlite-utils|litecli|python[\d.]*|node|ruby|perl|deno|bun)[\"']?(?:\s|$)[^;&|]*?""" + DB_NAMED
)
ARGV_DB_WRITER = re.compile(
    r"""["'](?:\S*/)?(?:sqlite3|python[\d.]*|node)["']\s*,\s*\[?[^\]]*?""" + DB_NAMED
)
# An interpreter given a script with -c or -e: judged on the whole line,
# because the script's own semicolons split it into segments that each look
# innocent.
INTERP_DB = re.compile(
    r"""[\"']?(?:\S*/)?(?:python[\d.]*|node|ruby|perl|deno|bun)[\"']?(?:\s+-\S+)*?\s+-[a-zA-Z]*[ce]\s.*""" + DB_NAMED, re.S
)
# A file: URI that opens the database read only, taken out before matching, so
# the same script naming it read write elsewhere is still caught.
RO_URI = re.compile(r"""file:[^\s'"]*[?&]mode=ro\b[^\s'"]*""")


def writes_vesra_db(cmd: str) -> bool:
    """Whether this segment runs something that can write SQLite on Vesra's database."""
    return in_command_position(RO_URI.sub(" ", cmd), DB_WRITER, ARGV_DB_WRITER)


def is_vesra_discard(cmd: str) -> bool:
    """Whether vesra discard is run anywhere in this segment, in command position."""
    return in_command_position(cmd, VESRA, ARGV_DISCARD)


def is_vesra_flags_decision(cmd: str) -> bool:
    """Whether vesra flags approve or reject is run anywhere in this segment, in command position."""
    return in_command_position(cmd, VESRA_FLAGS, ARGV_FLAGS)


def check_segment(cmd: str):
    """Judge one simple command. Returns a refusal reason, or None to allow."""
    c = norm(cmd)
    low = c.lower()

    # --- catastrophic deletes -------------------------------------------------
    if has_recursive_force(c):
        for target in rm_targets(c):
            clean = target.strip("\"'").rstrip("/")
            if clean in [p.rstrip("/") for p in PROTECTED_ROOTS] or clean in ("", "/"):
                return f"Recursive force delete of {target!r}. This is not recoverable."
            # An unexpanded or empty variable is the classic way this goes wrong.
            if re.fullmatch(r"\$\{?\w+\}?", clean):
                return (
                    f"Recursive force delete of the unexpanded variable {target!r}. "
                    "If it is empty this deletes the working directory. "
                    "Expand it and pass a literal path."
                )

    if re.search(r"\brm\b[^;&]*\s-[a-zA-Z]*r[a-zA-Z]*\s+[\"']?/?\.git\b", c):
        return "Deleting the .git directory destroys all history and every unpushed commit."

    # --- destroying work that is not committed --------------------------------
    if re.search(r"\bgit\s+clean\b", c) and re.search(r"-[a-zA-Z]*[fd]", c):
        if "-n" not in c and "--dry-run" not in c:
            return (
                "git clean removes untracked files permanently. "
                "Run it with -n first to see what would go, or name the paths explicitly."
            )

    if re.search(r"\bgit\s+checkout\s+(--)?\s*\.\s*$", c) or re.search(r"\bgit\s+restore\s+\.\s*$", c):
        return "This discards every uncommitted change in the tree. Name the files instead."

    # --- rewriting shared history ---------------------------------------------
    if re.search(r"\bgit\s+push\b", c):
        if re.search(r"--force(?!-with-lease)", c) or re.search(r"(?<![\w-])-f(?![\w-])", c):
            if not re.search(r"--force-with-lease", c):
                return (
                    "Force push without --force-with-lease can overwrite commits pushed by "
                    "someone else. Use --force-with-lease, which refuses if the remote moved."
                )
        if re.search(r"\s(--delete|:)\s*(main|master|develop|staging|production)\b", c):
            return "Deleting a protected branch on the remote."

    if re.search(r"\bgit\s+reset\s+--hard\b", c) and re.search(r"origin/(main|master)", c):
        return (
            "Hard reset onto a remote branch discards local commits with no way back "
            "except the reflog. Confirm this is intended and run it yourself."
        )

    # --- deleting hosted resources --------------------------------------------
    if re.search(r"\bgh\s+repo\s+delete\b", c):
        return "Deleting a GitHub repository. This is not something to do from an agent."
    if re.search(r"\bgh\s+(release|secret)\s+delete\b", c):
        return "Deleting a release or secret on GitHub."

    # --- databases -------------------------------------------------------------
    if re.search(r"\bdrop\s+(table|database|schema)\b", low):
        return "Dropping a table, database or schema."
    if re.search(r"\btruncate\s+table\b", low):
        return "Truncating a table."
    if re.search(r"\bdelete\s+from\b", low) and not re.search(r"\bwhere\b", low):
        return "DELETE FROM with no WHERE clause removes every row."

    # --- infrastructure --------------------------------------------------------
    if re.search(r"\bkubectl\s+delete\b[^;&]*\b(namespace|ns)\b", c):
        return "Deleting a Kubernetes namespace takes everything in it with it."
    if re.search(r"\bterraform\s+destroy\b", c) and "-target" not in c:
        return "terraform destroy without a target tears down the whole stack."

    # --- Vesra's own Workbenches ---------------------------------------------
    # Discard removes a Workbench folder. It keeps a copy first, so reaching it
    # is no longer a loss, but it is still a person's call: agents get no MCP
    # tool for it, the CLI wants a terminal, a typed task id and a person's
    # author type, and this is the fence for an agent that finds the CLI and
    # feeds it all three.
    if is_vesra_discard(c):
        return (
            "vesra discard throws a Workbench away, and that is for a person to "
            "decide. Say what you would discard and why in the task's Sheet instead."
        )
    if is_vesra_flags_decision(c):
        return (
            "Approve or reject this in the Vesra window: deciding where someone's "
            "work lives is for a person, and the command line refuses it anyway. Say "
            "what you think on the flag instead: flag_item adds to it, and "
            "propose_move records a proposal."
        )
    if writes_vesra_db(c):
        return (
            "This opens Vesra's own database with something that can write to it. "
            "Change Vesra through its tools (or vesra on the command line), which "
            "check and record what changed; open it with sqlite3 -readonly to look."
        )
    # VESRA_CLIENT tells the MCP server the command line is calling, which
    # unlocks its command line only tools. An agent has no reason to say so.
    if re.search(r"(?:^|[\s;&|(`])(?:export\s+|env\s+(?:-\S+\s+)*)?(?:VESRA|DELPHI)_CLIENT=", c):
        return (
            "Setting VESRA_CLIENT pretends to be the vesra command line to reach "
            "tools that are not offered to agents."
        )

    # --- host level ------------------------------------------------------------
    if re.search(r"\b(mkfs|fdisk)\b", c) or re.search(r"\bdiskutil\s+erase", c):
        return "Formatting or partitioning a disk."
    if re.search(r"\bdd\b[^;&]*\bof=/dev/", c):
        return "Writing directly to a device with dd."
    if re.search(r":\(\)\s*\{.*\}\s*;?\s*:", c):
        return "Fork bomb."
    if re.search(r"\bchmod\b[^;&]*-R[^;&]*\s777\s+/", c):
        return "Recursive chmod 777 from a root path."

    if re.search(r"\bsudo\b", c) and re.search(r"\brm\b", c):
        return "sudo combined with rm."

    return None


def check_bash(command: str):
    """Judge a whole command line, segment by segment."""
    # Piping a download into a shell is judged on the full line, because the pipe
    # joining the two halves is itself the hazard.
    if re.search(r"\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba)?sh\b", norm(command)):
        return (
            "Piping a downloaded script straight into a shell runs code nobody has read. "
            "Download it, look at it, then run it."
        )

    whole = unmask(norm(command))
    if in_command_position(RO_URI.sub(" ", whole), INTERP_DB, ARGV_DB_WRITER):
        return (
            "This opens Vesra's own database with something that can write to it. "
            "Change Vesra through its tools (or vesra on the command line), which "
            "check and record what changed; open it read only to look."
        )

    # Unmasked on the whole line first, because a variable assigned in one
    # segment (D=vesra;) is run in another ($D discard).
    for segment in segments(unmask(command)):
        reason = check_segment(segment)
        if reason:
            return reason
    return None


def check_write(tool: str, tool_input: dict):
    """Guard edits to the files that control the agent's own permissions."""
    path = str(tool_input.get("file_path") or tool_input.get("path") or "")
    if not path:
        return None
    resolved = os.path.realpath(os.path.expanduser(path))
    settings = os.path.realpath(os.path.expanduser("~/.claude/settings.json"))
    if resolved == settings:
        return (
            "This file configures the guard itself. Change it by hand rather than "
            "from inside a session it governs."
        )
    return None


def main():
    # Fail open on anything wrong with the guard's own setup. This blocked every
    # tool call once, when the project moved and the hook still pointed at the old
    # path: a missing guard is a configuration problem, and refusing all work is a
    # worse answer to it than saying so and continuing. The guard exists to catch
    # destructive commands, not to hold a session hostage to its own config.
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print("guard: could not parse hook payload, allowing", file=sys.stderr)
        sys.exit(0)

    tool = payload.get("tool_name", "")
    tool_input = payload.get("tool_input", {}) or {}

    reason = None
    if tool == "Bash":
        reason = check_bash(str(tool_input.get("command", "")))
    elif tool in ("Write", "Edit", "NotebookEdit"):
        reason = check_write(tool, tool_input)

    if reason:
        print(f"Blocked by guard: {reason}", file=sys.stderr)
        print(
            "If this is genuinely intended, run it yourself in a terminal. "
            "The guard deliberately has no override flag.",
            file=sys.stderr,
        )
        sys.exit(2)

    sys.exit(0)


if __name__ == "__main__":
    main()
