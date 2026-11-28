// `delphi setup status|questions|apply`. JSON out, so Copilot can drive it.

const fs = require("fs");
const conn = require("./connectors");
const setup = require("./setup");

const USAGE = "delphi setup <status|questions|apply> [--json] [--agent claude] [--dry-run] [answers.json]";

function parse(argv) {
  const out = { verb: argv[0], file: null, agent: null, dryRun: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") continue;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--agent") out.agent = argv[++i];
    else if (a.startsWith("--agent=")) out.agent = a.slice(8);
    else if (!a.startsWith("--") && !out.file) out.file = a;
    else throw new setup.SetupError(`unknown argument ${a}. ${USAGE}`);
  }
  return out;
}

/** @returns {number} exit code */
function runSetup(argv, io = {}) {
  const out = io.out || ((t) => process.stdout.write(t));
  const err = io.err || ((t) => process.stderr.write(t));
  const ctx = io.ctx || conn.resolveContext();
  const print = (v) => out(JSON.stringify(v, null, 2) + "\n");
  try {
    const p = parse(argv);
    if (p.verb === "questions") { print(setup.questions(ctx)); return 0; }
    if (p.verb === "status") { print(setup.status(ctx, { agent: p.agent })); return 0; }
    if (p.verb === "apply") {
      let answers = {};
      if (p.file) {
        try { answers = JSON.parse(fs.readFileSync(p.file, "utf8").replace(/^\uFEFF/, "")); }
        catch (e) { throw new setup.SetupError(`could not read answers from ${p.file}: ${e.message}`); }
      }
      const result = setup.apply(answers, ctx, { dryRun: p.dryRun, agent: p.agent });
      print(result);
      return result.ok ? 0 : 1;
    }
    err(`delphi: ${USAGE}\n`);
    return 2;
  } catch (e) {
    if (e instanceof setup.SetupError) {
      print({ ok: false, error: e.message, ...(e.bundles ? { bundles: e.bundles } : {}) });
      return 1;
    }
    err(`delphi: ${e.message}\n`);
    return 1;
  }
}

module.exports = { runSetup };
