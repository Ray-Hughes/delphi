// `vesra audit <verify|show|export|rollup>` and `vesra bundle <export|import>`.
//
// Command line only. They are not in memory/api.js, so no MCP tool exists for
// them: an agent can neither read the audit log nor move memories in or out.

const { env: getEnv } = require("../env");
const fs = require("fs");

const USAGE = {
  audit: "vesra audit verify | show [--from D] [--to D] [--agent A] [--action X] [--project P] [--limit N] | export --format jsonl|csv [--from D] [--to D] [--out FILE] | rollup",
  bundle: "vesra bundle export --project <id> --out file.vesra | import file.vesra",
};

class OpsUsageError extends Error {}

function flags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") continue;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        if (i + 1 >= argv.length) throw new OpsUsageError(`${a} needs a value`);
        out[a.slice(2)] = argv[++i];
      }
    } else out._.push(a);
  }
  return out;
}

/**
 * @param {"audit"|"bundle"} command
 * @param {string[]} argv everything after the command
 * @param {{bundleDir: () => string, out: (text: string) => void}} io
 * @returns {number} the exit code
 */
function run(command, argv, io) {
  if (getEnv("AUTHOR_TYPE") === "agent") {
    throw new OpsUsageError(`vesra ${command} is for a person, and this is an agent's session. Nothing was done.`);
  }
  const verb = argv[0];
  const f = flags(argv.slice(1));
  const print = (v) => io.out(JSON.stringify(v, null, 2) + "\n");

  if (command === "audit") {
    const { openMemoryStore } = require("./store");
    const configs = require("./config");
    const { makeAudit } = require("./audit");
    if (!["verify", "show", "export", "rollup"].includes(verb)) throw new OpsUsageError(USAGE.audit);
    const store = openMemoryStore(io.bundleDir());
    try {
      const watch = configs.watchConfig(store.dir);
      const audit = makeAudit({ store, getConfig: () => watch.get(), actor: () => getEnv("ACTOR") || "cli" });
      if (verb === "verify") {
        const r = audit.verify();
        print(r.ok ? { ok: true, rows: r.rows } : { ok: false, rows: r.rows, first_broken_row: r.broken.id, reason: r.broken.reason });
        return r.ok ? 0 : 1;
      }
      if (verb === "show") { print(audit.show({ from: f.from, to: f.to, agent: f.agent, action: f.action, project: f.project, limit: f.limit })); return 0; }
      if (verb === "rollup") { print(audit.rollup({ retention: f.days ? Number(f.days) : undefined })); return 0; }
      const r = audit.exportRows({ format: f.format || "jsonl", from: f.from, to: f.to });
      if (f.out) { fs.writeFileSync(f.out, r.text); print({ file: f.out, format: r.format, rows: r.rows }); }
      else io.out(r.text);
      return 0;
    } finally {
      store.close();
    }
  }

  const bundle = require("./bundle");
  const { openMemoryBank } = require("./bank");
  if (verb !== "export" && verb !== "import") throw new OpsUsageError(USAGE.bundle);
  const bank = openMemoryBank(io.bundleDir(), { actor: getEnv("ACTOR") || "cli" });
  try {
    if (verb === "export") { print(bundle.exportBundle(bank, { project: f.project, out: f.out })); return 0; }
    if (!f._[0]) throw new OpsUsageError(USAGE.bundle);
    print(bundle.importBundle(bank, f._[0]));
    return 0;
  } finally {
    bank.close();
  }
}

module.exports = { run, OpsUsageError, USAGE };
