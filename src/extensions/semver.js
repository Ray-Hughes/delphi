/**
 * Just enough semver for manifests and the registry: parse, compare, and the
 * range forms an extension author writes (">=0.9.0", "^1.2.0", "~1.2", "1.x",
 * "=1.0.0", ">=1.0.0 <2.0.0", "^1.0.0 || ^2.0.0").
 *
 * Written by hand because the repo has no runtime dependencies and the shared
 * modules must load under a plain Node. A prerelease never satisfies a range
 * unless the range names a prerelease of the same x.y.z.
 */

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Returns { major, minor, patch, pre } or null when text is not a version. */
function parse(text) {
  const m = VERSION.exec(String(text).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

const valid = (text) => parse(text) !== null;

function comparePre(a, b) {
  // A version with no prerelease is greater than the same one with a prerelease.
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) { if (Number(a[i]) !== Number(b[i])) return Number(a[i]) < Number(b[i]) ? -1 : 1; }
    else if (an) return -1;
    else if (bn) return 1;
    else if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** -1, 0 or 1. Throws on text that is not a version. */
function compare(a, b) {
  const x = typeof a === "string" ? parse(a) : a;
  const y = typeof b === "string" ? parse(b) : b;
  if (!x || !y) throw new Error(`Not a version: ${!x ? a : b}`);
  for (const k of ["major", "minor", "patch"]) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  return comparePre(x.pre, y.pre);
}

function partial(text) {
  const m = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/.exec(text);
  if (!m) return null;
  const num = (s) => (s === undefined || /^[xX*]$/.test(s) ? null : Number(s));
  return { major: num(m[1]), minor: num(m[2]), patch: num(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

const v = (major, minor, patch) => ({ major, minor, patch, pre: [] });
// The first version past everything the partial "p" (1, 1.2) stands for.
const bump = (p) => (p.minor === null ? v(p.major + 1, 0, 0) : v(p.major, p.minor + 1, 0));

/** One token to comparators, [] for "any", or null when it is not a range. */
function expand(token) {
  const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!m) return null;
  const op = m[1] || "=";
  const p = partial(m[2]);
  if (!p) return null;
  if (p.major === null) return [];
  const lo = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, pre: p.pre };
  const wild = p.minor === null || p.patch === null;
  if (op === "^") {
    const hi = p.major > 0 || p.minor === null ? v(p.major + 1, 0, 0)
      : p.minor > 0 || p.patch === null ? v(0, p.minor + 1, 0)
      : v(0, 0, p.patch + 1);
    return [[">=", lo], ["<", hi]];
  }
  if (op === "~") return [[">=", lo], ["<", bump(p)]];
  if (op === "=") return wild ? [[">=", lo], ["<", bump(p)]] : [["=", lo]];
  if (op === ">" && wild) return [[">=", bump(p)]];
  if (op === "<=" && wild) return [["<", bump(p)]];
  return [[op, lo]];
}

/** Parses a range into alternatives of comparators, or null when it is not one. */
function parseRange(range) {
  if (typeof range !== "string" || !range.trim()) return null;
  const alternatives = [];
  for (const part of range.split("||")) {
    const text = part.trim().replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1");
    const tokens = text === "" ? ["*"] : text.split(/\s+/);
    const all = [];
    for (const t of tokens) {
      const c = expand(t);
      if (!c) return null;
      all.push(...c);
    }
    alternatives.push(all);
  }
  return alternatives;
}

const validRange = (range) => parseRange(range) !== null;

function holds(version, op, other) {
  const c = compare(version, other);
  return op === "=" ? c === 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : op === "<" ? c < 0 : c <= 0;
}

/** True when version satisfies range. Throws when either is malformed. */
function satisfies(version, range) {
  const ver = parse(version);
  const alternatives = parseRange(range);
  if (!ver) throw new Error(`Not a version: ${version}`);
  if (!alternatives) throw new Error(`Not a version range: ${range}`);
  return alternatives.some((all) =>
    all.every(([op, other]) => holds(ver, op, other)) &&
    (!ver.pre.length || all.some(([, o]) => o.pre.length && o.major === ver.major && o.minor === ver.minor && o.patch === ver.patch)));
}

/**
 * Whether an app version meets an extension's engine range. A range written for
 * Delphi 1.x (the old `delphi` field) still counts when it allows any 1.x, so an
 * extension built before the rename keeps loading in 2.x until it is rebuilt.
 */
function engineOk(app, range, legacy = false) {
  if (satisfies(app, range)) return true;
  const ver = parse(app);
  if (!legacy || !ver || ver.major !== 2) return false; // legacy: delphi, remove in 2.2
  for (let minor = 0; minor <= 11; minor++) if (satisfies(`1.${minor}.0`, range)) return true;
  return false;
}

module.exports = { parse, valid, compare, satisfies, engineOk, validRange };
