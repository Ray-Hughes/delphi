const { ExtensionHost } = require("./host");
const { Installer } = require("./installer");

/** One call gives the host and its installer; every entry point (server, CLI, app) builds it this way. */
function createHost(options = {}) {
  const host = new ExtensionHost(options);
  const installer = new Installer(host, { fetchImpl: options.fetchImpl });
  return { host, installer };
}

module.exports = { createHost, ExtensionHost, Installer };
