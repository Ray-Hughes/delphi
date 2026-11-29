/**
 * Validates vesra-extension.json by hand.
 *
 * No schema library: the repo has no runtime dependencies, and this has to load
 * under a plain Node in the MCP server and the CLI. validateManifest never
 * throws on bad input; it returns every problem it finds at once, each with the
 * path of the field, so an author fixes the file in one pass.
 *
 *   const { ok, errors, manifest } = validateManifest(JSON.parse(text));
 *
 * Unknown fields are errors, not ignored: a typo such as "permisions" would
 * otherwise install an extension with no permissions declared and a confusing
 * failure later.
 */

const fs = require("fs");
const path = require("path");
const semver = require("./semver");
const permissions = require("./permissions");

const MANIFEST_FILE = "vesra-extension.json";
// Packages built for Delphi keep their old file name and engine field until they are rebuilt.
const LEGACY_MANIFEST_FILE = "delphi-extension.json"; // legacy: delphi, remove in 2.2
const ID = /^[a-z][a-z0-9-]{0,63}$/;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const CLI_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const SETTING_TYPES = ["string", "number", "boolean"];
// legacy: delphi, remove in 2.2 (the `delphi` engine field)
const TOP = ["$schema", "id", "name", "version", "description", "author", "repo", "vesra", "delphi", "main", "ui", "requires", "permissions", "contributes", "builtin"];
const CONTRIBUTES = ["views", "commands", "cli", "mcpTools", "settings"];

// Commands that exist in bin/vesra already. An installable extension may not
// shadow them; a built-in may name its own.
const RESERVED_CLI = new Set([
  "ext", "help", "doctor", "shell-init", "open", "cat", "say", "note", "run", "ask", "decide", "promote", "file", "out",
  "chat", "work", "benches", "status", "update", "park", "finish", "discard", "done", "import", "flags", "setup",
  "audit", "bundle", "mem",
]);

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isText = (x) => typeof x === "string" && x.trim().length > 0;

/** A path inside the package: relative, no "..", not a drive or a root. */
function safeRelative(p) {
  if (typeof p !== "string" || !p.trim()) return false;
  if (/^([a-zA-Z]:|[\\/])/.test(p)) return false;
  return !p.split(/[\\/]/).includes("..");
}

function validateManifest(input, { builtin = false } = {}) {
  const errors = [];
  const bad = (path, message) => errors.push({ path, message });

  if (!isObject(input)) return { ok: false, errors: [{ path: "", message: "The manifest must be a JSON object." }], manifest: null };

  for (const key of Object.keys(input)) if (!TOP.includes(key)) bad(key, `Unknown field "${key}".`);
  // `delphi` is the old name of the engine field; `vesra` wins when both are there.
  const legacyEngine = input.vesra === undefined && input.delphi !== undefined; // legacy: delphi, remove in 2.2
  if (legacyEngine) input = { ...input, vesra: input.delphi };

  const text = (key, required = true) => {
    if (input[key] === undefined) { if (required) bad(key, `"${key}" is required.`); return; }
    if (!isText(input[key])) bad(key, `"${key}" must be a non-empty string.`);
  };

  if (input.id === undefined) bad("id", '"id" is required.');
  else if (typeof input.id !== "string" || !ID.test(input.id)) bad("id", '"id" must be lowercase letters, digits and hyphens, starting with a letter (64 characters at most).');
  text("name");
  if (input.version === undefined) bad("version", '"version" is required.');
  else if (typeof input.version !== "string" || !semver.valid(input.version)) bad("version", `"version" must be a semantic version such as 1.2.3, not ${JSON.stringify(input.version)}.`);
  text("description");
  text("author");
  if (input.repo !== undefined && (typeof input.repo !== "string" || !/^https?:\/\/\S+$/.test(input.repo))) bad("repo", '"repo" must be an http(s) URL.');
  if (input.vesra === undefined) bad("vesra", '"vesra" (the Vesra version range this works with) is required.');
  else if (!semver.validRange(input.vesra)) bad(legacyEngine ? "delphi" : "vesra", `"${legacyEngine ? "delphi" : "vesra"}" must be a version range such as ">=0.9.0", not ${JSON.stringify(input.vesra)}.`);
  if (input.main === undefined) bad("main", '"main" is required.');
  else if (!safeRelative(input.main)) bad("main", '"main" must be a relative path inside the package.');
  if (input.ui !== undefined && !safeRelative(input.ui)) bad("ui", '"ui" must be a relative path inside the package.');
  if (input.builtin !== undefined && (typeof input.builtin !== "boolean" || (input.builtin && !builtin))) bad("builtin", '"builtin" is only for extensions that ship with Vesra.');

  if (input.requires !== undefined) {
    if (!Array.isArray(input.requires)) bad("requires", '"requires" must be a list of extension ids.');
    else input.requires.forEach((r, i) => {
      if (typeof r !== "string" || !ID.test(r)) bad(`requires[${i}]`, "Must be an extension id.");
      else if (r === input.id) bad(`requires[${i}]`, "An extension cannot require itself.");
    });
  }

  if (input.permissions !== undefined) {
    if (!Array.isArray(input.permissions)) bad("permissions", '"permissions" must be a list of strings.');
    else {
      const seen = new Set();
      input.permissions.forEach((p, i) => {
        if (!permissions.isKnown(p)) bad(`permissions[${i}]`, `Unknown permission ${JSON.stringify(p)}.`);
        else if (seen.has(p)) bad(`permissions[${i}]`, `Duplicate permission ${p}.`);
        seen.add(p);
      });
    }
  }

  if (input.contributes !== undefined) validateContributes(input, bad, builtin);

  const manifest = errors.length ? null : {
    ...input,
    ...(legacyEngine ? { legacyEngine: true } : {}),
    requires: input.requires || [],
    permissions: input.permissions || [],
    contributes: {
      views: [], commands: [], cli: [], mcpTools: [], settings: [],
      ...(input.contributes || {}),
    },
  };
  return { ok: errors.length === 0, errors, manifest };
}

function validateContributes(input, bad, builtin) {
  const c = input.contributes;
  if (!isObject(c)) return bad("contributes", '"contributes" must be an object.');
  for (const key of Object.keys(c)) if (!CONTRIBUTES.includes(key)) bad(`contributes.${key}`, `Unknown contribution "${key}".`);

  const list = (key, each) => {
    if (c[key] === undefined) return;
    if (!Array.isArray(c[key])) return bad(`contributes.${key}`, `"${key}" must be a list.`);
    const seen = new Set();
    c[key].forEach((item, i) => each(item, `contributes.${key}[${i}]`, seen));
  };
  // Views and commands are namespaced by extension id so two extensions cannot collide.
  const namespaced = (id, path, seen) => {
    if (typeof id !== "string" || !/^[a-z][a-z0-9.-]*$/.test(id)) return bad(`${path}.id`, "Must be lowercase letters, digits, dots and hyphens.");
    if (typeof input.id === "string" && !id.startsWith(`${input.id}.`)) bad(`${path}.id`, `Must start with "${input.id}." so it cannot collide with another extension.`);
    if (seen.has(id)) bad(`${path}.id`, `Duplicate id ${id}.`);
    seen.add(id);
  };
  const known = (item, path, allowed) => {
    for (const key of Object.keys(item)) if (!allowed.includes(key)) bad(`${path}.${key}`, `Unknown field "${key}".`);
  };

  list("views", (v, path, seen) => {
    if (!isObject(v)) return bad(path, "Must be an object.");
    known(v, path, ["id", "title", "icon"]);
    namespaced(v.id, path, seen);
    if (!isText(v.title)) bad(`${path}.title`, '"title" is required.');
    if (v.icon !== undefined && !isText(v.icon)) bad(`${path}.icon`, '"icon" must be a string.');
  });
  list("commands", (cmd, path, seen) => {
    if (!isObject(cmd)) return bad(path, "Must be an object.");
    known(cmd, path, ["id", "title"]);
    namespaced(cmd.id, path, seen);
    if (!isText(cmd.title)) bad(`${path}.title`, '"title" is required.');
  });
  list("cli", (cli, path, seen) => {
    if (!isObject(cli)) return bad(path, "Must be an object.");
    known(cli, path, ["name", "description"]);
    if (typeof cli.name !== "string" || !CLI_NAME.test(cli.name)) bad(`${path}.name`, '"name" must be lowercase letters, digits and hyphens.');
    else if (!builtin && RESERVED_CLI.has(cli.name)) bad(`${path}.name`, `"${cli.name}" is already a vesra command.`);
    else if (seen.has(cli.name)) bad(`${path}.name`, `Duplicate command ${cli.name}.`);
    seen.add(cli.name);
    if (!isText(cli.description)) bad(`${path}.description`, '"description" is required.');
  });
  list("mcpTools", (tool, path, seen) => {
    const name = isObject(tool) ? tool.name : tool;
    if (isObject(tool)) {
      known(tool, path, ["name", "description", "inputSchema"]);
      if (tool.inputSchema !== undefined && !isObject(tool.inputSchema)) bad(`${path}.inputSchema`, "Must be a JSON schema object.");
    }
    if (typeof name !== "string" || !TOOL.test(name)) return bad(path, "A tool name is lowercase letters, digits and underscores.");
    if (seen.has(name)) bad(path, `Duplicate tool ${name}.`);
    seen.add(name);
  });
  list("settings", (s, path, seen) => {
    if (!isObject(s)) return bad(path, "Must be an object.");
    known(s, path, ["key", "type", "default", "description"]);
    if (typeof s.key !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(s.key)) bad(`${path}.key`, "Must be a plain identifier.");
    else if (seen.has(s.key)) bad(`${path}.key`, `Duplicate setting ${s.key}.`);
    seen.add(s.key);
    if (!SETTING_TYPES.includes(s.type)) bad(`${path}.type`, `"type" must be one of ${SETTING_TYPES.join(", ")}.`);
    else if (s.default !== undefined && typeof s.default !== s.type) bad(`${path}.default`, `Default must be a ${s.type}.`);
  });
}

/** The names of the tools a manifest declares, whichever form they were written in. */
const toolNames = (manifest) => manifest.contributes.mcpTools.map((t) => (typeof t === "string" ? t : t.name));

/** A one-paragraph rendering of the errors, for a CLI or a dialog. */
function formatErrors(errors) {
  return errors.map((e) => `${e.path ? `${e.path}: ` : ""}${e.message}`).join("\n");
}

/** The manifest in a package folder: vesra-extension.json, else delphi-extension.json. Path of the first when neither exists. */
function manifestPath(dir) {
  const current = path.join(dir, MANIFEST_FILE);
  if (fs.existsSync(current)) return current;
  const old = path.join(dir, LEGACY_MANIFEST_FILE); // legacy: delphi, remove in 2.2
  return fs.existsSync(old) ? old : current;
}

module.exports = { MANIFEST_FILE, LEGACY_MANIFEST_FILE, manifestPath, validateManifest, toolNames, formatErrors, safeRelative };
