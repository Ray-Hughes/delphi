/**
 * The Extension Library, from the client's side: fetch registry.json, check its
 * shape, filter and search it, pick a release, download the asset.
 *
 * The registry URL is a setting. It may be https (the default is the GitHub
 * Pages site of ray-hughes/vesra-extensions), a file:// URL, or a plain path,
 * so a team can host a fork anywhere, and so a package can be brought over by
 * hand. http is accepted for loopback only. Nothing here sends any identifier
 * of the user or the machine: a download is a plain GET.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { fileURLToPath, pathToFileURL } = require("url");
const semver = require("./semver");

class LibraryError extends Error {
  constructor(message, code = "LIBRARY") { super(message); this.name = "LibraryError"; this.code = code; }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_ASSET = 100 * 1024 * 1024;

function validateRegistry(raw) {
  const problems = [];
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.extensions)) throw new LibraryError('The registry must be an object with an "extensions" list.', "BAD_REGISTRY");
  const seen = new Set();
  raw.extensions.forEach((e, i) => {
    const at = `extensions[${i}]`;
    if (!e || typeof e !== "object") return problems.push(`${at} is not an object`);
    if (typeof e.id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(e.id)) problems.push(`${at}.id is not a valid extension id`);
    else if (seen.has(e.id)) problems.push(`${at}.id ${e.id} is listed twice`);
    seen.add(e.id);
    if (typeof e.name !== "string") problems.push(`${at}.name is missing`);
    if (!e.releases || typeof e.releases !== "object" || !Object.keys(e.releases).length) problems.push(`${at}.releases is empty`);
    else {
      for (const [version, r] of Object.entries(e.releases)) {
        if (!semver.valid(version)) problems.push(`${at}.releases has "${version}", which is not a version`);
        if (!r || typeof r.asset !== "string" || !r.asset) problems.push(`${at}.releases.${version}.asset is missing`);
        if (!r || typeof r.sha256 !== "string" || !SHA256.test(r.sha256)) problems.push(`${at}.releases.${version}.sha256 must be 64 hex characters`);
        if (r && r.vesra !== undefined && !semver.validRange(r.vesra)) problems.push(`${at}.releases.${version}.vesra is not a version range`);
        if (r && r.vesra === undefined && r.delphi !== undefined && !semver.validRange(r.delphi)) problems.push(`${at}.releases.${version}.delphi is not a version range`); // legacy: delphi, remove in 2.2
      }
      if (e.latest !== undefined && !e.releases[e.latest]) problems.push(`${at}.latest ${e.latest} has no release`);
    }
  });
  if (problems.length) throw new LibraryError(`The registry has problems:\n- ${problems.join("\n- ")}`, "BAD_REGISTRY");
  return {
    extensions: raw.extensions.map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description || "",
      repo: e.repo || null,
      author: e.author || null,
      latest: e.latest || Object.keys(e.releases).sort(semver.compare).pop(),
      releases: Object.fromEntries(Object.entries(e.releases).map(([v, r]) => [v, r.vesra === undefined && r.delphi !== undefined ? { ...r, vesra: r.delphi, legacyEngine: true } : r])), // legacy: delphi, remove in 2.2
      vaApproved: e.vaApproved === true,
    })),
  };
}

function localPath(location) {
  if (/^file:/i.test(location)) return fileURLToPath(location);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(location)) return null;
  return path.resolve(location);
}

/** Reads bytes from https, loopback http, file:// or a path. */
async function readBytes(location, { fetchImpl, maxBytes = MAX_ASSET, timeoutMs = 30000 } = {}) {
  const local = localPath(location);
  if (local) {
    try { return fs.readFileSync(local); } catch (error) { throw new LibraryError(`Could not read ${local}: ${error.code === "ENOENT" ? "no such file" : error.message}`, "UNREACHABLE"); }
  }
  const u = new URL(location);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(u.hostname))) throw new LibraryError(`Only https is used for the library (${u.protocol}//${u.hostname}).`, "BAD_URL");
  const impl = fetchImpl || globalThis.fetch;
  let response;
  try { response = await impl(u.href, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "vesra-extension-installer" } }); }
  catch (error) { throw new LibraryError(`Could not reach ${u.host}: ${error.message}`, "UNREACHABLE"); }
  if (!response.ok) throw new LibraryError(`${u.host} answered ${response.status} for ${u.pathname}.`, "UNREACHABLE");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new LibraryError("The download is larger than 100 MB.", "TOO_LARGE");
  return bytes;
}

async function fetchRegistry(url, options = {}) {
  const bytes = await readBytes(url, { ...options, maxBytes: 5 * 1024 * 1024 });
  let raw;
  try { raw = JSON.parse(bytes.toString("utf8")); } catch (error) { throw new LibraryError(`The registry is not valid JSON: ${error.message}`, "BAD_REGISTRY"); }
  return validateRegistry(raw);
}

/**
 * What the library offers. In VA mode only approved entries, unless the registry
 * is a custom one the user chose (anything but the default URL).
 */
function visible(registry, { va = false, customRegistry = false } = {}) {
  return va && !customRegistry ? registry.extensions.filter((e) => e.vaApproved) : registry.extensions;
}

function search(entries, text) {
  const words = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((e) => {
    const hay = `${e.id} ${e.name} ${e.description} ${e.author || ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * Picks the release to install. Without a version, the latest; refused with the
 * reason when it does not work with this Vesra, naming the newest that does.
 */
function pickRelease(entry, { version, appVersion } = {}) {
  const wanted = version || entry.latest;
  const release = entry.releases[wanted];
  if (!release) throw new LibraryError(`${entry.id} has no release ${wanted}. Available: ${Object.keys(entry.releases).sort(semver.compare).join(", ")}.`, "NO_RELEASE");
  if (appVersion && release.vesra && !semver.engineOk(appVersion, release.vesra, release.legacyEngine)) {
    const better = Object.keys(entry.releases).sort(semver.compare).reverse().find((v) => !entry.releases[v].vesra || semver.engineOk(appVersion, entry.releases[v].vesra, entry.releases[v].legacyEngine));
    throw new LibraryError(`${entry.name} ${wanted} works with Vesra ${release.vesra}, and this is Vesra ${appVersion}.${better ? ` Version ${better} works with this Vesra: install it with --version ${better}.` : ""}`, "INCOMPATIBLE");
  }
  return { version: wanted, release };
}

/** Where a release asset comes from: its own url, or the GitHub release of the extension's repo. */
function assetLocation(entry, version, release, registryUrl) {
  if (release.url) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(release.url) && !/^[a-z]:[\\/]/i.test(release.url)) return release.url;
    return resolveBeside(registryUrl, release.url);
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(release.asset)) return release.asset;
  if (entry.repo) return `${entry.repo.replace(/\/+$/, "")}/releases/download/v${version}/${release.asset}`;
  return resolveBeside(registryUrl, release.asset);
}

function resolveBeside(registryUrl, relative) {
  const local = localPath(registryUrl);
  if (local) return pathToFileURL(path.resolve(path.dirname(local), relative)).href;
  return new URL(relative, registryUrl).href;
}

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

module.exports = { LibraryError, validateRegistry, fetchRegistry, readBytes, visible, search, pickRelease, assetLocation, sha256 };
