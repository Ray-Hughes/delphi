const { contextBridge, ipcRenderer, webFrame } = require("electron");

// Every call returns {ok, data} or {ok:false, error}. Unwrapping here means the
// renderer can await a plain value and handle failure in one place, rather than
// every call site repeating the same check.
// A refusal keeps its code and details (UNSAVED with the files, IGNORED with
// what Finish would remove), so a window can offer the next step rather than
// match on the wording. The context bridge copies an Error as its message
// alone and drops every other property, so a coded refusal crosses as a plain
// object instead: message, code and details, and a toString that gives the
// message, so String(error) and `${error}` read the same as before. Anything
// without a code is still thrown as an Error, exactly as it always was.
const call = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) {
    if (!result.code) throw new Error(result.error);
    const message = String(result.error);
    throw { name: "Error", message, code: result.code, details: result.details || null, toString: () => message };
  }
  return result.data;
};

const api = {
  projects: {
    list: () => call("projects:list"),
    archived: () => call("projects:archived"),
    create: (payload) => call("projects:create", payload),
    update: (id, fields) => call("projects:update", id, fields),
    remove: (id, opts) => call("projects:delete", id, opts),
    contents: (id) => call("projects:contents", id),
  },
  tasks: {
    list: (opts) => call("tasks:list", opts),
    create: (payload) => call("tasks:create", payload),
    update: (id, fields) => call("tasks:update", id, fields),
    remove: (id) => call("tasks:delete", id),
    detail: (id) => call("tasks:detail", id),
    queue: (id, queue) => call("tasks:queue", id, queue),
    queueState: (queue, projectId) => call("queue:state", queue, projectId),
    queueRelease: (id, note) => call("queue:release", id, note),
    queueReclaim: (queue, projectId) => call("queue:reclaim", queue, projectId),
    comment: (id, body, author) => call("tasks:comment", id, body, author),
    uncomment: (id) => call("tasks:uncomment", id),
  },
  // A task's Sheet: its comments, each with a kind. Entries come back in one
  // shape whichever side wrote them; see sheet/store.js toEntry.
  sheets: {
    read: (taskId, opts) => call("sheet:read", taskId, opts),
    append: (taskId, payload) => call("sheet:append", taskId, payload),
    promote: (id, on) => call("sheet:promote", id, on),
    file: (id, kind, title) => call("sheet:file", id, kind, title),
    ask: (taskId, question, options) => call("sheet:ask", taskId, question, options),
    decide: (askId, choice, why) => call("sheet:decide", askId, choice, why),
    log: (id) => call("sheet:log", id),
    copy: (id, opts) => call("sheet:copy", id, opts),
    copyAll: (taskId, opts) => call("sheet:copyAll", taskId, opts),
    // Runs a command as a `$ ` entry. Resolves with the entry once it has
    // started or been refused; output arrives on onSheetRunOutput.
    run: (taskId, command) => call("sheet:run", taskId, command),
    interrupt: (entryId) => call("sheet:interrupt", entryId),
  },
  // A task's own folder and branch. Every call takes the Workbench id except
  // forTask, candidates, start and list. Start returns once the folder exists;
  // setup continues and reports on onWorkbenchEvent.
  workbench: {
    forTask: (taskId) => call("workbench:forTask", taskId),
    candidates: (taskId) => call("workbench:candidates", taskId),
    start: (taskId, opts) => call("workbench:start", taskId, opts),
    open: (id, target) => call("workbench:open", id, target),
    status: (id, opts) => call("workbench:status", id, opts),
    park: (id) => call("workbench:park", id),
    resume: (id) => call("workbench:resume", id),
    update: (id) => call("workbench:update", id),
    commit: (id, message) => call("workbench:commit", id, message),
    push: (id) => call("workbench:push", id),
    pr: (id, opts) => call("workbench:pr", id, opts),
    // opts: { confirm } with the token from finishPlan, or from an IGNORED
    // refusal's details, once a person has said those exact files can go.
    finishPlan: (id) => call("workbench:finishPlan", id),
    finish: (id, opts) => call("workbench:finish", id, opts),
    discardPlan: (id) => call("workbench:discardPlan", id),
    // opts: { confirm } with the plan's token, needed when plan.notKept is not empty.
    discard: (id, typed, opts) => call("workbench:discard", id, typed, opts),
    recreate: (id) => call("workbench:recreate", id),
    forget: (id) => call("workbench:forget", id),
    list: (opts) => call("workbench:list", opts),
    advanced: (id) => call("workbench:advanced", id),
  },
  notes: {
    list: (projectId) => call("notes:list", projectId),
    create: (payload) => call("notes:create", payload),
    update: (id, fields) => call("notes:update", id, fields),
    remove: (id) => call("notes:delete", id),
  },
  // The other agents. Turns come back on the same "ai-event" channel the built-in
  // chat uses, because from the window's side they are the same thing.
  harnesses: {
    list: (force) => call("harness:list", force),
    create: (payload) => call("harness:create", payload),
    update: (id, fields) => call("harness:update", id, fields),
    remove: (id) => call("harness:delete", id),
    trustCommand: (id, trust) => call("harness:trustCommand", id, trust),
    start: (payload) => call("harness:start", payload),
    stop: (sessionId) => call("harness:stop", sessionId),
  },
  // One agent asking another, and the leases that stop two of them colliding.
  handoffs: {
    list: (opts) => call("handoffs:list", opts),
    create: (payload) => call("handoffs:create", payload),
    cancel: (id) => call("handoffs:cancel", id),
  },
  // Jobs, for the Runs panel: handoffs, queued tasks and a person's own
  // requests, as one list. See agent/jobs.js for a run's shape.
  runs: {
    list: (opts) => call("runs:list", opts),
    get: (id) => call("runs:get", id),
    create: (payload) => call("runs:create", payload),
    // opts: { harnessHash } from the run as shown (run.harness_hash_now).
    approve: (id, opts) => call("runs:approve", id, opts),
    reject: (id, why) => call("runs:reject", id, why),
    stop: (id) => call("runs:stop", id),
    reply: (id, message) => call("runs:reply", id, message),
    review: (id, verdict) => call("runs:review", id, verdict),
    reorder: (ids) => call("runs:reorder", ids),
  },
  locks: {
    list: (projectId) => call("locks:list", projectId),
    release: (projectId, key, holder) => call("locks:release", projectId, key, holder),
  },
  pads: {
    list: (projectId) => call("pads:list", projectId),
    get: (id) => call("pads:get", id),
    create: (payload) => call("pads:create", payload),
    // write rather than update, because the body is the pad and replacing it is
    // the normal edit. The name is the one the MCP tool uses too.
    write: (id, fields) => call("pads:write", id, fields),
    append: (id, text) => call("pads:append", id, text),
    remove: (id) => call("pads:delete", id),
    tasks: (id) => call("pads:tasks", id),
  },
  links: {
    list: (projectId) => call("links:list", projectId),
    create: (payload) => call("links:create", payload),
    remove: (id) => call("links:delete", id),
  },
  organizers: {
    list: (projectId) => call("organizers:list", projectId),
    create: (payload) => call("organizers:create", payload),
    update: (id, fields) => call("organizers:update", id, fields),
    remove: (id) => call("organizers:delete", id),
  },
  // Items across projects. entity is task, note, scratchpad, link, organizer,
  // session or repo for move; task, note, scratchpad or link for the rest. A
  // refusal throws with code REFUSED and details.refusals, one sentence each.
  items: {
    // op: {op: move|copy|associate|dissociate, entity, id, to, options}. Never
    // throws for a refusal: it lists them, so a picker can show why.
    plan: (op) => call("items:plan", { op }),
    // options: {keepInSource, detach, organizerId, pad: "keep"|"carry", targetPadId, tasks: "follow"|"stay"}
    move: (entity, id, to, options) => call("items:move", { entity, id, to, options }),
    // options: {subtasks = true, ledger = true, derive = false, organizerId}
    copy: (entity, id, to, options) => call("items:copy", { entity, id, to, options }),
    associate: (entity, id, projectId) => call("items:associate", { entity, id, projectId }),
    dissociate: (entity, id, projectId) => call("items:dissociate", { entity, id, projectId }),
    where: (entity, id) => call("items:where", { entity, id }),
    // evaluate: "oracle" (default) | "agent" (off, says so) | "none"
    flag: (entity, id, note, evidence, evaluate) => call("items:flag", { entity, id, note, evidence, evaluate }),
    rehomePlan: (projectId) => call("items:rehomePlan", projectId),
    rehome: (projectId) => call("items:rehome", projectId),
  },
  // Flags on items that may be misfiled. list(opts) takes {status, projectId,
  // source, entity, entityId}; with {needsYou: true} it returns Needs you rows.
  flags: {
    list: (opts) => call("flags:list", opts),
    get: (id) => call("flags:get", id),
    reply: (id, body) => call("flags:reply", id, body),
    evaluate: (id, opts) => call("flags:evaluate", id, opts),
    approve: (id, opts) => call("flags:approve", id, opts),
    reject: (id, opts) => call("flags:reject", id, opts),
    withdraw: (id) => call("flags:withdraw", id),
    sweep: (opts) => call("flags:sweep", opts),
  },
  vault: {
    export: () => call("vault:export"),
    reveal: () => call("vault:reveal"),
  },
  ai: {
    providers: (force) => call("ai:providers", force),
    hasKey: () => call("ai:hasKey"),
    setKey: (key) => call("ai:setKey", key),
    send: (payload) => call("ai:send", payload),
  },
  term: {
    start: (payload) => call("term:start", payload),
    write: (id, text) => call("term:write", id, text),
    stop: (id) => call("term:stop", id),
    sessions: () => call("term:sessions"),
  },
  git: {
    status: (folder) => call("git:status", folder),
    commit: (folder, message, opts) => call("git:commit", folder, message, opts),
    log: (folder, limit) => call("git:log", folder, limit),
  },
  workspaces: {
    list: () => call("workspaces:list"),
    create: (payload) => call("workspaces:create", payload),
    update: (id, fields) => call("workspaces:update", id, fields),
    remove: (id) => call("workspaces:delete", id),
    projects: (id) => call("workspaces:projects", id),
    forProject: (projectId) => call("workspaces:forProject", projectId),
    link: (projectId, workspaceId, opts) => call("workspaces:link", projectId, workspaceId, opts),
    unlink: (projectId, workspaceId) => call("workspaces:unlink", projectId, workspaceId),
  },
  sessions: {
    list: (projectId) => call("sessions:list", projectId),
    get: (id) => call("sessions:get", id),
    create: (payload) => call("sessions:create", payload),
    update: (id, fields) => call("sessions:update", id, fields),
    remove: (id) => call("sessions:delete", id),
    changes: (id) => call("sessions:changes", id),
    archive: (id) => call("sessions:archive", id),
    archived: (projectId) => call("sessions:archived", projectId),
    restore: (id) => call("sessions:restore", id),
    addUsage: (id, usage) => call("sessions:addUsage", id, usage),
  },
  messages: {
    list: (sessionId) => call("messages:list", sessionId),
    append: (payload) => call("messages:append", payload),
    update: (id, fields) => call("messages:update", id, fields),
  },
  fs: {
    createFolder: (parent, name) => call("fs:createFolder", parent, name),
    folderExists: (folder) => call("fs:folderExists", folder),
    reveal: (target) => call("fs:reveal", target),
  },
  dialog: {
    pickFolder: (title, options) => call("dialog:pickFolder", title, options),
  },
  alerts: {
    list: (opts) => call("alerts:list", opts),
    create: (payload) => call("alerts:create", payload),
    update: (id, fields) => call("alerts:update", id, fields),
    remove: (id) => call("alerts:delete", id),
    snooze: (id) => call("alerts:snooze", id),
    act: (id) => call("alerts:act", id),
  },
  repos: {
    list: (projectId) => call("repos:list", projectId),
    create: (payload) => call("repos:create", payload),
    setPrimary: (id) => call("repos:setPrimary", id),
    remove: (id) => call("repos:delete", id),
    // base_branch, setup_cmd and copy_files: the per repository Workbench settings.
    update: (id, fields) => call("repos:update", id, fields),
  },
  oracle: {
    stats: () => call("oracle:stats"),
    rebuild: () => call("oracle:rebuild"),
    context: (name) => call("oracle:context", name),
    graph: (opts) => call("oracle:graph", opts),
    nearest: (query, opts) => call("oracle:nearest", query, opts),
    reindex: (force) => call("oracle:reindex", force),
    provider: () => call("oracle:provider"),
  },
  audit: {
    list: (limit) => call("audit:list", limit),
    project: (projectId, limit) => call("audit:project", projectId, limit),
    undo: (id) => call("audit:undo", id),
    undoLast: (n) => call("audit:undoLast", n),
  },
  recent: (limit) => call("recent", limit),
  search: (q) => call("search", q),
  stats: () => call("stats"),
  memory: Object.fromEntries([
    "status", "overview", "list", "detail", "improve", "verify", "forget", "edit", "bulk", "graph",
    "jobs", "claim", "submit", "fail", "retry", "consolidate", "lastConsolidate", "revertTuning",
    "cache", "cacheClear", "cacheSweep", "sweepStale", "auditShow", "auditVerify", "auditExport",
    "setProfile", "setRedaction", "phrases", "encryption", "integrity", "vacuum", "erase", "footprintsAvailable",
    "init", "bundleExport", "bundleImport",
  ].map((name) => [name, (args) => call(`memory:${name}`, args)])),
  footprints: {
    list: (args) => call("memory:fp:list", args),
    get: (id) => call("memory:fp:get", id),
    verify: (id) => call("memory:fp:verify", id),
    walk: (id, outcome) => call("memory:fp:walk", id, outcome),
    forget: (id) => call("memory:fp:forget", id),
  },
  // Extensions. Every call resolves to the data or throws with the message.
  // See docs/extensions.md for the shapes.
  extensions: {
    list: () => call("ext:list"),
    contributions: () => call("ext:contributions"),
    toggle: (id, enabled, options = {}) => call("ext:toggle", { id, enabled, ...options }),
    library: (search) => call("ext:library", { search }),
    plan: (source) => call("ext:plan", source),
    install: (token, confirmed, options = {}) => call("ext:install", { token, confirmed, ...options }),
    cancel: (token) => call("ext:cancel", { token }),
    update: (id, confirmed) => call("ext:update", { id, confirmed }),
    rollback: (id) => call("ext:rollback", { id }),
    remove: (id, options = {}) => call("ext:remove", { id, ...options }),
    setLibrary: (url) => call("ext:setLibrary", { url }),
    getSettings: (id) => call("ext:settings:get", { id }),
    setSetting: (id, key, value) => call("ext:settings:set", { id, key, value }),
    runCommand: (id, args) => call("ext:command", { id, args }),
    runView: (id, args) => call("ext:view", { id, args }),
    frame: (html) => call("ext:frame", { html }),
    logs: (id) => call("ext:logs", { id }),
    grant: (id, permissions) => call("ext:grant", { id, permissions }),
    vaMode: (value) => call("ext:vaMode", { value }),
    githubStatus: () => call("ext:github:status"),
    githubTest: (host) => call("ext:github:test", { host }),
    agentStatus: () => call("ext:agent:status"),
    // { type: "changed", id? } or { type: "notice", id, message }
    onEvent: (fn) => ipcRenderer.on("ext-event", (_e, payload) => fn(payload)),
  },
  settings: {
    get: () => call("settings:get"),
    set: (fields) => call("settings:set", fields),
    setHotkey: (accelerator) => call("settings:setHotkey", accelerator),
  },
  app: {
    // Where your data lives: { path, dbId, createdAt, dataDir, resolvedBy,
    // checkoutDbIgnored (a path or null), checkoutNoticeDue }. See
    // app:dataInfo in main.js.
    dataInfo: () => call("app:dataInfo"),
    about: () => call("app:about"),
    checkUpdate: () => call("app:checkUpdate"),
    openLogs: () => call("app:openLogs"),
    doctor: () => call("app:doctor"),
  },
  // The window buttons the page draws itself: action is minimize, maximize,
  // close or state. Resolves to { maximized, fullscreen }.
  win: {
    control: (action) => call("win:control", action),
    onState: (fn) => ipcRenderer.on("win-state", (_e, payload) => fn(payload)),
  },
  hide: () => ipcRenderer.send("hide"),
  openExternal: (url) => ipcRenderer.send("open-external", url),
  onShown: (fn) => ipcRenderer.on("shown", fn),
  onMode: (fn) => ipcRenderer.on("mode", (_e, payload) => fn(payload)),
  onAlertsChanged: (fn) => ipcRenderer.on("alerts-changed", fn),
  // Another process (an agent, the command line) wrote to the database.
  onDbChanged: (fn) => ipcRenderer.on("db-changed", () => fn()),
  onFocusTask: (fn) => ipcRenderer.on("focus-task", (_e, payload) => fn(payload)),
  // Progress of a Workbench Start: { workbenchId, taskId, phase, text }, phase
  // one of fetching, creating, copying, setup, ready, failed.
  // A composer run's output as it arrives, { entryId, taskId, chunk }, and its
  // finished entry, { entryId, taskId, entry }.
  onSheetRunOutput: (fn) => ipcRenderer.on("sheet-run-output", (_e, payload) => fn(payload)),
  onSheetRunDone: (fn) => ipcRenderer.on("sheet-run-done", (_e, payload) => fn(payload)),
  onWorkbenchEvent: (fn) => ipcRenderer.on("workbench-event", (_e, payload) => fn(payload)),
  // A flag changed, here or by an agent: { change, flagId } or { external: true }.
  // Fetch flags:list again.
  onFlagsChanged: (fn) => ipcRenderer.on("flags-changed", (_e, payload) => fn(payload || {})),
  // A job changed: { id, state, project_id }. Fetch the list again.
  onRunsChanged: (fn) => ipcRenderer.on("runs-changed", (_e, payload) => fn(payload)),
  // A task with a live Workbench was marked done in the app: offer Finish.
  // { taskId, workbenchId, taskTitle, path, branch, state }
  onWorkbenchPrompt: (fn) => ipcRenderer.on("workbench-prompt", (_e, payload) => fn(payload)),
  // A reply and command output both arrive a piece at a time, because the
  // renderer can neither make the request nor spawn the process. Register these
  // once, at module scope: none of the listeners in this file can be removed, so
  // one added inside a render would stack up another copy on every repaint.
  onAiEvent: (fn) => ipcRenderer.on("ai-event", (_e, payload) => fn(payload)),
  onTermEvent: (fn) => ipcRenderer.on("term-event", (_e, payload) => fn(payload)),
  // The application menu cannot touch the page directly, so every item that acts
  // on what is displayed arrives here as one message.
  onMenu: (fn) => ipcRenderer.on("menu", (_e, payload) => fn(payload)),
};

contextBridge.exposeInMainWorld("vesra", api);
// legacy: delphi, remove in 2.2. Code written for Delphi reads window.delphi; it is
// the same object, set in the page so that window.delphi === window.vesra holds.
webFrame.executeJavaScript("window.delphi = window.vesra;").catch(() => contextBridge.exposeInMainWorld("delphi", api));
