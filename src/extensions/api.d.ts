// Extension API v0 (ctx), as handed to activate(ctx). Documentation only: the
// repository has no TypeScript build, and nothing imports this file.
// See docs/extensions.md.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface ExtensionError extends Error {
  /** PERMISSION_DENIED, DEPENDENCY_DISABLED, NOT_CONFIGURED, NOT_DECLARED, NOT_FOUND */
  code: string;
}

export interface Context {
  apiVersion: string;
  extension: { id: string; version: string; name: string; dir: string; kind: "builtin" | "installed"; storageDir: string };
  storage: {
    dir: string;
    get(key: string): Promise<Json>;
    set(key: string, value: Json): Promise<void>;
    delete(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  settings: {
    get(key: string): Json | undefined;
    all(): Record<string, Json>;
    onChange(fn: (next: Record<string, Json>, previous: Record<string, Json>) => void): () => void;
  };
  /** tasks:read to read, tasks:write to change. Arguments are the MCP tools' own. */
  tasks: { list(args?: object): Promise<Json>; get(args: object): Promise<Json>; create(args: object): Promise<Json>; update(args: object): Promise<Json> };
  /**
   * projects:read; the Tasks built-in is core, so it is always on. list is the MCP tool list_projects; repos is list_project_repos:
   * per non-archived project, every folder attached to it (repos, workspace folders, the legacy project path), deduplicated by
   * resolved path, primary first. A folder that is gone is listed with exists: false. There is no change event: poll.
   */
  projects: {
    list(): Promise<Array<{ id: number; key: string; name: string; summary: string | null; status: string; open_tasks: number; notes: number }>>;
    repos(args?: { project?: number | string }): Promise<Array<{ project_id: number; key: string; name: string; repos: Array<{ path: string; name: string; primary: boolean; source: "repo" | "workspace" | "project"; exists: boolean }> }>>;
  };
  /** memory:read / memory:write; the Memory built-in must be on. footprints.list and verify need memory:read, record and walk memory:write; there is no forget. */
  memory: {
    remember(args: object): Promise<Json>; recall(args: object): Promise<Json>;
    footprints: { record(args: object): Promise<Json>; list(args?: object): Promise<Json>; verify(args?: object): Promise<Json>; walk(args?: object): Promise<Json> };
  };
  /** fs:workspace; the Worktrees built-in must be on. Without task_id, create makes a throwaway detached checkout of a PR head or ref. */
  worktrees: { list(args?: object): Promise<Json>; create(args: { repo?: string; pr?: number; ref?: string; sha?: string; expectSha?: string; task_id?: string; taskId?: string; name?: string; [k: string]: Json | undefined }): Promise<Json>; remove(args: object): Promise<Json> };
  /** agent:session. run needs a Copilot or Claude CLI, a command, or an Anthropic key; otherwise NOT_CONFIGURED. Sessions are not built yet. */
  agent: {
    run(args: { prompt: string; system?: string; schema?: object; model?: string; cwd?: string; timeoutMs?: number; runId?: string }): Promise<{ ok: true; text: string; data?: Json; usage: { inputTokens: number; outputTokens: number; costUsd: number | null; source: "reported" | "estimated" }; attempts: number; harness: string; durationMs: number; runId: string }>;
    cancel(runId: string): Promise<boolean>;
    status(): Promise<{ available: boolean; harness: string | null; fix: string | null }>;
    startSession(args: object): Promise<Json>; resumeSession(args: object): Promise<Json>; stopSession(args: object): Promise<Json>;
  };
  /** github:read, github:review for writes; net:github for the host. Tokens come from GH_TOKEN or git credential, never Delphi. */
  github: {
    request(args: { method?: string; path?: string; route?: string; params?: object; body?: Json; host?: string; accept?: string }): Promise<Json>;
    graphql(args: { query: string; variables?: object; host?: string }): Promise<Json>;
    paginate(args: { path: string; params?: object; host?: string; maxItems?: number }): Promise<Json[]>;
    test(args?: { host?: string }): Promise<{ ok: boolean; login?: string; message?: string }>;
    config(): Promise<{ host: string; hosts: object[] }>;
    pr: { [op in "get" | "files" | "diff" | "commits" | "comments" | "reviews" | "checks" | "list"]: (args: { owner: string; repo: string; number?: number; host?: string; maxItems?: number }) => Promise<Json> };
  };
  ui: {
    registerView(id: string, handler: (args?: Json) => Json | Promise<Json>): Promise<void>;
    notify(message: string, options?: object): Promise<void>;
    openDialog(spec: object): Promise<Json>;
  };
  commands: { register(id: string, handler: (args?: Json) => Json | Promise<Json>): Promise<void>; execute(id: string, args?: Json): Promise<Json> };
  cli: { register(name: string, handler: (args: string[]) => Json | Promise<Json>): Promise<void> };
  mcp: { registerTool(name: string, spec: { description?: string; inputSchema?: object }, handler: (args: Json) => Json | Promise<Json>): Promise<void> };
  audit: { write(action: string, detail?: object): Promise<void> };
  /**
   * fetch and download only reach hosts granted as net:<host> (https, or http on loopback; checked on every redirect hop).
   * fetch caps the body at 10 MB. download streams to <storageDir>/downloads/<name> (name defaults to the URL's last segment),
   * stops at maxBytes (default 100 MB, never more than 512 MB; TOO_LARGE), and with sha256 discards the file on a mismatch
   * (CHECKSUM_MISMATCH). Audited without the query string.
   */
  network: {
    mode: "standard" | "va";
    fetch(url: string, init?: object): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }>;
    download(url: string, options?: { sha256?: string; maxBytes?: number; name?: string; timeoutMs?: number }): Promise<{ path: string; bytes: number; sha256: string }>;
  };
}

export interface Extension {
  activate(ctx: Context): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
