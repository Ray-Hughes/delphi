/**
 * Installing, updating, rolling back and removing installable extensions.
 *
 * The flow is the spec's, in order, and nothing touches the final folder until
 * every check has passed:
 *
 *   1. find the release (library entry) or read the file (local .tgz)
 *   2. download, and compare the SHA-256 with registry.json; a mismatch stops here
 *   3. unpack to a staging folder with node:zlib and the small tar reader (tar.js)
 *   4. validate the manifest, the Vesra version range and `requires`
 *   5. show the permissions and wait for the user to confirm
 *   6. move into <extensionsDir>/<id>/<version>/, record in extensions.json
 *
 * Nothing is run: no npm install, no scripts. Extensions ship prebuilt. No admin
 * rights are needed, everything is under the user's own folders.
 *
 * An update unpacks beside the old version, switches over, and keeps the
 * previous version so rollback is a state change, not a download.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const semver = require("./semver");
const tar = require("./tar");
const library = require("./library");
const state = require("./state");
const permissions = require("./permissions");
const { MANIFEST_FILE, manifestPath, validateManifest, formatErrors } = require("./manifest");
const { ExtensionError } = require("./services");

class InstallError extends ExtensionError {}

const rm = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const PREPARED_TTL_MS = 10 * 60 * 1000;

class Installer {
  /**
   * @param {import("./host").ExtensionHost} host
   * @param {{fetchImpl?: Function}} [options]
   */
  constructor(host, { fetchImpl } = {}) {
    this.host = host;
    this.fetchImpl = fetchImpl;
    this.prepared = new Map();
  }

  get dirs() { return this.host.dirs; }

  customRegistry() { return this.host.libraryUrl() !== state.DEFAULT_LIBRARY_URL; }

  /** The registry, and remembers which URL answered: asset paths are relative to it. */
  async registry() {
    const url = this.host.libraryUrl();
    try {
      const registry = await library.fetchRegistry(url, { fetchImpl: this.fetchImpl });
      this.registryUrl = url;
      return registry;
    } catch (error) {
      if (url !== state.DEFAULT_LIBRARY_URL) throw error;
      const registry = await library.fetchRegistry(state.LEGACY_LIBRARY_URL, { fetchImpl: this.fetchImpl }).catch(() => { throw error; });
      this.registryUrl = state.LEGACY_LIBRARY_URL;
      return registry;
    }
  }

  /** The library's entries as this machine may see them (VA mode narrows them). */
  async browse({ search } = {}) {
    const registry = await this.registry();
    const entries = library.visible(registry, { va: this.host.vaMode(), customRegistry: this.customRegistry() });
    const installed = new Map(this.host.list().filter((e) => e.kind === "installed").map((e) => [e.id, e]));
    return library.search(entries, search).map((e) => {
      const have = installed.get(e.id);
      return {
        id: e.id, name: e.name, description: e.description, repo: e.repo, author: e.author,
        latest: e.latest, vaApproved: e.vaApproved, vesra: e.releases[e.latest].vesra || null,
        installed: have ? have.version : null,
        updateAvailable: Boolean(have && have.version && semver.compare(e.latest, have.version) > 0),
      };
    });
  }

  // --- step 1 to 4: fetch, verify, unpack, validate ----------------------------

  /**
   * Fetches and checks a package without installing it. `source` is
   * { id, version? } for the library or { file, sha256? } for a local package.
   * The result carries what the confirmation needs; pass its token to commit().
   */
  async prepare(source) {
    this.sweep();
    let buffer;
    let entry = null;
    let version = null;
    let expected = null;
    let origin;
    let registryVesra = null;
    let registryLegacy = false;
    if (source.file) {
      const file = path.resolve(source.file);
      if (!fs.existsSync(file)) throw new InstallError(`There is no file ${file}.`, "NOT_FOUND");
      buffer = fs.readFileSync(file);
      expected = source.sha256 || null;
      const sibling = `${file}.sha256`;
      if (!expected && fs.existsSync(sibling)) expected = (/[a-f0-9]{64}/i.exec(fs.readFileSync(sibling, "utf8")) || [null])[0];
      origin = "local";
    } else {
      const registry = await this.registry();
      const offered = library.visible(registry, { va: this.host.vaMode(), customRegistry: this.customRegistry() });
      entry = offered.find((e) => e.id === source.id);
      if (!entry) {
        const hidden = registry.extensions.find((e) => e.id === source.id);
        throw new InstallError(hidden
          ? `${source.id} is in the library but is not approved for the VA network, so it is not offered here.`
          : `The library has no extension called ${source.id}.`, hidden ? "NOT_APPROVED" : "NOT_FOUND");
      }
      const picked = library.pickRelease(entry, { version: source.version, appVersion: this.host.appVersion });
      version = picked.version;
      expected = picked.release.sha256;
      registryVesra = picked.release.vesra || null;
      registryLegacy = Boolean(picked.release.legacyEngine);
      const where = library.assetLocation(entry, version, picked.release, this.registryUrl || this.host.libraryUrl());
      buffer = await library.readBytes(where, { fetchImpl: this.fetchImpl });
      origin = "library";
    }
    const actual = library.sha256(buffer);
    if (expected && actual.toLowerCase() !== String(expected).toLowerCase()) {
      throw new InstallError(`The download does not match its checksum, so it was not installed.\n  expected ${expected}\n  got      ${actual}`, "CHECKSUM_MISMATCH");
    }

    const stage = path.join(this.dirs.extensionsDir, ".staging", crypto.randomBytes(6).toString("hex"));
    try {
      tar.extract(tar.readTgz(buffer), stage);
      let json;
      try { json = JSON.parse(fs.readFileSync(manifestPath(stage), "utf8")); }
      catch { throw new InstallError(`The package has no readable ${MANIFEST_FILE} at its root.`, "BAD_PACKAGE"); }
      const checked = validateManifest(json);
      if (!checked.ok) throw new InstallError(`The package's manifest is not valid:\n${formatErrors(checked.errors)}`, "BAD_PACKAGE");
      const manifest = checked.manifest;
      if (this.host.builtins().has(manifest.id)) throw new InstallError(`${manifest.id} is a built-in extension and cannot be replaced.`, "NAME_TAKEN");
      if (entry && manifest.id !== entry.id) throw new InstallError(`The library lists ${entry.id} but the package is ${manifest.id}.`, "BAD_PACKAGE");
      if (version && manifest.version !== version) throw new InstallError(`The library lists version ${version} but the package is ${manifest.version}.`, "BAD_PACKAGE");
      if (!fs.existsSync(path.join(stage, manifest.main))) throw new InstallError(`The package's main file ${manifest.main} is missing.`, "BAD_PACKAGE");
      const app = this.host.appVersion;
      if (app && !semver.engineOk(app, manifest.vesra, manifest.legacyEngine)) throw new InstallError(`${manifest.name} ${manifest.version} works with Vesra ${manifest.vesra}, and this is Vesra ${app}.`, "INCOMPATIBLE");
      if (app && registryVesra && !semver.engineOk(app, registryVesra, registryLegacy)) throw new InstallError(`${manifest.name} ${manifest.version} works with Vesra ${registryVesra}, and this is Vesra ${app}.`, "INCOMPATIBLE");

      const missingRequires = [];
      for (const r of manifest.requires) {
        const have = this.host.record(r);
        if (!have) throw new InstallError(`${manifest.name} requires ${r}, which is not installed and is not a built-in.`, "MISSING_REQUIRES");
        if (!this.host.isEnabled(r)) missingRequires.push(r);
      }
      const current = (this.host.state().extensions[manifest.id] || {}).version || null;
      const token = crypto.randomBytes(8).toString("hex");
      const prepared = {
        token, origin, stage, buffer, manifest, sha256: actual, current, expected,
        checksumVerified: Boolean(expected), createdAt: Date.now(),
        permissions: manifest.permissions.map((p) => ({ permission: p, description: permissions.describe(p) })),
        missingRequires,
      };
      this.prepared.set(token, prepared);
      return prepared;
    } catch (error) {
      rm(stage);
      throw error;
    }
  }

  /** Forgets abandoned preparations and their staging folders. */
  sweep() {
    for (const [token, p] of this.prepared) if (Date.now() - p.createdAt > PREPARED_TTL_MS) this.discard(token);
  }

  discard(token) {
    const p = this.prepared.get(token);
    if (p) { rm(p.stage); this.prepared.delete(token); }
  }

  /** What the UI shows before asking: no buffers, no paths. */
  summary(p) {
    const granted = new Set(((this.host.state().extensions[p.manifest.id] || {}).granted) || []);
    return {
      token: p.token, origin: p.origin, id: p.manifest.id, name: p.manifest.name, version: p.manifest.version,
      description: p.manifest.description, author: p.manifest.author, repo: p.manifest.repo || null,
      sha256: p.sha256, checksumVerified: p.checksumVerified,
      permissions: p.permissions, newPermissions: p.permissions.filter((x) => !granted.has(x.permission)),
      requires: p.manifest.requires, missingRequires: p.missingRequires, current: p.current,
    };
  }

  // --- step 5 and 6: confirm, place, record -------------------------------------

  /**
   * Installs a prepared package. `confirmed` must be true: the caller has shown
   * the permission list and the user said yes. Missing requirements are turned on
   * only when enableRequires is set; without it they refuse the install.
   */
  async commit(token, { confirmed = false, enableRequires = false, actor = "user", update = false } = {}) {
    const p = this.prepared.get(token);
    if (!p) throw new InstallError("That install was not prepared, or it expired. Start again.", "NOT_PREPARED");
    try {
      if (!confirmed) throw new InstallError("The permissions were not confirmed, so nothing was installed.", "NOT_CONFIRMED");
      if (p.missingRequires.length && !enableRequires) {
        const error = new InstallError(`${p.manifest.name} requires ${p.missingRequires.join(", ")}, which ${p.missingRequires.length === 1 ? "is" : "are"} switched off. Install with requirements to turn ${p.missingRequires.length === 1 ? "it" : "them"} on.`, "REQUIRES_DISABLED");
        error.missing = p.missingRequires;
        throw error;
      }
      const { id, version } = p.manifest;
      const root = path.join(this.dirs.extensionsDir, id);
      const dest = path.join(root, version);
      const before = (this.host.state().extensions[id] || {});
      fs.mkdirSync(root, { recursive: true });
      // A reinstall of the version already in use goes in beside it first, so a failure leaves the old one.
      if (fs.existsSync(dest)) rm(dest);
      fs.renameSync(p.stage, dest);
      const wasEnabled = before.enabled === true;
      state.mutate(this.dirs, (st) => {
        const prior = st.extensions[id] || {};
        const same = prior.version === version;
        st.extensions[id] = {
          ...prior,
          version,
          previousVersion: same ? prior.previousVersion || null : prior.version || null,
          enabled: update ? prior.enabled === true : false,
          granted: [...new Set([...(prior.granted || []), ...p.manifest.permissions])],
          source: p.origin,
          sha256: p.sha256,
          installedAt: new Date().toISOString(),
        };
        delete st.extensions[id].autoDisabled;
      });
      this.host._snapshot = null;
      this.host.audit(update ? "update" : "install", { extension: id, version, from: p.current, source: p.origin, sha256: p.sha256, permissions: p.manifest.permissions, actor });
      if (p.manifest.permissions.length) this.host.audit("grant", { extension: id, permissions: p.manifest.permissions, actor });
      if (!update) this.host.enable(id, { enableRequires, actor });
      this.prune(id);
      this.host.emit("changed", { id, change: update ? "update" : "install" });
      return { id, version, previousVersion: (this.host.state().extensions[id] || {}).previousVersion || null, enabled: update ? wasEnabled : true, sha256: p.sha256 };
    } catch (error) {
      if (error.code === "NOT_CONFIRMED" || error.code === "REQUIRES_DISABLED") { /* keep the preparation so the caller can retry */ }
      else this.discard(token);
      throw error;
    } finally {
      if (!fs.existsSync(p.stage)) this.prepared.delete(token);
    }
  }

  /** One call: fetch, verify, confirm through the callback, install. */
  async install(source, { confirm, enableRequires = false, actor = "user" } = {}) {
    const p = await this.prepare(source);
    try {
      const ok = confirm ? await confirm(this.summary(p)) : false;
      return await this.commit(p.token, { confirmed: ok === true, enableRequires, actor });
    } finally {
      this.discard(p.token);
    }
  }

  /** Keeps the current version and the previous one; older ones go. */
  prune(id) {
    const entry = this.host.state().extensions[id] || {};
    const keep = new Set([entry.version, entry.previousVersion].filter(Boolean));
    const root = path.join(this.dirs.extensionsDir, id);
    try {
      for (const name of fs.readdirSync(root)) if (!keep.has(name)) rm(path.join(root, name));
    } catch { /* nothing to prune */ }
  }

  // --- update, rollback, remove -------------------------------------------------

  /** Updates one library-installed extension. Returns { upToDate: true } when there is nothing newer. */
  async update(id, { confirm, enableRequires = false, actor = "user", verify } = {}) {
    const entry = this.host.state().extensions[id];
    if (!entry || !entry.version) throw new InstallError(`${id} is not an installed extension.`, "NOT_FOUND");
    const registry = await this.registry();
    const offered = library.visible(registry, { va: this.host.vaMode(), customRegistry: this.customRegistry() }).find((e) => e.id === id);
    if (!offered) throw new InstallError(`${id} is not in the library${this.host.vaMode() ? " (or not approved for the VA network)" : ""}, so it cannot be updated from there.`, "NOT_FOUND");
    if (semver.compare(offered.latest, entry.version) <= 0) return { id, upToDate: true, version: entry.version };
    const p = await this.prepare({ id, version: offered.latest });
    try {
      const summary = this.summary(p);
      // Only a change in what the extension may do needs asking again.
      if (summary.newPermissions.length) {
        const ok = confirm ? await confirm(summary) : false;
        if (ok !== true) throw new InstallError("The new permissions were not confirmed, so the update was not installed.", "NOT_CONFIRMED");
      }
      const result = await this.commit(p.token, { confirmed: true, enableRequires, actor, update: true });
      if (verify) {
        try { await verify(id); }
        catch (error) {
          this.rollback(id, { actor });
          throw new InstallError(`${id} ${result.version} failed to start (${error.message}), so ${result.previousVersion} was put back.`, "ROLLED_BACK");
        }
      }
      return { ...result, upToDate: false };
    } finally {
      this.discard(p.token);
    }
  }

  /** Switches back to the previous version, which an update kept. */
  rollback(id, { actor = "user" } = {}) {
    const entry = this.host.state().extensions[id];
    if (!entry || !entry.previousVersion) throw new InstallError(`${id} has no previous version to go back to.`, "NO_PREVIOUS");
    const prev = entry.previousVersion;
    if (!fs.existsSync(path.join(this.dirs.extensionsDir, id, prev))) throw new InstallError(`The previous version ${prev} is no longer on disk.`, "NO_PREVIOUS");
    const bad = entry.version;
    state.mutate(this.dirs, (st) => {
      st.extensions[id] = { ...st.extensions[id], version: prev, previousVersion: null };
    });
    this.host._snapshot = null;
    rm(path.join(this.dirs.extensionsDir, id, bad));
    this.host.audit("rollback", { extension: id, from: bad, to: prev, actor });
    this.host.emit("changed", { id, change: "rollback" });
    return { id, version: prev, rolledBackFrom: bad };
  }

  /** Removes an installed extension. keepData leaves its private data and settings in place. */
  remove(id, { keepData = false, cascade = false, actor = "user" } = {}) {
    const rec = this.host.record(id);
    if (!rec) throw new InstallError(`No extension called ${id}.`, "NOT_FOUND");
    if (rec.kind === "builtin") throw new InstallError(`${id} ships with Vesra and cannot be removed. You can turn it off instead.`, "BUILTIN");
    if (this.host.isEnabled(id)) this.host.disable(id, { cascade, actor });
    state.mutate(this.dirs, (st) => {
      delete st.extensions[id];
      if (!keepData) delete st.settings[id];
    });
    this.host._snapshot = null;
    rm(path.join(this.dirs.extensionsDir, id));
    if (!keepData) rm(path.join(this.dirs.storageRoot, id));
    this.host.audit("uninstall", { extension: id, keepData, actor });
    this.host.emit("changed", { id, change: "remove" });
    return { id, removed: true, keptData: keepData };
  }
}

module.exports = { Installer, InstallError };
