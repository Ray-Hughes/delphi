// Mounting an installed extension's view: the document it returns is shown in a
// sandboxed iframe and talks to Vesra only through postMessage. Pure text and
// rules, no DOM and no requires, so a plain Node test can load it; extensions-ui.js
// does the mounting.
//
// The frame has sandbox="allow-scripts" and no allow-same-origin, so it runs with
// an opaque origin: no access to Vesra's window, storage or preload bridge. Its
// Content-Security-Policy forbids the network, so the only way out is the bridge,
// and the bridge answers only what an extension may do for itself.

/** The design tokens the host lends to a view. Names the host does not define are skipped. */
const FRAME_TOKENS = [
  "--bg", "--surface", "--raised", "--line", "--line-soft", "--chrome", "--chrome-deep",
  "--ink", "--ink-dim", "--ink-faint", "--accent", "--accent-ink", "--accent-soft",
  "--good", "--warn", "--crit", "--btn-fg", "--btn-fill", "--btn-layer-border", "--btn-layer-shadow",
  "--tc-blue", "--tc-teal", "--tc-purple", "--add-bg", "--del-bg", "--scrim", "--shadow",
  "--r-sm", "--r", "--r-lg", "--font", "--display", "--mono",
];

const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/** Methods a frame may ask for, and nothing else. */
const BRIDGE_METHODS = ["runView", "runCommand", "notify", "openExternal", "key"];

/** The tokens as one rule. Stacked :root selectors beat the view's own light, dark and prefers-color-scheme blocks. */
function tokenCss(tokens, scheme) {
  const decls = Object.entries(tokens || {})
    .filter(([name, value]) => /^--[\w-]+$/.test(name) && typeof value === "string" && value.trim() && !/[{};<]/.test(value))
    .map(([name, value]) => `${name}:${value.trim()}`);
  return `:root:root:root{${decls.join(";")}${decls.length ? ";" : ""}color-scheme:${scheme === "dark" ? "dark" : "light"}}`;
}

// The frame's half of the bridge. It gives the page the same window.vesra.extensions
// a view sees when it runs in the host's own window, so a view written against that
// needs no change to run here.
const FRAME_SHIM = `(function(){
  var pending = {}, n = 0;
  function send(method, args) {
    return new Promise(function (resolve, reject) {
      var id = ++n;
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ vesraBridge: 1, id: id, method: method, args: args }, "*");
    });
  }
  function paint(m) {
    var style = document.getElementById("vesra-host-tokens");
    if (style) style.textContent = m.css;
    document.documentElement.setAttribute("data-theme", m.scheme === "dark" ? "dark" : "light");
    document.documentElement.setAttribute("data-vesra-host", "1");
  }
  window.addEventListener("message", function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || m.vesraBridge !== 1) return;
    if (m.type === "theme") return paint(m);
    var p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    if (m.ok) p.resolve(m.result);
    else { var err = new Error(m.error && m.error.message || "failed"); err.code = m.error && m.error.code; p.reject(err); }
  });
  window.vesra = window.delphi = { extensions: { // window.delphi: legacy, remove in 2.2
    runView: function (id, args) { return send("runView", { id: id, args: args }); },
    runCommand: function (id, args) { return send("runCommand", { id: id, args: args }); },
    notify: function (message) { return send("notify", { message: String(message) }); },
    openExternal: function (url) { return send("openExternal", { url: String(url) }); }
  } };
  // Links do not navigate the frame. A web link goes out through the bridge, which checks it.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    e.preventDefault();
    if (/^https?:/i.test(a.href)) send("openExternal", { url: a.href }).catch(function () {});
  }, true);
  // Keys the host owns (the palette, back and forward) would die inside the frame.
  document.addEventListener("keydown", function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    var k = String(e.key).toLowerCase();
    if (k === "k" || k === "[" || k === "]" || k === ",") { e.preventDefault(); send("key", { key: k }).catch(function () {}); }
  }, true);
})();`;

/**
 * The document to give the iframe: the extension's page with a policy, the host's
 * tokens and the bridge ahead of anything the page runs.
 */
function buildSrcdoc(html, { tokens, scheme } = {}) {
  const head = `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><style id="vesra-host-tokens">${tokenCss(tokens, scheme)}</style><script>${FRAME_SHIM.replace(/<\/script/gi, "<\\/script")}</script>`;
  const text = String(html || "");
  const open = /<head[^>]*>/i.exec(text);
  if (open) return text.slice(0, open.index + open[0].length) + head + text.slice(open.index + open[0].length);
  const root = /<html[^>]*>/i.exec(text);
  if (root) return text.slice(0, root.index + root[0].length) + `<head>${head}</head>` + text.slice(root.index + root[0].length);
  return `<!doctype html><html><head>${head}</head><body>${text}</body></html>`;
}

class BridgeError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/**
 * Decides what a frame may ask for. `who` is what the host knows about the view
 * it mounted: { extension, views: ids of the extension's own views, commands: ids
 * of its own commands, permissions: what its manifest declares }.
 * Returns the call to make, or throws a BridgeError. Nothing here talks to the
 * main process; the main process checks permissions again on every ctx call.
 */
function authorize(who, method, args) {
  const a = args && typeof args === "object" ? args : {};
  if (!BRIDGE_METHODS.includes(method)) throw new BridgeError(`The bridge has no method ${method}.`, "NOT_ALLOWED");
  switch (method) {
    case "runView":
      if (!who.views.includes(a.id)) throw new BridgeError(`${who.extension} may only run its own views, not ${a.id}.`, "NOT_ALLOWED");
      return { run: "runView", id: a.id, args: a.args };
    case "runCommand":
      if (!who.commands.includes(a.id)) throw new BridgeError(`${who.extension} may only run its own commands, not ${a.id}.`, "NOT_ALLOWED");
      return { run: "runCommand", id: a.id, args: a.args };
    case "openExternal": {
      // Opening a link is reaching a host, so it takes a net: permission in the manifest.
      if (!who.permissions.some((p) => p.startsWith("net:"))) throw new BridgeError(`${who.extension} declares no net: permission, so it cannot open links.`, "NOT_ALLOWED");
      let url;
      try { url = new URL(String(a.url)); } catch { throw new BridgeError("Not a URL.", "BAD_REQUEST"); }
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new BridgeError("Only web links can be opened.", "NOT_ALLOWED");
      return { run: "openExternal", url: url.href };
    }
    case "notify": return { run: "notify", message: String(a.message || "").slice(0, 500) };
    case "key": return { run: "key", key: String(a.key || "") };
    default: throw new BridgeError(`The bridge has no method ${method}.`, "NOT_ALLOWED");
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { FRAME_TOKENS, FRAME_CSP, BRIDGE_METHODS, FRAME_SHIM, tokenCss, buildSrcdoc, authorize, BridgeError };
}
