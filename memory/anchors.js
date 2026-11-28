// Anchors: what a memory was true of when it was written, and whether it still is.
//
//   file_hash    SHA-256 of a file          changes -> stale; renamed -> found through git
//   lockfile     SHA-256 of a lockfile      same check, named apart so it reads right in a brief
//   git_commit   a commit in a repository   stale when no longer reachable from HEAD
//   task_status  a Delphi task's status     stale when it moves
//   url_etag     an HTTP ETag               needs the network, so never in the VA protected profile
//
// A check answers fresh, stale, or unchecked. Unchecked is not stale: a git that is
// not installed, or a task lookup nobody supplied, says nothing about the memory.
//
// Nothing here makes a network call. A url_etag anchor is only checked when the
// caller hands in resolvers.urlEtag, and the VA profile refuses the anchor outright.
//
// One checker lives as long as its bank, which is one session for the MCP server.
// Files are hashed once per (mtime, size), so a recall that touches ten memories
// anchored to one file reads it once and a file edited mid-session is still seen.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const GIT_TTL_MS = 5000;
const MAX_RENAME_HOPS = 5;
const RENAME_SCAN_COMMITS = 300;

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function git(dir, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", "-C", dir, ...args], {
      encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

// The nearest folder that still exists, so a deleted file's repository is findable.
function existingDir(file) {
  let dir = path.dirname(file);
  while (!fs.existsSync(dir)) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return dir;
}

function createChecker({ root = process.cwd(), resolvers = {}, now = Date.now } = {}) {
  const fileCache = new Map();
  const gitCache = new Map();

  // Anchors are stored relative to the project (the repository holding root, or
  // root itself), so a bundle survives the project moving. Outside it they stay absolute.
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  let baseDir = null;
  function base() {
    if (baseDir) return baseDir;
    const top = git(root, ["rev-parse", "--show-toplevel"], { allowFail: true });
    return (baseDir = path.resolve(top ? top.trim() : root));
  }
  const locate = (target) => path.resolve(base(), String(target));
  // What a caller typed is relative to where they stand, not to the repository top.
  const locateInput = (target) => path.resolve(root, String(target));
  function portable(abs) {
    const full = path.resolve(abs);
    const inReal = path.join(real(path.dirname(full)), path.basename(full));
    const rel = path.relative(real(base()), inReal);
    if (rel === "") return ".";
    if (rel.startsWith("..") || path.isAbsolute(rel)) return full;
    return rel.split(path.sep).join("/");
  }

  function hashFile(abs) {
    let st;
    try { st = fs.statSync(abs); } catch { return null; }
    if (!st.isFile()) return null;
    const key = `${st.mtimeMs}:${st.size}:${st.ino}`;
    const hit = fileCache.get(abs);
    if (hit && hit.key === key) return hit.sha;
    const sha = sha256(fs.readFileSync(abs));
    fileCache.set(abs, { key, sha });
    return sha;
  }

  function cachedGit(key, compute) {
    const hit = gitCache.get(key);
    if (hit && now() - hit.at < GIT_TTL_MS) return hit.value;
    const value = compute();
    gitCache.set(key, { at: now(), value });
    return value;
  }

  const repoDir = (target) => {
    const abs = locate(target);
    try { return fs.statSync(abs).isDirectory() ? abs : path.dirname(abs); } catch { return existingDir(abs); }
  };

  /** The value to store beside the anchor: what is true right now. Throws when it cannot be read. */
  function fingerprintSync({ kind, target }) {
    if (kind === "file_hash" || kind === "lockfile") {
      const sha = hashFile(locate(target));
      if (!sha) throw new Error(`${kind} anchor: ${target} is not a readable file`);
      return sha;
    }
    if (kind === "git_commit") {
      const dir = repoDir(target);
      const head = dir && git(dir, ["rev-parse", "HEAD"], { allowFail: true });
      if (!head) throw new Error(`git_commit anchor: ${target} is not inside a git repository with a commit`);
      return head.trim();
    }
    return undefined;
  }

  async function fingerprint(anchor) {
    const { kind, target } = anchor;
    const local = fingerprintSync(anchor);
    if (local !== undefined) return local;
    if (kind === "task_status") {
      if (!resolvers.taskStatus) throw new Error("task_status anchor: this server cannot look up task status");
      const status = await resolvers.taskStatus(String(target));
      if (status === null || status === undefined) throw new Error(`task_status anchor: task ${target} was not found`);
      return String(status);
    }
    if (kind === "url_etag") {
      if (!resolvers.urlEtag) throw new Error("url_etag anchor: no resolver is configured, and Delphi makes no network calls of its own");
      return String(await resolvers.urlEtag(String(target)));
    }
    throw new Error(`unknown anchor kind ${kind}`);
  }

  // A file that moved is the one stale case with an unambiguous fix: git records
  // the rename. Only an exact rename (the same bytes) is followed; a rename that
  // also edited the file is a different file to the memory and stays stale.
  function findRename(anchor) {
    const abs = locate(anchor.target);
    const dir = existingDir(abs);
    const top = dir && git(dir, ["rev-parse", "--show-toplevel"], { allowFail: true });
    if (!top) return null;
    const topDir = top.trim();
    const log = git(topDir, ["log", "-M", "--diff-filter=R", "--name-status", "--format=", "-n", String(RENAME_SCAN_COMMITS)], { allowFail: true });
    if (log === null) return null;
    const renames = [];
    for (const line of log.split(/\r?\n/)) {
      const m = line.match(/^R(\d+)\t([^\t]+)\t(.+)$/);
      if (m) renames.push({ score: Number(m[1]), from: m[2], to: m[3] });
    }
    // Git reports the long, resolved path; the anchor may hold a short or linked spelling.
    const realTop = real(topDir);
    let current = path.relative(realTop, path.join(real(dir), path.basename(abs))).split(path.sep).join("/");
    for (let hop = 0; hop < MAX_RENAME_HOPS; hop++) {
      const next = renames.filter((r) => r.from === current);
      if (!next.length) break;
      // The log is newest first. Two different destinations for one path is
      // ambiguous, and guessing is how a memory ends up vouching for the wrong file.
      if (new Set(next.map((r) => r.to)).size > 1) return null;
      if (next[0].score !== 100) return null;
      current = next[0].to;
      const candidate = path.join(realTop, ...current.split("/"));
      if (fs.existsSync(candidate)) {
        return hashFile(candidate) === anchor.fingerprint ? { target: candidate } : null;
      }
    }
    return null;
  }

  /**
   * @returns {Promise<{state: "fresh"|"stale"|"unchecked", reason: string|null, renamed_to?: string}>}
   */
  async function check(anchor, cfg) {
    const { kind, target, fingerprint: stored } = anchor;
    if (kind === "file_hash" || kind === "lockfile") {
      const sha = hashFile(locate(target));
      if (sha === stored) return { state: "fresh", reason: null };
      if (sha) return { state: "stale", reason: `${kind === "lockfile" ? "lockfile" : "file"} changed: ${target}` };
      const moved = findRename(anchor);
      if (moved) return { state: "stale", reason: `file moved: ${target}`, renamed_to: moved.target };
      return { state: "stale", reason: `file is gone: ${target}` };
    }
    if (kind === "git_commit") {
      const dir = repoDir(target);
      if (!dir) return { state: "unchecked", reason: `repository not found: ${target}` };
      const verdict = cachedGit(`git:${dir}:${stored}`, () => {
        if (git(dir, ["rev-parse", "--git-dir"], { allowFail: true }) === null) return "no-repo";
        if (git(dir, ["cat-file", "-e", `${stored}^{commit}`], { allowFail: true }) === null) return "missing";
        return git(dir, ["merge-base", "--is-ancestor", stored, "HEAD"], { allowFail: true }) === null ? "unreachable" : "reachable";
      });
      if (verdict === "reachable") return { state: "fresh", reason: null };
      if (verdict === "no-repo") return { state: "unchecked", reason: `not a git repository: ${target}` };
      return { state: "stale", reason: verdict === "missing" ? `commit ${String(stored).slice(0, 8)} no longer exists` : `commit ${String(stored).slice(0, 8)} is no longer on the current branch` };
    }
    if (kind === "task_status") {
      if (!resolvers.taskStatus) return { state: "unchecked", reason: "this server cannot look up task status" };
      const key = `task:${target}`;
      let status = cachedGit(key, () => ({ pending: Promise.resolve(resolvers.taskStatus(String(target))) }));
      status = await status.pending;
      if (status === null || status === undefined) return { state: "stale", reason: `task ${target} no longer exists` };
      return String(status) === stored ? { state: "fresh", reason: null } : { state: "stale", reason: `task ${target} status changed from ${stored} to ${status}` };
    }
    if (kind === "url_etag") {
      if (cfg.profile === "va_protected") return { state: "unchecked", reason: "url anchors are disabled in the VA protected profile" };
      if (!resolvers.urlEtag) return { state: "unchecked", reason: "no URL resolver is configured" };
      const etag = await resolvers.urlEtag(String(target));
      return String(etag) === stored ? { state: "fresh", reason: null } : { state: "stale", reason: `page changed: ${target}` };
    }
    return { state: "unchecked", reason: `unknown anchor kind ${kind}` };
  }

  return { fingerprint, fingerprintSync, check, locate, locateInput, portable, hashFile };
}

module.exports = { createChecker };
