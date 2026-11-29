# Vesra extensions

Vesra's features are extensions. Eight ship inside the app (the built-ins) and
more can be installed from a library or from a local file. Both kinds describe
themselves with a `vesra-extension.json` manifest and are turned on and off
the same way.

- [The built-ins](#the-built-ins)
- [Writing an extension](#writing-an-extension)
- [The manifest](#the-manifest)
- [Extension API v0 (`ctx`)](#extension-api-v0-ctx)
- [Permissions](#permissions)
- [How extensions run](#how-extensions-run)
- [Command line](#command-line)
- [Library and installing](#library-and-installing)
- [VA mode](#va-mode)
- [IPC for the app (the Extensions screen)](#ipc-for-the-app)
- [MCP tools](#mcp-tools)
- [Files and environment](#files-and-environment)
- [Tests](#tests)

## The built-ins

Each lives in `src/extensions/<id>/` with its own `vesra-extension.json` and a
small `main.js`. The features themselves (MCP tools, CLI commands) are still
implemented where they always were; the manifest says which belong to the
extension, and the host leaves them out when it is off.

| id | name | default | owns |
| --- | --- | --- | --- |
| `tasks` | Tasks | on, core, cannot be turned off | projects, tasks, notes, Sheets, scratchpads, the Oracle, flags (every tool and command not claimed below) |
| `memory` | Memory | off | the `memory_*`, `cache_*` and `curation_*` tools; `vesra mem`, `audit`, `bundle` |
| `worktrees` | Worktree Manager | off | the `workbench_*` tools; `vesra work`, `benches`, `status`, `update`, `park`, `finish`, `discard` |
| `agent` | Agent Connection (Copilot) | off | `handoff_send`, `handoff_status`, `second_opinion`, `list_agents`; the `ctx.agent` service |
| `github` | GitHub Connection | off | the `host` setting (`github.com` or an Enterprise host); the `ctx.github` service |
| `planner` | Overnight Planner | off | the `queue_*` tools |
| `audit` | Audit Log | off, forced on in VA mode | `recent_activity`; the extension audit log |
| `text-layer` | Text Layer | off | reserved: nothing is wired to it yet |

Disabling Memory removes its MCP tools from `tools/list`, makes `vesra mem`
answer "part of the memory extension, which is off. Turn it on with: vesra ext
enable memory", and removes its views from `window.vesra.extensions.contributions()`.
`vesra setup` stays available whatever is on: it is how the first run is
configured.

**Upgrades.** On the first run after this lands, `extensions.json` does not
exist. If a database already exists the install is an upgrade, and memory,
worktrees, agent, planner and audit are seeded on so nothing disappears; a new
install gets the defaults above. `VESRA_EXT_DEFAULTS=legacy` makes those five
default to on when nothing is recorded (the test runner sets it).

## Writing an extension

A package is a `.tgz` whose root holds `vesra-extension.json` and the files it
names (an npm style `package/` top folder is stripped). No `npm install`
happens: ship what you need, bundled. Plain Node, no build step required.

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "0.1.0",
  "description": "Says hello.",
  "author": "you",
  "vesra": ">=1.8.0",
  "main": "main.js",
  "requires": [],
  "permissions": ["tasks:read"],
  "contributes": {
    "views": [{ "id": "hello.main", "title": "Hello" }],
    "commands": [{ "id": "hello.open", "title": "Open Hello" }],
    "cli": [{ "name": "hello", "description": "Say hello" }],
    "mcpTools": [{ "name": "hello_count", "description": "Count tasks", "inputSchema": { "type": "object", "properties": {} } }],
    "settings": [{ "key": "shout", "type": "boolean", "default": false }]
  }
}
```

```js
// main.js
exports.activate = async (ctx) => {
  await ctx.ui.registerView("hello.main", async () => ({ greeting: "hello" }));
  await ctx.commands.register("hello.open", () => ({ navigate: "hello.main" }));
  await ctx.cli.register("hello", async (args) => `hello ${args.join(" ")}`);
  await ctx.mcp.registerTool("hello_count", {}, async () => (await ctx.tasks.list({})).length);
};
exports.deactivate = async () => {};
```

Everything registered must be declared in the manifest, or the host refuses it.
Return values must be JSON. Logs: anything the extension writes to stdout or
stderr goes to `<data>/extension-data/<id>/extension.log` (stdout is the wire,
so `console.log` is safe: it is redirected).

Build the package however you like. [`scripts/pack.js` in vesra-pr-review](https://github.com/Ray-Hughes/vesra-pr-review) is a
dependency free example that writes `release/<id>-<version>.tgz` and a
`.sha256` beside it.

Try it: `vesra ext install ./hello-0.1.0.tgz`.

## The manifest

Validated by hand (`src/extensions/manifest.js`); unknown fields are errors.

Packages built before the rename ship `delphi-extension.json` with a `delphi` engine
field. The host reads `vesra-extension.json` first and then that file, and a legacy
range that allows any 1.x release counts as compatible with 2.x until the package is
rebuilt. Both go away in 2.2.

| field | |
| --- | --- |
| `id` | lowercase letters, digits, `-`; starts with a letter; at most 64 |
| `name`, `description`, `author` | text |
| `version` | semver |
| `vesra` | semver range of Vesra versions it works with (`^ ~ >= <= > < =`, `1.x`, spaces for and, `\|\|` for or) |
| `main` | file in the package; may not climb out of it |
| `requires` | ids of extensions that must be on (built-ins or installed). Install refuses unless they exist; `--with-requires` switches off built-ins on |
| `permissions` | what it may do; shown for confirmation. See [Permissions](#permissions) |
| `repo` | optional https URL |
| `contributes.views` | `{ id, title, icon? }`; id is prefixed `<extension id>.` |
| `contributes.commands` | `{ id, title }`; prefixed the same way |
| `contributes.cli` | `{ name, description }`; may not take a name Vesra already uses |
| `contributes.mcpTools` | a name, or `{ name, description, inputSchema }` |
| `contributes.settings` | `{ key, type: string\|boolean\|number, default, description? }` |

## Extension API v0 (`ctx`)

`ctx.apiVersion` is `"0.1.0"`. Every service call is checked against the
permissions the user granted, in the host, on every call. The types are in
`src/extensions/api.d.ts`.

| member | notes |
| --- | --- |
| `ctx.extension` | `{ id, version, name, dir, kind, storageDir }` |
| `ctx.storage` | `get(key)`, `set(key, value)`, `delete(key)`, `keys()`, `dir`. Per extension, JSON values, in `<data>/extension-data/<id>/` |
| `ctx.settings` | `get(key)`, `all()`, `onChange(fn)`. Values the user sets from the manifest's `settings` |
| `ctx.tasks` | `list(args)`, `get(args)` need `tasks:read`; `create(args)`, `update(args)` need `tasks:write`. Arguments are those of the MCP tools `list_tasks`, `get_task`, `add_task`, `update_task` |
| `ctx.projects` | `list()` and `repos({ project? })` need `projects:read`. `list()` is the MCP tool `list_projects`. `repos()` is `list_project_repos` (owned by the Tasks core extension, so it is always on and also an MCP tool): for each non-archived project (or the one named by id or key) `{ project_id, key, name, repos: [{ path, name, primary, source, exists }] }`. It is the union of the `repos` table (`source: "repo"`), the project's workspace folders (`"workspace"`) and the legacy `projects.path` (`"project"`), deduplicated by resolved absolute path (a symlink or, on Windows, a different case is the same repo), primary first. A folder that is gone is kept with `exists: false`. There is no change event: an extension that needs to notice a repo being attached or detached polls `repos()` (every few minutes is plenty) |
| `ctx.memory` | `recall(args)` needs `memory:read`; `remember(args)` needs `memory:write`; the Memory built-in must be on. `footprints.list(args)` and `footprints.verify(args)` need `memory:read`; `footprints.record(args)` and `footprints.walk(args)` need `memory:write` (walking opens a trail, so it writes). Arguments are those of the MCP tools `footprint_list`, `footprint_verify`, `footprint_record`, `footprint_walk`. Each call is audited as `memory.footprint.<verb>`. `footprint_forget` is not offered: an extension cannot delete footprints |
| `ctx.worktrees` | `list`, `create`, `remove` need `fs:workspace`; the Worktrees built-in must be on. With a `task_id` (or `taskId`) they use the Workbench tools (`workbench_list`, `workbench_start`, `workbench_finish`). Without one, `create` makes a throwaway detached checkout under the extension's storage, tied to no task. `repo` is a folder, or `owner/name` of a project Vesra knows (matched on its `origin` remote; otherwise `NOT_FOUND`). `ref: "pull/N/head"` (or `refs/pull/N/head`, or `pr: N`) fetches the pull request head; a `sha` alone is fetched and checked out. `sha` (or `expectSha`) guards against a head that moved (`STALE_HEAD`). `list({ checkouts: true })` lists them, and `remove({ path })` removes only a checkout the extension made, refusing (`WORKTREE_DIRTY`) when it holds changes or commits. Checkouts and removals are audited |
| `ctx.agent` | `run({ prompt, system?, schema?, model?, cwd?, timeoutMs?, runId? })` runs one turn without tools and returns `{ text, data?, usage, attempts, harness }`; with a JSON `schema` the reply is validated and retried once (`INVALID_OUTPUT`). `cancel(runId)`, `status()`. Need `agent:session`. `startSession`, `resumeSession`, `stopSession` still throw `NOT_CONFIGURED` (long-lived sessions are not built) |
| `ctx.github` | `request({ method, path, body, params })` or `request({ route: "GET /repos/{owner}/{repo}", params })` needs `github:read`, or `github:review` for writes; `graphql({ query, variables })` (a mutation needs `github:review`); `paginate(args)`; `pr.get/files/diff/commits/comments/reviews/checks/list({ owner, repo, number })`; `test()`; `config()`. All take an optional `host` and need `net:github` for it |
| `ctx.ui` | `registerView(id, handler)`, `notify(message, options)`, `openDialog(spec)` |
| `ctx.commands` | `register(id, handler)`, `execute(id, args)` |
| `ctx.cli` | `register(name, handler(args))`; a returned string or JSON is printed |
| `ctx.mcp` | `registerTool(name, { description, inputSchema }, handler(args))` |
| `ctx.audit` | `write(action, detail)`; recorded only when the Audit built-in is on (always, in VA mode) |
| `ctx.network` | `mode` (`"standard"` or `"va"`), `fetch(url, init)` and `download(url, { sha256?, maxBytes?, name?, timeoutMs? })` to hosts the extension was granted as `net:<host>` only |

Errors thrown by the host carry a `code`: `PERMISSION_DENIED`,
`DEPENDENCY_DISABLED` (the built-in behind the service is off), `NOT_CONFIGURED`,
`NOT_DECLARED`, `NOT_FOUND`. GitHub calls add `UNAUTHORIZED`, `FORBIDDEN`,
`RATE_LIMITED` (with `resetAt`), `BAD_HOST`, `GRAPHQL_ERROR` and `GITHUB_ERROR`;
agent runs add `INVALID_OUTPUT`, `TIMEOUT`, `CANCELLED`, `AGENT_FAILED` and
`PROMPT_TOO_LARGE`; checkouts add `STALE_HEAD`, `WORKTREE_DIRTY` and `GIT_FAILED`; downloads add
`TOO_LARGE`, `CHECKSUM_MISMATCH` and `DOWNLOAD_FAILED`.

`ctx.network.fetch`: https only (loopback may use http), allowlist checked on
every redirect hop, 10 MB cap. `net:github` stands for every GitHub host in
Settings, Integrations (the default host and the `hosts` list) plus
`api.github.com`.

`ctx.network.download(url, options)` is for files too big for `fetch`. It uses the
same allowlist, https rule and redirect checks, streams the body to
`<storage>/downloads/<name>` without holding it in memory, and returns
`{ path, bytes, sha256 }`. `maxBytes` defaults to 100 MB and is capped at 512 MB;
a larger `Content-Length` or a stream that passes the limit stops with
`TOO_LARGE`. With `sha256` the file is kept only when its hash matches, otherwise
it is deleted and the call throws `CHECKSUM_MISMATCH`. Each call is audited (host,
path without the query, file name, bytes, hash, whether it was verified).

### GitHub client

Hosts: `github.com` uses `https://api.github.com` and `/graphql`; any other host
(for example `va.ghe.com`) uses `https://HOST/api/v3` and `/api/graphql`. The
default is the `host` setting of the github built-in, more are in its `hosts`
setting (comma separated), and a call to a host outside that list is `BAD_HOST`.

Tokens are never stored by Vesra. For each call the token is, in order:
`GH_TOKEN` or `GITHUB_TOKEN` (the default host only, so it is never sent
elsewhere), `GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` (other hosts),
then `git credential fill` for the host (Git Credential Manager, `gh auth
setup-git`). It is cached in memory for five minutes. Tokens are redacted from
errors and the audit log. Every call is audited (host, method, path without the
query, status, time, rate limit left) whenever the Audit built-in is on, which
VA mode forces.

A rate limit that resets within a minute is waited out and retried; a longer one
throws `RATE_LIMITED`. A stale git credential is re-read once, a gateway error on
a GET is retried once, and redirects to another origin are not followed.

### Agent

`ctx.agent.run` uses the first of these that is installed (the `harness` setting
of the agent built-in narrows it): the GitHub Copilot CLI (`copilot`,
non-interactive), Claude Code (`claude -p`), a `command` named in Settings, or
an Anthropic API key saved in Settings, AI. The turn runs without tools. The
argument lists are the rows of `harness.js`. The Copilot SDK
(`@github/copilot-sdk`) is detected and reported by `status()` but not driven.
If nothing is available the call throws `NOT_CONFIGURED` with how to fix it.
Timeouts (default 5 minutes, at most 30) and `cancel` stop the whole process
tree. Token counts are the CLI's when it reports them and a character estimate
otherwise (`usage.source`); the cost is included when the CLI reports one. The
audit entry holds counts and cost, never the prompt or the answer.

## Permissions

| permission | lets the extension |
| --- | --- |
| `tasks:read` | Read your tasks |
| `tasks:write` | Create and change your tasks |
| `projects:read` | See your projects and the folders attached to them |
| `memory:read` | Search Vesra memory |
| `memory:write` | Save to Vesra memory |
| `fs:workspace` | Create, list and remove git worktrees |
| `agent:session` | Start and resume agent sessions |
| `github:read` | Read from GitHub |
| `github:review` | Comment on and submit reviews on GitHub |
| `net:github` | Reach the configured GitHub host |
| `net:<host>` | Reach that one host (for example `net:api.example.com`) |

A package may only be granted what its manifest declares. An update that
declares a new permission asks again; one that does not installs without asking.

## How extensions run

- Built-ins are trusted and run in the host's process.
- Each installed extension runs in **one Node child process** with a minimal
  environment, working directory set to its data folder, speaking line
  delimited JSON-RPC over stdio. Every `ctx` call is a request to the host
  (`src/extensions/services.js`), which checks the permission first.
- A crashed extension restarts with a short backoff. Three crashes in ten
  minutes turn it off (`autoDisabled` in `extensions.json`, a `notice` event for
  the UI, the log path in the reason). Crash counts live in the process that
  hosts it.
- The app and each MCP server are separate hosts, so an installed extension may
  have a process per host. State shared between them goes in `ctx.storage`.
- There is **no sandbox** beyond the process boundary and the permission checks
  on `ctx`: an extension is still Node and can use `fs`. Install what you trust;
  the permission list is the extension's declaration, enforced for `ctx`.

## Command line

```
vesra ext list                        what is installed and what is on
vesra ext search [text]               browse the library
vesra ext install <id|./file.tgz>     [--version v] [--sha256 hex] [--yes] [--with-requires]
vesra ext enable <id> [--with-requires]
vesra ext disable <id> [--cascade]
vesra ext update [id] [--yes]
vesra ext rollback <id>
vesra ext remove <id> [--keep-data]
vesra ext library [url|--reset]       show or set the library address
```

`--json` prints machine readable output. Install lists the permissions and the
SHA-256 and asks; `--yes` accepts. Without a terminal and without `--yes`
nothing is installed. An extension's own CLI subcommand (`vesra review ...`)
runs when it is on.

## Library and installing

The library is a static `registry.json` (see the README of
[Ray-Hughes/vesra-extensions](https://github.com/Ray-Hughes/vesra-extensions)
for the format and the publish-by-PR flow). The address is
`https://ray-hughes.github.io/vesra-extensions/registry.json` (the old `delphi-extensions` address is tried when it does not answer, and a stored copy of it follows the default) unless
`VESRA_LIBRARY_URL`, `vesra ext library <url>` or the `ext:setLibrary` IPC
changes it. `file://` paths and loopback http work too.

The registry lists two extensions at the moment:

| id | name | source |
| --- | --- | --- |
| `pr-review` | PR Review Assistant: reviews a pull request with a Copilot session and posts the findings as a GitHub review | [Ray-Hughes/vesra-pr-review](https://github.com/Ray-Hughes/vesra-pr-review) |
| `repo-map` | Repo Map: maps how your projects' repos connect (APIs, topics, shared libraries, config), powered by Gortex and run locally | [Ray-Hughes/repo-map](https://github.com/Ray-Hughes/repo-map) |

Neither is `vaApproved`, so neither shows in the default library in VA mode.

In the app, the **Library** tab and the **Installed** tab show the same kind of
card: a fixed size, with the name, version, author, a description clipped to a
few lines, chips and a count of permissions. **See more** opens a dialog with the
whole description, each permission in words, the settings and the actions
(install, update, roll back, remove). Nothing expands in place, so the grid stays
even however much an extension has to say.

Install steps (`src/extensions/installer.js`):

1. Fetch the registry and pick the release (latest, or `--version`).
2. Download the asset and check its **SHA-256** against the registry (a local
   file uses `--sha256` or a sibling `<file>.sha256`). A mismatch stops here;
   nothing is unpacked.
3. Unpack with `node:zlib` and a small tar reader into
   `<extensions>/.staging/` (links, special files, absolute paths and `..` are
   refused; size and count are capped). No `npm install`.
4. Validate the manifest; check the `vesra` range (the release's and the
   manifest's) and `requires`.
5. Show the permissions and require confirmation.
6. Move to `<extensions>/<id>/<version>/`, record it in `extensions.json`,
   switch it on.

`<extensions>` is `%APPDATA%/Vesra/extensions` on Windows and
`~/.vesra/extensions` elsewhere (inside the data folder when `VESRA_DATA_DIR`
is set; `VESRA_EXTENSIONS_DIR` overrides). Update installs beside the old
version, keeps it, and rolls back automatically if a `verify` step fails (the
app verifies the new version starts). Uninstall removes the code and, unless
`--keep-data`, the extension's data. There is no telemetry: Vesra fetches the
registry and the asset and nothing else.

## VA mode

On when `extensions.json` says so, or `VESRA_VA_MODE=1`, or the memory bundle's
`vesra.toml` has `profile = "va_protected"`. In VA mode:

- the Audit built-in is forced on and cannot be turned off;
- the default library offers only `vaApproved` entries (a custom library URL is
  shown whole, since a team chose it);
- install, update, rollback, uninstall, enable, disable, grant and auto-disable
  are written to `extensions-audit.jsonl` in the data folder;
- `ctx.network.mode` is `"va"`.

## IPC for the app

For the Extensions screen. Every channel is wrapped by `main.js`'s `handle`, so
a call resolves to the data or rejects with `{ message, code? }`. Renderer
names are on `window.vesra.extensions`.

| renderer | channel | arguments | returns |
| --- | --- | --- | --- |
| `list()` | `ext:list` | | `[{ id, name, version, description, author, repo, kind: "builtin"\|"installed", core, forcedOn, enabled, active, status, reason, requires, permissions, granted, contributes, settings, previousVersion, autoDisabled, source }]`. `status` is `active`, `enabled`, `disabled`, `blocked` (a requirement is off), `incompatible`, `invalid` or `restarting`/`failed` |
| `contributions()` | `ext:contributions` | | `{ views, commands, cli, mcpTools, settings }` for what is on, each item carrying `extension`; the UI's registry |
| `toggle(id, enabled, { enableRequires?, cascade? })` | `ext:toggle` | | the extension's row. Throws on core, unmet requirements, VA audit |
| `library(search?)` | `ext:library` | | `[{ id, name, description, repo, author, latest, vaApproved, vesra, installed, updateAvailable }]` |
| `plan({ id, version? } \| { file, sha256? })` | `ext:plan` | | the confirmation: `{ token, id, name, version, author, sha256, checksumVerified, permissions: [{ permission, description }], newPermissions, requires, missingRequires, current }` |
| `install(token, confirmed, { enableRequires? })` | `ext:install` | | `{ id, version, enabled }`. `confirmed` must be `true` |
| `cancel(token)` | `ext:cancel` | | drops a plan |
| `update(id, confirmed)` | `ext:update` | | `{ id, version, previousVersion }` or `{ upToDate: true }`; `confirmed` answers a new-permission question |
| `rollback(id)` | `ext:rollback` | | |
| `remove(id, { keepData?, cascade? })` | `ext:remove` | | `{ id, removed, keptData }` |
| `setLibrary(url\|null)` | `ext:setLibrary` | | the address now in use |
| `getSettings(id)` / `setSetting(id, key, value)` | `ext:settings:get` / `ext:settings:set` | | the extension's settings |
| `runCommand(id, args)` / `runView(id, args)` | `ext:command` / `ext:view` | | what the extension's handler returned |
| `frame(html)` | `ext:frame` | | `{ url }` of a `vesra-ext:` page for a view's HTML; used by the app, not by extensions |
| `logs(id)` | `ext:logs` | | the tail of its log |
| `grant(id, permissions)` | `ext:grant` | | |
| `vaMode(value?)` | `ext:vaMode` | | whether VA mode is on (sets it when a boolean is given) |
| `githubStatus()` / `githubTest(host?)` | `ext:github:status` / `ext:github:test` | | the hosts and token sources; `{ ok, login, tokenSource, rate }` or `{ ok: false, message }`. Settings, Integrations |
| `agentStatus()` | `ext:agent:status` | | which agent would run, and the fix when none |
| `onEvent(fn)` | push `ext-event` | | `{ type: "changed", id?, change?, external? }` (refetch `list`) or `{ type: "notice", ... }` (for example `auto-disabled` with `id`, `name`, `message`, `log`) |

Built-in commands answer `{ navigate: "<view id>" }`; the UI maps view ids to
screens. A command of an installed extension may answer the same.

### Mounting an installed extension's view

A view in `contributes.views` of an installed extension that is on gets a row in
the sidebar under Extensions, an "Open" button on its card, and an entry in the
Ctrl+K palette (as do its `contributes.commands`). Opening it calls
`runView(id, { action: "ui", theme: "light" | "dark" })`; the handler answers
`{ html }`, one self-contained page. The host shows it in a frame with
`sandbox="allow-scripts"` (no same origin, so no access to the app, its storage or
`window.vesra`), served from the `vesra-ext:` scheme with a policy that allows
no network: `default-src 'none'`, inline script and style, `data:` images and
fonts. The scheme is needed because a `srcdoc` or `data:` frame inherits the
app's `script-src 'self'` and would run none of the page's scripts. The frame is
kept while the person is elsewhere in the app, so state in it survives.

The page gets `window.vesra.extensions` over `postMessage`:

| call | allowed when |
| --- | --- |
| `runView(id, args)` | `id` is one of the extension's own views |
| `runCommand(id, args)` | `id` is one of the extension's own commands |
| `notify(message)` | always (shown as a toast with the extension's name) |
| `openExternal(url)` | the manifest declares a `net:` permission, and the URL is http(s) |

Nothing else is reachable, so what the view can do is what its handlers can do
under the permissions granted. The host's design tokens (`--bg`, `--ink`,
`--accent` and the rest of the list in `ext-frame.js`) are set on `:root` of the
page, with `color-scheme`, and re-sent when the theme changes, so a page that
styles itself with them follows Paper and dark. They override a page's own
`data-theme`. Ctrl/Cmd+K, `[`, `]` and `,` are forwarded so the shortcuts work
while the frame has focus.

Settings declared in the manifest are fields in the extension's card on the
Extensions page and save as they change.

## MCP tools

`agent/mcp_server.js` hides a disabled built-in's tools from `tools/list` and
refuses a call to one with how to turn it on. It appends the tools of enabled
installed extensions (not on a read-only second-opinion server) and dispatches
calls to the extension's process. It re-reads `extensions.json` on every list
or call and sends `notifications/tools/list_changed` when it changes.

## Files and environment

| | |
| --- | --- |
| `<data>/extensions.json` | state: which are on, versions, grants, settings, `vaMode`, `libraryUrl` |
| `<data>/extensions-audit.jsonl` | the audit log |
| `<data>/extension-data/<id>/` | `ctx.storage` and `extension.log` |
| `VESRA_EXTENSIONS_DIR`, `VESRA_LIBRARY_URL`, `VESRA_VA_MODE`, `VESRA_EXT_DEFAULTS` | overrides described above |

## Tests

`tools/ext_manifest_test.js`, `ext_host_test.js`, `ext_installer_test.js`,
`ext_services_test.js` (ctx.github against a local mock server and a real git
credential helper, ctx.agent against a fake agent binary, checkouts against a
local git repo, the update rollback check),
`ext_projects_test.js` (`ctx.projects` and `list_project_repos` on both SQLite routes, `ctx.network.download` against a local server),
`ext_mcp_test.js`, `ext_frame_test.js` (the frame document, the bridge allowlist, the renderer wiring) and `ext_e2e_test.js` (all run in plain Node, no network; the
registry is served from a local http server). The end to end test needs
`../vesra-pr-review-seed`, or the old `../delphi-pr-review-seed` (or `VESRA_PR_REVIEW_SEED`) and skips without it.
