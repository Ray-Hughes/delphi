<div align="center">

<img src="docs/icon.png" width="132" alt="Vesra" />

<h1>Vesra</h1>

*Formerly Delphi.* Vesra 2.0 renamed the app and 2.1 redesigned it. It copies your Delphi data across on first launch and leaves the old folder untouched. See the [migration guide](docs/migration.md).

### A project tracker with a knowledge graph, that your AI agents keep current themselves

**The app is Vesra. The thing you ask is the Oracle.**

<br>

[![Download](https://img.shields.io/badge/download-macOS%20%26%20Windows-0B7285?style=for-the-badge&labelColor=1B2B34)](https://ray-hughes.github.io/vesra/)
[![CI](https://img.shields.io/github/actions/workflow/status/Ray-Hughes/vesra/ci.yml?branch=main&style=for-the-badge&label=tests&labelColor=1B2B34&logo=githubactions&logoColor=white)](https://github.com/Ray-Hughes/vesra/actions/workflows/ci.yml)
[![Licence](https://img.shields.io/badge/licence-MIT-0B7285?style=for-the-badge&labelColor=1B2B34)](#licence)
[![Data stays local](https://img.shields.io/badge/data-never%20leaves%20your%20machine-1B2B34?style=for-the-badge)](#your-data)

<br>

<img src="https://img.shields.io/badge/macOS-11+-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS 11 or newer">
<img src="https://img.shields.io/badge/Windows-10%20%26%2011-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows 10 and 11">
<img src="https://img.shields.io/badge/Electron-43-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 43">
<img src="https://img.shields.io/badge/SQLite-node:sqlite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite via node:sqlite">
<img src="https://img.shields.io/badge/MCP-stdio-6E56CF?style=flat-square" alt="Model Context Protocol over stdio">
<img src="https://img.shields.io/badge/Claude_Code-supported-D97757?style=flat-square&logo=anthropic&logoColor=white" alt="Claude Code supported">
<img src="https://img.shields.io/badge/Copilot-supported-24292E?style=flat-square&logo=githubcopilot&logoColor=white" alt="GitHub Copilot supported">
<img src="https://img.shields.io/badge/embeddings-Ollama-000000?style=flat-square&logo=ollama&logoColor=white" alt="Local embeddings via Ollama">

<br><br>

<h2>Vesra is not ready for production as of 11/5/26</h2>

Projects hold tasks, memory notes and links. Press a key, it appears. Press it again, it is gone.
Claude Code and GitHub Copilot can both read and write it through MCP, so what one of them
learns is still there for the next session.

<br>

[**Why**](#why) · [**Install**](#install) · [**Use**](#use) · [**Sheets**](#sheets) · [**Workbenches**](#workbenches) · [**Agents**](#connecting-an-ai-agent) · [**Graph**](#the-knowledge-graph) · [**Memory bank**](#the-memory-bank) · [**Extensions**](#extensions) · [**Safety**](#safety-guard) · [**Data**](#your-data) · [**Migrating**](docs/migration.md)

</div>

> [!TIP]
> No terminal needed. [Download the installer](https://ray-hughes.github.io/vesra/),
> open it, and connect your AI agent afterwards with one command.

---

## Why

Two problems, one tool.

**Flat task lists stop working.** Past thirty items, nothing tells you which entries belong to the
same piece of work. Vesra makes the project the unit: each one holds its own tasks, its own
notes, and links to the pull requests and tickets that go with it.

**Agents forget.** Every session an AI agent works out the same things again: why an approach was
rejected, which value was wrong last time, what the gotcha was. Those findings live in a chat log
nobody reads again. Here they go into the project as notes, and any agent can search them before it
starts digging through a repository.

Notes are deliberately not tasks. A note is something you want to remember; a task is something you
want to finish. Collapsing the two is how trackers turn into junk drawers.

---

## Install

**[Download for macOS or Windows](https://ray-hughes.github.io/vesra/)**, or take
a file directly:

| | | |
| --- | --- | --- |
| **macOS**, Apple Silicon | [Vesra-mac-arm64.dmg](https://github.com/Ray-Hughes/vesra/releases/latest/download/Vesra-mac-arm64.dmg) | Any Mac since 2020 |
| **macOS**, Intel | [Vesra-mac-x64.dmg](https://github.com/Ray-Hughes/vesra/releases/latest/download/Vesra-mac-x64.dmg) | |
| **Windows** | [Vesra-Setup.exe](https://github.com/Ray-Hughes/vesra/releases/latest/download/Vesra-Setup.exe) | 64 bit, Windows 10 or 11 |

Nothing else is needed to run it. Node is required only to connect an AI agent,
because your editor launches the MCP server with its own Node rather than with
the app.

### The first launch will stop you once

Vesra is not signed with a paid developer certificate yet, so both systems ask
before running it the first time. This is expected and it happens once.

**macOS.** Drag Vesra into Applications and open it. macOS says it could not
verify the app is free of malware. Click **Done**, not Move to Trash: that button
is the highlighted one and it deletes the app. Then open **System Settings**,
**Privacy and Security**, scroll to Security where it now says Vesra was
blocked, and click **Open Anyway**. It opens normally from then on.

One line does the same thing, by clearing the quarantine flag rather than
approving it:

```bash
xattr -dr com.apple.quarantine /Applications/Vesra.app
```

Older advice for unsigned apps is to right click and choose Open. Apple removed
that route in macOS 15, so on a current Mac it does nothing that double clicking
does not.

**Windows.** SmartScreen shows a blue box saying it protected your PC. Click
**More info**, then **Run anyway**. The Run anyway button only appears after
More info, which is why the box looks like a dead end. The installer is per
user, so it never asks for administrator rights.

### Opening it

Three ways in, and they all reach the same window:

- **The application**, from Launchpad, the Start menu or the desktop shortcut.
- **The keyboard.** **Ctrl+T** shows and hides it from anywhere.
- **The menu bar icon** on macOS, or the **system tray icon** on Windows.

To change the shortcut, open **Settings**, go to **Keyboard shortcuts**, click the
recorder and press the combination you want. It registers immediately and tells
you if another application already owns it.

By default Vesra is an ordinary window. Turn on **panel mode** in Settings, or
in **View**, and it floats above your work and vanishes when you click away.

### From source

For running the development copy, which is also the only way to get the
`make` targets and the Desktop launcher.

```bash
git clone https://github.com/Ray-Hughes/vesra.git ~/vesra
cd ~/vesra
make setup     # dependencies, AI agents, Desktop icon
make start
```

A checkout uses the same database as an installed copy (see [Your data](#your-data)),
and only one app runs per database: with the installed app open, `make start`
brings it forward instead of starting a second. `make dev` runs the checkout on
a separate database in `~/.vesra-dev`, beside the installed one.

| Command | What it does |
| --- | --- |
| `make start` / `make stop` | Everything, up or down |
| `make restart` | Both, cleanly |
| `make status` | What is running, and what is indexed |
| `make app` / `make app-restart` | Just the app |
| `make model` | Just the local embedding model |
| `make reindex` | Re-embed everything, after changing model |
| `make rebuild` | Rebuild the knowledge graph |
| `make backup` | Copy the database somewhere safe |
| `make doctor` | Check the pieces are wired up |
| `make setup` | First run: dependencies, agents and Desktop icon |
| `make mcp` | Connect the Oracle to Claude Code and Copilot |
| `make desktop` | Put a Vesra icon on the Desktop |
| `make test` | Every test, as CI runs them (`npm test`) |
| `make cli` | Put the `vesra` command on your PATH |
| `make prune-logs` | Delete run logs for tasks done over 30 days ago |

Building the installers yourself needs `npm run dist:mac` or `npm run dist:win`.
Each has to run on its own platform: a Windows installer built on macOS needs
Wine, and a dmg cannot be made anywhere but macOS.

### Opening it at login

**macOS**: System Settings, then General, then Login Items, then **+**, and
choose Vesra. **Windows**: press <kbd>Win</kbd>+<kbd>R</kbd>, run
`shell:startup`, and put a shortcut to Vesra in the folder that opens.

---

## Use

| Action | How |
| --- | --- |
| Show or hide | Your hotkey, or click the menu bar icon |
| Add a task | Type on the Tasks tab and press Enter |
| High priority | Start the task with `!` |
| Link a ticket | Include a reference like `ABC-1234`; it is picked up automatically |
| Search everything | The search box in the top bar, or <kbd>Cmd</kbd>+<kbd>F</kbd> |
| Jump anywhere, or run an action | The command palette, <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>Cmd</kbd>+<kbd>K</kbd> on a Mac) |
| Go to a page | Press <kbd>g</kbd>, then <kbd>h</kbd>, <kbd>i</kbd>, <kbd>r</kbd>, <kbd>a</kbd>, <kbd>m</kbd> or <kbd>s</kbd>. <kbd>?</kbd> lists every key |
| Move through a list | <kbd>j</kbd> and <kbd>k</kbd> move, <kbd>x</kbd> ticks, <kbd>e</kbd> opens, <kbd>c</kbd> adds, <kbd>/</kbd> searches |
| See tasks as a board, table or calendar | The **List, Board, Table, Calendar** switcher on any Tasks tab |
| Group the list, or change many tasks | **Group by** on the list, and **Select** to tick several and mark them done, start them, queue them or delete them |
| Hide the sidebar | <kbd>Ctrl</kbd>+<kbd>B</kbd>, or the toggle in the top bar |
| Change status | Hover a task and click **status** to cycle todo, doing, blocked, done |
| Move between projects | Hover a task and use the **move to** menu |
| Store a finding | The **Memory** tab, per project |
| Read what an agent is working on | The **Pads** tab, per project |
| Talk, run and decide on a task | Its **Sheet**, the rail beside the task |
| Work on a task in its own folder | **Start working** in the task panel |
| Run Claude Code, Codex or Copilot | The **Chat** tab, then the agent's tab |
| Read a note as prose | **Memory** tab, switch **Formatted** and **Raw markdown** |
| Filter the task list | Click any count on a project's **Overview** |
| Paper (light) or dark | The half-moon button at the bottom of the places rail, or **Switch theme** in <kbd>Ctrl</kbd>+<kbd>K</kbd>. It cycles System, Paper (a warm beige) and Dark; System follows the computer |
| Undo a mistake | The **History** tab. Every change is reversible |
| Dismiss | <kbd>Esc</kbd>, or click away |

### The app

![Vesra Home in the Paper theme: greeting, key figures, focus tasks, agents, memory health, footprints and projects](docs/shot-home-light.png)

The window is laid out the same way everywhere. A **top bar** carries the
sidebar toggle, back and forward, a breadcrumb, the search box (it opens the
command palette), a button for the inspector, and Vesra's own minimize, maximize
and close buttons. The window is frameless, so those buttons are drawn by the
page and a drawer opens flush to the top edge with its own set. macOS keeps its
native traffic lights. Below the bar are a slim **places rail** of icons, a
**sidebar** with your projects, and the **canvas** where the page opens. The
sidebar shows as an overlay on a narrow window, and <kbd>Ctrl</kbd>+<kbd>B</kbd>
hides it.

The rail has one icon for each page, with the theme button and Settings at the
foot. Each page is a place of its own with its own header, not a tab of another:

| Page | Chord | What it is |
| --- | --- | --- |
| **Home** | <kbd>g</kbd> <kbd>h</kbd> | A command centre, described below |
| **Needs you** | <kbd>g</kbd> <kbd>i</kbd> | What waits on you across all projects: agents paused until you answer, finished runs to review, and proposals about where an item belongs. Its badge counts them |
| **Runs** | <kbd>g</kbd> <kbd>r</kbd> | Agents working for you, across every project. Each run has its own Workbench and live Sheet |
| **All work** | <kbd>g</kbd> <kbd>a</kbd> | Every open task across projects |
| **Memory** | <kbd>g</kbd> <kbd>m</kbd> | The notes you keep and the memory bank agents write to (see [The memory console](#the-memory-console)) |
| **Extensions** | | What is installed and on, the library, and what each extension may do (see [Extensions](#extensions)) |
| **Settings** | <kbd>g</kbd> <kbd>s</kbd> | Preferences, agents, data and safety |

A project opens on its **Overview**, with tabs for Chat, Tasks, Queue, Pads,
Memory, Links and History. The chords work when you are not typing in a field.
The top bar has back and forward arrows, also <kbd>Ctrl</kbd>+<kbd>[</kbd> and
<kbd>Ctrl</kbd>+<kbd>]</kbd> (<kbd>Cmd</kbd> on a Mac).

**Home** opens when you start Vesra. It greets you, then gives five figures
(open, late, finished, working, needs you) with 14 day sparklines where they
make sense, and cards for the tasks in focus (late, due today and under way),
agents working or waiting, memory health, footprints worn in by agents, how far
each project has come, and the last 14 days of tasks added and finished. Every
card has an **Open** button to the page that holds the detail. Cards show a
skeleton while they load and a small illustration when there is nothing to show.

**Task views.** Every Tasks tab, per project or across all of them, has a
switcher for **List**, **Board**, **Table** and **Calendar**. The list can be
grouped by status, project, due date or priority, and **Select** turns the done
ticks into select boxes; a bar then offers **Done**, **Start**, **Queue** and
**Delete** for everything selected. Delete is undoable from the project's History
tab. The layout and grouping are remembered.

**Keys.** In any list of work <kbd>j</kbd> and <kbd>k</kbd> move the focus,
<kbd>x</kbd> ticks the task, <kbd>e</kbd> opens it, <kbd>c</kbd> jumps to the add
box and <kbd>/</kbd> to search. They only act when no field has focus and nothing
is open over the page. <kbd>?</kbd> shows the full sheet.

**Themes.** System, **Paper** (a warm beige, the light theme) and **Dark**. The
palette also changes density (comfortable or compact) and accent colour.
Animation and view transitions are switched off when the system asks for reduced
motion.
**The command palette** (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>Cmd</kbd>+<kbd>K</kbd>
on a Mac, or the key badge in the search box) fuzzy matches pages, projects and
their tabs, open tasks, the Memory console's tabs, Settings sections, and actions:
new project, back and forward, the shortcut sheet, and theme, density and accent.
What it cannot match it offers to ask the Oracle.

**Customizations** is the folded section at the foot of the sidebar. It counts
what Vesra has been given to work with, each a doorway to where it is set up:
Agents, Extensions, Memory, Workbenches and Projects.

**Settings** is one full width page. A list of sections on the left follows your
scroll, and each section holds its own cards: General and appearance, AI and
agents, Memory bank, Projects and workbenches, Terminal, Notifications and
reminders, Safety guard, Data and backups, Keyboard shortcuts, Extensions, and
Advanced and about. <kbd>Ctrl</kbd>+<kbd>,</kbd> opens it, and the palette jumps
straight to any section.

### Other agents, as tabs

The **Chat** tab has a strip across the top: Vesra's own chat, then one tab for
each coding agent installed on this machine, then a terminal. Claude Code,
Codex, GitHub Copilot, and anything else you add.

Each tab is a session. It runs in the project's folder, its turns are stored the
way every other conversation is, and it is resumed by the agent's own session id
rather than by replaying the transcript. Vesra never holds a credential for any
of them: each signs in its own way and Vesra only runs the binary.

The reason to run them here rather than in four terminal windows is that each
one is handed Vesra's own MCP server on the way in, scoped to the project it is
working on and named after the tab it is running as. So Codex can read the plan
Claude wrote, file what it found, and every write it makes says Codex made it.
The **Activity** tab becomes a log of which agent did what.

They are configured in **Settings**, then **AI and agents**, where the command line for
each is an editable row. These CLIs move fast, so when one renames a flag the fix
is an edit there rather than waiting for a new version of Vesra. The same screen
is how you add one that is not built in.

What this is not: a terminal. Each agent runs in its headless mode, which is what
lets Vesra see the individual tool calls and replies rather than a wall of
bytes. The cost is that slash commands, permission prompts and full-screen
interfaces are not available in a tab. For those, use a real terminal.

### Scratchpads, and the board read out of them

The **Pads** tab holds the working documents: the plan, what was tried, what it
did, what is still open. Agents write here through the MCP server, so a plan
survives the session that wrote it, and the next agent picks up where the last
one stopped instead of starting again.

The part that matters is that the task board is a projection of these. A
checkbox line in a pad is a real task:

```
- [ ] wire the codex adapter @ray !high
- [x] a finished one
  - [ ] an indented line is a subtask of the one above
```

`@name` sets the assignee, `!high` the priority, indentation the parent. Tick a
line and the task closes; close the task on the board and the line ticks. So
nobody files anything twice, and the plan and the board cannot drift apart.

Vesra writes an `<!--d:123-->` marker into each line it has filed. It is
invisible when the markdown renders and it is what keeps a line and its task the
same thing after somebody rewords one of them.

Two rules keep this from being able to lose work. A line that disappears from a
pad does not delete its task: it stays on the board, and the pad says how many it
dropped. And an unticked box does not drag a task out of **doing** or
**blocked**, because a checkbox has two states and a task has four.

A pad that is a sketch rather than a plan can be switched to **Notes only**, and
then nothing in it reaches the board.

### Sheets

Every task has a Sheet: the running record of the work on it. Each line is an
entry, and an entry is one of five things, marked by its first character:

```
> ray: why is the DLQ filling up?                       a person says something
@ claude-code:12: visibility timeout is under p95       an agent says something
$ aws sqs get-queue-attributes --queue-url ...          a command, with its result
? retry or drop?: [a] retry [b] drop to the DLQ         a question, two to four answers
= b                                                     the answer, and why under it
  the DLQ alarm pages someone
! edited src/worker.js                                  a short note of something done
```

A Sheet gets long, and the next agent does not need all of it. So some entries
are **promoted** into the **ledger**: what changes what the next person should
do. A finding, a dead end, a decision. Decisions are in the ledger
automatically, along with the question they answer. An agent picking the task up
gets the ledger plus the last 20 entries, so it reads what mattered first and
what just happened second.

An entry that would matter on a different task too can be **filed** as a project
note (a decision, gotcha, reference or note), so search and the graph find it
from everywhere else. The Sheet keeps a link to the note.

In the app the Sheet is the rail beside the task panel. **All** and **Ledger**
switch between everything and what was promoted. Hover an entry to promote it,
file it, or copy it. A `$ ` entry runs the command in the task's folder and
records the result; the full output is kept in a log, and a short one is shown
inline.

Every command is shown to `agent/guard.py` before it runs, a person's or an
agent's, and a refused one is recorded with the reason and never run. There is
no override: if the guard blocks something that genuinely needs doing, run it
yourself in a normal terminal.

### The vesra command

The same Sheets from a shell. `make cli` puts `vesra` on your PATH as a link
into the checkout, so a `git pull` updates it. It talks to the MCP server rather
than the database, so it follows the same rules and leaves the same History.

```bash
vesra cat 42                       # the Sheet, clean when piped
vesra cat 42 --ledger              # only what was promoted
vesra say 42 "the retry storm starts at 09:00"
vesra note 42 "deployed to staging" --promote
vesra run 42 -- npm test           # run it, record it, keep the log
vesra out 807                      # that run's full output
vesra ask 42 "retry or drop?" "retry" "drop to the DLQ"
vesra decide 809 b --why "the alarm pages someone"
vesra promote 806
vesra file 806 gotcha --title "visibility timeout"
```

A task is its id, its legacy id (`T-17`) or its ticket ref (`ABC-1234`), and an
entry is its id, which `vesra cat` shows at a terminal. Writes are attributed
to `VESRA_ACTOR`, or your username when that is not set. `vesra help` lists
everything and `vesra help <command>` explains one.

### The Sheet in a terminal

`vesra open 42` is the Sheet full screen and live, so you can work a task
without the app. You start in **Type** mode, where what you type is added:

| Typed | Becomes |
| --- | --- |
| plain text | something you say |
| `$ command` | a command, run and recorded |
| `! text` | a note |
| `? question \| a \| b` | a question with answers |
| `/ledger`, `/status`, `/task` | ledger only, the task's status, its detail |
| `/work`, `/finish`, `/park`, `/update` | the task's Workbench |
| `/agent claude`, `/agent off` | attach an agent, or detach it |

<kbd>Esc</kbd> switches to **Walk** mode, which moves between entries:

| Key | Does |
| --- | --- |
| <kbd>j</kbd> <kbd>k</kbd>, arrows | move |
| <kbd>y</kbd> / <kbd>Y</kbd> | copy the entry clean / with its output |
| <kbd>v</kbd> then <kbd>y</kbd> | copy a range |
| <kbd>p</kbd> | promote, or take out of the ledger |
| <kbd>f</kbd> | file as a project note |
| <kbd>Enter</kbd> | fold or unfold |
| <kbd>a</kbd> to <kbd>d</kbd> | answer a question |
| <kbd>r</kbd> / <kbd>e</kbd> / <kbd>o</kbd> | rerun / edit / page the output |
| <kbd>L</kbd> | ledger only, and back |
| <kbd>W</kbd> | open the Workbench folder |
| <kbd>i</kbd> | back to typing |
| <kbd>q</kbd> | quit |

Copying works over SSH as well, through the terminal's own clipboard escape,
with `pbcopy` and its relatives too whenever one is there.

### vesra chat

`vesra chat 42` puts Claude Code or Copilot on a task's Sheet. You type, the
agent takes a turn, and what it says, the commands it runs and the files it edits
are written onto the Sheet as it goes, under its own name. A later
`vesra chat 42` picks the same conversation up.

```bash
vesra chat 42                            # Claude Code, asks for each line
vesra chat 42 --agent copilot "why is the DLQ filling?"
vesra chat 42 --auto                     # may run commands and edit files
```

Without `--auto`, Claude Code can only talk and use Vesra's tools, and Copilot
asks before each tool. `--auto` lets the agent act without asking, and for Claude
Code it needs the guard installed. The guard is a Claude Code hook and cannot see
Copilot's commands, so Copilot with `--auto` also needs `--allow-unguarded`,
which is you saying so out loud.

### Workbenches

A Workbench gives a task its own folder and its own branch, so two pieces of
work never share one checkout. Two agents can work two tasks in the same
repository side by side, and switching tasks is switching folders rather than
stashing.

There are five things to do with one:

- **Start working** makes the folder and the branch, named for the task, copies
  across files git does not carry such as `.env`, and runs the project's setup
  (`npm ci` and the like) as a recorded command. An existing branch is reused.
- **Open** opens the folder in your editor, a terminal, or the file browser.
- **Park** sets it aside. Nothing on disk changes, and **Resume** picks it up.
- **Finish** puts it away once the work is shared: it offers to commit and push
  what is left, then a pull request, then removes the folder. The branch is
  always kept. It refuses, saying why, while anything is unsaved or unpushed,
  and asks by name about files git does not keep before they go.
- **Discard**, under **More**, throws an attempt away. It lists exactly what
  would go and asks you to type the task's number. Agents are never offered it.

Neither one loses work. Discard first keeps a copy of everything in the folder
inside the repository, and Finish does the same for any files git does not keep
that it is told can go. Copies are kept for 30 days, and the Sheet records the
one command that brings one back as a fresh folder:

```bash
git -C ~/src/app worktree add -b ray/42-dlq-recovered ~/src/app.workbenches/42-dlq refs/vesra/discarded/42-7
```

The folders live beside the repository, in `<repo>.workbenches/`, or wherever
`VESRA_WORKBENCH_DIR` says. A folder deleted by hand shows as **Missing**, with
**Recreate** and **Forget**. **Show advanced** shows the real branch, path and
git commands, for anyone who wants to learn what is underneath: it is a git
worktree, and nothing else in Vesra calls it that.

From a shell: `vesra work 42` opens a shell in the task's folder, starting one
if needed. `vesra benches`, `vesra status 42`, `vesra update 42`,
`vesra park 42`, `vesra finish 42` and `vesra discard 42` do the rest. The
queue runner gives each task its own Workbench with `--workbenches`, which is
off by default and is what makes `--concurrency` above 1 safe in one repository.

### Memory notes

Each note has a kind, which is the difference between a useful store and a pile of text:

- **decision** - what was chosen and, more importantly, why the alternative was not
- **gotcha** - something that cost time once and should not cost it twice
- **reference** - a value, path or piece of protocol that is hard to look up again
- **contact** - who owns a thing
- **note** - everything else

Pin the ones you reread. Notes are written as markdown and render as prose by default.
Switch to **Raw markdown** to edit the source, or double click a rendered note.

Agents also share a durable memory bank, separate from these notes. See
[The memory bank](#the-memory-bank).

### The memory bank

A local memory that Claude, Copilot in VS Code and Copilot in Visual Studio share
through the MCP server. It is a bundle of SQLite files on your machine: no network
calls, and no model needed.

- **Four verbs**: `remember`, `recall`, `improve` and `forget`, with `verify`,
  `feedback`, a session cache, `context` and `consolidate` beside them.
- **Recall** by keyword, vector, graph or hybrid, and the answer says which mode ran.
- **Staleness**: a memory anchored to a file, commit, lockfile or task is flagged
  stale, with the reason, when that changes. Improving a memory supersedes it; the old
  one is never overwritten.
- **Redaction** by level, and a VA protected profile that refuses SSNs, claim and file
  numbers, ICNs, EDIPIs and dates of birth and keeps the audit log on.
- **A curation queue**: judgment calls become jobs your own Copilot or Claude does, so
  Vesra adds no AI of its own.
- **An audit log** (a hash chain that never holds content), and **bundle export and
  import** to share a project's memories.
- **Multimodal**: text, code, text based PDFs, images and audio.
- **MCP tools and the `vesra mem` command**, set up with `vesra setup` and checked
  with `vesra doctor`. Nothing needs administrator rights.
- **Footprints and `project_activate`**: a footprint is a route an agent took through
  finished work, with anchors that wear as the code moves. `project_activate` (or
  `vesra activate <project>`) is the first call on a task: one brief of the open
  tasks, decisions, memories and verified footprints inside a token budget.

Setup for Copilot and Claude, the profiles, the CLI reference and the limits are in
[docs/memory-bank.md](docs/memory-bank.md).

#### Footprints

A footprint holds a title, a goal, ordered steps and anchors (file hashes, the git
commit, a lockfile, a task status) fingerprinted when it was recorded. Its
`worn_score` runs 0 to 1 from how often it has been walked and how well, how long
ago, and how many anchors have drifted, and its status is `new`, `worn`, `faded` or
`overgrown`. `footprint_verify` answers `walk`, `re-walk with checks` or
`new trek` before an agent follows one; `footprint_walk` records the outcome. Shell:
`vesra mem footprint record|list|verify|walk|forget`. `memory_forget` and
`footprint_forget` need `approved_by_user`.

```bash
vesra activate vesra              # the project brief, as text
vesra activate vesra --detail full --budget 1500
```

The **Footprint trails** graph (Memory, Graph, Footprint trails) draws each footprint
as a path of prints, one lane per project. A well worn trail is a thick, warm, solid
line with sharp prints; one that has not been walked lately is thin and dotted with
grass growing over it, which is the cue that it will be verified before an agent
follows it. Home shows the most worn four.

![Footprint trails in the Dark theme](docs/shot-trails-dark.png)

#### The memory console

**Memory** in the sidebar opens a console over the bank (once it exists), with seven
tabs:

| Tab | What it does |
| --- | --- |
| **Overview** | Counts, profile, policy and health |
| **Items** | Search and filter memories; a drawer shows anchors, provenance, feedback, edges and version history, and lets you verify, improve, pin, set confidence or expiry, and act in bulk |
| **Graph** | The memories and how they connect, as a memory graph, as **Footprint trails**, or as a notes and tasks map |
| **Processes** | The curation queue, consolidation, the session cache, the staleness sweep, and reverting tuned weights |
| **Audit** | Verify the hash chain and export it. Never shows content |
| **Footprints** | Each footprint's path, wear and status, with **Is it safe?**, **Record a walk** and **Forget** |
| **Super-admin** | Profile and redaction changes, bundle export and import, integrity check, vacuum, and a danger zone |

The window writes as the actor `window`. Forgetting needs your confirmation, and
changing the profile or redaction level means typing the phrase the dialog shows.

---

## Extensions

Vesra's features are extensions. Eight ship inside the app and more can be
installed from a library or a local file. Each describes itself with a
`vesra-extension.json` manifest and is switched on and off the same way, from the
**Extensions** page or the command line.

| Built-in | Default | Owns |
| --- | --- | --- |
| Tasks | on, core | projects, tasks, notes, Sheets, scratchpads, the Oracle, flags |
| Memory | off | the `memory_*`, `cache_*` and `curation_*` tools; `vesra mem`, `audit`, `bundle` |
| Worktree Manager | off | the `workbench_*` tools and the Workbench commands |
| Agent Connection (Copilot) | off | handoffs, `second_opinion`, `list_agents` |
| GitHub Connection | off | the GitHub host setting |
| Overnight Planner | off | the `queue_*` tools |
| Audit Log | off, forced on in VA mode | `recent_activity` and the extension audit log |
| Text Layer | off | reserved |

An install that already has a database is treated as an upgrade, so everything that
was working stays on. Turning a built-in off removes its tools from the MCP server
and its views from the app.

```bash
vesra ext list                       # what is installed and what is on
vesra ext search [text]              # browse the library
vesra ext install <id|./file.tgz>    # shows permissions and the SHA-256, then asks
vesra ext enable <id>   |  vesra ext disable <id>
vesra ext update [id]   |  vesra ext rollback <id>  |  vesra ext remove <id>
```

The installer checks the package's SHA-256, unpacks it without running `npm`, shows
the permissions it asks for and requires your confirmation. An update keeps the old
version and rolls back if the new one does not start. There is no sandbox beyond the
process boundary and the permission checks, so install what you trust. There is no
telemetry. The manifest, the `ctx` API, permissions, VA mode and the app's IPC are
documented in [docs/extensions.md](docs/extensions.md).

On the **Extensions** page every extension is a card of the same size: name,
version and author, a switch, a short description, status chips and a count of the
permissions it asks for. **See more** opens a dialog with the full description,
the permissions in words, settings and the actions. The **Library** tab lists what
the registry offers, [vesra-extensions](https://github.com/Ray-Hughes/vesra-extensions),
published at `https://ray-hughes.github.io/vesra-extensions/registry.json`. Two
extensions are listed there today:

| Extension | What it does | Source |
| --- | --- | --- |
| PR Review Assistant | Reviews a pull request with a Copilot session and posts the findings as a GitHub review | [Ray-Hughes/vesra-pr-review](https://github.com/Ray-Hughes/vesra-pr-review) |
| Repo Map | Maps how your projects' repos connect: APIs, topics, shared libraries and config. Powered by Gortex and run locally | [Ray-Hughes/repo-map](https://github.com/Ray-Hughes/repo-map) |

![The Library tab listing PR Review Assistant and Repo Map](docs/shot-library-light.png)

---

## Connecting an AI agent

Vesra ships an MCP server. Any agent that speaks MCP can use it, and several agents can share
one store, because none of them talk to each other; they all talk to this.

One command connects both, and skips whichever you do not have installed:

```bash
bash install/mcp.sh                                        # macOS
powershell -ExecutionPolicy Bypass -File install\mcp.ps1   # Windows
```

From a checkout, `make mcp` runs the first of those for you. The
`-ExecutionPolicy Bypass` on Windows is not optional advice: Windows refuses to
run unsigned scripts by default, and the error it gives says nothing about what
to do about it.

Restart your editor afterwards. MCP servers are loaded at startup, so a server
registered mid-session does not appear until the editor is restarted. This is
the single most common reason people think the connection failed.

<details>
<summary>What that command does, and how to do it by hand</summary>

**Claude Code** is registered through the CLI, which writes to `~/.claude.json`:

```bash
claude mcp add vesra --scope user -e VESRA_ACTOR=claude -- \
  /absolute/path/to/node /absolute/path/to/vesra/agent/mcp_server.js
```

Confirm with `claude mcp list`; it should report `vesra ... ✔ Connected`.

**GitHub Copilot in VS Code** is registered at user level, in
`~/Library/Application Support/Code/User/mcp.json`, so Copilot can reach the
tracker from any project rather than only from this folder:

```json
{
  "servers": {
    "vesra": {
      "type": "stdio",
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/vesra/agent/mcp_server.js"],
      "env": { "VESRA_ACTOR": "copilot" }
    }
  }
}
```

`make mcp` merges into that file rather than replacing it, so any other servers
already registered survive. Insiders and VSCodium are handled too.

A `.vscode/mcp.json` is also in the repository, for anyone who prefers the
server scoped to this checkout instead. Copilot needs **Agent mode** to use MCP
tools; Ask mode ignores them.

Use an absolute path to `node` in both. A version manager shim such as asdf's
needs the manager itself on `PATH`, and an editor does not launch its MCP
servers with your shell's `PATH`. `make mcp` resolves the real binary for you.

</details>

Give each agent a different `VESRA_ACTOR`. That name appears against every change it makes, which is
what makes the History tab readable when more than one agent is working.

### Making the agent do it unprompted

Connecting the server is not enough on its own. Paste the prompt in
[AGENTS.md](AGENTS.md) into your agent's standing instructions, whether that is `CLAUDE.md`,
`.github/copilot-instructions.md`, or wherever yours reads from. It tells the agent to check the
tracker at the start of a session, search stored notes before searching a repository, and record
tasks and findings as it goes rather than waiting to be asked.

### Available tools

`tools/list` offers 67 tools with every built-in extension on (`vesra doctor` prints
the same number). A disabled built-in's tools drop out of the list, and an installed
extension's tools are added to it.

| Tool | Purpose |
| --- | --- |
| `list_projects` | Projects with open task counts |
| `list_project_repos` | The folders attached to each project (repos, workspace folders, legacy path), primary first, with whether each exists |
| `add_project` | Create a project when work fits none of the existing ones |
| `list_tasks` | Tasks, filtered by project or status. An unknown `project_id` is refused |
| `add_task` | Create a task |
| `update_task` | Change status, priority or detail. Moves only a task you filed in the last day |
| `add_note` | Store a decision, gotcha or reference |
| `whoami` | Which database this is, who you write as, and whether an app is dispatching |
| `get_task` / `add_comment` | A task with its ledger, and a comment on it |
| `queue_status` / `queue_next` / `queue_extend` / `queue_complete` / `queue_release` | Take work from the queue and finish or hand it back |
| `list_scratchpads` / `read_scratchpad` / `write_scratchpad` / `append_scratchpad` / `patch_scratchpad` | Working documents |
| `list_agents` / `handoff_send` / `handoff_status` / `second_opinion` | Hand work to another agent, or ask one read only |
| `timer_set` | Wake the agent later |
| `search` | Search tasks and notes, one line each unless `detail: "full"` |
| `get_note` | Notes in full by id |
| `oracle_context` | Everything connected to a ticket, service, repo, file or concept |
| `oracle_ask` | Meaning and connections together. The main way to ask what we know |
| `recent_activity` | What changed, and which agent changed it |
| `flag_item` | Flag an item that may be in the wrong project. Changes nothing |
| `propose_move` | Propose where an item belongs. A person approves it |
| `list_flags` | Flags on possibly misfiled items, with their proposals |
| `run_status` / `run_list` | One job, or a list of them, as the Runs panel shows them |
| `lock` | Take, release or list leases on files, branches and the like |
| `sheet_read` | A task's Sheet: the tail, the ledger, or all of it, with a cursor for polling |
| `sheet_get` | One entry by its id |
| `sheet_append` | Write on a Sheet: something said, a note, or a command and its result |
| `sheet_update` | Finish a run entry, or edit an entry or put it in the ledger |
| `sheet_file` | Turn an entry into a project note |
| `sheet_ask` / `sheet_decide` | Ask a question with two to four answers, and answer it |
| `sheet_resolve` | Find a task from an id or ref, and where its commands should run |
| `workbench_start` | Give a task its own folder and branch, or return the one it has |
| `workbench_finish` | Put a Workbench away once its work is committed and pushed |
| `workbench_list` | The live Workbenches, with their status |
| `memory_context` | A short brief of what the memory bank knows, for a task |
| `project_activate` | Call first on a task: one brief of a project's open tasks, decisions, memories, verified footprints, locks and a suggested next step. Also `vesra activate <project>` |
| `footprint_record` / `footprint_list` / `footprint_verify` / `footprint_walk` / `footprint_forget` | Record a route through finished work, list them, check one is still safe, record walking it, and delete one (needs `approved_by_user`) |
| `memory_remember` / `memory_recall` | Store a memory, and search them by keyword, vector, graph or hybrid |
| `memory_improve` / `memory_forget` | Correct a memory by superseding it, and remove one for good (needs `approved_by_user`) |
| `memory_verify` / `memory_feedback` / `memory_consolidate` | Re-check anchors, rate what recall returned, and housekeeping with no model |
| `cache_put` / `cache_get` / `cache_clear` | A session cache with a TTL |
| `curation_next` / `curation_submit` / `curation_status` | Do the judgment jobs the memory bank queues |

### On delegation

Agents coordinate through shared state, not messages. One writes a task, another sees it and picks it
up, and both leave a trail. There is no mechanism here for one agent to command another, and the
documentation does not pretend otherwise.

---

## The knowledge graph

Notes and tasks are also indexed as a graph, so an agent can ask what connects to
a thing rather than only what reads similarly to it.

Half the graph is free. Projects, tasks, notes, repositories and links are already
typed relationships in the schema, which is the structure a conventional GraphRAG
pipeline pays an expensive extraction pass to discover from prose. What is added
on top is the entity layer: the tickets, services, repositories, files and
concepts mentioned inside the text, plus edges between entities that appear
together.

Extraction is deterministic. Patterns match only shapes that cannot be mistaken
for prose, and everything else comes from a curated vocabulary in `oracle.js`. An
invented node is worse than a missing one: a missing node makes a query return
less, a wrong node makes it return something false.

The payoff is multi-hop. Asking about a database concern can return a version
ticket it never mentions, because both were discussed alongside the build
pipeline. That is the question a vector search cannot answer.

Community detection and community summarisation are deliberately not built. They
earn their cost on a large corpus whose themes nobody knows; here the themes are
already named by the projects.

The graph rebuilds itself whenever notes or tasks change. To extend it, add to
the vocabulary rather than loosening a pattern.

Embeddings are local: Ollama when it is running, and a lexical fallback when it is
not, so retrieval degrades rather than disappears. An input the model will not accept
falls back for that row alone rather than stopping the whole index.

---

## Safety guard

If you run an agent with permission prompts turned off, nothing stands between a bad command and your
disk. `agent/guard.py` is a `PreToolUse` hook that denies destructive commands. It keeps working when
prompts are disabled, because that is the case it exists for.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write|Edit|NotebookEdit",
        "hooks": [{ "type": "command", "command": "python3 /absolute/path/to/vesra/agent/guard.py" }]
      }
    ]
  }
}
```

It stops recursive deletes of root and home paths, deletes of unexpanded variables, removal of
`.git`, `git clean` without a dry run, force pushes without `--force-with-lease`, repository deletion,
`DROP TABLE`, `DELETE FROM` with no `WHERE`, namespace deletion, untargeted `terraform destroy`,
piping a download into a shell, and disk-level commands. It also refuses edits to its own hook
configuration, `vesra discard` (throwing a Workbench away is a person's call), and setting
`VESRA_CLIENT`, which is how an agent would pretend to be the `vesra` command to reach the tools
only it is given.

It is a Claude Code hook, so it sees the commands Claude Code runs and nothing else. Copilot and
Codex do not run it. Every `$ ` command on a Sheet is checked against it whoever wrote it, and a
Sheet run fails closed, refusing to run anything, when the guard or python3 cannot be found.

It matches on intent rather than exact spelling, so flags written separately or with unusual spacing
are still caught, and each command in a compound is judged on its own so a flag belonging to one is
not read as belonging to another.

Its limit is stated rather than hidden: this inspects the text of commands, so it stops accidents,
not a determined agent. A shell redirect can still overwrite the guard itself, and closing that would
mean blocking ordinary file writes.

```bash
python3 agent/guard_test.py
```

That prints every command it blocks and every command it deliberately allows. Read it before trusting
it. There is no override flag: if something it blocks genuinely needs doing, run it yourself in a
terminal.

---

## Your data

One SQLite file, `vesra.db`. Nothing is sent anywhere.

It lives in the per-user data folder, whether Vesra was installed or is run from
a checkout, and the app, every agent and the `vesra` command all find it by the
same rule (`agent/locate.js`):

| | Database and settings | Markdown vault |
| --- | --- | --- |
| **macOS** | `~/Library/Application Support/Vesra` | `~/Documents/Vesra` |
| **Windows** | `%APPDATA%\Vesra` | `Documents\Vesra` |
| **Linux** | `$XDG_CONFIG_HOME/Vesra` | `~/Documents/Vesra` |

**Help**, then **Show Data Folder** opens it. Settings shows the path and the
database's id, the same id an agent's `whoami` and `vesra doctor` print, so
you can check everything is looking at one file. A checkout used to keep its own
database beside the source; one that still has a `vesra.db` there is told, once,
that it is ignored, and it is never opened. The first time an installed copy
starts with no database it looks for a pre-installer one in the usual places and
brings it across, and never over one that exists.

Coming from Delphi: the first launch of 2.x copies the `Delphi` data folder to
`Vesra`, checks the copy, and leaves a `MIGRATED_TO_VESRA` marker in the old one.
It never moves or deletes anything. The steps, what is not copied and what stops
working in 2.2 are in the [migration guide](docs/migration.md).

Set `VESRA_DATA_DIR` (a folder) or `VESRA_DB` (a file) to use somewhere else.
`make dev` runs the checkout's app on `~/.vesra-dev` that way. Only one app runs
per database: a second launch brings the first forward and quits.

Back up from **File**, then **Back Up Database**. That runs `VACUUM INTO` rather
than copying the file, which matters: the database uses write-ahead logging, so
recent rows can still be sitting in `vesra.db-wal` and a plain copy produces a
backup quietly missing the last session.

```bash
make backup     # from a checkout; uses sqlite3 .backup, safe while the app runs
```

The database is deliberately not tracked in git. It holds your work, not code,
and a populated `vesra.db` in a shared repository publishes every note in it.
Clone the repository to share the app; the schema is created on first run, so a
colleague starts with an empty tracker.

> [!WARNING]
> Naming the database in `.gitignore` does nothing if git is already tracking it.
> That happened here. The file was renamed from `brain.db` to `vesra.db`, the
> ignore rule was updated but the tracked file was never removed, and the database
> rode along in eleven commits before anyone noticed. If you cloned or forked an
> older copy, check with `git ls-files | grep '\.db'` and untrack it with
> `git rm --cached vesra.db vesra.db-wal vesra.db-shm`.

Keep anything private in the database rather than in a file beside it. The database
is untracked; a markdown file next to it is not.

The database uses write-ahead logging, so either quit the application first or copy `vesra.db-wal`
alongside it.

Command output from Sheet runs is kept as log files in a `sheets/` folder
beside the database, never in git. `make prune-logs` deletes the logs of tasks
done more than 30 days ago, and reads the database without writing to it.

Every change is recorded with the row as it was before, which is what makes the History tab able to
reverse any change rather than only the most recent one.

---

## How it is built

| File | Role |
| --- | --- |
| `schema.sql` | Tables, applied on every open so it is safe to re-run |
| `db.js` | The app's database access, in the main process. `db.sqlP` is what the shared stores are handed |
| `paths.js` | Where things live, which differs once packaged |
| `main.js` | Window, tray, menu, global shortcut, IPC |
| `preload.js` | The only bridge the interface has to the data |
| `app.js` | The interface |
| `shell-ui.js` | The command palette, shortcut sheet and key chords |
| `chrome-ui.js` | The window's own chrome: window buttons, places rail, breadcrumb and sidebar toggle |
| `home-ui.js` | The Home page |
| `tasks-ui.js`, `flow-ui.js` | The task layout switcher, grouping and select mode; the j, k, x, e, c keys |
| `redesign.css` | The 2.1 look, layered over `index.html` |
| `env.js` | The one place `VESRA_*` variables are read, with the `DELPHI_*` fallback |
| `memory-ui.js` | The Memory console |
| `extensions-ui.js` | The Extensions page |
| `memory/` | The memory bank: store, recall, footprints, activation, audit, bundles, console |
| `src/extensions/` | The extension host, installer and the built-ins |
| `embeddings.js` | Local vectors: Ollama when present, lexical when not |
| `agent/mcp_server.js` | MCP server for AI agents |
| `agent/schema_later.js` | Columns added since a database was made, applied by the app and the server alike |
| `agent/launch.js` | Splitting command lines, finding binaries, and checking the guard is wired in |
| `agent/queue_runner.js` | Works the queue unattended, one agent run per task |
| `agent/guard.py` | Destructive command guard |
| `pads.js` | The scratchpad grammar, shared by the app and the server |
| `sheet/` | Sheets: the text format, the store, running commands, questions, and `vesra chat` |
| `sheet/tui/` | The Sheet in a terminal, for `vesra open` |
| `workbench/` | Workbenches: names, git, setup, the store, and keeping a copy before anything goes |
| `bin/vesra` | The command line |
| `install/mcp.sh`, `install/mcp.ps1` | Connects the server to Claude Code and Copilot |
| `install/desktop.sh` | Builds the Desktop launcher for a checkout |
| `electron-builder.config.js` | How the installers are packaged, and what is copied outside the archive |
| `tools/test_all.js` | Runs every test; it is what `npm test` runs |
| `tools/make_icons.py` | Rebuilds every icon from the artwork in `build/source` |
| `docs/` | The download page, served by GitHub Pages |

Storage is SQLite through `node:sqlite`, which ships inside Electron. There is no native module to
compile and nothing to rebuild when Electron updates, which is the usual reason small tools like this
quietly stop working. The MCP server is the exception: it runs under whatever Node an editor launches
it with, so it uses `node:sqlite` when that Node has it and shells out to the `sqlite3` binary when it
does not. That route needs sqlite3 3.35 or newer, and the server says so when it finds an older one.

The Sheet and Workbench stores are shared by the app and the server rather than written twice. They
are SQL text and rules that never open a database themselves: each side hands them its own way of
running a query, so the rules about what a valid entry is cannot drift between the two.

---

## Status

Working today: projects, tasks, memory notes with markdown rendering, links, search,
project dashboards with linked repositories, local vector search over project material,
history with undo, light, dark and system themes (and Windows High Contrast), the MCP server and the safety guard, Sheets in the
app and the terminal, the `vesra` command, Workbenches, and the local memory bank. Signed
installers for macOS and Windows are the next thing, rather than a certificate being
in place already.

Being built: desktop reminders with snooze, an agent activity view, and a skills browser.

## Contributing

Issues and pull requests are welcome. If you add a rule to the guard, add a case to `guard_test.py`
on both sides: one command it must block, and one nearby command it must not.

CI runs `npm test`, which is every test in `tools/` and `agent/` including one that starts the MCP
server from a copy of the packaged layout, then the guard suite on its own, a syntax check of every
script, and a check that fails if a database file is ever tracked.
That last check exists because a populated `vesra.db` reached a public repository once, through a
`.gitignore` that still named the file by its old name.

## Licence

MIT
