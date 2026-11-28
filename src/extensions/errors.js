/** The error every host service throws. `code` is what an extension branches on. */
class ExtensionError extends Error {
  constructor(message, code, extra) {
    super(message);
    this.name = "ExtensionError";
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

module.exports = { ExtensionError };
