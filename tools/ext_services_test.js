#!/usr/bin/env node
// test-runtime: node
// ctx.github against a local mock server (no real network), ctx.agent against a
// fake agent binary, throwaway checkouts against a real local git repo, and the
// check that decides whether an update is rolled back.

const { env: getEnv } = require("../env");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const t = require("./ext_helpers");
const state = require("../src/extensions/state");
const { GitHubClient, normalizeHost, endpoints, parseLink, redact } = require("../src/extensions/github-client");
const { AgentRuntime } = require("../src/extensions/agent-runtime");
const { validate, extractJson } = require("../src/extensions/schema");
const { createCheckout, releaseCheckout, listCheckouts } = require("../src/extensions/checkout");
const { failureOf } = require("../src/extensions/ipc");

const TOKEN = "ghp_SECRETTOKEN1234567890";
const sleepless = async () => {};

function mockGitHub() {
  const seen = [];
  const behaviour = { limited: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, path: url.pathname, search: url.search, auth: req.headers.authorization, accept: req.headers.accept, body });
      const base = `http://${req.headers.host}`;
      const json = (status, data, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "x-ratelimit-remaining": "4999", "x-ratelimit-limit": "5000", ...headers }); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "Bad credentials" });
      const p = url.pathname;
      if (p === "/api/v3/user") return json(200, { login: "octo" }, { "x-oauth-scopes": "repo" });
      if (p === "/api/v3/limited") {
        if (behaviour.limited-- > 0) return json(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "retry-after": "2" });
        return json(200, { ok: true });
      }
      if (p === "/api/v3/forbidden-limit") return json(403, { message: "rate limit" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) });
      if (p === "/api/v3/repos/o/r/pulls/7") {
        if (req.headers.accept === "application/vnd.github.diff") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("diff --git a/x b/x\n"); }
        return json(200, { number: 7, head: { sha: "abc123" } });
      }
      if (p === "/api/v3/repos/o/r/pulls/7/files") {
        const page = Number(url.searchParams.get("page") || 1);
        const link = page < 3 ? { link: `<${base}/api/v3/repos/o/r/pulls/7/files?per_page=100&page=${page + 1}>; rel="next"` } : {};
        return json(200, [{ filename: `f${page}a` }, { filename: `f${page}b` }], link);
      }
      if (p === "/api/v3/repos/o/r/commits/abc123/check-runs") return json(200, { check_runs: [{ name: "ci", conclusion: "success" }] });
      if (p === "/api/v3/repos/o/r/commits/abc123/status") return json(200, { state: "success", statuses: [] });
      if (p === "/api/graphql") return json(200, { data: { viewer: { login: "octo" } } });
      if (p === "/api/v3/redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" }); return res.end(); }
      json(404, { message: "Not Found" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, behaviour, host: `127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}

const makeClient = (host, over = {}) => new GitHubClient({ config: () => ({ host, hosts: [host] }), env: { GH_TOKEN: TOKEN }, sleep: sleepless, ...over });

async function githubTests() {
  t.section("github: hosts and urls");
  t.check("github.com uses api.github.com", endpoints("github.com").rest === "https://api.github.com" && endpoints("github.com").graphql === "https://api.github.com/graphql");
  t.check("an enterprise host uses /api/v3 and /api/graphql", endpoints("va.ghe.com").rest === "https://va.ghe.com/api/v3" && endpoints("va.ghe.com").graphql === "https://va.ghe.com/api/graphql");
  t.check("hosts are normalised", normalizeHost("https://VA.GHE.com/") === "va.ghe.com");
  t.check("a Link header is parsed", parseLink('<https://a/next>; rel="next", <https://a/last>; rel="last"').next === "https://a/next");
  t.check("a token is redacted from text", !redact(`failed with ${TOKEN}`, [TOKEN]).includes(TOKEN) && !redact("Bearer abcdefghijklmnop").includes("abcdefghijklmnop"));

  const mock = await mockGitHub();
  const client = makeClient(mock.host);
  t.section("github: requests against a mock server");
  const audit = [];
  const meta = { audit: (e) => audit.push(e) };
  const me = await client.test({}, meta);
  t.check("test connection reports the login and where the token came from", me.ok && me.login === "octo" && me.tokenSource === "env:GH_TOKEN" && me.rate.remaining === 4999, JSON.stringify(me));
  t.check("the token is sent as a bearer", mock.seen[0].auth === `Bearer ${TOKEN}`);
  t.check("the audit entry has no token and no query", audit.length === 1 && !JSON.stringify(audit).includes(TOKEN) && audit[0].path === "/api/v3/user", JSON.stringify(audit));

  const pr = await client.pr("get", { owner: "o", repo: "r", number: 7, host: mock.host }, meta);
  t.check("get a pull request", pr.number === 7);
  t.check("get a diff as text", (await client.pr("diff", { owner: "o", repo: "r", number: 7 })).startsWith("diff --git"));
  const files = await client.pr("files", { owner: "o", repo: "r", number: 7 });
  t.check("files follow the Link header across pages", files.length === 6 && files[5].filename === "f3b", String(files.length));
  const capped = await client.pr("files", { owner: "o", repo: "r", number: 7, maxItems: 3 });
  t.check("maxItems caps pagination", capped.length === 3);
  const checks = await client.pr("checks", { owner: "o", repo: "r", number: 7 });
  t.check("checks combine check runs and status", checks.sha === "abc123" && checks.checkRuns.length === 1 && checks.state === "success");
  t.check("graphql returns data", (await client.graphql({ query: "{ viewer { login } }" })).viewer.login === "octo");
  const routed = await client.request({ route: "GET /repos/{owner}/{repo}/pulls/{n}", params: { owner: "o", repo: "r", n: 7 } });
  t.check("an octokit style route is accepted", routed.number === 7);

  let err = await t.thrown(() => client.request({ path: "/nope" }));
  t.check("a 404 is NOT_FOUND", err && err.code === "NOT_FOUND", err && err.code);
  err = await t.thrown(() => client.request({ path: "/../etc" }));
  t.check("a path with .. is refused", err && err.code === "BAD_REQUEST", err && err.code);
  err = await t.thrown(() => client.request({ host: "evil.example.com", path: "/user" }));
  t.check("a host that is not set up is refused", err && err.code === "BAD_HOST", err && err.code);
  err = await t.thrown(() => client.request({ path: "/redirect" }));
  t.check("a redirect to another origin is not followed", Boolean(err) && !mock.seen.some((s) => s.path === "/elsewhere"), err && err.code);

  t.section("github: tokens");
  const noToken = makeClient(mock.host, { env: {}, credential: async () => null });
  err = await t.thrown(() => noToken.request({ path: "/user" }));
  t.check("no token says how to fix it", err && err.code === "NOT_CONFIGURED" && /GH_TOKEN/.test(err.message), err && err.message);
  const bad = makeClient(mock.host, { env: { GH_TOKEN: "wrong" } });
  err = await t.thrown(() => bad.request({ path: "/user" }));
  t.check("a bad token is UNAUTHORIZED and not echoed", err && err.code === "UNAUTHORIZED" && !err.message.includes("wrong\""), err && err.code);
  let asked = 0;
  const viaCredential = makeClient(mock.host, { env: {}, credential: async (h) => { asked++; return h === mock.host ? TOKEN : null; } });
  const st = await viaCredential.status();
  await viaCredential.request({ path: "/user" });
  t.check("git credential is the fallback and is cached", st.hosts[0].tokenSource === "git-credential" && asked === 1, `${asked}`);
  const enterprise = new GitHubClient({ config: () => ({ host: "github.com", hosts: ["github.com", mock.host] }), env: { GH_TOKEN: "default-host-only" }, credential: async () => null });
  t.check("GH_TOKEN is not used for another host", (await enterprise.token(mock.host)) === null);

  t.section("github: rate limits");
  mock.behaviour.limited = 1;
  const waits = [];
  const patient = makeClient(mock.host, { sleep: async (ms) => { waits.push(ms); } });
  const limited = await patient.request({ path: "/limited" });
  t.check("a short limit is waited out and retried", limited.ok === true && waits.length === 1 && waits[0] >= 2000, JSON.stringify(waits));
  err = await t.thrown(() => makeClient(mock.host).request({ path: "/forbidden-limit" }));
  t.check("a long limit is RATE_LIMITED with a reset time", err && err.code === "RATE_LIMITED" && err.resetAt, err && err.code);

  t.section("github: a real git credential helper");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-gitcred-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const credEnv = {
    ...process.env, GH_TOKEN: "", GITHUB_TOKEN: "", HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: `!echo username=u && echo password=${TOKEN} && :`,
  };
  const real = new GitHubClient({ config: () => ({ host: mock.host, hosts: [mock.host] }), env: credEnv, sleep: sleepless });
  const who = await real.test({});
  t.check("git credential fill supplies a working token", who.ok && who.tokenSource === "git-credential", JSON.stringify(who));
  fs.rmSync(root, { recursive: true, force: true });

  await mock.close();
}

async function servicesTests() {
  t.section("github: through the host's permission checks and audit");
  const mock = await mockGitHub();
  const box = t.sandbox();
  box.env.GH_TOKEN = TOKEN;
  box.env.VESRA_VA_MODE = "1";
  const { host } = t.newHost(box);
  host.enable("github");
  host.setSetting("github", "host", mock.host);
  const grants = (...list) => ({ id: "ext1", allowed: (p) => list.includes(p), granted: () => list });
  const svc = host.services;
  const reader = grants("github:read", "net:github");
  const me = await svc.call(reader, "github.test", {});
  t.check("a granted extension can test the connection", me.ok && me.login === "octo", JSON.stringify(me));
  t.check("and read a pull request", (await svc.call(reader, "github.pr.get", { owner: "o", repo: "r", number: 7 })).number === 7);
  let err = await t.thrown(() => svc.call(grants("github:read"), "github.pr.get", { owner: "o", repo: "r", number: 7 }));
  t.check("without a net grant the call is denied", err && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(grants("net:github"), "github.pr.get", { owner: "o", repo: "r", number: 7 }));
  t.check("without github:read the call is denied", err && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(reader, "github.request", { method: "POST", path: "/repos/o/r/issues", body: {} }));
  t.check("a write needs github:review", err && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(reader, "github.graphql", { query: "mutation { addStar(input: {}) { clientMutationId } }" }));
  t.check("a graphql mutation needs github:review", err && err.code === "PERMISSION_DENIED", err && err.code);
  t.check("a graphql query is allowed", (await svc.call(reader, "github.graphql", { query: "{ viewer { login } }" })).viewer.login === "octo");
  const entries = state.readAudit(box.dirs, 100).filter((e) => e.extension === "ext1");
  t.check("every call was audited in VA mode, without the token", entries.length >= 3 && entries.every((e) => e.extension === "ext1") && !JSON.stringify(entries).includes(TOKEN), String(entries.length));

  t.section("memory: footprints are gated and audited");
  const calls = [];
  host.backend = { callTool: async (name, a) => { calls.push(name); if (name === "footprint_forget") throw new Error("must not be reachable"); return { id: "fp1", name }; } };
  host.enable("memory");
  const writer = grants("memory:read", "memory:write");
  err = await t.thrown(() => svc.call(grants("memory:read"), "memory.footprints.record", { title: "x", steps: [] }));
  t.check("recording needs memory:write", err && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(grants("memory:write"), "memory.footprints.list", {}));
  t.check("listing needs memory:read", err && err.code === "PERMISSION_DENIED", err && err.code);
  err = await t.thrown(() => svc.call(writer, "memory.footprints.forget", { id: "fp1" }));
  t.check("forgetting is not offered", err && err.code === "UNKNOWN_METHOD", err && err.code);
  if (host.isEnabled("memory")) {
    const rec = await svc.call(writer, "memory.footprints.record", { title: "route", steps: [{ kind: "read_file", target: "a" }] });
    await svc.call(writer, "memory.footprints.verify", { id: "fp1" });
    await svc.call(writer, "memory.footprints.walk", { id: "fp1", outcome: "success" });
    await svc.call(writer, "memory.footprints.list", {});
    t.check("each verb reaches its footprint tool", rec.name === "footprint_record" && calls.join() === "footprint_record,footprint_verify,footprint_walk,footprint_list", calls.join());
    const fp = state.readAudit(box.dirs, 100).filter((e) => String(e.action).startsWith("memory.footprint."));
    t.check("each call is audited", fp.length === 4, String(fp.length));
  } else {
    err = await t.thrown(() => svc.call(writer, "memory.footprints.list", {}));
    t.check("with Memory off the call is DEPENDENCY_DISABLED", err && err.code === "DEPENDENCY_DISABLED", err && err.code);
  }
  await host.shutdown();
  box.cleanup();
  await mock.close();
}

// A fake agent that behaves like the real CLIs closely enough for the runtime's parsing.
const FAKE = `
const fs = require("fs");
const argv = process.argv.slice(2);
const prompt = argv[argv.indexOf("-p") + 1] || argv[argv.indexOf("--prompt") + 1] || "";
const mode = process.env.FAKE_MODE || "text";
const counter = process.env.FAKE_COUNTER;
let n = 0;
if (counter) { try { n = Number(fs.readFileSync(counter, "utf8")); } catch {} fs.writeFileSync(counter, String(n + 1)); }
if (mode === "hang") { setInterval(() => {}, 1000); return; }
if (mode === "fail") { console.error("boom: auth required"); process.exit(2); }
let answer = "plain answer";
if (mode === "json") answer = JSON.stringify({ verdict: "ok", count: 2 });
if (mode === "retry") answer = n === 0 ? JSON.stringify({ verdict: 5 }) : JSON.stringify({ verdict: "fixed", count: 1 });
if (mode === "invalid") answer = JSON.stringify({ verdict: 5 });
if (mode === "echo") answer = prompt;
if (mode === "claude") {
  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: answer } } }));
  console.log(JSON.stringify({ type: "result", result: answer, total_cost_usd: 0.0123, usage: { input_tokens: 11, output_tokens: 7 } }));
} else if (__filename.includes("copilot")) {
  console.log(JSON.stringify({ type: "assistant.message_delta", data: { deltaContent: answer } }));
  console.log(JSON.stringify({ type: "assistant.message", data: { content: answer, outputTokens: mode === "json" ? 9 : 0 } }));
  console.log(JSON.stringify({ type: "result", sessionId: "s1" }));
} else console.log(answer);
`;

function fakeBinary(dir, name) {
  const js = path.join(dir, `${name}.js`);
  fs.writeFileSync(js, FAKE);
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(dir, `${name}.cmd`), `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\${name}.js" %*\r\n`);
    // The npm shim form the runtime resolves.
    fs.writeFileSync(path.join(dir, `${name}.cmd`), `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\${name}.js" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(dir, name), `#!${process.execPath}\n${FAKE}`, { mode: 0o755 });
  }
}

async function agentTests() {
  t.section("agent: schema helpers");
  const schema = { type: "object", required: ["verdict"], properties: { verdict: { type: "string" }, count: { type: "integer", minimum: 0 } }, additionalProperties: false };
  t.check("a valid value passes", validate({ verdict: "a", count: 1 }, schema).length === 0);
  t.check("a wrong type and a missing field are reported", validate({ verdict: 5 }, schema).length === 1 && validate({}, schema).length === 1);
  t.check("an extra property is reported", validate({ verdict: "a", z: 1 }, schema).length === 1);
  t.check("json is found in a fenced block", extractJson('Here:\n```json\n{"a":1}\n```').value.a === 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-fakeagent-"));
  fakeBinary(dir, "copilot");
  const counter = path.join(dir, "count");
  const envFor = (mode, extra = {}) => ({ ...process.env, PATH: dir + path.delimiter + process.env.PATH, FAKE_MODE: mode, ...extra });
  const runtime = (mode, settings = {}, extra) => new AgentRuntime({ env: envFor(mode, extra), settings: () => ({ harness: "copilot", ...settings }) });

  t.section("agent: running a fake copilot");
  const probe = await runtime("text").detect();
  t.check("the fake binary is found", probe.available && probe.harness === "copilot", JSON.stringify(probe.candidates));
  const audit = [];
  const text = await runtime("text").run({ prompt: "hello there" }, { audit: (e) => audit.push(e) });
  t.check("plain text comes back with an estimated token count", text.ok && text.text.trim() === "plain answer" && text.usage.inputTokens > 0 && text.usage.source === "estimated", JSON.stringify(text));
  t.check("usage is audited without the prompt or the answer", audit.length === 1 && audit[0].inputTokens > 0 && !JSON.stringify(audit).includes("hello there") && !JSON.stringify(audit).includes("plain answer"));
  const system = await runtime("echo").run({ prompt: "the question", system: "be brief" });
  t.check("a system prompt reaches the agent", /be brief/.test(system.text) && /the question/.test(system.text), system.text);
  const json = await runtime("json").run({ prompt: "x", schema });
  t.check("structured output is parsed and checked", json.data.verdict === "ok" && json.data.count === 2 && json.attempts === 1);
  fs.writeFileSync(counter, "0");
  const retried = await runtime("retry", {}, { FAKE_COUNTER: counter }).run({ prompt: "x", schema });
  t.check("one bad answer is retried", retried.data.verdict === "fixed" && retried.attempts === 2, JSON.stringify(retried));
  let err = await t.thrown(() => runtime("invalid").run({ prompt: "x", schema }));
  t.check("a second bad answer is INVALID_OUTPUT", err && err.code === "INVALID_OUTPUT", err && err.code);
  err = await t.thrown(() => runtime("fail").run({ prompt: "x" }));
  t.check("a failing agent is AGENT_FAILED with its message", err && err.code === "AGENT_FAILED" && /auth required/.test(err.message), err && err.message);
  err = await t.thrown(() => runtime("hang").run({ prompt: "x", timeoutMs: 1000 }));
  t.check("a hung agent is stopped with TIMEOUT", err && err.code === "TIMEOUT", err && err.code);
  const rt = runtime("hang");
  const pending = t.thrown(() => rt.run({ prompt: "x", runId: "r1" }));
  await t.waitFor(() => rt.runs.has("r1"), 3000);
  await new Promise((r) => setTimeout(r, 300));
  t.check("cancel reports it found the run", rt.cancel("r1") === true);
  err = await pending;
  t.check("a cancelled run is CANCELLED", err && err.code === "CANCELLED", err && err.code);

  t.section("agent: claude output and no runtime");
  fakeBinary(dir, "claude");
  const claude = await new AgentRuntime({ env: envFor("claude", { PATH: dir }), settings: () => ({ harness: "claude" }) }).run({ prompt: "x" }, { audit: (e) => audit.push(e) });
  t.check("claude's reported tokens and cost are used", claude.usage.source === "reported" && claude.usage.inputTokens === 11 && claude.usage.outputTokens === 7 && claude.usage.costUsd === 0.0123, JSON.stringify(claude.usage));
  const none = new AgentRuntime({ env: { PATH: "" }, settings: () => ({ harness: "auto" }) });
  err = await t.thrown(() => none.run({ prompt: "x" }));
  t.check("nothing installed is NOT_CONFIGURED with how to fix it", err && err.code === "NOT_CONFIGURED" && /Copilot CLI/.test(err.message), err && err.message);
  const viaKey = new AgentRuntime({ env: { PATH: "" }, settings: () => ({ harness: "auto" }), fallback: { detect: async () => [{ id: "anthropic", ready: true, detail: "key saved" }], send: async () => ({ text: "from api", usage: { input: 3, output: 2 } }) } });
  const api = await viaKey.run({ prompt: "x" });
  t.check("an API key fallback is used when no CLI exists", api.text === "from api" && api.harness === "anthropic" && api.usage.inputTokens === 3);
  fs.rmSync(dir, { recursive: true, force: true });
}

async function checkoutTests() {
  t.section("worktrees: a throwaway checkout of a pull request head");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vesra-checkout-")));
  const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  const origin = path.join(root, "origin");
  fs.mkdirSync(origin);
  g(origin, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(origin, "a.txt"), "one");
  g(origin, "add", "."); g(origin, "commit", "-q", "-m", "one");
  g(origin, "checkout", "-q", "-b", "feature");
  fs.writeFileSync(path.join(origin, "a.txt"), "two");
  g(origin, "commit", "-qam", "two");
  const head = g(origin, "rev-parse", "HEAD");
  g(origin, "update-ref", "refs/pull/5/head", head);
  g(origin, "checkout", "-q", "main");
  const clone = path.join(root, "clone");
  g(root, "clone", "-q", origin, clone);
  const where = { dir: path.join(root, "store", "worktrees"), registry: path.join(root, "store", "checkouts.json") };

  const made = await createCheckout({ repo: clone, pr: 5, expectSha: head }, where);
  t.check("a detached checkout at the PR head is made", made.sha === head && fs.readFileSync(path.join(made.path, "a.txt"), "utf8") === "two");
  t.check("it is listed", listCheckouts(where.registry).length === 1);
  let err = await t.thrown(() => createCheckout({ repo: clone, pr: 5, expectSha: "0".repeat(40) }, where));
  t.check("a head that moved is STALE_HEAD", err && err.code === "STALE_HEAD", err && err.code);
  err = await t.thrown(() => releaseCheckout({ path: clone }, where));
  t.check("a folder it did not make is never removed", err && err.code === "NOT_FOUND" && fs.existsSync(clone), err && err.code);
  fs.writeFileSync(path.join(made.path, "scratch.txt"), "mine");
  err = await t.thrown(() => releaseCheckout({ path: made.path }, where));
  t.check("a checkout with changes is kept", err && err.code === "WORKTREE_DIRTY" && fs.existsSync(made.path), err && err.code);
  fs.rmSync(path.join(made.path, "scratch.txt"));
  const gone = await releaseCheckout({ path: made.path }, where);
  t.check("a clean checkout is removed", gone.removed && !fs.existsSync(made.path) && listCheckouts(where.registry).length === 0);
  t.check("and the repo forgets it", !g(clone, "worktree", "list").includes("pr5"));

  const viaRef = await createCheckout({ repo: clone, ref: "pull/5/head", sha: head.slice(0, 12), name: "pr-5" }, where);
  t.check("ref pull/N/head with a sha is a pull request checkout", viaRef.sha === head && viaRef.pr === 5);
  await releaseCheckout({ path: viaRef.path }, where);
  const bySha = await createCheckout({ repo: clone, sha: head }, where);
  t.check("a bare sha is fetched and checked out", bySha.sha === head && fs.existsSync(path.join(bySha.path, "a.txt")));
  await releaseCheckout({ path: bySha.path }, where);
  err = await t.thrown(() => createCheckout({ repo: clone, ref: "pull/5/head", sha: "1".repeat(40) }, where));
  t.check("a sha that no longer matches is STALE_HEAD", err && err.code === "STALE_HEAD", err && err.code);
  err = await t.thrown(() => createCheckout({ repo: "owner/missing", pr: 5 }, where));
  t.check("owner/name with no local clone is NOT_FOUND", err && err.code === "NOT_FOUND", err && err.code);
  const viaName = await createCheckout({ repo: "owner/name", pr: 5 }, { ...where, resolveRepo: async (n) => (n === "owner/name" ? clone : null) });
  t.check("owner/name resolves through the host", viaName.sha === head);
  await releaseCheckout({ path: viaName.path }, where);
  t.check("every checkout is gone again", listCheckouts(where.registry).length === 0);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function rollbackTests() {
  t.section("update rollback check");
  const bad = ["failed", "restarting", "invalid", "incompatible", "blocked"];
  t.check("statuses that mean it is not running are failures", bad.every((status) => failureOf({ status, reason: "why" })));
  t.check("the reason is passed on", failureOf({ status: "failed", reason: "threw on start" }) === "threw on start");
  t.check("active, enabled and starting are fine", ["active", "enabled", "starting"].every((status) => failureOf({ status }) === null));
  t.check("an extension that was off before the update is not rolled back", failureOf({ status: "disabled" }) === null);
  t.check("an extension the host switched off after crashes is", Boolean(failureOf({ status: "disabled", autoDisabled: "crashed 3 times" })));
  t.check("no entry is no failure", failureOf(undefined) === null);
  t.check("the old name that the host never uses is not a failure", failureOf({ status: "error" }) === null);
}

(async () => {
  await githubTests();
  await servicesTests();
  await agentTests();
  await checkoutTests();
  rollbackTests();
  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });
