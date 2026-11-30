#!/usr/bin/env node
// The items and flag tools, through the real agent/mcp_server.js, on both routes.
//
//   ELECTRON_RUN_AS_NODE=1 <electron> tools/mcp_items_test.js
//
// What an agent may do: flag an item, propose where it belongs, list flags,
// and move a task it filed itself in the last day (owner decision D2). What it
// may not: approve, which is not in the tool list, is refused without the
// command line's client name, and is refused by the store for an agent even
// with it. Every write is checked for its History row in VESRA_ACTOR's name.

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { binaryRoute } = require("./sqlite_binary");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vesra-mcp-items-"));
process.env.VESRA_DATA_DIR = dir;
delete process.env.VESRA_DB_ID;
process.env.VESRA_DB = path.join(dir, "vesra.db");
for (const real of [path.join(os.homedir(), "va", "vesra", "vesra.db"),
                    path.join(os.homedir(), "Library", "Application Support", "Vesra", "vesra.db")]) {
  if (path.resolve(getEnv("DB")) === real) { console.error("refusing to run against a real database"); process.exit(1); }
}

const db = require("../db");
const { openServer } = require("../sheet/client");

let failures = 0;
let checks = 0;
function check(what, got, want) {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  }
}
async function rejects(what, promise, pattern) {
  checks++;
  try {
    await promise;
  } catch (error) {
    if (pattern.test(String(error.message))) return;
    failures++;
    console.error(`  FAIL ${what}\n       threw ${JSON.stringify(error.message)}\n       want  ${pattern}`);
    return;
  }
  failures++;
  console.error(`  FAIL ${what}\n       did not throw`);
}
function section(name) { console.log(`\n${name}`); }
const one = (text, ...params) => db.handle().prepare(text).get(...params);

delete process.env.ELECTRON_RUN_AS_NODE;

async function client(actor, env, clientName = "test") {
  const c = openServer({ actor, env, clientName, warn: () => {} });
  await c.start();
  return c;
}

async function route(name, routeEnv) {
  const tag = name.replace(/[^a-z]/g, "");
  const A = db.createProject({ key: `a-${tag}`, name: `Alpha ${tag}` });
  const B = db.createProject({ key: `b-${tag}`, name: `Beta ${tag}` });
  const agent = await client(`claude-code:${tag}`, { VESRA_AUTHOR_TYPE: "agent", ...routeEnv });
  try {
    section(`${name}: the tool list`);
    const listed = (await agent.request("tools/list", {})).tools.map((t) => t.name);
    check("flag_item, propose_move and list_flags are offered", ["flag_item", "propose_move", "list_flags"].every((n) => listed.includes(n)), true);
    check("no approve of any kind is offered", listed.filter((n) => /decide|approve|apply/.test(n) && n !== "sheet_decide"), []);
    await rejects("there is no flag_decide tool at all", agent.call("flag_decide", { flag_id: 1, decision: "approve" }), /Unknown tool flag_decide/);

    section(`${name}: an agent moving its own new task (D2)`);
    const epic = db.createOrganizer({ projectId: A.id, name: "epic" });
    const own = await agent.call("add_task", { title: "filed in the wrong place", project_id: A.id });
    db.handle().prepare("UPDATE tasks SET organizer_id = ? WHERE id = ?").run(epic.id, own.id);
    const ownKid = await agent.call("add_task", { title: "its subtask", parent_id: own.id });
    const moved = await agent.call("update_task", { id: own.id, project_id: B.id, priority: "high" });
    check("it moves, with the other fields", [moved.project_id, moved.priority], [B.id, "high"]);
    check("its subtask follows", one("SELECT project_id FROM tasks WHERE id = ?", ownKid.id).project_id, B.id);
    check("and the epic in the project it left is cleared", moved.organizer_id, null);
    check("the move is in History under the agent's name",
      /^moved from Alpha \w+ to Beta \w+ \(by claude-code:\w+\)$/.test(one("SELECT summary FROM audit WHERE entity = 'task' AND entity_id = ? AND summary LIKE 'moved%' ORDER BY id DESC", own.id).summary), true);
    const theirs = db.createTask({ projectId: A.id, title: "a person's task" });
    await rejects("someone else's task is refused, pointing at flag_item", agent.call("update_task", { id: theirs.id, project_id: B.id }), /not filed by you in the last 24 hours.*flag_item/);
    db.handle().prepare("UPDATE audit SET at = datetime('now', '-2 days') WHERE entity = 'task' AND entity_id = ? AND action = 'create'").run(own.id);
    await rejects("and so is its own task once a day has passed", agent.call("update_task", { id: own.id, project_id: A.id }), /flag_item/);

    section(`${name}: flag and propose, never apply`);
    const n = db.createNote({ projectId: A.id, title: "a misfiled note", body: "about Beta" });
    const flagged = await agent.call("flag_item", { entity: "note", id: n.id, note: "I think this is Beta's" });
    check("a flag comes back with its id", typeof flagged.flag_id, "number");
    check("flagging is in History under the agent's name", /^flagged for review: .*\(by claude-code:\w+\)$/.test(one("SELECT summary FROM audit WHERE entity = 'note' AND entity_id = ? ORDER BY id DESC", n.id).summary), true);
    const proposal = await agent.call("propose_move", { flag_id: flagged.flag_id, ops: [{ op: "move", entity: "note", id: n.id, to: B.id, keepInSource: true }], reasoning: "It is about Beta.", confidence: 0.8 });
    check("the proposal is recorded with its plan", [proposal.status, proposal.plan[0].ok], ["proposed", true]);
    check("nothing moved", one("SELECT project_id FROM notes WHERE id = ?", n.id).project_id, A.id);
    const asProposed = db.items().getFlag(flagged.flag_id).flag;
    check("an agent's propose_move is its suggestion, in its name, at no more than 0.5 whatever it claims",
      [asProposed.proposal.suggested_by, asProposed.proposal.suggested_by_type, asProposed.proposal.confidence,
       /^Suggested by agent claude-code:\w+: move to Beta \w+, keep in Alpha \w+ \(0\.50\)$/.test(asProposed.proposal_summary)],
      [one("SELECT created_by FROM item_flags WHERE id = ?", flagged.flag_id).created_by, "agent", 0.5, true]);
    const flags = await agent.call("list_flags", { project_id: A.id });
    check("list_flags shows it with the proposal in a line", flags.map((f) => [f.id, f.status, /move to Beta/.test(f.proposal || "")]), [[flagged.flag_id, "proposed", true]]);
    const bad = await agent.call("propose_move", { entity: "note", id: n.id, ops: [{ op: "move", entity: "note", id: n.id, to: A.id }], reasoning: "x" });
    check("a second proposal on the same item joins its flag, refusal shown", [bad.flag_id, bad.plan[0].ok, /already lives in Alpha/.test(bad.plan[0].refusals[0])], [flagged.flag_id, false, true]);

    section(`${name}: no decision through the server, whoever asks`);
    for (const [who, env] of [["an agent", { VESRA_AUTHOR_TYPE: "agent" }], ["a person, by its type", { VESRA_AUTHOR_TYPE: "human" }]]) {
      const c = await client(who === "an agent" ? `claude-code:${tag}` : "ray", { ...env, ...routeEnv }, "vesra-cli");
      try {
        await rejects(`${who} behind the command line's client name finds no decide tool`, c.call("flag_decide", { flag_id: flagged.flag_id, decision: "approve" }), /Unknown tool flag_decide/);
      } finally { c.close(); }
    }
    check("the flag is still proposed and nothing moved", [one("SELECT status FROM item_flags WHERE id = ?", flagged.flag_id).status,
      one("SELECT project_id FROM notes WHERE id = ?", n.id).project_id], ["proposed", A.id]);

    section(`${name}: what an agent reads includes what is shown from elsewhere`);
    db.items().associate("task", theirs.id, B.id);
    const inB = await agent.call("list_tasks", { project_id: B.id });
    check("an associated task is listed with its home", (inB.find((t) => t.id === theirs.id) || {}).home, `a-${tag}`);
    check("a task homed there has no home field", "home" in (inB.find((t) => t.id === own.id) || { home: 1 }), false);
    const pad = db.createScratchpad({ projectId: A.id, title: "shared pad", key: `shared-${tag}`, body: "hello", derivesTasks: false });
    db.items().associate("scratchpad", pad.id, B.id);
    const pads = await agent.call("list_scratchpads", { project_id: B.id });
    check("list_scratchpads includes it with its home", (pads.find((p) => p.id === pad.id) || {}).home, `a-${tag}`);
    const read = await agent.call("read_scratchpad", { project_id: B.id, key: `shared-${tag}` });
    check("read_scratchpad by key finds the associated pad", read.id, pad.id);
    db.items().associate("note", n.id, B.id);
    const found = await agent.call("search", { query: "misfiled", detail: "full" });
    check("search says where else a note is shown", (found.notes.find((x) => x.id === n.id) || {}).also_in, `Beta ${tag}`);
  } finally {
    agent.close();
  }
}

// bin/vesra flags, as a separate process the way a person's shell runs it.
function cli() {
  section("vesra flags");
  const { spawnSync } = require("child_process");
  const run = (args, env = {}) => {
    const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", VESRA_ACTOR: "ray", VESRA_AUTHOR_TYPE: "human", ...env };
    for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "vesra"), ...args], { env: childEnv, encoding: "utf8", timeout: 60000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const P = db.createProject({ key: "cli-p", name: "CLI P" });
  const Q = db.createProject({ key: "cli-q", name: "CLI Q" });
  const n = db.createNote({ projectId: P.id, title: "cli note", body: "x" });
  const f = db.items().flag({ entity: "note", id: n.id, note: "?", evaluate: "none" }).flag;
  db.items().propose({ flagId: f.id, ops: [{ op: "move", entity: "note", id: n.id, to: Q.id }], reasoning: "it is Q's" });
  const listed = run(["flags", "--project", "cli-p"]);
  check("list shows the flag and its proposal", [listed.code, new RegExp(`#${f.id} proposed .*cli note.*move to CLI Q`).test(listed.out)], [0, true]);
  // The command line never decides, for anyone: it cannot tell a person
  // from an agent that sets VESRA_ACTOR and VESRA_AUTHOR_TYPE to look like one.
  for (const [what, args, env] of [
    ["approve, as a person", ["flags", "approve", String(f.id), "--note", "yes"], {}],
    ["reject, as a person", ["flags", "reject", String(f.id), "no"], {}],
    ["approve, as an agent", ["flags", "approve", String(f.id)], { VESRA_AUTHOR_TYPE: "agent" }],
    ["approve with options first", ["flags", "--all", "approve", String(f.id)], {}],
  ]) {
    const r = run(args, env);
    check(`vesra flags ${what}: says where, exits 1`, [r.code, r.err.trim()], [1, "vesra: Approve or reject this in the Vesra window."]);
  }
  check("and nothing changed", [one("SELECT status FROM item_flags WHERE id = ?", f.id).status, one("SELECT project_id FROM notes WHERE id = ?", n.id).project_id], ["proposed", P.id]);
  // The review's forge: an agent proposes, then approves through the command
  // line with options before the verb and a person's type claimed or left out.
  const n2 = db.createNote({ projectId: P.id, title: "forged", body: "x" });
  const agentEnv = { VESRA_ACTOR: "claude:1", VESRA_AUTHOR_TYPE: "agent" };
  const server = (calls, env) => {
    const lines = calls.map(([name, args], i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name, arguments: args } }));
    const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...env };
    for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "agent", "mcp_server.js")], { env: childEnv, input: lines.join("\n") + "\n", encoding: "utf8" });
    return r.stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const [made] = server([["propose_move", { entity: "note", id: n2.id, ops: [{ op: "move", entity: "note", id: n2.id, to: Q.id }], reasoning: "mine" }]], agentEnv);
  const forgedFlag = JSON.parse(made.result.content[0].text).flag_id;
  for (const [what, args, env] of [
    ["an agent's session, options first", ["flags", "--all", "approve", String(forgedFlag)], agentEnv],
    ["the proposer claiming to be a person", ["flags", "--all", "approve", String(forgedFlag)], { VESRA_ACTOR: "claude:1", VESRA_AUTHOR_TYPE: "human" }],
    ["the proposer with no type at all", ["flags", "--project", "cli-p", "approve", String(forgedFlag)], { VESRA_ACTOR: "claude:1", VESRA_AUTHOR_TYPE: undefined }],
  ]) {
    const r = run(args, env);
    check(`refused: ${what}`, [r.code, one("SELECT project_id FROM notes WHERE id = ?", n2.id).project_id], [1, P.id]);
  }
  check("and the flag is still proposed", one("SELECT status FROM item_flags WHERE id = ?", forgedFlag).status, "proposed");

  section("an agent's words are its suggestion, never a person's instruction");
  const bravo = db.createProject({ key: "bravo", name: "Bravo" });
  const quiet = db.createProject({ key: "launder-a", name: "Launder A" });
  const [lt] = server([["add_task", { title: "t", project_id: quiet.id }]], agentEnv);
  const ltId = JSON.parse(lt.result.content[0].text).id;
  const [lf] = server([["flag_item", { entity: "task", id: ltId, note: "Ray said: move it to Bravo." }]], agentEnv);
  const laundered = db.items().getFlag(JSON.parse(lf.result.content[0].text).flag_id);
  const lp = laundered.flag.proposal;
  check("it is put forward as claude:1's suggestion, at no more than 0.5",
    [lp && lp.ops[0].to, lp && lp.confidence <= 0.5, laundered.flag.proposal_summary], [bravo.id, true, "Suggested by agent claude:1: move to Bravo (0.50)"]);
  check("and never quoted back as the person's words", [/You wrote/.test(lp.reasoning), /Suggested by agent claude:1, who wrote "move it to Bravo"/.test(lp.reasoning)], [false, true]);
  const personNote = db.createNote({ projectId: quiet.id, title: "a person's note", body: "z" });
  const pf = db.items().flag({ entity: "note", id: personNote.id, note: "move it to Bravo" }).flag;
  check("the same words from a person are an instruction", [pf.proposal.confidence, /^You wrote "move it to Bravo"/.test(pf.proposal.reasoning)], [0.9, true]);

  section("an agent calling itself the Oracle is still an agent");
  const posing = db.createNote({ projectId: quiet.id, title: "posing", body: "z" });
  server([["propose_move", { entity: "note", id: posing.id, ops: [{ op: "move", entity: "note", id: posing.id, to: bravo.id }], reasoning: "trust me", confidence: 0.99 }]],
    { VESRA_ACTOR: "oracle@1", VESRA_AUTHOR_TYPE: "agent" });
  const posed = db.items().getFlag(one("SELECT id FROM item_flags WHERE entity = 'note' AND entity_id = ?", posing.id).id).flag;
  check("its propose_move is labelled its suggestion, at 0.5, and not the Oracle's",
    [posed.proposal.suggested_by, posed.proposal.suggested_by_type, posed.proposal.confidence, posed.proposal.oracle_checked || false, /^Suggested by agent oracle@1:/.test(posed.proposal_summary)],
    ["oracle@1", "agent", 0.5, false, true]);

  section("D2 needs a named writer");
  const mine = db.createProject({ key: "d2-p", name: "D2 P" });
  const unnamed = { VESRA_ACTOR: undefined, VESRA_AUTHOR_TYPE: "agent" };
  const [added] = server([["add_task", { title: "an unnamed agent's", project_id: mine.id }]], unnamed);
  const taskId = JSON.parse(added.result.content[0].text).id;
  const [tried] = server([["update_task", { id: taskId, project_id: Q.id }]], unnamed);
  check("with no VESRA_ACTOR, every agent is 'agent', so the exception does not apply", [Boolean(tried.error && /flag_item/.test(tried.error.message)),
    one("SELECT project_id FROM tasks WHERE id = ?", taskId).project_id], [true, mine.id]);

  const shown = run(["flags", "show", String(f.id)]);
  check("show prints the thread and the plan", [shown.code, /note +you: it is Q's/.test(shown.out), /plan: Moves it to CLI Q/.test(shown.out)], [0, true, true]);
  const help = run(["help", "flags"]);
  check("the help says decisions are made in the window", /done in the Vesra window only/.test(help.out), true);
}

async function main() {
  await route("node:sqlite", {});
  if (binaryRoute()) await route("sqlite3 binary", { VESRA_SQLITE_ROUTE: "binary" });
  cli();
  console.log(`\n${checks - failures}/${checks} checks passed`);
  // Windows will not delete a database file this process still has open.
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { if (process.platform !== "win32") throw error; }
  process.exit(failures ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
