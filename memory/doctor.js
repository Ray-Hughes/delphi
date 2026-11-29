// `vesra doctor`, the memory half: is the bundle sound, does each IDE's registration
// start the server, and does a remember followed by a recall actually work.
//
// It checks VS Code and Visual Studio separately, by launching each one's own
// registered command the way the editor would, because a registration that points
// at a moved executable looks fine in the file and fails only when Copilot starts it.
// Missing or outdated registrations are repaired from the saved answers, which only
// ever adds or updates Vesra's own entries (memory/setup.js).
//
// The test memory is written through the server, found again, and forgotten with a
// hard delete, so a doctor run leaves nothing behind.

const { env: getEnv } = require("../env");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const configs = require("./config");
const conn = require("./connectors");
const setup = require("./setup");

const realOr = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

/** BitLocker or FileVault status without admin rights, as far as the OS will say. */
function encryption(dir, ctx, spawn = spawnSync) {
  if (!ctx.probeEncryption) return { status: "unknown", detail: "not checked" };
  try {
    if (ctx.platform === "win32") {
      const drive = path.parse(realOr(dir)).root.replace(/[\\/]+$/, "");
      if (!/^[A-Za-z]:$/.test(drive)) return { status: "unknown", detail: "the bundle is not on a lettered drive" };
      const r = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command",
        `(New-Object -ComObject Shell.Application).NameSpace('${drive}\\').Self.ExtendedProperty('System.Volume.BitLockerProtection')`],
      { encoding: "utf8", timeout: 15000, windowsHide: true });
      const out = String(r.stdout || "").trim();
      if (out === "1") return { status: "encrypted", detail: `BitLocker is on for ${drive}` };
      if (out === "0") return { status: "not_encrypted", detail: `BitLocker is off for ${drive}` };
      return { status: "unknown", detail: out ? `the OS reported ${out} for ${drive}` : "the OS did not say without admin rights" };
    }
    if (ctx.platform === "darwin") {
      const r = spawn("fdesetup", ["status"], { encoding: "utf8", timeout: 10000 });
      const out = String(r.stdout || "");
      if (/FileVault is On/i.test(out)) return { status: "encrypted", detail: "FileVault is on" };
      if (/FileVault is Off/i.test(out)) return { status: "not_encrypted", detail: "FileVault is off" };
    }
  } catch (error) {
    return { status: "unknown", detail: error.message };
  }
  return { status: "unknown", detail: "cannot be read here without admin rights" };
}

async function probeServer(entry, openServer) {
  const started = Date.now();
  const server = entry.args && entry.args[0];
  if (!entry.command || !server) return { ok: false, error: "the entry has no command or server path" };
  if (!fs.existsSync(server)) return { ok: false, error: `${server} does not exist` };
  let client;
  try {
    client = openServer({ server, command: entry.command, env: entry.env || {}, warn: () => {}, clientName: "vesra-doctor", timeoutMs: 30000 });
    await client.start();
    const listed = await client.request("tools/list", {});
    const names = ((listed && listed.tools) || []).map((t) => t.name);
    const has = names.includes("memory_remember") && names.includes("memory_recall");
    if (!has) {
      client.close();
      return { ok: false, tools: names.length, error: "the server started but does not offer the memory tools; it is an older Vesra" };
    }
    return { ok: true, tools: names.length, ms: Date.now() - started, client };
  } catch (error) {
    if (client) client.close();
    return { ok: false, error: error.message };
  }
}

/** remember, recall, forget through one live connection. */
async function roundTrip(client) {
  const token = `doctorprobe${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const out = { ok: false };
  try {
    const written = await client.call("memory_remember", { content: `Vesra doctor probe ${token}, safe to delete`, type: "fact" });
    out.remembered = Boolean(written && written.id);
    const found = await client.call("memory_recall", { query: token });
    out.mode_used = found && found.mode_used;
    out.recalled = Boolean(found && (found.items || []).some((i) => i.id === (written && written.id)));
    out.pending_jobs = null;
    if (written && written.id) {
      const gone = await client.call("memory_forget", { item_id: written.id, approved_by_user: true });
      out.cleaned = Boolean(gone && gone.removed === 1);
    }
    const jobs = await client.call("curation_status", {});
    out.pending_jobs = jobs && (jobs.pending !== undefined ? jobs.pending : jobs.counts && jobs.counts.pending);
    out.ok = Boolean(out.remembered && out.recalled && out.cleaned);
  } catch (error) {
    out.error = error.message;
  }
  return out;
}

/** Where the data lives now, and what is left of the Delphi folder it was copied from. */
function dataFolders(ctx, report) {
  const locate = require("../agent/locate");
  const old = locate.legacyDataDir({ env: ctx.env, platform: ctx.platform, home: ctx.home });
  const marker = path.join(old, locate.MIGRATED_MARKER);
  const hasOld = locate.hasDatabase(old);
  const migrated = fs.existsSync(marker);
  report.data = { dir: ctx.dataDir, legacy_dir: hasOld ? old : null, legacy_migrated: hasOld ? migrated : null };
  if (hasOld && path.resolve(ctx.dataDir) === path.resolve(old)) {
    report.notices.push(`Still using the Delphi data folder ${old}. Open the Vesra app once: it copies this folder to a new one and leaves the old one untouched.`);
  } else if (hasOld && migrated) {
    report.notices.push(`The old Delphi data folder ${old} was copied to ${ctx.dataDir} and is still there. Delete it when you no longer need to go back to Delphi.`);
  }
  const log = path.join(old, "vesra-migration.log");
  if (hasOld && !migrated && fs.existsSync(log)) report.problems.push(`Copying the Delphi data folder did not finish; see ${log}.`);
}

/**
 * @param {object} ctx from conn.resolveContext
 * @param {{repair?: boolean, openServer?: Function, spawn?: Function}} [options]
 */
async function check(ctx, { repair = true, openServer = require("../sheet/client").openServer, spawn } = {}) {
  const report = { configured: false, problems: [], notices: [], repaired: [] };
  dataFolders(ctx, report);
  let st = setup.status(ctx);
  if (st.conflict) {
    report.bundle = { conflict: true, bundles: st.conflict.bundles };
    report.problems.push(st.conflict.message);
    return report;
  }
  if (!st.configured) {
    report.notices.push("The memory bank is not set up on this machine. Run vesra setup questions --json, then vesra setup apply answers.json.");
    report.bundle = { dir: st.bundle.dir, exists: st.bundle.exists };
    return report;
  }
  report.configured = true;

  if (repair && st.needs_repair.length) {
    const fixed = setup.repair(ctx);
    report.repaired = [...fixed.changed.map((c) => ({ id: c.id, file: c.file, action: c.action, backup: c.backup || null }))];
    for (const r of fixed.refused) report.problems.push(`${r.file}: ${r.reason}`);
    if (report.repaired.some((c) => c.backup)) report.notices.push("Repaired config files were backed up first. JSON and TOML rewrites do not keep comments; the backup copies have them.");
    st = setup.status(ctx);
  }
  for (const n of st.needs_repair) report.problems.push(`${n.id} (${n.file}) is ${n.state}${repair ? " and could not be repaired" : "; run vesra doctor without --check to repair it"}.`);

  const dir = st.bundle.dir;
  let cfg = null;
  try { cfg = configs.effective(setup.readSetup(dir).raw); } catch (error) { report.problems.push(`vesra.toml in the bundle is invalid: ${error.message}`); }
  report.bundle = { dir, exists: st.bundle.exists, profile: cfg && cfg.profile, db: fs.existsSync(require("./store").dbFile(dir)), schema_note: fs.existsSync(require("./store").dbFile(dir)) ? null : "vesra.db is created the first time the server starts" };
  if (!st.bundle.exists) report.problems.push(`The memory bundle folder ${dir} does not exist.`);

  report.registrations = [];
  let live = null;
  for (const reg of st.registrations) {
    if (reg.state === "not_selected") continue;
    const row = { id: reg.id, ide: reg.ide, file: reg.file, state: reg.state };
    if (reg.state === "not_applicable") { report.registrations.push(row); continue; }
    if (reg.state !== "ok") { row.connected = false; report.registrations.push(row); continue; }
    const read = conn.readJson(reg.file);
    const key = conn.loadConnectors().flatMap((c) => c.mcp || []).find((t) => t.id === reg.id).key;
    const entry = read.data[key][conn.ENTRY_NAME];
    const probe = await probeServer(entry, openServer);
    row.connected = probe.ok;
    row.tools = probe.tools;
    if (!probe.ok) {
      row.error = probe.error;
      report.problems.push(`${reg.ide} (${reg.id}): the registered server did not start: ${probe.error}`);
    } else if (!live && reg.agent === "copilot") live = probe.client;
    else probe.client.close();
    report.registrations.push(row);
  }

  report.test = { ok: false, skipped: "no registration started, so there was nothing to test through" };
  if (live) {
    try { report.test = await roundTrip(live); } finally { live.close(); }
    if (!report.test.ok) report.problems.push(`The test remember and recall failed: ${report.test.error || JSON.stringify(report.test)}`);
  }

  const provider = cfg ? cfg.embedding.provider : "none";
  report.search = { provider, mode: report.test && report.test.mode_used ? report.test.mode_used : null, keyword_only: provider === "none" || provider === undefined };
  const mode = (cfg && cfg.curation && cfg.curation.mode) || "unset";
  report.curation = {
    mode,
    pending_jobs: report.test ? report.test.pending_jobs : null,
    note: mode === "curator_subagent" ? "VS Code has the Vesra Curator agent; Visual Studio curates with the main agent, on the same queue." : null,
  };
  report.encryption = encryption(dir, ctx, spawn);
  if (cfg && cfg.profile === "va_protected") {
    if (report.encryption.status === "not_encrypted") report.problems.push(`The bundle is on an unencrypted drive (${report.encryption.detail}). The VA protected profile relies on device encryption.`);
    else if (report.encryption.status === "unknown") report.notices.push(`Encryption could not be read without admin rights (${report.encryption.detail}). Please confirm that this GFE's drive is encrypted.`);
  }
  if (st.bundle.exists) {
    const audit = require("./audit");
    const who = getEnv("ACTOR") || "cli";
    audit.recordAt(dir, { action: "doctor", agent: who, detail: { problems: report.problems.length, repaired: report.repaired.length } });
    for (const r of report.repaired) audit.recordAt(dir, { action: "doctor_repair", agent: who, detail: { id: r.id, result: r.action } });
  }
  return report;
}

module.exports = { check, encryption, probeServer, roundTrip };
