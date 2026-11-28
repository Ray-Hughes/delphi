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
 * @param {object} a  { repo: folder of a git checkout, pr?: number, ref?: string, remote?: string, expectSha?: string, name?: string }
 * @param {{dir: string, registry: string, env?: object}} where  the folder checkouts go in, and the list of what was made
 */
async function createCheckout(a, where) {
  const repoArg = String(a.repo || "");
  if (!repoArg || !fs.existsSync(repoArg)) throw new ExtensionError("worktrees.create needs repo: the folder of a git checkout.", "BAD_REQUEST");
  const remote = String(a.remote || "origin");
  if (!/^[\w.-]+$/.test(remote)) throw new ExtensionError("Not a remote name.", "BAD_REQUEST");
  const top = await git(repoArg, ["rev-parse", "--show-toplevel"], where);
  let sha;
  if (a.pr !== undefined && a.pr !== null) {
    const n = Number(a.pr);
    if (!Number.isInteger(n) || n < 1) throw new ExtensionError("pr must be a pull request number.", "BAD_REQUEST");
    await git(top, ["fetch", "--quiet", remote, `pull/${n}/head`], where);
    sha = await git(top, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], where);
  } else if (a.ref) {
    const ref = String(a.ref);
    if (ref.startsWith("-")) throw new ExtensionError("Not a ref.", "BAD_REQUEST");
    try { sha = await git(top, ["rev-parse", "--verify", `${ref}^{commit}`], where); } catch {
      await git(top, ["fetch", "--quiet", remote, ref], where);
      sha = await git(top, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], where);
    }
  } else throw new ExtensionError("worktrees.create needs pr or ref.", "BAD_REQUEST");
  if (a.expectSha && !sha.startsWith(String(a.expectSha).toLowerCase()) && !String(a.expectSha).toLowerCase().startsWith(sha)) {
    throw new ExtensionError(`The head is now ${sha.slice(0, 12)}, not ${String(a.expectSha).slice(0, 12)}: the pull request changed since it was loaded.`, "STALE_HEAD", { sha });
  }
  const label = String(a.name || `${path.basename(top)}-${a.pr != null ? `pr${a.pr}` : "ref"}`).replace(/[^\w.-]+/g, "-").slice(0, 60);
  const folder = path.join(where.dir, `${label}-${sha.slice(0, 8)}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(where.dir, { recursive: true });
  await git(top, ["worktree", "add", "--detach", folder, sha], where);
  const entry = { path: folder, repo: top, sha, pr: a.pr != null ? Number(a.pr) : null, createdAt: new Date().toISOString() };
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
