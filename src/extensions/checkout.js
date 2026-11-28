/**
 * Throwaway checkouts for extensions: a detached git worktree at a pull request's
 * head (or any ref), made under the extension's own data folder and removed
 * again when the review is over.
 *
 * This is not a Workbench. A Workbench belongs to a task and carries the
 * never-lose-work rules of workbench/; a review checkout belongs to no task and
 * holds nothing of the person's. It is kept to the same spirit anyway: release
 * refuses a checkout with unsaved changes or new commits, never forces, and only
 * touches folders this module made (it keeps a list), so an extension cannot use
 * it to delete an arbitrary folder.
 */

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { ExtensionError } = require("./errors");

function git(cwd, args, { timeoutMs = 120000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } }, (error, stdout, stderr) => {
      if (error) {
        const said = String(stderr || error.message).trim().split("\n").slice(-3).join(" ");
        reject(new ExtensionError(`git ${args[0]} failed: ${said}`, "GIT_FAILED"));
      } else resolve(String(stdout).trim());
    });
  });
}

const readList = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; } };
const writeList = (file, list) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(list, null, 1)); };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * A repo is a folder, or "owner/name" resolved by `where.resolveRepo` (the host knows the folders of Delphi projects).
 */
async function resolveRepo(repo, where) {
  if (!repo) throw new ExtensionError("worktrees.create needs repo: the folder of a git checkout, or owner/name.", "BAD_REQUEST");
  if (fs.existsSync(repo)) return repo;
  if (/^[\w.-]+\/[\w.-]+$/.test(repo) && where.resolveRepo) {
    const found = await where.resolveRepo(repo);
    if (found && fs.existsSync(found)) return found;
  }
  throw new ExtensionError(`There is no local clone of ${repo} to check out from. Pass the folder of one, or open it as a Delphi project.`, "NOT_FOUND");
}

/**
 * @param {object} a  { repo: folder or owner/name, pr?: number, ref?: string (a ref, a sha or pull/N/head), remote?: string, expectSha?: string (or sha), name?: string }
 * @param {{dir: string, registry: string, env?: object}} where  the folder checkouts go in, and the list of what was made
 */
async function createCheckout(a, where) {
  const repoArg = await resolveRepo(String(a.repo || ""), where);
  const remote = String(a.remote || "origin");
  if (!/^[\w.-]+$/.test(remote)) throw new ExtensionError("Not a remote name.", "BAD_REQUEST");
  const top = await git(repoArg, ["rev-parse", "--show-toplevel"], where);
  // `sha` is the head the caller saw when it loaded the pull request; a ref of the form pull/N/head is a pull request.
  const expect = String(a.expectSha || a.sha || "").toLowerCase();
  if (expect && !/^[0-9a-f]{4,64}$/.test(expect)) throw new ExtensionError("sha must be hexadecimal.", "BAD_REQUEST");
  let pr = a.pr !== undefined && a.pr !== null ? a.pr : null;
  let ref = a.ref ? String(a.ref) : "";
  const asPr = /^(?:refs\/)?pull\/(\d+)\/head$/.exec(ref);
  if (pr === null && asPr) { pr = Number(asPr[1]); ref = ""; }
  if (pr === null && !ref && expect) ref = expect;
  let sha;
  if (pr !== null) {
    const n = Number(pr);
    if (!Number.isInteger(n) || n < 1) throw new ExtensionError("pr must be a pull request number.", "BAD_REQUEST");
    await git(top, ["fetch", "--quiet", remote, `refs/pull/${n}/head`], where);
    sha = await git(top, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], where);
  } else if (ref) {
    if (ref.startsWith("-")) throw new ExtensionError("Not a ref.", "BAD_REQUEST");
    try { sha = await git(top, ["rev-parse", "--verify", `${ref}^{commit}`], where); } catch {
      await git(top, ["fetch", "--quiet", remote, ref], where);
      sha = await git(top, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], where);
    }
  } else throw new ExtensionError("worktrees.create needs pr, ref or sha.", "BAD_REQUEST");
  if (expect && !sha.startsWith(expect) && !expect.startsWith(sha)) {
    throw new ExtensionError(`The head is now ${sha.slice(0, 12)}, not ${expect.slice(0, 12)}: the pull request changed since it was loaded.`, "STALE_HEAD", { sha });
  }  const label = String(a.name || `${path.basename(top)}-${pr !== null ? `pr${pr}` : "ref"}`).replace(/[^\w.-]+/g, "-").slice(0, 60);
  const folder = path.join(where.dir, `${label}-${sha.slice(0, 8)}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(where.dir, { recursive: true });
  await git(top, ["worktree", "add", "--detach", folder, sha], where);
  const entry = { path: folder, repo: top, sha, pr: pr !== null ? Number(pr) : null, createdAt: new Date().toISOString() };
  writeList(where.registry, [...readList(where.registry), entry]);
  return entry;
}

/** Removes a checkout this module made, if nothing in it would be lost. */
async function releaseCheckout(a, where) {
  const list = readList(where.registry);
  const entry = list.find((e) => a.path && same(e.path, String(a.path)));
  if (!entry) throw new ExtensionError("That folder is not a checkout this extension made, so it was not touched.", "NOT_FOUND");
  const save = () => writeList(where.registry, list.filter((e) => e !== entry));
  if (!fs.existsSync(entry.path)) {
    await git(entry.repo, ["worktree", "prune"], where).catch(() => {});
    save();
    return { removed: true, path: entry.path, alreadyGone: true };
  }
  const dirty = await git(entry.path, ["status", "--porcelain"], where);
  const head = await git(entry.path, ["rev-parse", "HEAD"], where);
  if (dirty || head !== entry.sha) {
    throw new ExtensionError(`The checkout at ${entry.path} has ${dirty ? "unsaved changes" : "new commits"}, so it was kept. Look at it, then remove it by hand if it is not needed.`, "WORKTREE_DIRTY");
  }
  await git(entry.repo, ["worktree", "remove", entry.path], where);
  save();
  return { removed: true, path: entry.path };
}

module.exports = { createCheckout, releaseCheckout, listCheckouts: readList };
