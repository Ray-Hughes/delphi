#!/usr/bin/env node
// test-runtime: node
// Extension manifests, version ranges, permissions and the tar reader.

const t = require("./ext_helpers");
const { validateManifest } = require("../src/extensions/manifest");
const semver = require("../src/extensions/semver");
const perms = require("../src/extensions/permissions");
const tar = require("../src/extensions/tar");

const errorsOf = (obj, opts) => validateManifest(obj, opts).errors.map((e) => `${e.path}: ${e.message}`).join(" | ");

t.section("manifest validation");
{
  t.check("a complete manifest is valid", validateManifest(t.manifest()).ok);
  t.check("an unknown top-level field is refused", /bogus/.test(errorsOf({ ...t.manifest(), bogus: 1 })));
  t.check("a bad id is refused", !validateManifest(t.manifest({ id: "Bad Id" })).ok);
  t.check("a bad version is refused", !validateManifest(t.manifest({ version: "one" })).ok);
  t.check("a bad delphi range is refused", !validateManifest(t.manifest({ delphi: "banana" })).ok);
  t.check("an unknown permission is refused", /mystery/.test(errorsOf(t.manifest({ permissions: ["mystery:all"] }))));
  t.check("net:<host> is a known permission", validateManifest(t.manifest({ permissions: ["net:api.example.com"] })).ok);
  t.check("a missing main is refused", !validateManifest(t.manifest({ main: undefined })).ok);
  t.check("a main that climbs out of the package is refused", !validateManifest(t.manifest({ main: "../evil.js" })).ok);
  const view = (id) => t.manifest({ contributes: { views: [{ id, title: "X" }], commands: [], cli: [], mcpTools: [], settings: [] } });
  t.check("a view id must carry the extension's prefix", !validateManifest(view("other.main")).ok);
  t.check("a view id with the prefix is valid", validateManifest(view("probe.main")).ok);
  const cli = (name) => t.manifest({ contributes: { views: [], commands: [], cli: [{ name, description: "d" }], mcpTools: [], settings: [] } });
  t.check("an installed extension cannot take a reserved CLI name", !validateManifest(cli("mem")).ok);
  t.check("a built-in may declare a reserved CLI name", validateManifest({ ...cli("mem"), builtin: true }, { builtin: true }).ok);
  t.check("mcpTools accept a name or a full spec", validateManifest(t.manifest({ contributes: { views: [], commands: [], cli: [], settings: [], mcpTools: ["a_tool", { name: "b_tool", description: "d", inputSchema: { type: "object" } }] } })).ok);
  t.check("a non-object is refused without throwing", !validateManifest("nope").ok && !validateManifest(null).ok);
}

t.section("version ranges");
{
  const ok = (v, r) => semver.satisfies(v, r);
  t.check("caret", ok("1.8.0", "^1.2.0") && !ok("2.0.0", "^1.2.0"));
  t.check("caret on 0.x pins the minor", ok("0.2.5", "^0.2.1") && !ok("0.3.0", "^0.2.1"));
  t.check("tilde", ok("1.2.9", "~1.2.3") && !ok("1.3.0", "~1.2.3"));
  t.check(">= and <", ok("1.8.0", ">=1.8.0") && !ok("1.7.9", ">=1.8.0") && ok("1.9.0", ">=1.0.0 <2.0.0") && !ok("2.0.0", ">=1.0.0 <2.0.0"));
  t.check("|| is an or", ok("3.1.0", "^1.0.0 || ^3.0.0") && !ok("2.0.0", "^1.0.0 || ^3.0.0"));
  t.check("x-ranges", ok("1.4.2", "1.x") && !ok("2.0.0", "1.x") && ok("1.2.9", "1.2.x"));
  t.check("a prerelease only satisfies a range that names one", !ok("2.0.0-beta.1", "^1.0.0") && !ok("1.9.0-beta.1", ">=1.0.0"));
  t.check("compare orders versions", semver.compare("1.10.0", "1.9.0") > 0 && semver.compare("1.0.0", "1.0.0") === 0 && semver.compare("1.0.0-rc.1", "1.0.0") < 0);
  t.check("validRange rejects nonsense", !semver.validRange("banana") && semver.validRange("^1.0.0"));
}

t.section("permissions");
{
  t.check("the fixed table is known", ["tasks:read", "tasks:write", "memory:read", "agent:session", "github:review", "fs:workspace", "net:github"].every(perms.isKnown));
  t.check("net:host is known, a bare net: is not", perms.isKnown("net:example.com") && !perms.isKnown("net:"));
  t.check("every known permission has a plain-language description", perms.describe("tasks:write").length > 10);
  const set = perms.grantSet(["tasks:read", "net:example.com"]);
  t.check("a grant set answers only for what was granted", set("tasks:read") && !set("tasks:write"));
  const error = new perms.PermissionError("x", "tasks:write");
  t.check("denial carries a code", error.code === "PERMISSION_DENIED");
}

t.section("tar reader");
{
  const fs = require("node:fs");
  const path = require("node:path");
  const into = (tgz) => {
    const dest = fs.mkdtempSync(path.join(t.sandbox().root, "x-"));
    return { dest, written: tar.extract(tar.readTgz(tgz), dest) };
  };
  const good = into(tar.writeTgz([{ path: "package/delphi-extension.json", data: Buffer.from("{}") }, { path: "package/dist/a.js", data: Buffer.from("1") }]));
  t.check("unpacks a package and strips the top folder", good.written.join(",") === "delphi-extension.json,dist/a.js" && fs.existsSync(path.join(good.dest, "dist", "a.js")));
  t.check("refuses a path that climbs out", Boolean(t.thrownSync(() => into(tar.writeTgz([{ path: "package/../escape.txt", data: Buffer.from("x") }])))));
  t.check("refuses an absolute path", Boolean(t.thrownSync(() => into(tar.writeTgz([{ path: "/etc/passwd", data: Buffer.from("x") }])))));
  t.check("bytes that are not a package hold no files", tar.readTgz(Buffer.from("not a tarball")).length === 0);
}

t.finish();