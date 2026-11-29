/**
 * Finding the Delphi that Vesra replaces, so the first Vesra launch can offer to
 * remove it once the data has been copied across.
 *
 * Nothing here needs administrator rights. On Windows only the per-user install
 * is looked for (HKCU), which is where the installer put Delphi, and its own
 * uninstaller is the thing that is run; on macOS the app goes to the Trash,
 * which can be put back. Linux has no installer to speak of, so nothing is offered.
 *
 * Plain Node, with the registry query and the process launch injected so the
 * parsing and the decisions are testable without a registry.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, spawn } = require("child_process");

const UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
const LEGACY_NAME = "Delphi"; // legacy: delphi, remove in 2.2

/** `reg query ... /s` output as [{key, values}]. */
function parseReg(text) {
  const blocks = [];
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    if (/^HKEY_/i.test(raw)) { current = { key: raw.trim(), values: {} }; blocks.push(current); continue; }
    const m = current && /^\s+(\S[^\t]*?)\s{2,}REG_\w+\s{2,}(.*)$/.exec(raw);
    if (m) current.values[m[1]] = m[2].trim();
  }
  return blocks;
}

function queryRegistry() {
  const r = spawnSync("reg", ["query", UNINSTALL_KEY, "/s"], { encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
  return r.status === 0 ? String(r.stdout || "") : "";
}

/**
 * @returns {{kind: "windows", name: string, uninstallCommand: string, location: string|null}
 *   | {kind: "mac", appPath: string} | null}
 */
function findLegacyInstall({ platform = process.platform, home = os.homedir(), regQuery = queryRegistry, exists = fs.existsSync } = {}) {
  if (platform === "win32") {
    for (const { values } of parseReg(regQuery())) {
      if (values.DisplayName !== LEGACY_NAME || !values.UninstallString) continue;
      return { kind: "windows", name: values.DisplayName, uninstallCommand: values.UninstallString, location: values.InstallLocation || null };
    }
    return null;
  }
  if (platform === "darwin") {
    for (const dir of ["/Applications", path.join(home, "Applications")]) {
      const appPath = path.join(dir, `${LEGACY_NAME}.app`);
      if (exists(appPath)) return { kind: "mac", appPath };
    }
  }
  return null;
}

/** Splits `"C:\path\Uninstall Delphi.exe" /currentuser /S` into program and arguments. */
function splitCommand(command) {
  const parts = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m; (m = re.exec(command));) parts.push(m[1] !== undefined ? m[1] : m[2]);
  return { program: parts[0], args: parts.slice(1).filter((a) => a !== "/S") };
}

/**
 * Starts the removal and returns without waiting: the Windows uninstaller shows
 * its own window, and the Trash move is a single call.
 * @returns {Promise<{ok: boolean, how: string, error?: string}>}
 */
async function removeLegacyInstall(install, { trash, launch = (p, a) => spawn(p, a, { detached: true, stdio: "ignore", windowsHide: false }).unref() } = {}) {
  try {
    if (install.kind === "windows") {
      const { program, args } = splitCommand(install.uninstallCommand);
      if (!program || !fs.existsSync(program)) return { ok: false, how: "uninstaller", error: `${program || "the uninstaller"} is not there` };
      launch(program, args);
      return { ok: true, how: "uninstaller" };
    }
    if (install.kind === "mac") {
      if (typeof trash !== "function") return { ok: false, how: "trash", error: "no way to move it to the Trash" };
      await trash(install.appPath);
      return { ok: true, how: "trash" };
    }
    return { ok: false, how: "none", error: "nothing to remove" };
  } catch (error) {
    return { ok: false, how: install.kind, error: String(error && error.message || error) };
  }
}

module.exports = { findLegacyInstall, removeLegacyInstall, parseReg, splitCommand, UNINSTALL_KEY };
