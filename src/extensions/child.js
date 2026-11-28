/**
 * The process an installable extension runs in. Started by the host as
 *
 *     node child.js
 *
 * and spoken to over stdio in JSON-RPC (rpc.js). The host sends `activate` with
 * everything the extension needs to know about itself; this builds the ctx,
 * loads the extension's main file and calls activate(ctx).
 *
 * stdout is the wire, so console.log in an extension would corrupt it. The real
 * stdout is taken first and process.stdout is pointed at stderr, which the host
 * writes to the extension's log.
 */

const path = require("path");
const { pathToFileURL } = require("url");
const { Peer } = require("./rpc");
const { buildCtx } = require("./ctx");

const wire = process.stdout.write.bind(process.stdout);
process.stdout.write = (...args) => process.stderr.write(...args);

let module_ = null;
let built = null;

async function load(file) {
  try { return require(file); } catch (error) {
    if (error && error.code === "ERR_REQUIRE_ESM") return import(pathToFileURL(file).href);
    throw error;
  }
}

const peer = new Peer({
  input: process.stdin,
  output: { write: wire, on: () => {} },
  timeoutMs: 30000,
  handler: async (method, params) => {
    if (method === "activate") {
      const { info, mode, settings, main } = params;
      built = buildCtx({
        info,
        mode,
        settings,
        // An agent turn takes minutes; every other call is expected back in seconds.
        call: (name, args) => peer.request("ctx", { method: name, args }, name === "agent.run" ? { timeoutMs: 32 * 60 * 1000 } : undefined),
        register: (kind, id, spec) => peer.request("register", { kind, id, spec }),
      });
      module_ = await load(path.resolve(info.dir, main));
      if (!module_ || typeof module_.activate !== "function") throw new Error(`${main} does not export activate(ctx).`);
      await module_.activate(built.ctx);
      return { ok: true };
    }
    if (method === "deactivate") {
      if (module_ && typeof module_.deactivate === "function") await module_.deactivate();
      return { ok: true };
    }
    if (method === "invoke") return built.invoke(params.kind, params.id, params.args);
    if (method === "settings") { if (built) built.updateSettings(params.settings); return null; }
    throw new Error(`Unknown method ${method}`);
  },
});

process.stdin.on("end", () => process.exit(0));
