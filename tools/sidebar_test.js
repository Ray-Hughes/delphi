#!/usr/bin/env node
// test-runtime: electron
//
// The sidebar, driven in the real renderer with no window on screen.
//
//   electron tools/sidebar_test.js
//
// Opening a project used to land on its chat, with a "+ New session" row right
// under the pointer that had just clicked, and a person found a session they
// never meant to make and no way to remove it. The rule now is that opening a
// project never makes a session: only the launcher behind the + in the Sessions header, or a first message
// does. That rule lives in the renderer, so it is checked there, by clicking
// the row the way a person does and counting the rows in the database.
//
// main.js is loaded for real against a temp data folder. The window is made
// hidden, the hotkey and the tray are stubbed, and on macOS the app never
// becomes active, so the test takes no focus and no key.

const { env: getEnv } = require("../env");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vesra-sidebar-")));
process.env.VESRA_DATA_DIR = dir;
process.env.VESRA_DB = path.join(dir, "vesra.db");
delete process.env.VESRA_DB_ID;
for (const real of [path.join(os.homedir(), "va", "vesra", "vesra.db"),
                    path.join(os.homedir(), "Library", "Application Support", "Vesra", "vesra.db")]) {
  if (path.resolve(getEnv("DB")) === real) { console.error("refusing to run against a real database"); process.exit(1); }
}
// No vault: its default folder is outside the temp directory.
fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ vaultEnabled: false }));

// If whatever launched this goes away, writing to the dead pipe must not raise
// Electron's "JavaScript error in the main process" dialog.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

let failures = 0;
let checks = 0;
function check(what, got, want) {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`  FAIL ${what}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`);
  } else {
    console.log(`  ok   ${what}`);
  }
}

const electron = require("electron");
const { app } = electron;
if (app.setActivationPolicy) app.setActivationPolicy("prohibited");
const ROOT = path.join(__dirname, "..");
let win = null;
class HiddenWindow extends electron.BrowserWindow {
  constructor(options = {}) { super({ ...options, show: false, paintWhenInitiallyHidden: true }); win = this; }
  // main.js loads the page relative to the app, which here is this file's folder.
  loadFile(file, options) { return super.loadFile(path.resolve(ROOT, file), options); }
  show() {}
  focus() {}
}
const quiet = new Proxy(function stub() {}, { get: () => quiet, apply: () => quiet, construct: () => quiet });
const stubbed = new Proxy(electron, {
  get: (target, key) => {
    if (key === "BrowserWindow") return HiddenWindow;
    if (key === "Tray") return quiet;
    if (key === "globalShortcut") return { register: () => true, unregister() {}, unregisterAll() {}, isRegistered: () => false };
    return target[key];
  },
});
const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  return request === "electron" ? stubbed : realLoad.call(this, request, ...rest);
};

const db = require("../db");
const project = db.createProject({ key: "sb", name: "Sidebar", path: dir });
const other = db.createProject({ key: "sb2", name: "Another" });
require("../main.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sessions = (id) => db.listSessions(id).length;

async function main() {
  await app.whenReady();
  if (app.dock) app.dock.hide();
  for (let i = 0; i < 100 && !win; i++) await wait(100);
  if (!win) throw new Error("no window");
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once("did-finish-load", r));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const until = async (code, ms = 8000) => {
    for (let t = 0; t < ms; t += 100) { if (await js(code)) return true; await wait(100); }
    return false;
  };
  const click = (row) => js(`(() => { const n = document.querySelector('[data-row="${row}"]'); if (!n) return false; n.click(); return true; })()`);
  await until(`!!document.querySelector('[data-row="proj-${project.id}"]')`);
  // Native dialogs would block a hidden window.
  await js("window.confirm = () => true; window.alert = () => {}; 0");

  // 2.1.2 shipped with this rail empty: it cloned sidebar rows that the
  // context sidebar no longer drew, and nothing noticed.
  console.log("\nthe places rail");
  await until(`document.querySelectorAll("#rail .rail-btn").length > 0`, 4000);
  const railKeys = () => js(`[...document.querySelectorAll("#rail .rail-btn")].map((b) => b.dataset.rail)`);
  const railLit = () => js(`[...document.querySelectorAll("#rail .rail-btn.active")].map((b) => b.dataset.rail)`);
  check("it has every place, with theme and Settings at the foot", await railKeys(),
    ["today", "inbox", "runs", "projects", "all", "memory", "extensions", "theme", "settings"]);
  check("every button is named for a screen reader", await js(`[...document.querySelectorAll("#rail .rail-btn")].every((b) => b.tagName === "BUTTON" && b.getAttribute("aria-label") && b.querySelector("svg"))`), true);
  check("exactly one place is lit", (await railLit()).length, 1);
  const places = [["inbox", "inbox", "Inbox"], ["runs", "runs", "Agents"], ["all", "new", "All work"], ["memory", "memory", "Memory"],
    ["extensions", "extensions", "Extensions"], ["settings", "settings", "Settings"], ["today", "today", "Home"]];
  for (const [key, view, title] of places) {
    await js(`document.querySelector('#rail [data-rail="${key}"]').click(); 0`);
    await until(`state.view === "${view}" && document.querySelector('#rail .rail-btn.active')?.dataset.rail === "${key}"`, 4000);
    check(`${key}: the page, the lit button and the sidebar's context all follow`,
      [await js("state.view"), await railLit(), await js(`document.querySelector("#projects .sb-top strong")?.textContent`),
        await js(`document.querySelector('#rail [data-rail="${key}"]').getAttribute("aria-current")`)],
      [view, [key], title, "page"]);
  }
  await js(`state.runs = [{ id: 9001, state: "running", harness: "claude-code" }]; renderSidebar(); 0`);
  check("a running agent shows as a badge on Runs", await js(`document.querySelector('#rail [data-rail="runs"] .rail-badge')?.textContent`), "1");
  await js(`state.runs = []; renderSidebar(); 0`);
  check("and goes when it stops", await js(`!!document.querySelector('#rail [data-rail="runs"] .rail-badge')`), false);
  await js(`document.querySelector('#rail [data-rail="today"]').focus(); document.querySelector("#rail").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); 0`);
  check("arrow keys move along it", await js(`document.activeElement.dataset.rail`), "inbox");

  console.log("\nopening a project makes no session");
  check("the project starts with none", sessions(project.id), 0);
  check("its row is in the sidebar", await click(`proj-${project.id}`), true);
  await until(`state.projectId === ${project.id}`);
  await wait(500);
  check("it lands on the Overview, not the chat", await js("state.view"), "overview");
  check("and still has no session", sessions(project.id), 0);
  await until(`!!document.querySelector(".ss-head")`);
  check("the sessions are labelled, with no count when empty", await js(`[document.querySelector(".ss-head .ss-label")?.textContent, !!document.querySelector(".ss-head .ss-count")]`), ["Sessions", false]);
  check("an empty list says so", await js(`!!document.querySelector(".ss-empty")`), true);
  check("the help is a tooltip, not an icon", await js(`[!document.querySelector(".gs-info"), document.querySelector(".ss-label").title.includes("Claude Code")]`), [true, true]);
  // Back and forth, and the keyboard, the ways a stray session used to appear.
  await click(`proj-${other.id}`);
  await until(`state.projectId === ${other.id}`);
  await js(`document.querySelector('[data-row="proj-${project.id}"]').focus()`);
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  await until(`state.projectId === ${project.id}`);
  await wait(500);
  check("opening it again by keyboard makes none either", [sessions(project.id), sessions(other.id)], [0, 0]);
  await js(`navigate({ view: "chat" })`);
  await wait(500);
  check("nor does opening its Chat tab", sessions(project.id), 0);

  console.log("\nonly the launcher makes one");
  db.createTask({ projectId: project.id, title: "Tidy the importer", status: "todo" });
  await js(`refresh()`);
  await wait(400);
  check("the + button is there", await js(`!!document.querySelector('button[data-row="sess-new"]')`), true);
  await js(`state.harnesses = [{ key: "claude-code", label: "Claude Code", enabled: true, ready: true }, { key: "codex", label: "Codex", enabled: true, ready: false }, { key: "copilot", label: "Copilot", enabled: false, ready: true }]; localStorage.removeItem("vesra.lastSessionAgent"); 0`);
  check("opening the launcher makes none", [await click("sess-new"), await js(`!!document.querySelector(".ss-pop")`), sessions(project.id)], [true, true, 0]);
  check("only runtimes that are on and ready are offered", await js(`[...document.querySelectorAll(".ss-segb")].map((b) => b.getAttribute("aria-label"))`), ["Vesra chat", "Claude Code"]);
  check("focus is in the prompt", await js(`document.activeElement.classList.contains("ss-input")`), true);
  check("the worktree needs a task", await js(`document.querySelector("#ss-wt").disabled`), true);
  await js(`(() => { const i = document.querySelector(".ss-input"); i.value = "tidy"; i.dispatchEvent(new Event("input")); })()`);
  check("typing offers the project's open tasks", await js(`[...document.querySelectorAll(".ss-opt")].map((o) => o.textContent)`), ["#1Tidy the importer"]);
  await js(`document.querySelector(".ss-input").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); document.querySelector(".ss-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); 0`);
  check("arrow and Enter pick a task rather than start", [await js(`document.querySelector(".ss-chip")?.hidden === false && document.querySelector("#ss-wt").disabled`), sessions(project.id)], [false, 0]);
  await js(`document.querySelector(".ss-pop").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); 0`);
  check("Escape closes it and returns focus to the +", await js(`[!document.querySelector(".ss-pop"), document.activeElement.dataset.row]`), [true, "sess-new"]);
  await js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "N", ctrlKey: true, shiftKey: true, bubbles: true })); 0`);
  check("Ctrl+Shift+N opens it", await js(`!!document.querySelector(".ss-pop")`), true);
  await js(`document.querySelector(".ss-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); 0`);
  await until(`state.sessions.length === 1`);
  check("Enter alone starts a Vesra chat session, which is open", [sessions(project.id), await js("state.view"), await js(`state.sessions[0].harness`)], [1, "chat", null]);
  check("the launcher is gone and the agent is remembered", await js(`[!document.querySelector(".ss-pop"), localStorage.getItem("vesra.lastSessionAgent")]`), [true, ""]);
  await js(`navigate({ view: "overview" })`);
  await until(`!!document.querySelector(".ss-row")`);
  check("the session is a row with a count badge", await js(`[document.querySelectorAll(".ss-row").length, document.querySelector(".ss-count")?.textContent]`), [1, "1"]);
  await click("sess-new");
  await js(`document.querySelector('.ss-segb[aria-label="Claude Code"]').click(); 0`);
  await js(`document.querySelector(".ss-go").click(); 0`);
  await until(`state.sessions.some((s) => s.harness === "claude-code")`);
  const claude = db.listSessions(project.id).find((s) => s.harness === "claude-code");
  check("a harness agent starts a harness session and is remembered",
    [!!claude, claude && claude.title, await js(`localStorage.getItem("vesra.lastSessionAgent")`)], [true, "Claude Code", "claude-code"]);
  db.deleteSession(claude.id);
  await js(`localStorage.removeItem("vesra.lastSessionAgent"); refresh()`);
  await until(`state.sessions.length === 1`);
  await js(`navigate({ view: "overview" })`);
  await until(`!!document.querySelector('button[data-row="sess-new"]')`);
  await click("sess-new");
  await js(`const i = document.querySelector(".ss-input"); i.value = "say hello"; document.querySelector(".ss-go").click(); 0`);
  await until(`state.sessions.length === 2`);
  await until(`state.messages.length > 0`);
  const hello = db.listSessions(project.id).find((s) => s.harness === null && db.listMessages(s.id).length);
  check("a prompt becomes the first message of the new session", [!!hello, hello && db.listMessages(hello.id)[0].content], [true, "say hello"]);
  db.deleteSession(hello.id);
  await js(`refresh()`);
  await until(`state.sessions.length === 1`);
  await js(`navigate({ view: "chat" })`);
  await wait(300);

  console.log("\nremoving a session");
  const made = db.listSessions(project.id)[0];
  db.sqlP(`INSERT INTO audit (action, entity, entity_id, summary, label) VALUES ('update', 'task', 1, 'status to done (by claude-code:${made.id}0)', 'x')`);
  check("another session's rows are not counted", await js(`window.vesra.sessions.changes(${made.id})`), 0);
  const kept = db.createSession({ projectId: project.id, harness: "claude-code", title: "Did things" });
  db.sqlP(`INSERT INTO audit (action, entity, entity_id, summary, label) VALUES ('update', 'task', 1, 'status to done (by claude-code:${kept.id})', 'x')`);
  check("a session with recorded changes cannot be deleted",
    await js(`window.vesra.sessions.remove(${kept.id}).then(() => "deleted", () => "refused")`), "refused");
  check("but can be archived", (await js(`window.vesra.sessions.archive(${kept.id})`)).status, "archived");
  check("and an archived one leaves the list", db.listSessions(project.id).map((s) => s.id), [made.id]);
  check("one that changed nothing can be deleted", await js(`window.vesra.sessions.remove(${made.id}).then(() => "deleted", (e) => e.message)`), "deleted");

  console.log("\nbringing an archived session back");
  await js(`refresh()`);
  await until(`!!document.querySelector('[data-row="sess-archived"]')`);
  check("the list offers its archive", await js(`document.querySelector('[data-row="sess-archived"]').textContent`), "Show archived (1)");
  await js(`document.querySelector('[data-row="sess-archived"]').focus()`);
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
  await until(`!!document.querySelector('[data-row="arch-${kept.id}"]')`);
  check("Enter unfolds it, with Restore on the row",
    await js(`!!document.querySelector('[data-row="arch-${kept.id}"] button[data-act="restore-${kept.id}"]')`), true);
  await js(`document.querySelector('[data-act="restore-${kept.id}"]').click()`);
  await until(`!!document.querySelector('[data-row="sess-${kept.id}"]')`);
  check("Restore puts it back in the list", [db.getSession(kept.id).status, db.listSessions(project.id).map((s) => s.id)], ["active", [kept.id]]);
  check("with focus on it", await js(`document.activeElement?.dataset.row`), `sess-${kept.id}`);
  check("and the archive toggle goes when it is empty", await js(`!!document.querySelector('[data-row="sess-archived"]')`), false);

  console.log("\nhide from Active");
  await js(`refresh()`);
  await wait(500);
  check("a project touched today is Active", await js(`sidebarGroups().groupOf({ id: ${other.id} })`), "active");
  await js(`setHidden(${other.id}, true)`);
  await until(`sidebarGroups().groupOf({ id: ${other.id} }) === "rest"`);
  check("hidden, it moves to More projects", await js(`sidebarGroups().groupOf({ id: ${other.id} })`), "rest");
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).hiddenFromActive;
  check("the setting is kept", saved.map((h) => h.id), [other.id]);
  check("the fold says what it is", await js(`document.querySelector('[data-row="fold"]').textContent.includes("More projects (1)")`), true);
  // Touched after the hide: a second later, because stamps are to the second.
  await wait(1100);
  db.createTask({ projectId: other.id, title: "something new" });
  await js(`refresh()`);
  await until(`sidebarGroups().groupOf({ id: ${other.id} }) === "active"`);
  check("touched after the hide, it is Active again", await js(`sidebarGroups().groupOf({ id: ${other.id} })`), "active");

  console.log(`\n${checks - failures}/${checks} passed`);
}

main()
  .catch((error) => { failures++; console.error(error); })
  .finally(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    app.exit(failures ? 1 : 0);
  });
