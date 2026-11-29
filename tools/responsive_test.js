#!/usr/bin/env node
// test-runtime: node
// Static guards for the narrow-window layout and the Paper theme switch.
//
//   node tools/responsive_test.js
//
// A window narrower than full screen used to scroll sideways: the Memory
// console's grids kept their wide column count, its sticky tab strip slid over
// the cards, and the Extensions page's flex class leaked onto every page after
// it because render() copied the old #content's class. A real check needs a
// window (screenshots were taken by hand at 640 to 2560 wide); these read the
// source for the specific patterns that broke, so they cannot quietly return.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const shell = fs.readFileSync(path.join(ROOT, "shell-ui.js"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");

let failures = 0;
let checks = 0;
function check(what, ok, detail = "") {
  checks++;
  if (!ok) {
    failures++;
    console.error(`  FAIL ${what}${detail ? `\n       ${detail}` : ""}`);
  }
}

// Every auto-fit or auto-fill grid must clamp its minimum to the container, or
// a column wider than the window forces a sideways scroll.
const grids = html.match(/repeat\(\s*auto-(?:fit|fill)\s*,\s*minmax\([^;]*?\)\s*\)/g) || [];
check("there are auto grids to check", grids.length > 0);
for (const g of grids) {
  check(`auto grid clamps its minimum: ${g}`, /minmax\(\s*min\(\s*100%/.test(g));
}

function rule(selector) {
  const re = new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`);
  const m = html.match(re);
  return m ? m[2] : "";
}

const tabs = rule(".mc-tabs");
check(".mc-tabs is opaque", /background:\s*var\(--bg\)/.test(tabs), tabs);
check(".mc-tabs sticks above the content padding", /top:\s*calc\(\s*-1\s*\*\s*var\(--s5\)\s*\)/.test(tabs), tabs);
check(".mc-tabs scrolls inside itself", /overflow-x:\s*auto/.test(tabs), tabs);

check("render() starts #content with a fresh class, not the last page's",
  !/className:\s*previous\.className/.test(app));

check("there is an icon rail for narrow windows", /@media \(max-width:\s*760px\)/.test(html));
check("the window can be made narrow enough to reach the rail",
  (Number((main.match(/minWidth:\s*(\d+)/) || [])[1]) || Infinity) <= 760);

// The light theme is the Paper look. Its stored value stays "light" so saved
// settings keep working; only the label changed.
check("THEMES names light Paper", /value:\s*"light",\s*label:\s*"Paper"/.test(app));
check("the rail has the one theme button", /rail-btn/.test(fs.readFileSync(path.join(ROOT, "chrome-ui.js"), "utf8")) && !/className: "theme-btn"|"theme-btn"\)/.test(app.slice(app.indexOf("foot.append(customizations())") - 400, app.indexOf("foot.append(customizations())") + 200)));
// 2.1.2 and 2.1.3 shipped an empty rail: it cloned the sidebar's place rows,
// which the context sidebar stopped drawing.
const chromeUi = fs.readFileSync(path.join(ROOT, "chrome-ui.js"), "utf8");
check("the rail keeps its own list of places and reads nothing from the sidebar",
  /function railPlaces\(\)/.test(chromeUi) && ["today", "inbox", "runs", "all", "memory", "extensions", "settings"].every((k) => chromeUi.includes(`key: "${k}"`)) &&
  !/#projects \.nav|\.nav > \.proj/.test(chromeUi));
check("the rail is never hidden at narrow widths", !/\.rail\s*\{[^}]*display:\s*none/.test(fs.readFileSync(path.join(ROOT, "redesign.css"), "utf8") + html));
check("the sidebar foot holds Customizations only, no gear, theme or New project button", !/homeIcon\("gear"\)/.test(app.slice(app.indexOf("foot.append(customizations())") - 200, app.indexOf("foot.append(customizations())") + 200)) && !/foot\.append\(customizations\(\), add\)/.test(app));
const sbUi = fs.readFileSync(path.join(ROOT, "sidebar-ui.js"), "utf8");
check("the sidebar is context sensitive per place, with a New project + in the Projects header", ["today", "inbox", "runs", "memory", "extensions", "settings", "all"].every((k) => new RegExp(`key === "${k}"`).test(sbUi)) && /sbHead\("Projects", \{ icon: "folder", action: \{ title: "New project"/.test(app));
check("sidebar-ui is loaded and packaged", html.includes("sidebar-ui.js") && fs.readFileSync(path.join(ROOT, "electron-builder.config.js"), "utf8").includes("sidebar-ui.js"));
const sessUi = fs.readFileSync(path.join(ROOT, "sessions-ui.js"), "utf8");
const redesignCss = fs.readFileSync(path.join(ROOT, "redesign.css"), "utf8");
check("sessions-ui is loaded and packaged", html.includes('src="sessions-ui.js"') && fs.readFileSync(path.join(ROOT, "electron-builder.config.js"), "utf8").includes('"sessions-ui.js"'));
check("the sessions block is compact rows with a count and a + button, not the old text link", /sessionHeadNode/.test(app) && !/\+ New AI session/.test(app) && /className: "ss-add"/.test(sessUi));
check("the launcher is a keyboard-operable dialog with a radiogroup and an Escape close", /role: "radiogroup"/.test(sessUi) && /key === "Escape"/.test(sessUi) && /aria-activedescendant/.test(sessUi));
check("the launcher opens from Ctrl+Shift+N and the palette", /shiftKey[^\n]*openSessionLauncher/.test(shell) && /act\("New AI session"/.test(shell));
check("the launcher fits a 640 px window and hides labels when narrow", /\.ss-pop \{[^}]*width: min\(340px, calc\(100vw - 16px\)\)/.test(redesignCss) && /@media \(max-width: 760px\) \{ \.ss-segl/.test(redesignCss));
check("the running pulse and the launcher entrance respect reduced motion", /prefers-reduced-motion: reduce\) \{ \.ss-dot\.running, \.ss-pop \{ animation: none/.test(redesignCss) && /data-motion="off"\] \.ss-dot\.running/.test(redesignCss));
check("Home has a house icon and is the opening view", /house:\s*'/.test(app) && /"house", "Home"/.test(sbUi) && /view: "today",/.test(app));
const tasksUi = fs.readFileSync(path.join(ROOT, "tasks-ui.js"), "utf8");
check("task layouts have a switcher, group by and select mode, and are packaged", /taskViewSwitcher/.test(tasksUi) && /taskGroupSelect/.test(tasksUi) && /taskSelectToggle/.test(tasksUi) && html.includes("tasks-ui.js") && fs.readFileSync(path.join(ROOT, "electron-builder.config.js"), "utf8").includes("tasks-ui.js"));
check("the board stacks and the table folds into cards on narrow windows", (() => { const css = fs.readFileSync(path.join(ROOT, "redesign.css"), "utf8"); return /\.tcols \{ grid-auto-flow: row/.test(css) && /\.ttable \.trow \{ grid-template-columns: 34px/.test(css); })());
check("the palette can switch theme", /act\("Switch theme"/.test(shell));
check("the menu shows light as Paper", /\["light",\s*"Paper"\]/.test(main));

// Paper is Muster's warm beige. The window chrome Windows draws itself has to
// match the page's title bar, which in Paper is --bg.
check("Paper --bg is the warm beige", /--rad-bg:\s*#f3f0e8/.test(html));
check("Paper content is the lightest surface", /--pane-content:\s*var\(--surface\)/.test(html) && /--rad-surface:\s*#fbf9f4/.test(html));
// The window buttons are drawn by the page (chrome-ui.js), not by the system, so a
// drawer can reach the top edge and carry its own set.
const chrome = fs.readFileSync(path.join(ROOT, "chrome-ui.js"), "utf8");
const redesign = fs.readFileSync(path.join(ROOT, "redesign.css"), "utf8");
const preloadSrc = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
check("the main process draws no native caption overlay", !/titleBarOverlay\s*:/.test(main) && !/setTitleBarOverlay/.test(main));
check("window control goes through one IPC handler", /handle\("win:control"/.test(main) && /win:\s*\{/.test(preloadSrc));
check("the old 40px push below the caption buttons is gone", !/\.overlay\s*\{\s*padding-top:\s*40px/.test(html));
check("a drawer carries its own window buttons in its header", /chromeDrawerButtons/.test(fs.readFileSync(path.join(ROOT, "polish-ui.js"), "utf8")) && /chromeDrawerButtons/.test(fs.readFileSync(path.join(ROOT, "memory-ui.js"), "utf8")) && /\.wc\.wc-in/.test(redesign));
check("window buttons stay clickable over a drag region", /\.wc-btn[^}]*-webkit-app-region:\s*no-drag/.test(redesign) && /\.overlay\.drawer \*[^}]*no-drag/.test(redesign));
check("the shell stylesheet and scripts are loaded and packaged", /href="redesign\.css"/.test(html) && ["chrome-ui.js", "home-ui.js", "flow-ui.js", "redesign.css"].every((f) => html.includes(f) && fs.readFileSync(path.join(ROOT, "electron-builder.config.js"), "utf8").includes(f)));
check("the narrow sidebar opens over the page instead of widening it", /body\.side-open \.sidebar/.test(redesign) && /@media \(max-width: 900px\)/.test(redesign));
check("very wide screens scale the page up rather than stretch it", /@media \(min-width: 2400px\)\s*\{\s*html\s*\{\s*zoom/.test(redesign) && /max-width:\s*1480px/.test(redesign));
check("the sidebar toggle and breadcrumbs are painted", /id="tb-side"/.test(html) && /id="crumbs"/.test(html) && /function paintCrumbs/.test(chrome));
check("Home is the command centre, with widgets for tasks, agents, memory and footprints", /today:\s*renderHome/.test(app) && /hmCard\("Footprints"/.test(fs.readFileSync(path.join(ROOT, "home-ui.js"), "utf8")));

// The right rail, inspector, drawers, skeletons and the sidebar's working line.
// Each is a way to push the page wider than the window, so the narrow rules
// are checked as source here; the real-window run (the OS window resized to
// 640px with the Win32 API, every page) is done by hand.
const polish = fs.readFileSync(path.join(ROOT, "polish-ui.js"), "utf8");
const builder = fs.readFileSync(path.join(ROOT, "electron-builder.config.js"), "utf8");
check("the right rail and inspector are in the page", /id="irail"/.test(html) && /id="inspector"/.test(html));
check("polish-ui.js is loaded and packaged", /src="polish-ui\.js"/.test(html) && /"polish-ui\.js"/.test(builder));
check("the inspector floats over the page below 1100px, not beside it",
  /@media \(max-width: 1100px\) \{\s*\.inspector \{[^}]*position: absolute/.test(html));
check("the inspector width is bounded by the window", /\.inspector \{[^}]*width: min\(300px, calc\(100% - 100px\)\)/.test(html));
check("the inspector is remembered", /vesra\.inspector\.open/.test(polish));
check("the sidebar working line is hidden once the sidebar is an icon rail", /@media \(max-width: 760px\) \{ \.sb-status \{ display: none/.test(html));
check("a drawer is capped at the window width", /\.overlay\.drawer > \.sheet \{[^}]*width: min\(680px, 100%\)/.test(html));
check("task and note sheets open as drawers", /asDrawer\(overlay, \{ kind: "task" \}\)/.test(app) && /asDrawer\(overlay, \{ kind: "note" \}\)/.test(app));
check("a drawer traps focus and makes the page inert", /\.inert = true/.test(polish) && /e\.key !== "Tab"/.test(polish));
check("page transitions and skeletons stand down for reduced motion",
  /prefers-reduced-motion: reduce\) \{\s*\.page-in/.test(html) && /\.skel-page \{ animation: none/.test(html));
check("Runs and Memory show a skeleton while they load", /plSkeleton\("runs"\)/.test(app) && /plSkeleton\("memory"\)/.test(app));

// Extension cards are one fixed size so the grid has no holes; everything that
// used to expand inline lives in the See more dialog, which scrolls inside itself.
const exui = fs.readFileSync(path.join(ROOT, "extensions-ui.js"), "utf8");
check("extension cards are a fixed row height in an auto grid", /\.ex-grid \{[^}]*grid-auto-rows:\s*\d+px/.test(html) && /\.ex-grid \{[^}]*auto-fit/.test(html));
check("a card description is clamped to two lines", /\.ex-desc \{[^}]*-webkit-line-clamp:\s*2/.test(html));
check("card parts do not shrink into each other", /\.ex-card > \* \{ flex: none/.test(html));
check("the See more dialog caps its height and scrolls its body", /\.ask\.ex-detail \{[^}]*max-height:\s*100%/.test(html) && /\.ex-d-body \{[^}]*overflow-y:\s*auto/.test(html));
check("both kinds of card open the dialog", /exMoreButton\(r\.id, \(\) => exDetails\(r\)\)/.test(exui) && /exMoreButton\(e\.id, \(\) => exLibraryDetails\(e\)\)/.test(exui));
check("the dialog traps Tab", /function exTrap/.test(exui) && /onKey: \(e\) => exTrap\(e, modal\.box\)/.test(exui));
check("nothing expands inside an extension card any more", !/card\.insertBefore\(exSettings/.test(exui) && !/function exLogs\(/.test(exui) && !/className: "ex-perms"/.test(exui));

console.log(`${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
