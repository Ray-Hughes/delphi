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
  /** memory:read / memory:write; the Memory built-in must be on. */
  memory: { remember(args: object): Promise<Json>; recall(args: object): Promise<Json> };
  /** fs:workspace; the Worktrees built-in must be on. */
  worktrees: { list(args?: object): Promise<Json>; create(args: object): Promise<Json>; remove(args: object): Promise<Json> };
  /** agent:session. Not configured until a session provider is set up. */
  agent: { startSession(args: object): Promise<Json>; resumeSession(args: object): Promise<Json>; stopSession(args: object): Promise<Json> };
  /** github:read, github:review for writes. request is not configured until a client is provided. */
  github: { request(args: { method?: string; path: string; body?: Json }): Promise<Json>; config(): Promise<{ host: string }> };
  ui: {
    registerView(id: string, handler: (args?: Json) => Json | Promise<Json>): Promise<void>;
    notify(message: string, options?: object): Promise<void>;
    openDialog(spec: object): Promise<Json>;
  };
  commands: { register(id: string, handler: (args?: Json) => Json | Promise<Json>): Promise<void>; execute(id: string, args?: Json): Promise<Json> };
  cli: { register(name: string, handler: (args: string[]) => Json | Promise<Json>): Promise<void> };
  mcp: { registerTool(name: string, spec: { description?: string; inputSchema?: object }, handler: (args: Json) => Json | Promise<Json>): Promise<void> };
  audit: { write(action: string, detail?: object): Promise<void> };
  /** fetch only reaches hosts granted as net:<host>. */
  network: { mode: "standard" | "va"; fetch(url: string, init?: object): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }> };
}

export interface Extension {
  activate(ctx: Context): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
