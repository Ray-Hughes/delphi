// One place that reads a VESRA_* environment variable.
//
// VESRA_<name> wins. DELPHI_<name> is still read when it is the only one set,
// so an editor config or a shell profile written for Delphi keeps working
// through the 2.x compatibility window. The first time a legacy name is
// actually used in a process, one line goes to stderr saying so.
//
// Plain Node with no requires: the MCP server, the command line and the tests
// load it from outside app.asar as well as inside.

const NEW_PREFIX = "VESRA_";
const OLD_PREFIX = "DELPHI_"; // legacy: delphi, remove in 2.2

const noted = new Set();

/**
 * @param {string} name the part after the prefix, e.g. "DB" for VESRA_DB
 * @param {object} [source] defaults to process.env; tests and resolvers pass their own
 * @returns {string|undefined}
 */
function env(name, source = process.env) {
  const current = source[NEW_PREFIX + name];
  if (current !== undefined) return current;
  const old = source[OLD_PREFIX + name]; // legacy: delphi, remove in 2.2
  if (old !== undefined && source === process.env && !noted.has(name)) {
    noted.add(name);
    try {
      process.stderr.write(`vesra: ${OLD_PREFIX}${name} is deprecated; set ${NEW_PREFIX}${name} instead. The old name stops working in 2.2.\n`);
    } catch { /* a closed stderr must not break a read */ }
  }
  return old;
}

/** Whether either spelling is set, without the deprecation note. */
function has(name, source = process.env) {
  return source[NEW_PREFIX + name] !== undefined || source[OLD_PREFIX + name] !== undefined; // legacy: delphi, remove in 2.2
}

/** The names of the legacy variables set in source, for `vesra doctor`. */
function legacyInUse(source = process.env) {
  return Object.keys(source).filter((k) => k.startsWith(OLD_PREFIX) && source[NEW_PREFIX + k.slice(OLD_PREFIX.length)] === undefined); // legacy: delphi, remove in 2.2
}

/** Drops every VESRA_ and legacy variable from a copy of source. */
function without(source = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(source)) {
    if (!k.startsWith(NEW_PREFIX) && !k.startsWith(OLD_PREFIX)) out[k] = v; // legacy: delphi, remove in 2.2
  }
  return out;
}

module.exports = { env, has, legacyInUse, without, NEW_PREFIX, OLD_PREFIX, _noted: noted };
