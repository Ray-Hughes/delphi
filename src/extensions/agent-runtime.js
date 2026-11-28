/**
 * Runs one agent turn for an extension and hands back the answer, as text or as
 * JSON that has been checked against a schema.
 *
 * What it runs, in order (the `harness` setting narrows it):
 *   1. the GitHub Copilot CLI (`copilot`, non-interactive: --prompt, JSON lines),
 *   2. Claude Code (`claude -p`, stream-json),
 *   3. a command the person set in Settings, read as plain text,
 *   4. an Anthropic API key through Delphi's own chat (`backend.agentFallback`).
 * The argument lists are the rows in harness.js, so a flag that moves in a CLI
 * release is changed in one place. Neither runs with tools: a Copilot turn is
 * not given --allow-all-tools, and Claude is started with `--tools ""`, so an
 * extension's turn can read its prompt and answer and cannot touch the folder.
 *
 * The Copilot SDK (@github/copilot-sdk) is looked for and reported by detect()
 * but not driven: it is not a dependency of Delphi, and a path nobody can run
 * here is not one to ship.
 *
 * One bad answer is retried once, with what was wrong with it. Cancelling or
 * timing out kills the process (its whole tree on Windows). Token counts are
 * the CLI's own when it reports them and a character estimate when it does not,
 * and are written to the audit log with the cost when the CLI gives one. The
 * prompt and the answer are never written there.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { ExtensionError } = require("./errors");
const { validate, extractJson } = require("./schema");
const { redact } = require("./github-client");

const WINDOWS = process.platform === "win32";
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const ARGV_LIMIT = 28000;
const FIX = "Install the GitHub Copilot CLI (npm install -g @github/copilot) and sign in by running copilot and using /login, or install Claude Code (npm install -g @anthropic-ai/claude-code), or save an Anthropic API key under Settings, AI. A command can also be set under Settings, Integrations.";

/** A file's path as something spawn can run: a native file, or an npm .cmd shim resolved to what it launches. */
function resolveLaunch(file) {
  if (!WINDOWS || !/\.(cmd|bat)$/i.test(file)) return { file, args: [], env: {} };
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  const m = /"%dp0%\\([^"\r\n]+)"\s+%\*/i.exec(text);
  if (!m) return null;
  const target = path.join(path.dirname(file), m[1]);
  if (/\.exe$/i.test(target)) return fs.existsSync(target) ? { file: target, args: [], env: {} } : null;
  if (/\.[cm]?js$/i.test(target)) return fs.existsSync(target) ? { file: process.execPath, args: [target], env: { ELECTRON_RUN_AS_NODE: "1" } } : null;
  return null;
}

/** Finds a command the way a shell would, without a shell. */
function findExecutable(name, env = process.env) {
  const exts = WINDOWS ? [".exe", ".com", ".cmd", ".bat"] : [""];
  const candidates = [];
  if (path.isAbsolute(name)) candidates.push(name);
  else for (const dir of String(env.PATH || env.Path || "").split(path.delimiter)) if (dir) for (const e of exts) candidates.push(path.join(dir, name + e));
  for (const c of candidates) {
    try {
      if (!fs.statSync(c).isFile()) continue;
      if (!WINDOWS) fs.accessSync(c, fs.constants.X_OK);
      const launch = resolveLaunch(c);
      if (launch) return { path: c, ...launch };
    } catch { /* not here */ }
  }
  return null;
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (WINDOWS) {
    try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {}); } catch { /* gone */ }
  } else {
    try { child.kill("SIGTERM"); } catch { /* gone */ }
    setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 3000).unref();
  }
}

class AgentRuntime {
  /**
   * @param {object} options
   * @param {() => {harness?: string, command?: string, model?: string}} options.settings
   * @param {object} [options.harness]        harness.js, or a stand-in with { BUILTINS, expand, MAPPERS }
   * @param {object} [options.fallback]       { detect(): [{id, ready, detail}], send({prompt, system, model, cwd}): {text, usage} }
   */
  constructor({ settings, env = process.env, harness, fallback, now = Date.now } = {}) {
    this.settings = settings || (() => ({}));
    this.env = env;
    this._harness = harness;
    this.fallback = fallback || null;
    this.now = now;
    this.runs = new Map();
  }

  harness() {
    if (this._harness === undefined) {
      try { this._harness = require("../../harness"); } catch { this._harness = null; }
    }
    return this._harness;
  }

  row(key) { const h = this.harness(); return h && (h.BUILTINS || []).find((r) => r.key === key); }

  sdk() {
    try { return { installed: Boolean(require.resolve("@github/copilot-sdk")), wired: false }; } catch { return { installed: false, wired: false }; }
  }

  /** What could run, best first, and whether anything can. */
  async candidates() {
    const s = this.settings();
    const choice = String(s.harness || "auto").toLowerCase();
    const out = [];
    const cli = (key, label, rowKey = key) => {
      const row = this.row(rowKey);
      const command = s.command && String(s.command).trim() && choice === key ? String(s.command).trim() : (row ? row.command : key);
      const found = row ? findExecutable(command, this.env) : null;
      out.push({ id: key, kind: "cli", label, row, ready: Boolean(found), path: found ? found.path : null, launch: found, detail: found ? `found at ${found.path}` : row ? "not installed" : "harness table not available" });
    };
    if (choice === "auto" || choice === "copilot") cli("copilot", "GitHub Copilot CLI");
    if (choice === "auto" || choice === "claude") cli("claude", "Claude Code", "claude-code");
    if (choice === "custom") {
      const command = String(s.command || "").trim();
      const found = command ? findExecutable(command, this.env) : null;
      out.push({ id: "custom", kind: "cli", label: "Custom command", row: { key: "custom", label: "Custom command", parser: "text", args: ["-p", "{prompt}"] }, ready: Boolean(found), path: found ? found.path : null, launch: found, detail: command ? (found ? `found at ${found.path}` : `${command} was not found`) : "no command set" });
    }
    if ((choice === "auto" || choice === "anthropic") && this.fallback) {
      let ready = false, detail = "unavailable";
      try { const p = (await this.fallback.detect()).find((x) => x.id === "anthropic"); ready = Boolean(p && p.ready); detail = p ? p.detail : "no key saved"; } catch (error) { detail = error.message; }
      out.push({ id: "anthropic", kind: "fallback", label: "Anthropic API key", ready, detail });
    }
    return out;
  }

  async detect() {
    const list = await this.candidates();
    const pick = list.find((c) => c.ready) || null;
    return {
      available: Boolean(pick),
      harness: pick ? pick.id : null,
      kind: pick ? pick.kind : null,
      path: pick ? pick.path || null : null,
      candidates: list.map((c) => ({ id: c.id, kind: c.kind, label: c.label, ready: c.ready, detail: c.detail, path: c.path || null })),
      sdk: this.sdk(),
      fix: pick ? null : FIX,
    };
  }

  cancel(runId) {
    const run = this.runs.get(String(runId));
    if (!run) return false;
    run.abort("CANCELLED");
    return true;
  }

  async run(args = {}, meta = {}) {
    if (typeof args.prompt !== "string" || !args.prompt.trim()) throw new ExtensionError("agent.run needs a prompt.", "BAD_REQUEST");
    if (args.schema !== undefined && (args.schema === null || typeof args.schema !== "object")) throw new ExtensionError("schema must be a JSON Schema object.", "BAD_REQUEST");
    if (args.cwd && !(fs.existsSync(args.cwd) && fs.statSync(args.cwd).isDirectory())) throw new ExtensionError(`cwd is not a folder: ${args.cwd}`, "BAD_REQUEST");
    const runId = String(args.runId || crypto.randomUUID());
    if (this.runs.has(runId)) throw new ExtensionError(`A run called ${runId} is already going.`, "BAD_REQUEST");
    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || DEFAULT_TIMEOUT_MS, 1000), MAX_TIMEOUT_MS);

    const candidates = await this.candidates();
    const pick = candidates.find((c) => c.ready);
    if (!pick) {
      throw new ExtensionError(`No agent is available to run this. ${FIX}`, "NOT_CONFIGURED", { candidates: candidates.map((c) => ({ id: c.id, ready: c.ready, detail: c.detail })) });
    }

    const controller = new AbortController();
    let reason = null;
    const abort = (why) => { reason = reason || why; controller.abort(); };
    const timer = setTimeout(() => abort("TIMEOUT"), timeoutMs);
    this.runs.set(runId, { abort });

    const started = this.now();
    const usage = { inputTokens: 0, outputTokens: 0, costUsd: null, source: "reported" };
    let attempts = 0, code = "OK";
    try {
      const ask = async (prompt) => {
        attempts++;
        const turn = await this.turn(pick, { prompt, system: args.system, model: args.model || this.settings().model, cwd: args.cwd, signal: controller.signal });
        usage.inputTokens += turn.usage.input; usage.outputTokens += turn.usage.output;
        if (turn.cost != null) usage.costUsd = (usage.costUsd || 0) + turn.cost;
        if (!turn.usage.reported) { usage.source = "estimated"; usage.inputTokens += Math.ceil(prompt.length / 4) - turn.usage.input; usage.outputTokens += Math.ceil(turn.text.length / 4) - turn.usage.output; }
        return turn.text;
      };
      const finish = (extra) => ({ ok: true, runId, harness: pick.id, attempts, durationMs: this.now() - started, usage: { ...usage }, ...extra });
      const base = args.schema ? withSchema(args.prompt, args.schema) : args.prompt;
      let text = await this.guard(controller, () => ask(base), () => reason);
      if (!args.schema) return finish({ text });

      for (let round = 0; ; round++) {
        const found = extractJson(text);
        const problems = found.found ? validate(found.value, args.schema) : ["the reply held no JSON"];
        if (!problems.length) return finish({ text, data: found.value });
        if (round === 1) {
          code = "INVALID_OUTPUT";
          throw new ExtensionError(`The agent's answer did not match the schema after a retry: ${problems.slice(0, 5).join("; ")}`, "INVALID_OUTPUT", { problems, text: text.slice(0, 4000) });
        }
        const again = `${base}\n\nYour previous reply was not accepted: ${problems.slice(0, 8).join("; ")}.\nPrevious reply:\n${text.slice(0, 4000)}\n\nReply again with only the corrected JSON.`;
        text = await this.guard(controller, () => ask(again), () => reason);
      }
    } catch (error) {
      code = error.code || "ERROR";
      throw error;
    } finally {
      clearTimeout(timer);
      this.runs.delete(runId);
      if (meta.audit) {
        meta.audit({ action: "agent.run", runId, harness: pick.id, ok: code === "OK", code, attempts, schema: Boolean(args.schema), promptChars: args.prompt.length, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: usage.costUsd, tokenSource: usage.source, ms: this.now() - started });
      }
    }
  }

  /** Turns an abort into the error that says why. */
  async guard(controller, fn, why) {
    try { return await fn(); } catch (error) {
      if (controller.signal.aborted) {
        const r = why();
        throw new ExtensionError(r === "TIMEOUT" ? "The agent did not finish in time and was stopped." : "The agent run was cancelled.", r === "TIMEOUT" ? "TIMEOUT" : "CANCELLED");
      }
      throw error;
    }
  }

  /** One process (or one API call), start to finish. */
  async turn(pick, { prompt, system, model, cwd, signal }) {
    if (pick.kind === "fallback") {
      const r = await this.fallback.send({ provider: pick.id, prompt, system, model, cwd, signal });
      const text = String(r.text || "");
      if (!text.trim()) throw new ExtensionError("The agent answered nothing.", "AGENT_FAILED");
      const reported = Boolean(r.usage && (r.usage.input || r.usage.output));
      return { text, usage: { input: reported ? r.usage.input : 0, output: reported ? r.usage.output : 0, reported }, cost: null };
    }
    const h = this.harness();
    const template = typeof pick.row.args === "string" ? JSON.parse(pick.row.args) : pick.row.args;
    const wantsSystem = JSON.stringify(template).includes("{system}");
    const sent = system && !wantsSystem ? `${system}\n\n${prompt}` : prompt;
    const argv = [...pick.launch.args, ...h.expand(template, { prompt: sent, model, system: wantsSystem ? system : undefined, autoAllow: false })];
    if (WINDOWS && argv.join(" ").length > ARGV_LIMIT) {
      throw new ExtensionError("The prompt is too long to pass on a Windows command line. Put the material in files in the working folder and ask the agent to read them.", "PROMPT_TOO_LARGE");
    }
    const mapper = h.MAPPERS && h.MAPPERS[pick.row.parser];
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(pick.launch.file, argv, { cwd: cwd || undefined, stdio: ["ignore", "pipe", "pipe"], env: { ...this.env, ...pick.launch.env }, windowsHide: true });
      } catch (error) { reject(new ExtensionError(`Could not start ${pick.label}: ${redact(error.message)}`, "AGENT_FAILED")); return; }
      let text = "", errorText = "", stderr = "", buffer = "", cost = null, settled = false, finalText = "";
      const usage = { input: 0, output: 0, reported: false };
      const sumOutput = pick.id === "copilot";
      const onEvent = (e) => {
        if (e.type === "text") text += e.text;
        else if (e.type === "error") errorText = e.message;
        else if (e.type === "usage") {
          usage.reported = true;
          usage.input = Math.max(usage.input, e.input || 0);
          usage.output = sumOutput ? usage.output + (e.output || 0) : Math.max(usage.output, e.output || 0);
        }
      };
      // The mapper is stateful for some harnesses, so one is made per turn, not per line.
      const lineMapper = mapper ? mapper(onEvent) : null;
      const feed = (line) => {
        // Claude prices the turn and repeats the answer on its final line; the shared mapper reads only tokens and streamed deltas.
        if (line.includes("total_cost_usd") || line.includes('"result"')) {
          try {
            const m = JSON.parse(line);
            if (typeof m.total_cost_usd === "number") cost = m.total_cost_usd;
            if (m.type === "result" && typeof m.result === "string" && !m.is_error) finalText = m.result;
          } catch { /* not JSON */ }
        }
        lineMapper(line);
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (!mapper) { text += chunk; return; }
        buffer += chunk;
        let cut;
        while ((cut = buffer.indexOf("\n")) !== -1) { const line = buffer.slice(0, cut).trim(); buffer = buffer.slice(cut + 1); if (line) feed(line); }
      });
      child.stderr.on("data", (d) => { if (stderr.length < 4000) stderr += d; });
      const onAbort = () => { killTree(child); finish(new ExtensionError("stopped", "ABORTED")); };
      const finish = (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        if (error) reject(error); else resolve({ text, usage, cost });
      };
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (e) => finish(new ExtensionError(`Could not start ${pick.label}: ${redact(e.message)}`, "AGENT_FAILED")));
      child.on("close", (exit) => {
        if (mapper && buffer.trim()) feed(buffer.trim());
        if (!text.trim() && finalText.trim()) text = finalText;
        if (!text.trim()) {
          const why = errorText || stderr.trim().slice(-500) || `${pick.label} exited with code ${exit} and said nothing.`;
          return finish(new ExtensionError(redact(why), "AGENT_FAILED"));
        }
        finish(null);
      });
    });
  }
}

function withSchema(prompt, schema) {
  return `${prompt}\n\nReply with one JSON value that matches this JSON Schema, and nothing else: no prose and no code fences.\nSchema:\n${JSON.stringify(schema)}`;
}

module.exports = { AgentRuntime, findExecutable, resolveLaunch, FIX };
