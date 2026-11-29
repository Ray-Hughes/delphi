#!/usr/bin/env node
// test-runtime: node
// The library URL: the new default first, the old default as the fallback, a
// custom URL untouched, a stored old default rewritten. The registries are
// served from a local http server; a fetch shim maps the real default hosts onto it.

const t = require("./ext_helpers");
const state = require("../src/extensions/state");

(async () => {
  const hits = [];
  const registry = (id) => JSON.stringify({ extensions: [{ id, name: id, releases: { "1.0.0": { asset: "a.tgz", sha256: "0".repeat(64) } } }] });
  const routes = { "/new/registry.json": registry("from-new"), "/old/registry.json": registry("from-old"), "/custom/registry.json": registry("from-custom") };
  const web = await t.serve(routes);
  const map = (url) => {
    if (url === state.DEFAULT_LIBRARY_URL) return `${web.base}/new/registry.json`;
    if (url === state.LEGACY_LIBRARY_URL) return `${web.base}/old/registry.json`;
    return url;
  };
  const fetchImpl = (url, init) => { hits.push(url); return fetch(map(url), init); };
  const ids = async (installer) => (await installer.browse()).map((e) => e.id).join();

  t.section("the default library");
  t.check("the default is the vesra-extensions address", state.DEFAULT_LIBRARY_URL === "https://ray-hughes.github.io/vesra-extensions/registry.json");
  let box = t.sandbox();
  let made = t.newHost(box, { fetchImpl });
  t.check("the new address is tried first and used when it answers", (await ids(made.installer)) === "from-new" && hits.length === 1 && hits[0] === state.DEFAULT_LIBRARY_URL, hits.join());

  hits.length = 0;
  routes["/new/registry.json"] = undefined;
  t.check("the old address answers when the new one does not", (await ids(made.installer)) === "from-old" && hits.join() === `${state.DEFAULT_LIBRARY_URL},${state.LEGACY_LIBRARY_URL}`, hits.join());

  routes["/old/registry.json"] = undefined;
  const err = await t.thrown(() => made.installer.browse());
  t.check("when neither answers the first failure is reported", Boolean(err) && err.code === "UNREACHABLE" && /vesra-extensions/.test(err.message), err && err.message);
  routes["/new/registry.json"] = registry("from-new");
  routes["/old/registry.json"] = registry("from-old");
  box.cleanup();

  t.section("stored and custom URLs");
  box = t.sandbox();
  made = t.newHost(box, { fetchImpl });
  made.host.setLibraryUrl(state.LEGACY_LIBRARY_URL);
  t.check("a stored old default is read as the new default", made.host.libraryUrl() === state.DEFAULT_LIBRARY_URL);
  t.check("so it is not a custom registry", made.installer.customRegistry() === false);
  hits.length = 0;
  t.check("and is fetched new first", (await ids(made.installer)) === "from-new" && hits[0] === state.DEFAULT_LIBRARY_URL);
  box.cleanup();

  box = t.sandbox();
  made = t.newHost(box, { fetchImpl });
  const custom = `${web.base}/custom/registry.json`;
  made.host.setLibraryUrl(custom);
  hits.length = 0;
  t.check("a custom URL is kept as is", made.host.libraryUrl() === custom && made.installer.customRegistry() === true);
  t.check("and is used alone", (await ids(made.installer)) === "from-custom" && hits.join() === custom, hits.join());
  routes["/custom/registry.json"] = undefined;
  hits.length = 0;
  t.check("a failing custom URL does not fall back to the default", Boolean(await t.thrown(() => made.installer.browse())) && hits.join() === custom, hits.join());
  box.cleanup();

  await web.close();
  t.finish();
})();
