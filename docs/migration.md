# Moving from Delphi to Vesra

Vesra is Delphi under a new name. It is the same app, with the same data model,
the same MCP tools and the same extensions. Version 2.0 did the rename and
version 2.1 redesigned the interface. The old names keep working until 2.2, so
nothing needs doing in a hurry, but each one prints a note when it is used.

## What changed

| Was | Is now |
| --- | --- |
| Delphi (the app) | Vesra |
| `delphi` command | `vesra` (`delphi` forwards to it until 2.2) |
| `DELPHI_*` environment variables | `VESRA_*` (the old names are read when the new one is not set) |
| `window.delphi` in the renderer and extension pages | `window.vesra` (`window.delphi` is the same object until 2.2) |
| `delphi-extension.json` | `vesra-extension.json` (the old file name is still read) |
| The `delphi` engine range in a manifest or registry entry | `vesra` (the old field is still read) |
| MCP server `delphi`, tools `mcp__delphi__*` | MCP server `vesra`, tools `mcp__vesra__*` |
| `delphi.db`, `delphi.toml` | `vesra.db`, `vesra.toml` |
| `%APPDATA%\Delphi` | `%APPDATA%\Vesra` (macOS: `~/Library/Application Support/Vesra`) |
| `Ray-Hughes/delphi` | `Ray-Hughes/vesra`; the site is at https://ray-hughes.github.io/vesra/ |
| The installers | `Vesra-Setup.exe`, `Vesra-mac-arm64.dmg`, `Vesra-mac-x64.dmg` |

## Your data: copied, never moved

The first time Vesra 2.x starts and finds no Vesra database, it looks for a
Delphi one and copies the whole data folder across. It happens inside the app,
before the database opens.

1. If the Vesra folder already holds a database, it is used as it is and nothing
   is copied.
2. Vesra takes an exclusive lock on the Delphi database. If something else has it
   open (the Delphi app, or an agent's MCP server), it stops with a message and
   changes nothing. Close Delphi and its agents, then start Vesra again.
3. It copies the folder to a temporary name beside the destination, renaming
   `delphi.db`, its `-wal` and `-shm` files and the memory bundle's
   `delphi.db` and `delphi.toml` to `vesra.*`. On macOS and Linux it also copies
   `~/.delphi/extensions` to `~/.vesra/extensions`.
4. It opens the copy, runs `PRAGMA integrity_check` and compares the number of
   projects, tasks and notes with the original.
5. Only then does it put the copy in place and write a file called
   `MIGRATED_TO_VESRA` into the old Delphi folder.

The Delphi folder is otherwise untouched, so you can go back to Delphi, and a
failure at any step costs nothing. If the copy fails, the Delphi folder stays the
live one, Vesra shows a banner with the path of `vesra-migration.log`, and the
next launch tries again. A folder carrying `MIGRATED_TO_VESRA` is never copied a
second time. Delete the marker only if you want that to happen.

Two things are not copied: a folder you chose yourself with `VESRA_DATA_DIR`,
`VESRA_DB` or `VESRA_HOME` (or their `DELPHI_*` spellings) is left where it is, and
the markdown vault in `Documents` is not moved. If there is no `Documents/Vesra`
yet, Vesra keeps reading and writing the `Documents/Delphi` one.

After the copy the app offers once to remove the Delphi install: it moves Delphi
to the Trash on macOS and runs Delphi's own uninstaller on Windows. Your old data
folder stays either way. Run `vesra doctor` at any time to see which folder is in
use.

## Your agents

An editor entry still named `delphi` keeps working. The app repairs the entries
on the first 2.x launch, and `vesra setup` does the same on demand, for VS Code,
Visual Studio, Claude Code, Claude Desktop and the Copilot CLI. It keeps a `.bak`
of every file it changes. After that the tools appear as `mcp__vesra__*`, so
rename the tool names in any prompt, skill or `allowed-tools` list that spells
out `mcp__delphi__*`. The curator agent files and the markers Vesra writes into
instruction files are read under both names.

## Environment variables and scripts

Set `VESRA_<name>` wherever you set `DELPHI_<name>`. When only the old name is
set, Vesra still honours it and writes one line to stderr, once per process:

```
vesra: DELPHI_DB is deprecated; set VESRA_DB instead. The old name stops working in 2.2.
```

Scripts that call `delphi` keep working through the forwarding command, which
also prints a one-time notice.

## Extensions

A package built before the rename ships `delphi-extension.json` and a `delphi`
engine range. Both are still read, so installed extensions and old library entries
keep working. Rebuilding with `vesra-extension.json` and a `vesra` range is all
the migration an extension author needs; see [extensions.md](extensions.md). The
library is now at https://ray-hughes.github.io/vesra-extensions/registry.json, and
the old `delphi-extensions` address is tried when it does not answer.

A memory bundle exported by Delphi (`.delphi`) still imports. New exports are
`.vesra`.

## When the old names stop

Everything above that says "until 2.2" is marked `legacy: delphi, remove in 2.2`
in the source. From 2.2 the `delphi` command, the `DELPHI_*` variables, the
`delphi` MCP entry, `delphi-extension.json` and the old registry address stop
working. Settle them before then:

1. Start Vesra once and let it copy your data, then check `vesra doctor`.
2. Run `vesra setup` to rename the MCP entries.
3. Replace `DELPHI_*` with `VESRA_*` in shell profiles, editor configs and CI.
4. Replace `delphi` with `vesra` in scripts.
5. Replace `mcp__delphi__*` in prompts and allow lists.
6. When you are happy, delete the old Delphi folder.
