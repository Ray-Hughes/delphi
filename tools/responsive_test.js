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
check("the sidebar has a theme button", /theme-btn/.test(app) && /cycleTheme\(\)/.test(app));
check("the palette can switch theme", /act\("Switch theme"/.test(shell));
check("the menu shows light as Paper", /\["light",\s*"Paper"\]/.test(main));

// Paper is Muster's warm beige. The window chrome Windows draws itself has to
// match the page's title bar, which in Paper is --bg.
check("Paper --bg is the warm beige", /--rad-bg:\s*#f3f0e8/.test(html));
check("Paper content is the lightest surface", /--pane-content:\s*var\(--surface\)/.test(html) && /--rad-surface:\s*#fbf9f4/.test(html));
check("the caption overlay matches the Paper title bar", /color:\s*"#f3f0e8"/.test(main) && /"#f3f0e8"/.test(main));

console.log(`${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
