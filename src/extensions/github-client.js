/**
 * An authenticated GitHub client for extensions: REST and GraphQL, github.com or
 * an Enterprise host, with the token found at call time and never kept anywhere
 * but this process's memory.
 *
 * Where a token comes from, in order:
 *   1. GH_TOKEN or GITHUB_TOKEN, for the default host only. Sending one host's
 *      token to another is how a token leaks, so the other hosts in the list do
 *      not see it.
 *   2. GH_ENTERPRISE_TOKEN or GITHUB_ENTERPRISE_TOKEN, for any host that is not
 *      github.com (the names `gh` uses).
 *   3. `git credential fill` for that host, which is whatever the person already
 *      signed in with (Git Credential Manager, the keychain, `gh auth setup-git`).
 * Delphi's own database and settings never hold a token.
 *
 * A host `H` other than github.com is reached at https://H/api/v3 and
 * https://H/api/graphql. A loopback host (a test server) is reached over http.
 *
 * Every call can be reported to `meta.audit`; what is reported is the method, the
 * path without its query, the status and the rate limit left, and it goes through
 * redact() first so a token cannot reach the log by accident.
 */

const { spawn } = require("child_process");
const { ExtensionError } = require("./errors");

const DEFAULT_HOST = "github.com";
const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);
const NAME_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_BODY = 20 * 1024 * 1024;
const TOKEN_TTL_MS = 5 * 60 * 1000;
const TOKEN_SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g;

const hostName = (host) => host.replace(/:\d+$/, "");

/** `https://Host/x`, `HOST` and `api.github.com` all name one host. Throws BAD_HOST. */
function normalizeHost(value) {
  let h = String(value == null ? "" : value).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  if (h === "api.github.com") h = DEFAULT_HOST;
  if (!HOST_RE.test(h)) throw new ExtensionError(`Not a GitHub host: ${String(value).slice(0, 80)}`, "BAD_HOST");
  return h;
}

/** A setting written by a person: separated by commas, spaces or new lines. Bad entries are dropped. */
function parseHosts(text) {
  const out = [];
  for (const part of String(text || "").split(/[\s,;]+/)) {
    if (!part) continue;
    try { const h = normalizeHost(part); if (!out.includes(h)) out.push(h); } catch { /* shown as missing, not fatal */ }
  }
  return out;
}

function endpoints(host) {
  if (host === DEFAULT_HOST) return { rest: "https://api.github.com", graphql: "https://api.github.com/graphql" };
  const scheme = LOOPBACK.has(hostName(host)) ? "http" : "https";
  return { rest: `${scheme}://${host}/api/v3`, graphql: `${scheme}://${host}/api/graphql` };
}

/** Takes anything that looks like a credential out of text, plus any literal secrets named. */
function redact(value, secrets = []) {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined) return text;
  for (const s of secrets) if (s && s.length >= 8) text = text.split(s).join("[redacted]");
  text = text.replace(TOKEN_SHAPES, "[redacted]");
  text = text.replace(/\b(bearer\s+)[A-Za-z0-9._~+\/=-]{12,}/gi, "$1[redacted]");
  return text.replace(/\b(authorization["']?\s*[:=]\s*["']?(?:bearer|token|basic)\s+)[^\s"',}]+/gi, "$1[redacted]");
}

function redactDeep(value, secrets) {
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, secrets)]));
  return value;
}

/** `GET /repos/{owner}/{repo}` plus params becomes a method, a path and what is left for the query or body. */
function fromRoute(route, params = {}) {
  const m = /^\s*([A-Za-z]+)\s+(\/\S*)\s*$/.exec(String(route || ""));
  if (!m) throw new ExtensionError(`Not a route: ${String(route).slice(0, 80)}. Write it like "GET /repos/{owner}/{repo}".`, "BAD_REQUEST");
  const rest = { ...params };
  const path = m[2].replace(/\{(\w+)\}/g, (_, key) => {
    if (rest[key] === undefined || rest[key] === null) throw new ExtensionError(`The route needs ${key}.`, "BAD_REQUEST");
    const v = String(rest[key]);
    delete rest[key];
    return encodeURIComponent(v);
  });
  return { method: m[1].toUpperCase(), path, rest };
}

function parseLink(header) {
  const out = {};
  for (const part of String(header || "").split(/,\s*(?=<)/)) {
    const m = /<([^>]+)>\s*;\s*rel="([^"]+)"/.exec(part);
    if (m) out[m[2]] = m[1];
  }
  return out;
}

function firstArray(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") for (const v of Object.values(data)) if (Array.isArray(v)) return v;
  return [];
}

/** `git credential fill` for one host. Never prompts: a person is not there to answer. */
function gitCredential(host, { env = process.env, gitCommand = "git", timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    const protocol = LOOPBACK.has(hostName(host)) ? "http" : "https";
    let child;
    try {
      child = spawn(gitCommand, ["credential", "fill"], {
        env: { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
        stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      });
    } catch { resolve(null); return; }
    let out = "";
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(null);
      const m = /^password=(.*)$/m.exec(out);
      resolve(m && m[1].trim() ? m[1].trim() : null);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(`protocol=${protocol}\nhost=${host}\n\n`);
  });
}

class GitHubClient {
  /**
   * @param {object} options
   * @param {() => {host: string, hosts: string[]}} options.config  the default host and every host that may be used
   */
  constructor({ config, env = process.env, fetchImpl, credential, sleep, now = Date.now, maxWaitMs = 60000, timeoutMs = 30000, gitCommand = "git" } = {}) {
    this.config = config || (() => ({ host: DEFAULT_HOST, hosts: [DEFAULT_HOST] }));
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.credential = credential || ((host) => gitCredential(host, { env, gitCommand }));
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = now;
    this.maxWaitMs = maxWaitMs;
    this.timeoutMs = timeoutMs;
    this.tokens = new Map();
    this.rates = new Map();
  }

  hostFor(requested) {
    const cfg = this.config();
    const host = requested ? normalizeHost(requested) : normalizeHost(cfg.host);
    if (!cfg.hosts.includes(host)) {
      throw new ExtensionError(`${host} is not one of the GitHub hosts set in Settings, Integrations (${cfg.hosts.join(", ")}).`, "BAD_HOST");
    }
    return host;
  }

  /** The token for a host and where it came from, or null. Cached in memory for a few minutes. */
  async token(host, { fresh = false } = {}) {
    const cached = this.tokens.get(host);
    if (!fresh && cached && this.now() - cached.at < TOKEN_TTL_MS) return cached;
    const cfg = this.config();
    let found = null;
    const fromEnv = (names) => {
      for (const name of names) {
        const v = this.env[name];
        if (v && String(v).trim()) return { token: String(v).trim(), source: `env:${name}` };
      }
      return null;
    };
    if (host === normalizeHost(cfg.host)) found = fromEnv(["GH_TOKEN", "GITHUB_TOKEN"]);
    if (!found && host !== DEFAULT_HOST) found = fromEnv(["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]);
    if (!found) {
      const token = await this.credential(host);
      if (token) found = { token, source: "git-credential" };
    }
    if (!found) { this.tokens.delete(host); return null; }
    const entry = { ...found, at: this.now() };
    this.tokens.set(host, entry);
    return entry;
  }

  forget(host) { if (host) this.tokens.delete(host); else this.tokens.clear(); }

  /** What is known without a network call: the hosts, which have a token, and the last rate limit seen. */
  async status() {
    const cfg = this.config();
    const hosts = [];
    for (const host of cfg.hosts) {
      const cred = await this.token(host);
      hosts.push({ host, default: host === normalizeHost(cfg.host), api: endpoints(host).rest, tokenSource: cred ? cred.source : null, rate: this.rates.get(host) || null });
    }
    return { host: normalizeHost(cfg.host), hosts, configured: hosts.some((h) => h.tokenSource) };
  }

  resolveUrl(host, args) {
    const ep = endpoints(host);
    if (args.graphql) return ep.graphql;
    if (args.absolute) {
      const u = new URL(args.absolute);
      const base = new URL(ep.rest);
      if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname === "/" ? "/" : base.pathname)) {
        throw new ExtensionError("GitHub sent a link to somewhere else; it was not followed.", "BAD_REQUEST");
      }
      return u.href;
    }
    const p = String(args.path || "");
    if (!p.startsWith("/") || p.startsWith("//") || /[\s\\]/.test(p) || p.split("?")[0].split("/").includes("..")) {
      throw new ExtensionError(`Not a GitHub path: ${p.slice(0, 80)}`, "BAD_REQUEST");
    }
    return ep.rest + p;
  }

  /**
   * One request, with auth, rate limit waits and a single retry on a stale
   * token or a gateway error. Returns { status, data, headers, rate, host }.
   */
  async send(args, meta = {}) {
    let method = String(args.method || "GET").toUpperCase();
    let params = args.params || {};
    let body = args.body;
    let route = args;
    if (args.route) {
      const r = fromRoute(args.route, args.params);
      method = r.method; params = r.rest; route = { ...args, path: r.path };
    }
    const host = this.hostFor(args.host);
    const read = method === "GET" || method === "HEAD";
    let url = this.resolveUrl(host, route);
    if (read && Object.keys(params).length) {
      const u = new URL(url);
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
      url = u.href;
    } else if (!read && body === undefined && Object.keys(params).length) body = params;

    const started = this.now();
    const record = { host, method, path: new URL(url).pathname, graphql: Boolean(args.graphql) };
    let secret = null;
    try {
      const result = await this.attempt({ host, method, url, body, accept: args.accept, headers: args.headers, timeoutMs: args.timeoutMs }, (t) => { secret = t; });
      if (meta.audit) meta.audit(redactDeep({ ...record, status: result.status, ok: true, ms: this.now() - started, rateRemaining: result.rate ? result.rate.remaining : null }, [secret]));
      return result;
    } catch (error) {
      if (meta.audit) meta.audit(redactDeep({ ...record, status: error.status || null, ok: false, code: error.code || "ERROR", ms: this.now() - started }, [secret]));
      error.message = redact(error.message, [secret]);
      throw error;
    }
  }

  async attempt({ host, method, url, body, accept, headers: extra, timeoutMs }, noteSecret) {
    const impl = this.fetchImpl || globalThis.fetch;
    let staleRetried = false, gatewayRetried = false, rateRetries = 0;
    for (;;) {
      const cred = await this.token(host, { fresh: staleRetried });
      if (!cred) {
        throw new ExtensionError(
          `No GitHub token for ${host}. Set GH_TOKEN (or GITHUB_TOKEN${host === DEFAULT_HOST ? "" : ", or GH_ENTERPRISE_TOKEN"}), or sign in so that \`git credential fill\` returns one for ${host} (for example \`gh auth setup-git --hostname ${host}\`, or Git Credential Manager).`,
          "NOT_CONFIGURED");
      }
      noteSecret(cred.token);
      const res = await this.fetchSameOrigin(impl, url, {
        method,
        headers: {
          authorization: `Bearer ${cred.token}`,
          accept: accept || "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Delphi-Extension-Host",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(extra || {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs || this.timeoutMs),
      });
      const headers = {};
      res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      const text = await res.text();
      if (text.length > MAX_BODY) throw new ExtensionError("The GitHub response is larger than 20 MB.", "TOO_LARGE");
      let data = text;
      if (/json/i.test(headers["content-type"] || "")) { try { data = text ? JSON.parse(text) : null; } catch { /* leave as text */ } }
      if (res.status === 204) data = null;

      const rate = headers["x-ratelimit-limit"] ? {
        limit: Number(headers["x-ratelimit-limit"]), remaining: Number(headers["x-ratelimit-remaining"]),
        reset: headers["x-ratelimit-reset"] ? new Date(Number(headers["x-ratelimit-reset"]) * 1000).toISOString() : null,
        resource: headers["x-ratelimit-resource"] || null,
      } : null;
      if (rate) this.rates.set(host, rate);
      if (res.status < 400) return { status: res.status, data, headers, rate, host, tokenSource: cred.source };

      const message = redact(String((data && data.message) || (typeof data === "string" ? data.slice(0, 200) : "") || res.statusText || "request failed"), [cred.token]);
      const retryAfter = Number(headers["retry-after"]);
      const limited = res.status === 429 || (res.status === 403 && (headers["x-ratelimit-remaining"] === "0" || retryAfter > 0 || /rate limit|abuse/i.test(message)));
      if (limited) {
        const reset = Number(headers["x-ratelimit-reset"]);
        const waitMs = retryAfter > 0 ? retryAfter * 1000 : reset ? Math.max(0, reset * 1000 - this.now()) + 1000 : 60000;
        if (rateRetries < 2 && waitMs <= this.maxWaitMs) { rateRetries++; await this.sleep(waitMs); continue; }
        throw new ExtensionError(`GitHub's rate limit for ${host} is used up${rate && rate.reset ? `; it resets at ${rate.reset}` : ""}.`, "RATE_LIMITED", { status: res.status, retryAfterMs: waitMs, resetAt: rate ? rate.reset : null });
      }
      if (res.status === 401) {
        // A token from a credential helper may have been refreshed since it was cached.
        if (!staleRetried && cred.source === "git-credential") { staleRetried = true; this.tokens.delete(host); continue; }
        throw new ExtensionError(`${host} rejected the token (401). It may be expired, revoked or for another host. Sign in again or set a new GH_TOKEN.`, "UNAUTHORIZED", { status: 401 });
      }
      if ([502, 503, 504].includes(res.status) && method === "GET" && !gatewayRetried) { gatewayRetried = true; await this.sleep(500); continue; }
      const sso = headers["x-github-sso"] ? " The token needs to be authorised for SSO on this organisation." : "";
      const code = res.status === 403 ? "FORBIDDEN" : res.status === 404 ? "NOT_FOUND" : res.status === 422 ? "INVALID" : "GITHUB_ERROR";
      const hint = res.status === 404 ? " (GitHub also answers 404 for a private repository the token cannot see)" : "";
      throw new ExtensionError(`GitHub answered ${res.status} for ${method} ${new URL(url).pathname}: ${message}${hint}${sso}`, code, { status: res.status });
    }
  }

  /** Follows redirects by hand, and only within the same origin, so the token never goes anywhere else. */
  async fetchSameOrigin(impl, url, init) {
    let target = url;
    let current = init;
    for (let hop = 0; hop < 4; hop++) {
      const res = await impl(target, { ...current, redirect: "manual" });
      const location = res.status >= 300 && res.status < 400 && res.headers.get("location");
      if (!location) return res;
      const next = new URL(location, target);
      if (next.origin !== new URL(target).origin) throw new ExtensionError("GitHub redirected the request to another host; it was not followed.", "BAD_REQUEST");
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && current.method === "POST")) current = { ...current, method: "GET", body: undefined };
      target = next.href;
    }
    throw new ExtensionError("Too many redirects from GitHub.", "BAD_REQUEST");
  }

  /** Response data only. Text for a diff. */
  async request(args, meta) { return (await this.send(args, meta)).data; }

  async graphql({ query, variables, host } = {}, meta) {
    if (typeof query !== "string" || !query.trim()) throw new ExtensionError("graphql needs a query.", "BAD_REQUEST");
    const r = await this.send({ host, graphql: true, method: "POST", body: { query, variables: variables || {} } }, meta);
    const errors = r.data && r.data.errors;
    if (Array.isArray(errors) && errors.length) {
      const limited = errors.some((e) => e && e.type === "RATE_LIMITED");
      throw new ExtensionError(redact(`GitHub GraphQL: ${errors.map((e) => e.message).join("; ")}`), limited ? "RATE_LIMITED" : "GRAPHQL_ERROR", { errors: redactDeep(errors) });
    }
    return r.data ? r.data.data : null;
  }

  /** Every item across pages, following GitHub's Link header. Stops at maxItems (default 3000, GitHub's own cap on PR files). */
  async paginate(args = {}, meta) {
    const maxItems = Math.max(1, Math.min(Number(args.maxItems) || 3000, 10000));
    const maxPages = Math.max(1, Math.min(Number(args.maxPages) || 100, 200));
    const items = [];
    let next = { ...args, params: { per_page: 100, ...(args.params || {}) } };
    for (let pages = 0; next && pages < maxPages && items.length < maxItems; pages++) {
      const r = await this.send(next, meta);
      items.push(...firstArray(r.data));
      const link = parseLink(r.headers.link).next;
      next = link ? { host: args.host, method: "GET", absolute: link, timeoutMs: args.timeoutMs } : null;
    }
    return items.slice(0, maxItems);
  }

  /** The pull request helpers. `a` is { owner, repo, number, host?, ... }. */
  async pr(op, a = {}, meta) {
    const owner = String(a.owner || ""), repo = String(a.repo || "");
    if (!NAME_RE.test(owner) || !NAME_RE.test(repo)) throw new ExtensionError("A pull request call needs owner and repo.", "BAD_REQUEST");
    const base = `/repos/${owner}/${repo}`;
    const base_ = { host: a.host };
    const num = Number(a.number);
    if (op !== "list" && !(Number.isInteger(num) && num > 0)) throw new ExtensionError("A pull request call needs number.", "BAD_REQUEST");
    const at = `${base}/pulls/${num}`;
    switch (op) {
      case "get": return this.request({ ...base_, path: at }, meta);
      case "diff": return this.request({ ...base_, path: at, accept: "application/vnd.github.diff" }, meta);
      case "files": return this.paginate({ ...base_, path: `${at}/files`, maxItems: a.maxItems }, meta);
      case "commits": return this.paginate({ ...base_, path: `${at}/commits`, maxItems: a.maxItems }, meta);
      case "comments": return this.paginate({ ...base_, path: `${at}/comments`, maxItems: a.maxItems }, meta);
      case "reviews": return this.paginate({ ...base_, path: `${at}/reviews`, maxItems: a.maxItems }, meta);
      case "list": return this.paginate({ ...base_, path: `${base}/pulls`, params: { state: a.state || "open", ...(a.base ? { base: a.base } : {}), ...(a.head ? { head: a.head } : {}), ...(a.sort ? { sort: a.sort } : {}), ...(a.direction ? { direction: a.direction } : {}) }, maxItems: a.maxItems || 300 }, meta);
      case "checks": {
        const pr = await this.request({ ...base_, path: at }, meta);
        const sha = pr && pr.head && pr.head.sha;
        if (!sha) throw new ExtensionError("The pull request has no head commit.", "GITHUB_ERROR");
        const checkRuns = await this.paginate({ ...base_, path: `${base}/commits/${sha}/check-runs`, maxItems: a.maxItems }, meta);
        const combined = await this.request({ ...base_, path: `${base}/commits/${sha}/status` }, meta);
        return { sha, checkRuns, state: combined ? combined.state : null, statuses: combined ? combined.statuses || [] : [] };
      }
      default: throw new ExtensionError(`Unknown pull request call ${op}.`, "UNKNOWN_METHOD");
    }
  }

  /** Whether the token for a host works, for the Settings button. Never throws. */
  async test(args = {}, meta) {
    let host;
    try { host = this.hostFor(args.host); } catch (error) { return { ok: false, host: args.host || null, code: error.code, message: error.message }; }
    try {
      const r = await this.send({ host, path: "/user" }, meta);
      return {
        ok: true, host, api: endpoints(host).rest, login: r.data && r.data.login || null, tokenSource: r.tokenSource,
        scopes: r.headers["x-oauth-scopes"] || null, rate: r.rate,
      };
    } catch (error) {
      return { ok: false, host, api: endpoints(host).rest, code: error.code || "ERROR", message: error.message };
    }
  }
}

module.exports = { GitHubClient, normalizeHost, parseHosts, endpoints, redact, redactDeep, fromRoute, parseLink, gitCredential, DEFAULT_HOST };
