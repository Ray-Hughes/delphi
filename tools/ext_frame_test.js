#!/usr/bin/env node
// test-runtime: node
// The page an extension's view returns runs in a sandboxed frame. This checks the
// document the host builds for it, what the bridge lets it ask for, and that the
// renderer wires the frame, the sidebar row, the palette entry and the settings.

const fs = require("node:fs");
const path = require("node:path");
const t = require("./ext_helpers");
const frame = require("../ext-frame");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const who = { extension: "pr-review", name: "PR Review", views: ["pr-review.main"], commands: ["pr-review.open"], permissions: ["net:api.github.com"] };
const denied = (method, args, w = who) => { try { frame.authorize(w, method, args); return null; } catch (e) { return e.code; } };

t.section("the frame document");
const page = "<!doctype html><html><head><title>x</title></head><body><script>window.ran = 1</script></body></html>";
const doc = frame.buildSrcdoc(page, { tokens: { "--bg": "#111", "--ink": "#eee" }, scheme: "dark" });
t.check("policy, tokens and shim come before the page's own script", doc.indexOf("Content-Security-Policy") < doc.indexOf("window.ran") && doc.indexOf("vesra-host-tokens") < doc.indexOf("window.ran") && doc.indexOf("vesraBridge") < doc.indexOf("window.ran"));
t.check("the policy allows no network", /connect-src 'none'/.test(frame.FRAME_CSP) && /default-src 'none'/.test(frame.FRAME_CSP));
t.check("tokens are carried with the colour scheme", doc.includes("--bg:#111") && doc.includes("color-scheme:dark"));
t.check("a value cannot close the rule and add its own", !frame.tokenCss({ "--bg": "red;} body{display:none" }, "light").includes("display:none"));

t.section("what the bridge allows");
t.check("its own view", denied("runView", { id: "pr-review.main" }) === null);
t.check("another extension's view", denied("runView", { id: "other.main" }) === "NOT_ALLOWED");
t.check("its own command", denied("runCommand", { id: "pr-review.open" }) === null);
t.check("a command it does not contribute", denied("runCommand", { id: "x.y" }) === "NOT_ALLOWED");
t.check("an unknown method", denied("setSetting", {}) === "NOT_ALLOWED");
t.check("a link with a net permission", denied("openExternal", { url: "https://github.com/a/b" }) === null);
t.check("a link without one", denied("openExternal", { url: "https://github.com" }, { ...who, permissions: [] }) === "NOT_ALLOWED");
t.check("a non-web link", denied("openExternal", { url: "file:///c:/x" }) === "NOT_ALLOWED");

t.section("the renderer");
const ui = read("extensions-ui.js");
t.check("frames are sandboxed with scripts only", /setAttribute\("sandbox", "allow-scripts"\)/.test(ui) && !/allow-same-origin/.test(ui));
t.check("messages are matched to a frame the host made", /contentWindow === event\.source/.test(ui));
t.check("the palette lists extension views and commands", /function exPaletteEntries/.test(ui) && /exPaletteEntries\(go\)/.test(read("shell-ui.js")));
t.check("the sidebar draws a row per view", /exViewList\(\)/.test(read("sidebar-ui.js")) && /go: sbGo\(`ext:\$\{v\.id\}`\)/.test(read("sidebar-ui.js")) && /exs\.rows/.test(read("app.js")));
t.check("render() mounts ext: views and puts frames away elsewhere", /renderExtensionView/.test(read("app.js")) && /exHideFrames\(\)/.test(read("app.js")));
t.check("settings are fields in the See more dialog, not a drawer", /d\.body\.append\(exSettings\(r\)\)/.test(ui) && !/mcDrawer\(`\$\{r\.name\} settings`/.test(ui));
t.check("the script ships and loads before the page that uses it", /ext-frame\.js/.test(read("electron-builder.config.js")) && read("index.html").indexOf("ext-frame.js") < read("index.html").indexOf("extensions-ui.js"));
t.check("no horizontal overflow from the layer", /\.ext-layer \{[^}]*overflow: hidden/.test(read("index.html")));

t.finish();
