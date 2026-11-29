#!/usr/bin/env node
// test-runtime: node
// End to end with the PR Review scaffold (../vesra-pr-review-seed, or its old
// name ../delphi-pr-review-seed, which still ships delphi-extension.json): build its
// package, install it from a local file through the real installer and the
// vesra command line into a throwaway data dir, activate it, call its MCP
// tool and CLI subcommand, disable it and remove it. No network.

const { env: getEnv } = require("../env");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const t = require("./ext_helpers");
const { openServer } = require("../sheet/client");

const seedDirs = ["vesra-pr-review-seed", "delphi-pr-review-seed"]; // legacy: delphi, remove in 2.2
const SEED = path.resolve(getEnv("PR_REVIEW_SEED")
  || seedDirs.map((n) => path.join(__dirname, "..", "..", n)).find((d) => fs.existsSync(path.join(d, "scripts", "pack.js")))
  || path.join(__dirname, "..", "..", seedDirs[0]));
if (!fs.existsSync(path.join(SEED, "scripts", "pack.js"))) {
  console.log(`skipped: the fixture is not at ${SEED} (set VESRA_PR_REVIEW_SEED)`);
  process.exit(0);
}

const box = t.sandbox();
const vesra = (...args) => {
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "vesra"), ...args], {
    encoding: "utf8", timeout: 60000,
    env: { ...box.env, VESRA_DB: path.join(getEnv("DATA_DIR", box.env), "vesra.db"), VESRA_EXT_DEFAULTS: "", NODE_NO_WARNINGS: "1" },
  });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "" };
};

(async () => {
  t.section("build the fixture");
  const built = spawnSync(process.execPath, [path.join(SEED, "scripts", "pack.js")], { encoding: "utf8" });
  const tgz = path.join(SEED, "release", "pr-review-0.2.0.tgz");
  t.check("pack.js builds a .tgz and its sha256", built.status === 0 && fs.existsSync(tgz) && fs.existsSync(`${tgz}.sha256`), built.stderr);

  t.section("install through the real installer");
  const { host, installer } = t.newHost(box);
  const refused = await t.thrown(() => installer.install({ file: tgz }, { confirm: () => true }));
  t.check("it needs worktrees, agent and github, which are off", Boolean(refused) && refused.code === "REQUIRES_DISABLED", refused && refused.message);
  const result = await installer.install({ file: tgz }, { confirm: () => true, enableRequires: true });
  t.check("installs with its requirements switched on", result.id === "pr-review" && ["worktrees", "agent", "github"].every((id) => host.isEnabled(id)));
  t.check("the sibling .sha256 was verified", (await installer.prepare({ file: tgz }).then((p) => { const ok = p.checksumVerified; installer.discard(p.token); return ok; })) === true);
  t.check("the package is under extensions/<id>/<version>", fs.existsSync(path.join(box.dirs.extensionsDir, "pr-review", "0.2.0", "dist", "main.js")));

  t.section("activate");
  await host.reconcile();
  const row = host.list().find((e) => e.id === "pr-review");
  t.check("it is active in its own process", row.active && row.status === "active", JSON.stringify({ s: row.status, r: row.reason }));
  const c = host.contributions();
  t.check("its view, command and CLI subcommand are in the registry", c.views.some((v) => v.id === "pr-review.main") && c.commands.some((v) => v.id === "pr-review.open") && c.cli.some((v) => v.name === "review"));
  t.check("its command answers", (await host.runCommand("pr-review.open", {})).navigate === "pr-review.main");
  t.check("its view answers", (await host.runView("pr-review.main", {})).title === "PR Review");

  t.section("MCP tool through the server");
  const server = openServer({
    command: process.execPath, clientName: "ext-e2e", timeoutMs: 30000,
    env: { VESRA_DATA_DIR: getEnv("DATA_DIR", box.env), VESRA_DB: path.join(getEnv("DATA_DIR", box.env), "vesra.db"), VESRA_EXTENSIONS_DIR: getEnv("EXTENSIONS_DIR", box.env), VESRA_EXT_DEFAULTS: "" },
  });
  await server.start();
  const listed = (await server.request("tools/list", {})).tools.find((x) => x.name === "pr_review_status");
  t.check("pr_review_status is listed with its description", Boolean(listed) && /PR Review/.test(listed.description));
  const status = await server.call("pr_review_status", {});
  t.check("calling it returns its status", status.extension === "pr-review" && status.version === "0.2.0" && status.reviews === 0 && status.autoPost === false, JSON.stringify(status));

  t.section("CLI subcommand");
  const bad = vesra("review", "not-a-url");
  // legacy: delphi, remove in 2.2 (the seed package still prints its old name)
  t.check("vesra review validates its argument", bad.code === 1 && /Usage: (vesra|delphi) review/.test(bad.err), bad.err);
  const good = vesra("review", "https://github.com/octo/repo/pull/12");
  t.check("vesra review runs in the extension", good.code === 0 && /queued/.test(good.out), good.out + good.err);
  t.check("and its state was kept in the extension's storage", (await server.call("pr_review_status", {})).reviews === 1);

  t.section("disable");
  const off = vesra("ext", "disable", "pr-review");
  t.check("vesra ext disable switches it off", off.code === 0, off.err);
  t.check("its tool leaves the server", !(await server.request("tools/list", {})).tools.some((x) => x.name === "pr_review_status"));
  await host.reconcile();
  t.check("its view and command leave the registry", !host.contributions().views.some((v) => v.id === "pr-review.main"));
  const gone = vesra("review", "https://github.com/octo/repo/pull/12");
  t.check("its CLI subcommand is gone", gone.code === 1 && /no command 'review'/.test(gone.err));
  server.close();

  t.section("remove");
  const removed = vesra("ext", "remove", "pr-review");
  t.check("vesra ext remove uninstalls it", removed.code === 0 && !fs.existsSync(path.join(box.dirs.extensionsDir, "pr-review")), removed.err);
  t.check("its data went with it", !fs.existsSync(path.join(box.dirs.storageRoot, "pr-review")));
  t.check("it is no longer listed", !vesra("ext", "list").out.includes("pr-review"));

  t.section("install by command line");
  const viaCli = vesra("ext", "install", tgz, "--yes", "--with-requires");
  t.check("vesra ext install ./file.tgz --yes works", viaCli.code === 0 && /Installed pr-review 0\.2\.0/.test(viaCli.out), viaCli.err);
  const mismatch = vesra("ext", "install", tgz, "--yes", "--sha256", "0".repeat(64));
  t.check("a wrong --sha256 is refused", mismatch.code === 1 && /checksum/.test(mismatch.err));
  const noYes = vesra("ext", "install", tgz);
  t.check("without --yes and no terminal nothing is installed", noYes.code === 1 && /not confirmed/.test(noYes.err), noYes.err);
  t.check("vesra ext list shows it on", /pr-review\s+PR Review Assistant\s+0\.2\.0\s+installed\s+on/.test(vesra("ext", "list").out));
  vesra("ext", "remove", "pr-review");

  await host.shutdown();
  box.cleanup();
  t.finish();
})().catch((e) => { console.error(e); process.exit(1); });
