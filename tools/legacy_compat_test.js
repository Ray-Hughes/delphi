#!/usr/bin/env node
// test-runtime: node
// The legacy fallbacks the Vesra rename keeps until 2.2: DELPHI_* variables,
// delphi-extension.json with a `delphi` engine field, and finding an old
// Delphi install to offer removing.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const t = require("./ext_helpers");
const envLib = require("../env");
const manifest = require("../src/extensions/manifest");
const semver = require("../src/extensions/semver");
const locate = require("../agent/locate");
const legacy = require("../agent/legacy_install");

let pending = Promise.resolve();

t.section("env(): VESRA_ first, then DELPHI_");
{
  t.check("the new name is read", envLib.env("DB", { VESRA_DB: "new" }) === "new");
  t.check("the old name is the fallback", envLib.env("DB", { DELPHI_DB: "old" }) === "old");
  t.check("the new name wins over the old", envLib.env("DB", { VESRA_DB: "new", DELPHI_DB: "old" }) === "new");
  t.check("neither is undefined", envLib.env("DB", {}) === undefined);
  t.check("an empty new value still wins", envLib.env("DB", { VESRA_DB: "", DELPHI_DB: "old" }) === "");
  t.check("legacyInUse lists only the old names that are not overridden", JSON.stringify(envLib.legacyInUse({ DELPHI_A: "1", DELPHI_B: "1", VESRA_B: "2" })) === '["DELPHI_A"]');
  t.check("without() drops both prefixes", JSON.stringify(envLib.without({ PATH: "p", VESRA_X: "1", DELPHI_Y: "2" })) === '{"PATH":"p"}');

  const probe = `const e=require(${JSON.stringify(path.join(__dirname, "..", "env.js"))});process.stdout.write([e.env("DB"),e.env("DB"),e.env("ACTOR")].join(","));`;
  const run = (extra) => spawnSync(process.execPath, ["-e", probe], { encoding: "utf8", env: { ...envLib.without(process.env), ...extra } });
  const old = run({ DELPHI_DB: "x", DELPHI_ACTOR: "me" });
  t.check("the process reads it", old.stdout === "x,x,me", old.stdout);
  t.check("and says once per variable, on stderr, that it is deprecated", (old.stderr.match(/DELPHI_DB is deprecated; set VESRA_DB/g) || []).length === 1 && /DELPHI_ACTOR is deprecated/.test(old.stderr), old.stderr);
  t.check("nothing is said for the new names", run({ VESRA_DB: "x" }).stderr === "");
}

t.section("locate honours VESRA_HOME and the old overrides");
{
  const home = path.join(os.tmpdir(), "vesra-nohome");
  const r = (env) => locate.resolve({ env, platform: "win32", home });
  const dd = path.join(home, "d");
  t.check("VESRA_DATA_DIR", r({ VESRA_DATA_DIR: dd }).dataDir === dd);
  t.check("DELPHI_DATA_DIR is the fallback", r({ DELPHI_DATA_DIR: dd }).dataDir === dd);
  t.check("VESRA_HOME names the folder", r({ VESRA_HOME: dd }).dataDir === dd && r({ VESRA_HOME: dd }).source === "VESRA_HOME");
  t.check("DELPHI_HOME is the fallback", r({ DELPHI_HOME: dd }).dataDir === dd);
  t.check("DELPHI_DB names the file", r({ DELPHI_DB: path.join(dd, "my.db") }).dbPath === path.join(dd, "my.db"));
}

t.section("manifest filename: vesra-extension.json, then delphi-extension.json");
{
  const box = t.sandbox();
  const folder = (name, files) => {
    const dir = path.join(box.root, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, json] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), JSON.stringify(json));
    return dir;
  };
  const oldShape = (over) => { const m = t.manifest(over); m.delphi = ">=1.8.0"; delete m.vesra; return m; };

  const both = folder("both", { "vesra-extension.json": t.manifest({ name: "New" }), "delphi-extension.json": oldShape({ name: "Old" }) });
  t.check("the new file wins when both are there", path.basename(manifest.manifestPath(both)) === "vesra-extension.json");
  const onlyOld = folder("only-old", { "delphi-extension.json": oldShape() });
  t.check("the old file is read when it is the only one", path.basename(manifest.manifestPath(onlyOld)) === "delphi-extension.json");
  t.check("neither: the new name is reported as missing", path.basename(manifest.manifestPath(folder("none", {}))) === "vesra-extension.json");

  const v = manifest.validateManifest(oldShape());
  t.check("a manifest with the old `delphi` engine field validates", v.ok, JSON.stringify(v.errors));
  t.check("and is marked legacy, with the range under `vesra`", v.manifest.legacyEngine === true && v.manifest.vesra === ">=1.8.0");
  const mixed = { ...t.manifest(), delphi: ">=1.0.0" };
  const vm = manifest.validateManifest(mixed);
  t.check("`vesra` wins when both fields are present", vm.ok && vm.manifest.vesra === ">=2.0.0" && !vm.manifest.legacyEngine, JSON.stringify(vm.errors));

  const tar = require("../src/extensions/tar");
  const tgz = path.join(box.root, "legacy.tgz");
  fs.writeFileSync(tgz, tar.writeTgz([
    { path: "package/delphi-extension.json", data: Buffer.from(JSON.stringify(oldShape({ id: "probe" }))) },
    { path: "package/main.js", data: Buffer.from("module.exports={activate(){},deactivate(){}}") },
  ]));
  const { host, installer } = t.newHost(box);
  pending = installer.install({ file: tgz }, { confirm: () => true }).then(async (res) => {
    t.check("a package that only has delphi-extension.json installs under 2.0.0", res.id === "probe", JSON.stringify(res));
    const row = host.list().find((e) => e.id === "probe");
    t.check("and is not reported incompatible", Boolean(row) && row.status !== "incompatible", JSON.stringify(row));
    await host.shutdown();
    box.cleanup();
  }).catch((e) => { t.check("the legacy package installs", false, e.message); });
}

t.section("engine compatibility rule");
{
  t.check("a current range is checked as written", semver.engineOk("2.0.0", ">=2.0.0") && !semver.engineOk("2.0.0", ">=2.1.0"));
  t.check("a legacy range that allows any 1.x loads in 2.x", semver.engineOk("2.0.0", ">=1.8.0", true));
  t.check("a legacy caret range for 1.x loads", semver.engineOk("2.3.0", "^1.2.0", true));
  t.check("but a non-legacy 1.x range does not", !semver.engineOk("2.0.0", "<2.0.0"));
  t.check("a legacy range that needs a later version is still refused", !semver.engineOk("2.0.0", ">=3.0.0", true));
  t.check("a legacy range does not stretch past 2.x", !semver.engineOk("3.0.0", ">=1.8.0 <2.0.0", true));
}

t.section("finding an old Delphi install");
{
  const reg = [
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Other",
    "    DisplayName    REG_SZ    Something Else",
    "    UninstallString    REG_SZ    \"C:\\x\\u.exe\"",
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\abc-guid",
    "    DisplayName    REG_SZ    Delphi",
    "    InstallLocation    REG_SZ    C:\\Users\\r\\AppData\\Local\\Programs\\Delphi",
    "    UninstallString    REG_SZ    \"C:\\Users\\r\\AppData\\Local\\Programs\\Delphi\\Uninstall Delphi.exe\" /currentuser /S",
    "",
  ].join("\r\n");
  const found = legacy.findLegacyInstall({ platform: "win32", regQuery: () => reg });
  t.check("Windows: the Delphi entry is found by display name", found && found.kind === "windows" && /Programs\\Delphi$/.test(found.location), JSON.stringify(found));
  t.check("Windows: none when not installed", legacy.findLegacyInstall({ platform: "win32", regQuery: () => "" }) === null);
  const parts = legacy.splitCommand(found.uninstallCommand);
  t.check("the uninstall command is split into a program and arguments, without a silent flag", parts.program.endsWith("Uninstall Delphi.exe") && JSON.stringify(parts.args) === '["/currentuser"]', JSON.stringify(parts));
  const mac = legacy.findLegacyInstall({ platform: "darwin", home: "/Users/r", exists: (p) => p === path.join("/Users/r", "Applications", "Delphi.app") });
  t.check("macOS: finds Delphi.app in ~/Applications", mac && mac.kind === "mac" && mac.appPath.endsWith("Delphi.app"));
  t.check("macOS: none when absent", legacy.findLegacyInstall({ platform: "darwin", exists: () => false }) === null);
  t.check("Linux: never offered", legacy.findLegacyInstall({ platform: "linux" }) === null);

  (async () => {
    await pending;
    let trashed = null;
    const done = await legacy.removeLegacyInstall(mac, { trash: async (p) => { trashed = p; } });
    t.check("macOS: removal moves the app to the Trash", done.ok && trashed === mac.appPath);
    const noTrash = await legacy.removeLegacyInstall(mac, {});
    t.check("and refuses without a Trash call", !noTrash.ok);
    const exe = path.join(os.tmpdir(), `vesra-fake-uninstall-${process.pid}.exe`);
    fs.writeFileSync(exe, "");
    let launched = null;
    const win = await legacy.removeLegacyInstall({ kind: "windows", uninstallCommand: `"${exe}" /currentuser /S` }, { launch: (p, a) => { launched = [p, a]; } });
    fs.rmSync(exe, { force: true });
    t.check("Windows: runs the uninstaller the registry named, with no elevation", win.ok && launched[0] === exe && JSON.stringify(launched[1]) === '["/currentuser"]', JSON.stringify(launched));
    const missing = await legacy.removeLegacyInstall({ kind: "windows", uninstallCommand: "\"C:\\nope\\u.exe\"" }, { launch: () => { throw new Error("must not run"); } });
    t.check("Windows: a missing uninstaller is reported, not run", !missing.ok);
    t.finish();
  })();
}
